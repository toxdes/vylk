// Vault behaviour against the real server: setup, conversion and credential changes.
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach, expect, test, vi} from 'vitest';
import {
  PASSWORD,
  newNote,
  open,
  openNoteID,
  renameNote,
  saveNote,
  startServer,
  syncSettled,
} from './app-session.js';
import {click, disabled, fill, press, until, visible} from './user.js';
import {
  VAULT_PASSWORD,
  bootstrap,
  changePassword,
  encryptVault,
  enterSetupPassword,
  enterWords,
  installVaultPlatform,
  openEncryptionPreferences,
  words,
} from './vault-platform.js';

vi.setConfig({testTimeout: 30000});

const servers = [];
const apps = [];
afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.close();
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

async function startVaultServer() {
  const server = await startServer();
  servers.push(server);
  return server;
}

async function openApp(server, options = {}) {
  const session = await open(server, {setupWindow: installVaultPlatform, ...options});
  apps.push(session.app);
  return session;
}
async function openSignedOut(server, options = {}) {
  const session = await open(server, {
    signIn: false,
    startupSync: false,
    setupWindow: installVaultPlatform,
    ...options,
  });
  apps.push(session.app);
  return session;
}

async function getRecord(factory, storeName, key) {
  const db = await new Promise((resolve, reject) => {
    const request = factory.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    return await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function putRecord(factory, storeName, record) {
  const db = await new Promise((resolve) => {
    const request = factory.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
  });
  const transaction = db.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).put(record);
  await new Promise((resolve) => (transaction.oncomplete = resolve));
  db.close();
}

const normalized = (text) => text.replace(/\s+/g, ' ').trim();
const fieldError = (element) => {
  const error = element.closest('.label-input, label, .vault-check').nextElementSibling;
  expect(error.className).toBe('field-error');
  return error;
};

test('setup is disposable at every step and verification never starts encryption', async () => {
  const writes = [];
  let held = null;
  const server = await startVaultServer();
  const session = await openApp(server, {
    intercept: async (path, options, send) => {
      if (options.method === 'POST' && /^\/api\/vault\/(migration|credentials)/.test(path))
        writes.push(path);
      if (held && path === '/api/vault/setup/verify-password') {
        const response = await send();
        held.arrived();
        await held.released;
        // Mark when the app has read the late answer, so the test can wait for it.
        const text = response.text.bind(response);
        response.text = async () => {
          const body = await text();
          held.read = true;
          return body;
        };
        return response;
      }
      return send();
    },
  });
  const {document} = session;
  const before = await (await session.fetchImpl('/api/notes')).json();
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));

  // VYLK_PASSWORD cannot encrypt notes, so setup first asks for another password.
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(true));
  expect(document.querySelector('#password-modal-title').textContent).toBe(
    'Choose your own password first',
  );
  await click(document.querySelector('#password-cancel'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(false));
  expect(visible(document.querySelector('#vault-setup-modal'))).toBe(false);
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(true));
  await enterSetupPassword(document);
  await until(() => expect(words(document, '#vault-recovery-key')).toHaveLength(24));
  expect(visible(document.querySelector('#vault-old-password'))).toBe(false);
  await click(document.querySelector('#vault-setup-close'));
  await until(() => expect(visible(document.querySelector('#vault-setup-modal'))).toBe(false));

  for (const exit of ['password', 'recovery', 'confirmation']) {
    await click(document.querySelector('#vault-open-setup'));
    await until(() => expect(visible(document.querySelector('#vault-old-password'))).toBe(true));
    expect(document.querySelector('#vault-old-password').value).toBe('');
    expect(visible(document.querySelector('#vault-setup-recovery'))).toBe(false);
    expect(visible(document.querySelector('#vault-start'))).toBe(false);
    if (exit !== 'password') {
      fill(document.querySelector('#vault-old-password'), 'incorrect');
      await click(document.querySelector('#vault-setup-continue'));
      await until(() =>
        expect(fieldError(document.querySelector('#vault-old-password')).textContent).toContain(
          'Wrong password',
        ),
      );
      expect(visible(document.querySelector('#vault-setup-recovery'))).toBe(false);
      expect((await session.fetchImpl('/api/check')).status).toBe(200);
      await enterSetupPassword(document);
      await until(() => expect(words(document, '#vault-recovery-key')).toHaveLength(24));
      await until(() => expect(visible(document.querySelector('#vault-old-password'))).toBe(false));
    }
    if (exit === 'confirmation') {
      const warning = document.querySelector('#vault-setup-recovery .vault-recovery-warning');
      expect(visible(warning)).toBe(true);
      await click(document.querySelector('#vault-recovery-begin'));
      await until(() => expect(visible(warning)).toBe(false));
      expect(
        document.querySelector('#vault-recovery-entry-step .vault-recovery-hint').textContent,
      ).toBe('Enter your 24 recovery words in order.');
      expect(disabled(document.querySelector('#vault-start'))).toBe(true);
      const original = words(document, '#vault-recovery-key');
      const wrong = [...original];
      wrong[23] = wrong[23] === 'apple' ? 'banana' : 'apple';
      await enterWords(document, '#vault-recovery-confirm', wrong.join(' '));
      await click(document.querySelector('#vault-start'));
      await until(() =>
        expect(
          document.querySelector('#vault-recovery-entered').nextElementSibling.textContent,
        ).toBe('The words you entered don’t match the recovery key.'),
      );
      const chips = document.querySelectorAll(
        '#vault-recovery-entered .login-recovery-chip-remove',
      );
      await click(chips[chips.length - 1]);
      await enterWords(document, '#vault-recovery-confirm', original[23]);
      await until(() => expect(disabled(document.querySelector('#vault-start'))).toBe(false));
    }
    await click(document.querySelector('#vault-setup-close'));
    await until(() => expect(visible(document.querySelector('#vault-setup-modal'))).toBe(false));
    expect((await bootstrap(session)).mode).toBe('legacy');
    expect(await (await session.fetchImpl('/api/notes')).json()).toEqual(before);
    expect(words(document, '#vault-recovery-key')).toHaveLength(0);
    expect(writes).toEqual([]);
  }

  // A verification response arriving after dismissal cannot reopen recovery UI.
  let arrived;
  let release;
  const arrivedPromise = new Promise((resolve) => {
    arrived = resolve;
  });
  const releasedPromise = new Promise((resolve) => {
    release = resolve;
  });
  held = {arrived, released: releasedPromise};
  await click(document.querySelector('#vault-open-setup'));
  await enterSetupPassword(document);
  await arrivedPromise;
  await click(document.querySelector('#vault-setup-close'));
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(disabled(document.querySelector('#vault-setup-continue'))).toBe(false));
  fill(document.querySelector('#vault-old-password'), 'typed after reopening');
  release();
  await until(() => expect(held.read).toBe(true));
  expect(words(document, '#vault-recovery-key')).toHaveLength(0);
  expect(document.querySelector('#vault-old-password').value).toBe('typed after reopening');
  expect(visible(document.querySelector('#vault-setup-recovery'))).toBe(false);
  await click(document.querySelector('#vault-setup-cancel'));
});

