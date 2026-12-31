// Encryption turned on while a sync runs, in a browser without Web Locks: the tabs of a device
// then share a lease in its database, which the conversion locks. Against the real server.
import {expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  saveNote,
  startServer,
  storedNote,
  syncSettled,
} from './app-session.js';
import {vaultHeaders} from './asset-helpers.js';
import {click, fill, until} from './user.js';
import {
  VAULT_PASSWORD,
  bootstrap,
  confirmSetup,
  enterSetupPassword,
  installVaultPlatform,
  openEncryptionPreferences,
  words,
} from './vault-platform.js';

vi.setConfig({testTimeout: 90000});

// The request of a sync that is held, and the step of the conversion that lets it go on.
const cases = ['/api/sync?', '/api/sync/push'].flatMap((path) =>
  ['start', 'stage', 'verify', 'commit'].map((step) => [path, `/api/vault/migration/${step}`]),
);

test.each(cases)(
  'a sync held at %s goes on at %s, and the device syncs right after encryption',
  async (path, step) => {
    const server = await startServer();
    let hold = false;
    let holding = 0;
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    try {
      const session = await open(server, {
        setupWindow: (window) => installVaultPlatform(window, {locks: false}),
        intercept: async (url, options, send) => {
          if (url === step) setTimeout(release);
          if (hold && url.startsWith(path)) {
            holding++;
            // Like a browser's request, it ends when the page aborts it.
            await new Promise((resolve, reject) => {
              options?.signal?.addEventListener('abort', () => reject(options.signal.reason));
              void gate.then(resolve);
            });
          }
          return send();
        },
      });
      const {document} = session;
      expect(session.app.window.navigator.locks).toBeUndefined();
      await newNote(document, 'written before');
      await saveNote(session);
      await syncSettled(session.app);
      await openEncryptionPreferences(document, '#editor-prefs-btn');
      await enterSetupPassword(document);
      // Choosing the password ends the syncs that run; the recovery key comes after it. The server
      // derives a key to check the password, which takes seconds on a busy machine.
      await until(() => expect(words(document, '#vault-recovery-key')).toHaveLength(24), 45000);
      // The last edit before encryption, on its way when the conversion starts.
      fill(document.querySelector('#note-content'), 'private words');
      hold = true;
      const synced = session.app.hooks.syncNow({upload: true});
      await until(() => expect(holding).toBeGreaterThan(0));
      const confirmed = confirmSetup(document);
      await Promise.race([gate, confirmed.then(() => gate)]);
      hold = false;
      await confirmed;
      await synced;
      await until(async () => expect((await bootstrap(session)).mode).toBe('encrypted'));
      await until(() =>
        expect(session.app.window.location.pathname.startsWith('/preferences')).toBe(false),
      );

      const listed = () => json(session.fetchImpl, '/api/notes', {headers: vaultHeaders});
      await until(async () => expect(await listed()).toHaveLength(1));
      const [{id}] = await listed();
      const stored = await json(session.fetchImpl, `/api/notes/${id}`, {headers: vaultHeaders});
      expect(JSON.stringify(stored)).not.toMatch(/private words|written before/);
      expect(JSON.stringify(await storedNote(session.indexedDB, id))).not.toContain(
        'private words',
      );

      // The page starts again with the vault, and the lease must not keep its sync away.
      await session.reload({startupSync: false});
      fill(session.document.querySelector('#login-password'), VAULT_PASSWORD);
      await click(session.document.querySelector('#login-form button[type="submit"]'));
      await until(() =>
        expect(session.document.querySelector('#note-content').value).toBe('private words'),
      );
      fill(session.document.querySelector('#note-content'), 'private words, and more');
      await saveNote(session);
      const revision = stored.revision;
      await until(async () =>
        expect((await listed()).find((note) => note.id === id).revision).toBeGreaterThan(revision),
      );
      await syncSettled(session.app);
    } finally {
      release();
      await server.stop();
    }
  },
);
