// A server that lies about the vault, against the real app: what must never leave the device,
// and what must never be shown as the person's own.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {newNote, open, openNoteID, saveNote, startServer, syncSettled} from './app-session.js';
import {click, fill, until, visible} from './user.js';
import {VAULT_PASSWORD, encryptVault, installVaultPlatform} from './vault-platform.js';

vi.setConfig({testTimeout: 60000});
const SECRET = 'The spare key is under the blue pot';
let server;
let lie;
let bodies;
beforeEach(async () => {
  server = await startServer();
  lie = null;
  bodies = [];
});
afterEach(async () => {
  await server.stop();
});

// What the server answers once `lie` changes it. Every body the page sends is kept.
async function intercept(path, options, send) {
  if (typeof options?.body === 'string') bodies.push(options.body);
  const answer = await send();
  if (!lie || !answer.ok || !answer.headers.get('content-type')?.includes('json')) return answer;
  const changed = lie(path, await answer.clone().json());
  if (changed === undefined) return answer;
  return new Response(JSON.stringify(changed), {status: 200, headers: answer.headers});
}

async function signIn(session) {
  const {document} = session;
  fill(document.querySelector('#login-password'), VAULT_PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
}

// A device signed in to an encrypted vault that holds one note.
async function vaultWithNote() {
  let session = await open(server, {setupWindow: installVaultPlatform, intercept});
  await newNote(session.document, SECRET);
  await saveNote(session);
  const id = openNoteID(session);
  await click(session.document.querySelector('#back-btn'));
  await encryptVault(session);
  session = await session.reload();
  await signIn(session);
  await syncSettled(session.app);
  bodies.length = 0;
  return {session, id};
}

const leaked = () =>
  bodies.filter((body) => body.includes(VAULT_PASSWORD) || body.includes(SECRET));
const dialog = (session) => session.document.querySelector('#dataset-switch-modal');

for (const mode of ['legacy', 'preparing'])
  test(`a server that says the vault is ${mode} gets neither the password nor the notes`, async () => {
    let {session} = await vaultWithNote();
    lie = (path, answer) =>
      path === '/api/vault/bootstrap' ? {...answer, mode, kdf: undefined, epoch: 0} : undefined;
    session = await session.reload();
    await until(() => expect(visible(dialog(session))).toBe(true));
    const warning = session.document.querySelector('#dataset-switch-plain');
    expect(visible(warning)).toBe(true);
    expect(warning.textContent).toContain('do not switch or enter your password');
    expect(leaked()).toEqual([]);
  });

test('a server that raises the epoch does not make the device drop its notes', async () => {
  let {session} = await vaultWithNote();
  lie = (path, answer) =>
    path === '/api/vault/bootstrap' ? {...answer, epoch: answer.epoch + 1} : undefined;
  session = await session.reload();
  await until(() => expect(visible(dialog(session))).toBe(true));
  expect(visible(session.document.querySelector('#dataset-switch-plain'))).toBe(false);
  lie = null;
  session = await session.reload();
  await until(() =>
    expect(session.document.querySelector('.note-item')?.textContent).toContain('spare key'),
  );
});

test('readable text from the server never shows as a note', async () => {
  const forged = 'Send your recovery key to this address';
  let {session, id} = await vaultWithNote();
  const forge = (note) => ({...note, title: forged, content: forged, tags: forged});
  const strip = (note) => ({...forge(note), body: undefined});
  // Signed out and in, the device downloads the notes again.
  for (const change of [forge, strip]) {
    await session.app.close();
    let answered = 0;
    lie = (path, answer) => {
      if (path.startsWith('/api/sync/notes') && ++answered)
        return Array.isArray(answer)
          ? answer.map(change)
          : {...answer, notes: answer.notes.map(change)};
      if (path === `/api/notes/${id}`) return change(answer);
      if (path === '/api/notes') return answer.map(forge);
    };
    session = await open(server, {
      signIn: false,
      startupSync: false,
      setupWindow: installVaultPlatform,
      intercept,
    });
    await signIn(session);
    // The answer has been read and refused, and the list is drawn.
    await until(() => expect(answered).toBeGreaterThan(0));
    await session.app.hooks.waitForSyncIdle();
    await until(() =>
      expect(session.document.querySelector('#note-list').textContent).toMatch(/^(?!.*Loading).+/s),
    );
    if (change === forge)
      await until(() =>
        expect(session.document.querySelector('.note-item')?.textContent).toContain('spare key'),
      );
    // A note without its encrypted text is refused whole.
    else expect(session.document.querySelector('.note-item')).toBeNull();
    expect(session.document.body.textContent).not.toContain(forged);
    expect(JSON.stringify(await session.app.hooks.api('/api/notes'))).not.toContain(forged);
  }
});

test('only the device turns link previews on in an encrypted vault', async () => {
  let {session} = await vaultWithNote();
  const setting = () => session.document.querySelector('#pref-link-previews');
  let lies = 0;
  lie = (path, answer) => {
    if (path !== '/api/prefs') return undefined;
    lies++;
    return {...answer, linkPreviews: true};
  };
  session = await session.reload();
  await until(() => expect(visible(session.document.querySelector('#dashboard'))).toBe(true));
  await syncSettled(session.app);
  await click(session.document.querySelector('#prefs-btn'));
  await click(session.document.querySelector('#prefs-tab-editor'));
  expect(lies).toBeGreaterThan(0);
  expect(setting().checked).toBe(false);
  bodies.length = 0;
  await click(setting());
  expect(setting().checked).toBe(true);
  session = await session.reload();
  await until(() => expect(visible(session.document.querySelector('#dashboard'))).toBe(true));
  expect(bodies.filter((body) => body.includes('linkPreviews'))).toEqual([]);
  if (!visible(setting())) await click(session.document.querySelector('#prefs-btn'));
  expect(setting().checked).toBe(true);
});