test('an existing note converts and syncs ciphertext between independent devices', async () => {
  const server = await startVaultServer();
  const session = await openApp(server);
  let {document} = session;
  const title = 'Private browser title';
  const body = 'Private browser body';
  await newNote(document);
  await renameNote(document, title);
  fill(document.querySelector('#note-content'), body);
  await saveNote(session);
  const noteID = openNoteID(session);
  await click(document.querySelector('#back-btn'));
  await until(() =>
    expect(visible(document.querySelector(`.note-item[data-id="${noteID}"]`))).toBe(true),
  );

  // A coloured tag made before encryption must be resealed by the converting client.
  await click(document.querySelector('.tag-more'));
  await click(document.querySelector('.tag-menu-manage'));
  fill(document.querySelector('#tags-new-name'), 'secret-project');
  await click(document.querySelector('#tags-new-form button[type="submit"]'));
  await click(() => document.querySelector('.tag-row[data-tag="secret-project"] .tag-row-color'));
  await click(document.querySelector('.tag-swatch[data-swatch="teal"]'));
  await until(async () =>
    expect((await (await session.fetchImpl('/api/tag-settings')).json()).tags).toHaveLength(1),
  );
  await click(document.querySelector('#tags-done'));
  // Recovery-key and strength tools stay unloaded until encryption needs them.
  expect(document.querySelector('script[src="/vendor/bip39.min.js"]')).toBeNull();

  // A plain-HTTP page cannot start encryption and says why.
  const insecureSignedIn = await openApp(server, {secureContext: false});
  const insecureSignedInDocument = insecureSignedIn.document;
  await until(() =>
    expect(visible(insecureSignedInDocument.querySelector('#dashboard'))).toBe(true),
  );
  await click(insecureSignedInDocument.querySelector('#prefs-btn'));
  await click(insecureSignedInDocument.querySelector('#prefs-tab-encryption'));
  await until(() =>
    expect(disabled(insecureSignedInDocument.querySelector('#vault-open-setup'))).toBe(true),
  );
  const httpsNote = insecureSignedInDocument.querySelector('.vault-secure-context-note');
  expect(visible(httpsNote)).toBe(true);
  expect(normalized(httpsNote.textContent)).toContain(
    'Open Vylk over HTTPS to set up end-to-end encryption.',
  );
  expect(httpsNote.querySelector('a').textContent).toBe('Learn more');

  // Before encryption, a signed-out plain-HTTP page still offers the password form.
  const insecureSignedOut = await openSignedOut(server, {secureContext: false});
  const insecureSignedOutDocument = insecureSignedOut.document;
  await until(() =>
    expect(visible(insecureSignedOutDocument.querySelector('#login-credentials'))).toBe(true),
  );

  const recovery = await encryptVault(session);
  const note = (target) => target.querySelector(`.note-item[data-id="${noteID}"]`);

  // The encrypted vault locks the old session; the master password unlocks it.
  let reloaded = await session.reload();
  document = reloaded.document;
  await until(() => expect(visible(document.querySelector('#login-form'))).toBe(true));
  fill(document.querySelector('#login-password'), VAULT_PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
  await until(() => expect(note(document).textContent).toContain(title));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));
  await until(() => expect(visible(document.querySelector('#vault-status-copy'))).toBe(true));
  expect(document.querySelector('#vault-status-copy').textContent).toBe(
    'End-to-end encryption is on',
  );
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(document.querySelector('#prefs-modal'))).toBe(false));

  // Both open plain-HTTP tabs switch to the HTTPS notice once encryption is on.
  insecureSignedInDocument.dispatchEvent(new insecureSignedIn.app.window.Event('visibilitychange'));
  await until(() =>
    expect(visible(insecureSignedInDocument.querySelector('#login-secure-context-notice'))).toBe(
      true,
    ),
  );
  expect(visible(insecureSignedInDocument.querySelector('#login-credentials'))).toBe(false);
  insecureSignedOutDocument.dispatchEvent(
    new insecureSignedOut.app.window.Event('visibilitychange'),
  );
  await until(() =>
    expect(visible(insecureSignedOutDocument.querySelector('#login-secure-context-notice'))).toBe(
      true,
    ),
  );
  expect(visible(insecureSignedOutDocument.querySelector('#login-credentials'))).toBe(false);

  // A fresh plain-HTTP page sees only the notice.
  const insecureFresh = await openSignedOut(server, {secureContext: false});
  const insecureFreshDocument = insecureFresh.document;
  await until(() =>
    expect(visible(insecureFreshDocument.querySelector('#login-secure-context-notice'))).toBe(true),
  );
  expect(visible(insecureFreshDocument.querySelector('#login-credentials'))).toBe(false);
  expect(insecureFreshDocument.querySelector('#login-secure-context-notice a').textContent).toBe(
    'Learn more',
  );

  // Plaintext is gone from the wire; sealed records carry no readable title or tag.
  expect((await session.fetchImpl('/api/notes')).status).toBe(426);
  const wire = await session.fetchImpl(`/api/notes/${noteID}`, {
    headers: {'X-Vylk-Vault-Protocol': '1'},
  });
  expect(wire.status).toBe(200);
  expect(await wire.text()).not.toContain(title);
  const config = await bootstrap(session);
  expect(config.mode).toBe('encrypted');
  expect(config.password).toBeUndefined();
  await until(async () => {
    const response = await session.fetchImpl('/api/tag-settings', {
      headers: {'X-Vylk-Vault-Protocol': '1'},
    });
    const {tags} = await response.json();
    expect(tags).toHaveLength(1);
    expect(tags[0].envelope).toBeTruthy();
    expect(JSON.stringify(tags)).not.toContain('secret');
  });

  // A second device signs in with the master password and decrypts the same note.
  let offline = false;
  const phone = await openSignedOut(server, {
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      return send();
    },
  });
  let phoneDocument = phone.document;
  await until(() => expect(visible(phoneDocument.querySelector('#login-form'))).toBe(true));
  fill(phoneDocument.querySelector('#login-password'), VAULT_PASSWORD);
  await click(phoneDocument.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(phoneDocument.querySelector('#dashboard'))).toBe(true));
  await until(() => expect(note(phoneDocument).textContent).toContain(title));
  // Tags keep the colours they had before encryption.
  await click(phoneDocument.querySelector('.tag-more'));
  await click(phoneDocument.querySelector('.tag-menu-manage'));
  await click(() =>
    phoneDocument.querySelector('.tag-row[data-tag="secret-project"] .tag-row-color'),
  );
  expect(phoneDocument.querySelector('.tag-swatch[aria-pressed="true"]').dataset.swatch).toBe(
    'teal',
  );
  await click(phoneDocument.querySelector('#tags-done'));
  await click(phoneDocument.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(phoneDocument.querySelector('#note-content').value).toBe(body));
  fill(phoneDocument.querySelector('#note-content'), 'Updated on the second device');
  await saveNote(phone);
  const revision = async () =>
    (
      await (
        await session.fetchImpl(`/api/notes/${noteID}`, {
          headers: {'X-Vylk-Vault-Protocol': '1'},
        })
      ).json()
    ).revision;
  await until(async () => expect(await revision()).toBe(2));

  // The first device follows the change through a sync.
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
  session.app.window.dispatchEvent(new session.app.window.Event('online'));
  await syncSettled(session.app);
  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() =>
    expect(document.querySelector('#note-content').value).toBe('Updated on the second device'),
  );

  // An offline reload restores the sealed local copy; a new save reseals it.
  const sealed = async () => getRecord(phone.indexedDB, 'notes', noteID);
  ({document: phoneDocument} = await phone.reload());
  await until(() => expect(visible(phoneDocument.querySelector('#editor'))).toBe(true));
  await until(() =>
    expect(phoneDocument.querySelector('#note-content').value).toBe('Updated on the second device'),
  );
  offline = true;
  ({document: phoneDocument} = await phone.reload({startupSync: false}));
  await until(() => expect(visible(phoneDocument.querySelector('#editor'))).toBe(true));
  await until(() =>
    expect(phoneDocument.querySelector('#note-content').value).toBe('Updated on the second device'),
  );
  const sealedBefore = (await sealed())?.vault_ciphertext?.data;
  expect(sealedBefore).toBeTruthy();
  fill(phoneDocument.querySelector('#note-content'), 'Saved offline under encryption');
  await saveNote(phone);
  await until(async () => {
    const record = await sealed();
    expect(record?.vault_ciphertext?.data).not.toBe(sealedBefore);
    expect(JSON.stringify(record)).not.toContain('Saved offline under encryption');
  });
  ({document: phoneDocument} = await phone.reload({startupSync: false}));
  await until(() => expect(visible(phoneDocument.querySelector('#editor'))).toBe(true));
  await until(() =>
    expect(phoneDocument.querySelector('#note-content').value).toBe(
      'Saved offline under encryption',
    ),
  );

  // Revoking the device signs it out on the next check, then it can sign in again.
  const deviceCookie = phone.cookies.get('vylk-device');
  expect(deviceCookie).toBeDefined();
  const revoked = await session.fetchImpl(`/api/devices/${encodeURIComponent(deviceCookie)}`, {
    method: 'DELETE',
  });
  expect(revoked.status).toBe(204);
  offline = false;
  phone.app.window.dispatchEvent(new phone.app.window.Event('online'));
  await until(() => expect(visible(phoneDocument.querySelector('#login-screen'))).toBe(true));
  fill(phoneDocument.querySelector('#login-password'), VAULT_PASSWORD);
  await click(phoneDocument.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(phoneDocument.querySelector('#editor'))).toBe(true));
  await until(() =>
    expect(phoneDocument.querySelector('#note-content').value).toBe(
      'Saved offline under encryption',
    ),
  );
  await until(async () => expect(await revision()).toBe(3));
  await until(() =>
    expect(document.querySelector('#note-content').value).toBe('Saved offline under encryption'),
  );

  // A recovery key signs in without the master password.
  const recoveryDevice = await openSignedOut(server);
  const recoveryDocument = recoveryDevice.document;
  await until(() => expect(visible(recoveryDocument.querySelector('#login-form'))).toBe(true));
  await click(recoveryDocument.querySelector('#login-forgot-password'));
  await click(recoveryDocument.querySelector('#login-have-recovery'));
  await until(() =>
    expect(recoveryDocument.querySelector('#login-recovery-word-label').textContent).toBe(
      'Enter word 1 (1/24)',
    ),
  );
  fill(recoveryDocument.querySelector('#login-recovery-word'), recovery);
  press(recoveryDocument.querySelector('#login-recovery-word'), 'Enter');
  await until(() =>
    expect(recoveryDocument.querySelector('#login-recovery-count').textContent).toBe('24/24 words'),
  );
  await click(recoveryDocument.querySelector('#login-recovery-submit'));
  await until(() =>
    expect(visible(recoveryDocument.querySelector(`.note-item[data-id="${noteID}"]`))).toBe(true),
  );
  expect(visible(recoveryDocument.querySelector('#recovery-signin-notice'))).toBe(true);
  await click(recoveryDocument.querySelector('#recovery-change-passphrase'));
  await until(() =>
    expect(visible(recoveryDocument.querySelector('#vault-master-modal'))).toBe(true),
  );

  // The signed-out encrypted screen offers the recovery key, not a fresh vault.
  const signedOut = await openSignedOut(server);
  const signedOutDocument = signedOut.document;
  await until(() => expect(visible(signedOutDocument.querySelector('#login-form'))).toBe(true));
  expect(visible(signedOutDocument.querySelector('#login-forgot-password'))).toBe(true);
  // What turns the password into a key loads while it is typed.
  expect(signedOut.app.window.Worker.started).toBe(1);
  expect(signedOutDocument.body.textContent).not.toContain('Start a new empty vault');
  expect(signedOutDocument.querySelector('#login-password').getAttribute('placeholder')).toBe(' ');
  await click(signedOutDocument.querySelector('#login-forgot-password'));
  await until(() =>
    expect(visible(signedOutDocument.querySelector('#login-recovery-form'))).toBe(false),
  );
  await click(signedOutDocument.querySelector('#login-no-recovery'));
  await until(() =>
    expect(visible(signedOutDocument.querySelector('#login-recovery-lost-modal'))).toBe(true),
  );
  expect(visible(signedOutDocument.querySelector('#login-recovery-entry-modal'))).toBe(false);
  expect(normalized(signedOutDocument.querySelector('#login-recovery-lost').textContent)).toContain(
    'To start again with no notes, you need access to the server.',
  );
  await click(signedOutDocument.querySelector('#login-recovery-lost-back'));
  await click(signedOutDocument.querySelector('#login-have-recovery'));
  await until(() =>
    expect(visible(signedOutDocument.querySelector('#login-recovery-entry-modal'))).toBe(true),
  );
  fill(signedOutDocument.querySelector('#login-recovery-word'), 'abandon');
  press(signedOutDocument.querySelector('#login-recovery-word'), 'Enter');
  await until(() =>
    expect(signedOutDocument.querySelector('#login-recovery-count').textContent).toBe('1/24 words'),
  );
  await click(signedOutDocument.querySelector('.login-recovery-chip-remove'));
  await until(() =>
    expect(signedOutDocument.querySelector('#login-recovery-count').textContent).toBe('0/24 words'),
  );
  fill(signedOutDocument.querySelector('#login-recovery-word'), recovery);
  press(signedOutDocument.querySelector('#login-recovery-word'), 'Enter');
  await until(() =>
    expect(signedOutDocument.querySelector('#login-recovery-count').textContent).toBe(
      '24/24 words',
    ),
  );
});

async function signInWith(document, password) {
  fill(document.querySelector('#login-password'), password);
  await click(document.querySelector('#login-form button[type="submit"]'));
}

// Posts the same start request a converting client makes, without running its flow.
async function startMigration(session, recovery) {
  const {window} = session.app;
  const vault = window.VylkVaultCrypto;
  const {password: settings} = await bootstrap(session);
  const vaultID = settings.id;
  const credential = await vault.credential(VAULT_PASSWORD, settings.salt, vaultID, settings);
  const recoveryCredential = await vault.recoveryCredential(recovery, vaultID);
  const raw = vault.randomBytes(32);
  const [wrapped, wrappedRecovery] = await Promise.all([
    vault.wrapVaultKey(raw, credential.wrappingKey, vaultID),
    vault.wrapVaultKey(raw, recoveryCredential.wrappingKey, vaultID),
  ]);
  raw.fill(0);
  const response = await window.fetch('/api/vault/migration/start', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      auth_proof: credential.loginProof,
      recovery_proof: recoveryCredential.loginProof,
      wrapped_key: wrapped,
      wrapped_recovery_key: wrappedRecovery,
    }),
  });
  return response.status;
}

test('a key stored by an older version is cleared once, and signing in again replaces it', async () => {
  const server = await startVaultServer();
  let signInAgain = null;
  const session = await openApp(server, {
    setupWindow: async (window) => {
      await installVaultPlatform(window);
      window.MessageChannel = MessageChannel;
      if (signInAgain) window.sessionStorage.setItem(...signInAgain);
      const worker = Object.assign(new window.EventTarget(), {
        register: async () => null,
        controller: {
          postMessage: ({type}, ports) => type === 'vylk-count-tabs' && ports[0].postMessage(1),
        },
      });
      Object.defineProperty(window.navigator, 'serviceWorker', {value: worker});
    },
  });
  await encryptVault(session);
  let {document} = await session.reload({startupSync: false});
  const signIn = async () => {
    const syncs = () => session.requests.filter((path) => path.startsWith('/api/sync?')).length;
    const before = syncs();
    await fill(document.querySelector('#login-password'), VAULT_PASSWORD);
    await click(document.querySelector('#login-form button[type="submit"]'));
    await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(false));
    await until(() => expect(syncs()).toBeGreaterThan(before));
    await syncSettled(session.app);
  };
  await signIn();
  const remembered = await getRecord(session.indexedDB, 'keys', 'root');
  expect(remembered.file).toBeTruthy();

  const {key} = await session.app.window.VylkRememberedKey.open(remembered);
  await putRecord(session.indexedDB, 'keys', {...remembered, key, file: undefined});
  const clears = () =>
    session.requests.filter((path) => path === '/api/vault/clear-browser').length;
  const before = clears();
  await session.reload({startupSync: false});
  await until(() => expect(session.app.reloads()).toBe(1));
  expect(clears()).toBe(before + 1);
  expect(await getRecord(session.indexedDB, 'keys', 'root')).toBeUndefined();

  const {sessionStorage} = session.app.window;
  signInAgain = [sessionStorage.key(0), sessionStorage.getItem(sessionStorage.key(0))];
  ({document} = await session.reload({startupSync: false}));
  await until(() =>
    expect(document.body.textContent).toContain('Sign in again to finish the security update.'),
  );
  expect(session.app.window.sessionStorage.length).toBe(0);
  await signIn();
  expect((await getRecord(session.indexedDB, 'keys', 'root')).file).toBeTruthy();
  expect(clears()).toBe(before + 1);
});

// In older versions VYLK_PASSWORD went on signing in, and setup had a password of its own.
function forgetChosenPassword(server) {
  const db = new DatabaseSync(server.databasePath);
  db.exec('PRAGMA busy_timeout = 5000; DELETE FROM chosen_password');
  db.close();
}

test.each([
  ['this', 'Current password', VAULT_PASSWORD],
  ['an older', 'Password used when setup started', PASSWORD],
])('a conversion that %s version started resumes', async (version, label, signInPassword) => {
  const server = await startVaultServer();
  let failingCommit = false;
  const session = await openApp(server, {
    intercept: (path, options, send) => {
      if (failingCommit && path === '/api/vault/migration/commit') throw new TypeError('failed');
      return send();
    },
  });
  let {document} = session;
  await newNote(document);
  await renameNote(document, 'Resume title');
  fill(document.querySelector('#note-content'), 'Resume body');
  await saveNote(session);
  const noteID = openNoteID(session);
  await click(document.querySelector('#back-btn'));

  await openEncryptionPreferences(document);
  await enterSetupPassword(document);
  await until(() => expect(words(document, '#vault-recovery-key')).toHaveLength(24));
  const recovery = words(document, '#vault-recovery-key').join(' ');
  expect(await startMigration(session, recovery)).toBe(200);
  if (version === 'an older') forgetChosenPassword(server);

  // A launch that sees a changed vault state reloads; jsdom cannot, so launch again.
  ({document} = await session.reload({startupSync: false}));
  ({document} = await session.reload({startupSync: false}));
  await until(() =>
    expect(visible(document.querySelector('#login-form')), 'login form').toBe(true),
  );
  await signInWith(document, signInPassword);
  await until(() =>
    expect(document.querySelector('#vault-title').textContent, 'resume title').toBe(
      'Resume encryption',
    ),
  );
  await until(() =>
    expect(session.app.window.location.pathname).toBe('/preferences/encryption/setup'),
  );
  await until(() => expect(visible(document.querySelector('#vault-old-password'))).toBe(true));
  expect(document.querySelector('#vault-old-password-label').textContent.trim()).toBe(label);
  await enterSetupPassword(document);
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-confirm')), 'recovery confirm').toBe(
      true,
    ),
  );
  expect(visible(document.querySelector('#vault-recovery-key'))).toBe(false);
  await enterWords(document, '#vault-recovery-confirm', recovery);
  await until(() =>
    expect(disabled(document.querySelector('#vault-start')), 'start enabled').toBe(false),
  );

  // Interrupt after IndexedDB has been encrypted but before server cutover.
  failingCommit = true;
  await click(document.querySelector('#vault-start'));
  // A failed cutover is not a field's fault, so it surfaces as an alert.
  await until(() => expect(visible(document.querySelector('#alert-modal')), 'alert').toBe(true));
  expect(normalized(document.querySelector('#alert-message').textContent)).not.toBe('');
  await click(document.querySelector('#alert-ok'));
  await until(() => expect(visible(document.querySelector('#alert-modal'))).toBe(false));
  const marker = await getRecord(session.indexedDB, 'state', 'vault-local-format');
  expect(marker?.value, 'local marker').toBe(1);
  failingCommit = false;

  ({document} = await session.reload({startupSync: false}));
  await until(() =>
    expect(visible(document.querySelector('#login-form')), 'login form').toBe(true),
  );
  await signInWith(document, signInPassword);
  await until(() =>
    expect(document.querySelector('#vault-title').textContent, 'resume title').toBe(
      'Resume encryption',
    ),
  );
  await until(() => expect(visible(document.querySelector('#vault-old-password'))).toBe(true));
  expect(document.querySelector('#vault-old-password-label').textContent.trim()).toBe(label);
  await enterSetupPassword(document);
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-confirm')), 'recovery confirm').toBe(
      true,
    ),
  );
  await enterWords(document, '#vault-recovery-confirm', recovery);
  await until(() =>
    expect(disabled(document.querySelector('#vault-start')), 'start enabled').toBe(false),
  );
  await click(document.querySelector('#vault-start'));
  await until(async () => expect((await bootstrap(session)).mode).toBe('encrypted'));

  ({document} = await session.reload());
  await until(() =>
    expect(visible(document.querySelector('#login-form')), 'login form').toBe(true),
  );
  await signInWith(document, VAULT_PASSWORD);
  await until(() => expect(visible(document.querySelector('#dashboard')), 'dashboard').toBe(true));
  await until(() =>
    expect(visible(document.querySelector(`.note-item[data-id="${noteID}"]`))).toBe(true),
  );
});

test('the password and recovery key of an encrypted vault can be changed', async () => {
  const server = await startVaultServer();
  const session = await openApp(server);
  let {document} = session;
  await newNote(document);
  await renameNote(document, 'Rotation title');
  fill(document.querySelector('#note-content'), 'Rotation body');
  await saveNote(session);
  const noteID = openNoteID(session);
  await click(document.querySelector('#back-btn'));
  const recovery = await encryptVault(session);

  ({document} = await session.reload());
  await until(() => expect(visible(document.querySelector('#login-form'))).toBe(true));
  await signInWith(document, VAULT_PASSWORD);
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));

  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-passphrase'));
  await until(() => expect(visible(document.querySelector('#vault-master-modal'))).toBe(true));
  expect(visible(document.querySelector('#vault-master-form'))).toBe(true);
  expect(visible(document.querySelector('#vault-master-fields'))).toBe(false);
  await click(() => document.querySelector('[data-vault-master-method="password"]'));
  await until(() => expect(visible(document.querySelector('#vault-master-fields'))).toBe(true));
  expect(document.querySelector('#vault-master-current-label').textContent).toBe('Password');
  expect(visible(document.querySelector('#vault-master-new-fields'))).toBe(false);
  expect(visible(document.querySelector('#vault-master-submit'))).toBe(false);
  expect(normalized(document.querySelector('#vault-master-verify').textContent)).toBe('Continue');
  await click(document.querySelector('#vault-master-change-method'));
  await until(() => expect(visible(document.querySelector('#vault-master-fields'))).toBe(false));
  await click(() => document.querySelector('[data-vault-master-method="recovery"]'));
  await until(() =>
    expect(visible(document.querySelector('#vault-master-current-recovery'))).toBe(true),
  );
  expect(visible(document.querySelector('#vault-master-current-field'))).toBe(false);
  await click(document.querySelector('#vault-master-change-method'));
  await click(() => document.querySelector('[data-vault-master-method="password"]'));
  await until(() =>
    expect(visible(document.querySelector('#vault-master-current-secret'))).toBe(true),
  );
  fill(document.querySelector('#vault-master-current-secret'), 'incorrect passphrase');
  await click(document.querySelector('#vault-master-verify'));
  await until(() =>
    expect(visible(fieldError(document.querySelector('#vault-master-current-secret')))).toBe(true),
  );
  expect(visible(document.querySelector('#vault-master-new-fields'))).toBe(false);
  fill(document.querySelector('#vault-master-current-secret'), VAULT_PASSWORD);
  await click(document.querySelector('#vault-master-verify'));
  await until(() => expect(visible(document.querySelector('#vault-master-new-fields'))).toBe(true));
  expect(visible(document.querySelector('#vault-master-current-field'))).toBe(false);
  expect(visible(document.querySelector('#vault-master-submit'))).toBe(true);
  await click(document.querySelector('#vault-master-cancel'));
  await until(() => expect(visible(document.querySelector('#vault-master-modal'))).toBe(false));

  // The recovery key verifies the current owner; the new master replaces the password.
  await click(document.querySelector('#vault-open-passphrase'));
  await until(() => expect(visible(document.querySelector('#vault-master-methods'))).toBe(true));
  await click(() => document.querySelector('[data-vault-master-method="recovery"]'));
  await until(() =>
    expect(visible(document.querySelector('#vault-master-current-recovery'))).toBe(true),
  );
  fill(document.querySelector('#vault-master-recovery-word'), recovery);
  press(document.querySelector('#vault-master-recovery-word'), 'Enter');
  await until(() =>
    expect(document.querySelector('#vault-master-recovery-count').textContent).toBe('24/24 words'),
  );
  expect(visible(document.querySelector('#vault-master-new-fields'))).toBe(false);
  await click(document.querySelector('#vault-master-verify'));
  await until(() => expect(visible(document.querySelector('#vault-master-new-fields'))).toBe(true));
  expect(visible(document.querySelector('#vault-master-current-recovery'))).toBe(false);
  expect(visible(document.querySelector('#vault-master-submit'))).toBe(true);
  const newMaster = 'another otter lamp';
  const refuse = async (value, repeat, field, message) => {
    fill(document.querySelector('#vault-new-master'), value);
    fill(document.querySelector('#vault-new-master-confirm'), repeat);
    await click(document.querySelector('#vault-master-submit'));
    await until(() => expect(fieldError(document.querySelector(field)).textContent).toBe(message));
  };
  await refuse('Password!', 'Password!', '#vault-new-master', 'Use at least 12 characters.');
  await refuse(newMaster, 'other', '#vault-new-master-confirm', 'Passwords do not match.');
  await refuse(
    PASSWORD,
    PASSWORD,
    '#vault-new-master',
    'Choose a password that is not in the server’s settings.',
  );
  fill(document.querySelector('#vault-new-master'), newMaster);
  fill(document.querySelector('#vault-new-master-confirm'), newMaster);

  // A stale device is signed out on its next check, then signs in with the new password.
  const stale = await openSignedOut(server);
  const staleDocument = stale.document;
  await until(() => expect(visible(staleDocument.querySelector('#login-form'))).toBe(true));
  await signInWith(staleDocument, VAULT_PASSWORD);
  await until(() => expect(visible(staleDocument.querySelector('#dashboard'))).toBe(true));

  await click(document.querySelector('#vault-master-submit'));
  await until(() => expect(visible(document.querySelector('#vault-master-modal'))).toBe(false));
  expect(visible(document.querySelector('#login-screen'))).toBe(false);
  expect((await stale.fetchImpl('/api/check')).status).toBe(401);
  staleDocument.dispatchEvent(new stale.app.window.Event('visibilitychange'));
  await until(
    () => expect(visible(staleDocument.querySelector('#login-screen'))).toBe(true),
    30000,
  );
  await signInWith(staleDocument, newMaster);
  await until(() => expect(visible(staleDocument.querySelector('#dashboard'))).toBe(true));

  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(document.querySelector('#prefs-modal'))).toBe(false));

  // A new recovery key replaces the old one after the current password verifies.
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-recovery'));
  await until(() => expect(visible(document.querySelector('#vault-recovery-methods'))).toBe(true));
  expect(visible(document.querySelector('#vault-recovery-fields'))).toBe(false);
  await click(() => document.querySelector('[data-vault-recovery-method="recovery"]'));
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-current-recovery'))).toBe(true),
  );
  expect(visible(document.querySelector('#vault-recovery-current-field'))).toBe(false);
  await click(document.querySelector('#vault-recovery-verify'));
  await until(() =>
    expect(fieldError(document.querySelector('#vault-recovery-current-word')).textContent).toBe(
      'Enter all 24 recovery words to continue.',
    ),
  );
  fill(document.querySelector('#vault-recovery-current-word'), recovery);
  await click(document.querySelector('#vault-recovery-current-add'));
  await until(() =>
    expect(document.querySelector('#vault-recovery-current-count').textContent).toBe('24/24 words'),
  );
  expect(
    visible(document.querySelector('#vault-recovery-current-recovery .login-recovery-word-row')),
  ).toBe(false);
  await click(document.querySelector('#vault-recovery-verify'));
  await until(() => expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(true));
  expect(visible(document.querySelector('#vault-recovery-current-recovery'))).toBe(false);
  await click(document.querySelector('#vault-recovery-close'));
  await until(() => expect(visible(document.querySelector('#vault-recovery-modal'))).toBe(false));

  await click(document.querySelector('#vault-open-recovery'));
  await click(() => document.querySelector('[data-vault-recovery-method="recovery"]'));
  await click(document.querySelector('#vault-recovery-change-method'));
  expect(document.querySelector('#vault-recovery-current-secret').value).toBe('');
  await click(() => document.querySelector('[data-vault-recovery-method="password"]'));
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-current-secret'))).toBe(true),
  );
  expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(false);
  expect(visible(document.querySelector('#vault-recovery-submit'))).toBe(false);
  expect(document.querySelector('#vault-recovery-current-label').textContent).toBe('Password');
  expect(document.querySelector('#vault-recovery-current-secret').autocomplete).toBe(
    'current-password',
  );
  fill(document.querySelector('#vault-recovery-current-secret'), 'incorrect passphrase');
  await click(document.querySelector('#vault-recovery-verify'));
  await until(() =>
    expect(fieldError(document.querySelector('#vault-recovery-current-secret')).textContent).toBe(
      'That password or recovery key is incorrect.',
    ),
  );
  expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(false);
  fill(document.querySelector('#vault-recovery-current-secret'), newMaster);
  await click(document.querySelector('#vault-recovery-verify'));
  await until(() => expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(true));
  await until(() => expect(words(document, '#vault-new-recovery-key')).toHaveLength(24));
  expect(visible(document.querySelector('#vault-recovery-current-field'))).toBe(false);
  expect(visible(document.querySelector('#vault-recovery-method-summary'))).toBe(false);
  expect(visible(document.querySelector('#vault-recovery-form-actions'))).toBe(false);
  // Editing the verified secret withdraws the unfinished rotation.
  fill(document.querySelector('#vault-recovery-current-secret'), 'changed after verification');
  await until(() =>
    expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(false),
  );
  expect(visible(document.querySelector('#vault-recovery-submit'))).toBe(false);
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-current-field'))).toBe(true),
  );
  fill(document.querySelector('#vault-recovery-current-secret'), newMaster);
  await click(document.querySelector('#vault-recovery-verify'));
  await until(() => expect(visible(document.querySelector('#vault-new-recovery-step'))).toBe(true));
  const newRecovery = words(document, '#vault-new-recovery-key').join(' ');
  await click(document.querySelector('#vault-new-recovery-begin'));
  await until(() => expect(visible(document.querySelector('#vault-new-recovery-key'))).toBe(false));
  const confirm = () => document.querySelector('#vault-new-recovery-confirm');
  for (const word of newRecovery.split(' ').slice(0, 23)) {
    fill(confirm(), word);
    press(confirm(), 'Enter');
  }
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-form-actions'))).toBe(false),
  );
  expect(visible(document.querySelector('#vault-recovery-cancel'))).toBe(false);
  expect(visible(document.querySelector('#vault-recovery-submit'))).toBe(false);
  press(confirm(), 'Backspace');
  await until(() =>
    expect(document.querySelector('#vault-new-recovery-count').textContent).toBe('23/24 words'),
  );
  fill(confirm(), newRecovery.split(' ')[23]);
  press(confirm(), 'Enter');
  await until(() =>
    expect(visible(document.querySelector('#vault-recovery-form-actions'))).toBe(true),
  );
  await until(() => expect(visible(document.querySelector('#vault-recovery-submit'))).toBe(true));
  await click(document.querySelector('#vault-recovery-submit'));
  await until(() => expect(visible(document.querySelector('#vault-recovery-modal'))).toBe(false));
  expect(visible(document.querySelector('#login-screen'))).toBe(false);

  // The rotated recovery key replaces the old one on the signed-out screen.
  const rotated = await openSignedOut(server);
  const rotatedDocument = rotated.document;
  await until(() => expect(visible(rotatedDocument.querySelector('#login-form'))).toBe(true));
  await signInWith(rotatedDocument, PASSWORD);
  await until(() =>
    expect(rotatedDocument.querySelector('#login-error').textContent).toBe('Wrong password'),
  );
  await click(rotatedDocument.querySelector('#login-forgot-password'));
  await click(rotatedDocument.querySelector('#login-have-recovery'));
  fill(rotatedDocument.querySelector('#login-recovery-word'), recovery);
  press(rotatedDocument.querySelector('#login-recovery-word'), 'Enter');
  await until(() =>
    expect(rotatedDocument.querySelector('#login-recovery-count').textContent).toBe('24/24 words'),
  );
  await click(rotatedDocument.querySelector('#login-recovery-submit'));
  await until(() =>
    expect(
      rotatedDocument.querySelector('#login-recovery-words').nextElementSibling.textContent,
    ).toBe('Incorrect recovery key. Check the words and their order.'),
  );
  await click(rotatedDocument.querySelector('#login-recovery-back'));
  await click(rotatedDocument.querySelector('#login-have-recovery'));
  fill(rotatedDocument.querySelector('#login-recovery-word'), newRecovery);
  press(rotatedDocument.querySelector('#login-recovery-word'), 'Enter');
  await click(rotatedDocument.querySelector('#login-recovery-submit'));
  await until(() =>
    expect(visible(rotatedDocument.querySelector(`.note-item[data-id="${noteID}"]`))).toBe(true),
  );
  await click(rotatedDocument.querySelector('#recovery-dismiss-notice'));
  await until(() =>
    expect(visible(rotatedDocument.querySelector('#recovery-signin-notice'))).toBe(false),
  );
});

test('an encrypted launch shows the notes before the server answers, and locks if it refuses', async () => {
  const server = await startVaultServer();
  let release = null;
  let held = null;
  let otherVault = false;
  const session = await openApp(server, {
    intercept: async (path, options, send) => {
      if (held) await held;
      // The vault changed after the page read its settings.
      if (path === '/api/check' && otherVault)
        return Response.json({...(await (await send()).json()), vault_epoch: 99});
      return send();
    },
  });
  await newNote(session.document, 'Kept on this device');
  await renameNote(session.document, 'Local note');
  await saveNote(session);
  await click(session.document.querySelector('#back-btn'));
  await encryptVault(session);
  let {document} = await session.reload({startupSync: false});
  const signIn = async () => {
    await fill(document.querySelector('#login-password'), VAULT_PASSWORD);
    await click(document.querySelector('#login-form button[type="submit"]'));
    await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(false));
    await syncSettled(session.app);
  };
  const locked = () =>
    until(async () => {
      expect(visible(document.querySelector('#login-screen'))).toBe(true);
      expect(await getRecord(session.indexedDB, 'keys', 'root')).toBeUndefined();
    });
  await signIn();
  // The browser's storage was cleared of what it held before encryption.
  await putRecord(session.indexedDB, 'keys', {id: 'clean-storage'});

  // Launches at the dashboard while every request waits.
  const launch = async () => {
    held = new Promise((resolve) => (release = resolve));
    const previous = session.app;
    const started = session.start(new URL('/', previous.window.location.href).href, {
      startupSync: false,
    });
    await until(() => expect(session.app).not.toBe(previous));
    ({document} = session.app.window);
    await until(() =>
      expect(document.querySelector('.note-title')?.textContent).toBe('Local note'),
    );
    expect(document.querySelector('#app').classList.contains('booting')).toBe(false);
    return async () => {
      held = null;
      release();
      await started;
    };
  };
  const answer = await launch();
  await answer();
  await syncSettled(session.app);
  expect(visible(document.querySelector('#login-screen'))).toBe(false);

  const answerOtherVault = await launch();
  otherVault = true;
  await answerOtherVault();
  await locked();
  otherVault = false;
  await signIn();

  const answerSignedOut = await launch();
  await session.fetchImpl('/api/logout', {method: 'POST'});
  await answerSignedOut();
  await locked();
});

test('a chosen password replaces VYLK_PASSWORD on every device, and never leaves the browser', async () => {
  const server = await startVaultServer();
  const sent = [];
  const watch = async (path, options, send) => {
    sent.push(`${options.body || ''}`);
    return send();
  };
  // A page on plain HTTP has no WebCrypto, and signs in all the same.
  const session = await openApp(server, {intercept: watch, secureContext: false});
  const {document} = session;
  Object.defineProperty(session.app.window.crypto, 'subtle', {value: undefined});
  const other = await openApp(server);
  const alert = (target) => target.querySelector('#starting-password-notice');
  await until(() => expect(visible(alert(document))).toBe(true));
  await click(document.querySelector('#starting-password-change'));
  expect(document.querySelector('#password-modal-title').textContent).toBe('Change password');
  expect(document.querySelector('#password-hint').textContent).toContain('server’s settings');

  const refuse = async (values, field, message) => {
    await changePassword(document, ...values);
    await until(() => expect(fieldError(document.querySelector(field)).textContent).toBe(message));
    expect(visible(document.querySelector('#password-modal'))).toBe(true);
  };
  const easy = 'This password is easy to guess. Choose another.';
  await refuse(['', VAULT_PASSWORD], '#password-current', 'Enter your current password.');
  await refuse([PASSWORD, 'Password!'], '#password-new', 'Use at least 12 characters.');
  await refuse([PASSWORD, 'PasswordPassword'], '#password-new', easy);
  await refuse([PASSWORD, 'aaaaaaaaaaaaaaaa'], '#password-new', easy);
  await refuse(['wrong', VAULT_PASSWORD], '#password-current', 'Wrong password. Try again.');
  await refuse([PASSWORD, PASSWORD], '#password-new', 'Choose a password you are not using now.');
  expect((await other.fetchImpl('/api/check')).status).toBe(200);

  await changePassword(document, PASSWORD, VAULT_PASSWORD);
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(false));
  await until(() => expect(visible(alert(document))).toBe(false));
  expect(document.body.textContent).toContain('Password changed.');
  expect((await session.fetchImpl('/api/check')).status).toBe(200);
  expect(sent.filter((body) => body.includes(VAULT_PASSWORD))).toEqual([]);

  // This device goes on syncing; the other signs in with the new password only.
  await newNote(document);
  fill(document.querySelector('#note-content'), 'Written after the change');
  await saveNote(session);
  expect((await other.fetchImpl('/api/check')).status).toBe(401);
  const again = (await other.reload({startupSync: false})).document;
  await until(() => expect(visible(again.querySelector('#login-form'))).toBe(true));
  await signInWith(again, PASSWORD);
  await until(() => expect(again.querySelector('#login-error').textContent).toBe('Wrong password'));
  await signInWith(again, VAULT_PASSWORD);
  await until(() => expect(again.body.textContent).toContain('Written after the change'));
  expect(visible(alert(again))).toBe(false);

  // Preferences changes it again, and can leave other devices signed in.
  await click(again.querySelector('#prefs-btn'));
  await click(again.querySelector('#prefs-tab-account'));
  await click(again.querySelector('#account-change-password'));
  expect(again.querySelector('#password-hint').textContent).toBe(
    'Keep this password somewhere safe.',
  );
  await click(again.querySelector('#password-signout-others'));
  await changePassword(again, VAULT_PASSWORD, 'another otter lamp');
  await until(() => expect(visible(again.querySelector('#password-modal'))).toBe(false));
  expect((await session.fetchImpl('/api/check')).status).toBe(200);
});

test('signing in raises the cost of a password chosen in an older version', async () => {
  const server = await startVaultServer();
  const session = await openApp(server);
  await encryptVault(session);
  // What an older version stored for the same password and vault key.
  const {VylkVaultCrypto: vault} = session.app.window;
  const {vault_id: vaultID, kdf} = await bootstrap(session);
  const older = {algorithm: 'argon2id13', memoryKiB: 19 * 1024, iterations: 2};
  const [now, before] = await Promise.all([
    vault.credential(VAULT_PASSWORD, kdf.salt, vaultID, kdf),
    vault.credential(VAULT_PASSWORD, kdf.salt, vaultID, older),
  ]);
  const db = new DatabaseSync(server.databasePath);
  db.exec('PRAGMA busy_timeout = 5000');
  const {wrapped_key: wrapped} = db.prepare('SELECT wrapped_key FROM vault_config').get();
  const raw = await vault.unwrapRawVaultKey(JSON.parse(wrapped), now.wrappingKey, vaultID);
  db.prepare(
    'UPDATE vault_config SET kdf_memory_kib = 19456, kdf_iterations = 2, auth_hash = ?, wrapped_key = ?',
  ).run(
    createHash('sha256').update(Buffer.from(before.loginProof, 'base64url')).digest(),
    JSON.stringify(await vault.wrapVaultKey(raw, before.wrappingKey, vaultID)),
  );
  db.close();

  const {document} = await session.reload({startupSync: false});
  await signInWith(document, VAULT_PASSWORD);
  await until(async () =>
    expect((await bootstrap(session)).kdf).toMatchObject({memoryKiB: 64 * 1024, iterations: 3}),
  );
  expect((await session.fetchImpl('/api/check')).status).toBe(200);
  // Offline, the same password still opens the notes on this device.
  await until(async () =>
    expect((await getRecord(session.indexedDB, 'keys', 'wrappers')).value.kdf.salt).toBe(
      (await bootstrap(session)).kdf.salt,
    ),
  );
  const again = await openSignedOut(server);
  await signInWith(again.document, VAULT_PASSWORD);
  await until(() => expect(visible(again.document.querySelector('#dashboard'))).toBe(true));
});
