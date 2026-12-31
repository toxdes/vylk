// Files added before encryption, against the real server: what says so, and encrypting them.
import {IDBObjectStore} from 'fake-indexeddb';
import {afterEach, expect, test, vi} from 'vitest';
import {json, open, startServer} from './app-session.js';
import {
  noteWithFiles,
  openWithWorker,
  relayXHR,
  vaultHeaders,
  workerChannel,
} from './asset-helpers.js';
import {click, fill, until, visible} from './user.js';
import {
  VAULT_PASSWORD,
  encryptVault,
  enterSetupPassword,
  installVaultPlatform,
  openEncryptionPreferences,
} from './vault-platform.js';

vi.setConfig({testTimeout: 60000});
const WARNING = 'Not encrypted. Added before encryption was turned on.';
let server;
let channel;
// Where each piece sent through the server starts, and what may stop one.
let sent = [];
let network = () => true;
afterEach(async () => {
  await server?.stop();
});

async function signIn(session) {
  const {document} = session;
  fill(document.querySelector('#login-password'), VAULT_PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
}

const text = (name, content) => new File([content], name, {type: 'text/plain'});

// A vault whose files were all added before encryption was turned on.
async function vaultWith(files, beforeSetup = async () => {}) {
  server = await startServer();
  let session = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow: async (window) => {
      relayXHR(window);
      window.XMLHttpRequest = class extends window.XMLHttpRequest {
        send(body) {
          if (this.method === 'PATCH') sent.push(Number(this.headers['Upload-Offset']));
          return this.method === 'PATCH' && !network() ? this.onerror() : super.send(body);
        }
      };
      await installVaultPlatform(window);
      Object.assign(window, {Blob, Response, TransformStream});
      channel = workerChannel(window);
    },
  });
  const adding = noteWithFiles(session, 'Files', files);
  if (files.some((file) => file.size > 5 * 2 ** 20)) {
    const confirm = session.document.querySelector('#large-file-confirm');
    await until(() => expect(visible(confirm)).toBe(true));
    await click(confirm);
  }
  const {assets: ids} = await adding;
  await until(async () => {
    const {assets} = await json(session.fetchImpl, '/api/assets');
    expect(assets.map((row) => row.state)).toEqual(files.map(() => 'ready'));
  });
  await click(session.document.querySelector('#back-btn'));
  await beforeSetup(session);
  await encryptVault(session);
  session = await session.reload();
  await signIn(session);
  const {assets} = session.app.hooks;
  await until(() => expect(ids.map((id) => assets.info(id)?.plain)).toEqual(ids.map(() => true)));
  return {session, ids, assets};
}

const listed = async (session) =>
  (await json(session.fetchImpl, '/api/assets', {headers: vaultHeaders})).assets;
const stored = async (session, id) =>
  (await session.fetchImpl(`/api/assets/${id}`, {headers: vaultHeaders})).text();
const encrypted = (session, id) =>
  until(async () => {
    const row = (await listed(session)).find((asset) => asset.id === id);
    expect(row.plain).toBeUndefined();
    expect(session.app.hooks.assets.uploads()).toEqual([]);
  });

// Lets a test answer the page's own requests: with a response, an error, or not at all.
function intercept(session, answer) {
  const {window} = session.app;
  const send = window.fetch;
  window.fetch = async (input, options) =>
    (await answer(String(input), options, () => send(input, options))) || send(input, options);
}

test('says which files are not encrypted, and encrypts the chosen ones', async () => {
  const {session, ids, assets} = await vaultWith(
    [text('a.txt', 'first secret'), text('b.txt', 'second secret')],
    async ({document}) => {
      await openEncryptionPreferences(document);
      await enterSetupPassword(document);
      await until(() => expect(visible(document.querySelector('#vault-setup-modal'))).toBe(true));
      expect(document.querySelector('#vault-files-note').textContent).toBe(
        'Your notes and file names will be encrypted. The contents of 2 files (25 bytes) stay unencrypted until you encrypt them in Preferences, Files.',
      );
      await click(document.querySelector('#vault-setup-cancel'));
      await click(document.querySelector('#prefs-close'));
    },
  );
  const {document} = session;
  const [a, b] = ids;
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  const status = document.querySelector('#files-encryption-status');
  expect(status.textContent).toBe(
    'The server can read 2 files added before encryption was turned on.',
  );
  const dialog = document.querySelector('#files-modal');
  const tab = dialog.querySelector('[data-filter="plain"]');
  // On a phone the tabs scroll sideways, and this one is the last.
  tab.scrollIntoView = vi.fn();
  await click(document.querySelector('#files-encryption-plain'));
  await until(() => expect(visible(dialog)).toBe(true));
  expect(tab.getAttribute('aria-pressed')).toBe('true');
  expect(tab.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(visible(document.querySelector('#files-delete'))).toBe(false);
  const button = document.querySelector('#files-encrypt');
  expect(button.disabled).toBe(true);
  const row = (id) => dialog.querySelector(`tr[data-id="${id}"]`);
  expect(row(a).querySelector('.file-plain-mark').title).toBe(WARNING);

  // The button in a file's details asks for that file.
  await click(row(b).querySelector('button.tag'));
  await until(() => expect(visible(document.querySelector('#file-notes-plain'))).toBe(true));
  expect(document.querySelector('#file-notes-plain').textContent.trim()).toBe(WARNING);
  await click(document.querySelector('#file-notes-encrypt'));
  const ask = document.querySelector('#encrypt-files-modal');
  expect(ask.querySelector('h3').textContent).toBe('Encrypt 1 file?');
  expect(ask.querySelector('#encrypt-files-copy').textContent).toContain('b.txt (13 bytes)');
  await click(document.querySelector('#encrypt-files-cancel'));
  await click(document.querySelector('#file-notes-close'));
  expect(assets.uploads()).toEqual([]);

  await click(row(a).querySelector('input'));
  expect(button.textContent).toBe('Encrypt 1 file');
  // The other tabs select files to delete, so nothing stays selected there.
  await click(dialog.querySelector('[data-filter="all"]'));
  expect(document.querySelector('#files-delete').textContent).toBe('Delete');
  expect(row(a).querySelector('input').disabled).toBe(true);
  await click(tab);
  expect(tab.scrollIntoView).toHaveBeenCalledTimes(2);
  expect(button.textContent.trim()).toBe('Encrypt');
  await click(row(a).querySelector('input'));
  await click(button);
  await click(document.querySelector('#encrypt-files-confirm'));
  await encrypted(session, a);
  expect(await stored(session, a)).toMatch(/^VYLKAST1/);
  expect(await stored(session, a)).not.toContain('secret');
  expect(await stored(session, b)).toBe('second secret');
  expect(await (await assets.read(a)).text()).toBe('first secret');
  expect(await (await assets.read(b)).text()).toBe('second secret');
  for (const [id, content] of [
    [a, 'first secret'],
    [b, 'second secret'],
  ])
    expect(await (await openWithWorker(session, channel, id)).text()).toBe(content);
  expect(assets.info(a)).toMatchObject({plain: false, meta: {name: 'a.txt', size: 12}});
  await until(() => expect(row(a)).toBeNull());
  expect(status.textContent).toBe(
    'The server can read 1 file added before encryption was turned on.',
  );

  // With the last one the tab goes, and the dialog shows every file.
  await click(row(b).querySelector('input'));
  await click(button);
  await click(document.querySelector('#encrypt-files-confirm'));
  await encrypted(session, b);
  await until(() => expect(visible(tab)).toBe(false));
  expect(dialog.querySelector('[data-filter="all"]').getAttribute('aria-pressed')).toBe('true');
  expect(row(a).querySelector('.file-plain-mark')).toBeNull();
  await until(() => expect(visible(document.querySelector('#files-delete'))).toBe(true));
  expect(status.textContent).toBe('The server cannot read file names or contents.');
});

test('a large file is encrypted piece by piece, and a reload goes on where it stopped', async () => {
  const size = 33 * 2 ** 20 + 5;
  let {session, ids, assets} = await vaultWith([text('big.txt', 'a'.repeat(size))]);
  const [id] = ids;
  const PIECE = 16 * 2 ** 20;
  sent = [];
  // The network drops before the second piece.
  network = () => sent.length < 2;
  void assets.encrypt([id]);
  await until(() => expect(sent).toEqual([0, PIECE]));
  expect((await stored(session, id)).length).toBe(size);

  sent = [];
  network = () => true;
  // Signed in on this device, the vault opens again by itself.
  session = await session.reload();
  await encrypted(session, id);
  expect(sent).toEqual([PIECE, 2 * PIECE]);
  const opened = await session.app.hooks.assets.read(id);
  expect(opened.size).toBe(size);
  expect(await opened.text()).toMatch(/^a+$/);
});

test("a piece that arrives damaged is sent again before the copy takes the file's place", async () => {
  const {session, ids, assets} = await vaultWith([text('a.txt', 'secret')]);
  const [id] = ids;
  const answers = [];
  intercept(session, async (url, options) => {
    if (options?.method !== 'PATCH') return null;
    if (!answers.length) {
      options.body = options.body.slice();
      options.body[options.body.length - 1] ^= 1;
    }
    const response = await session.fetchImpl(url, options);
    answers.push(response.status);
    if (answers.length === 1) {
      expect(await listed(session)).toMatchObject([{id, plain: true}]);
      expect(await stored(session, id)).toBe('secret');
    }
    return response;
  });
  await assets.encrypt([id]);
  await encrypted(session, id);
  expect(answers).toEqual([400, 204]);
  expect(await (await assets.read(id)).text()).toBe('secret');
});

test('cancelling keeps the file as it was, and it can be encrypted again', async () => {
  const {session, ids, assets} = await vaultWith([text('a.txt', 'secret')]);
  const [id] = ids;
  let held = true;
  const copies = [];
  intercept(session, async (url, options, send) => {
    if (url.endsWith('/copy') && options.method === 'POST') {
      const response = await send();
      copies.push((await response.clone().json()).id);
      return response;
    }
    return held && options?.method === 'PATCH' ? new Promise(() => {}) : null;
  });
  await assets.encrypt([id]);
  await until(() => expect(assets.uploads()[0]?.state).toBe('sending'));
  await until(() => expect(copies).toHaveLength(1));
  await assets.cancelUpload(assets.uploads()[0].id);
  expect(assets.uploads()).toEqual([]);
  expect(assets.info(id)).toMatchObject({state: 'ready', plain: true, encrypting: false});
  await until(async () => {
    const {status} = await session.fetchImpl(`/api/assets/${copies[0]}/meta`, {
      headers: vaultHeaders,
    });
    expect(status).toBe(404);
  });
  expect(await stored(session, id)).toBe('secret');
  held = false;
  await assets.encrypt([id]);
  await encrypted(session, id);
  expect(copies).toHaveLength(2);
});

test('a file renamed while it is encrypted keeps its new name', async () => {
  const {session, ids, assets} = await vaultWith([text('a.txt', 'secret')]);
  const [id] = ids;
  let sequence = 0;
  intercept(session, async (url) => {
    if (!url.endsWith('/copy/commit') || sequence) return;
    // The new name reaches the server before this device hears that it did.
    [{sequence}] = await listed(session);
    await assets.rename(id, 'b.txt');
    await until(async () => expect((await listed(session))[0].sequence).toBeGreaterThan(sequence));
  });
  await assets.encrypt([id]);
  await encrypted(session, id);
  expect(assets.info(id)).toMatchObject({plain: false, meta: {name: 'b.txt'}});
  await assets.refresh();
  expect(assets.info(id).meta.name).toBe('b.txt');
  expect(await (await assets.read(id)).text()).toBe('secret');
});

test('stops without a word when another device encrypted the file first', async () => {
  const {session, ids, assets} = await vaultWith([text('a.txt', 'secret')]);
  const [id] = ids;
  await assets.encrypt([id]);
  await encrypted(session, id);
  const {document} = session;
  const again = assets.info(id);
  expect(again.plain).toBe(false);
  // This page has not heard of it.
  intercept(session, (url, options) => {
    if (url.endsWith('/copy') && options.method === 'POST')
      return Response.json({code: 'asset_already_encrypted', error: ''}, {status: 409});
    return null;
  });
  await assets.encrypt([id]);
  expect(assets.uploads()).toEqual([]);
  expect(document.querySelector('#toast-region').textContent).toBe('');
});

const endSession = (session) =>
  intercept(session, (url) =>
    url === '/api/vault/bootstrap' ? null : Response.json({error: ''}, {status: 401}),
  );

test('a session that ended keeps the page while its changes cannot be saved', async () => {
  const {session} = await vaultWith([text('a.txt', 'secret')]);
  const {app, document} = session;
  await click(document.querySelector('#dashboard .note-item'));
  await until(() => expect(visible(document.querySelector('#note-content'))).toBe(true));
  const source = document.querySelector('#note-content');
  endSession(session);

  // Changes that cannot be saved exist only on this page, which then stays.
  fill(source, 'Changed');
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    throw new Error('disk full');
  });
  await app.hooks.api('/api/check').catch(() => {});
  await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(true));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain('Keep this tab open'),
  );
  put.mockRestore();
  expect(app.reloads()).toBe(0);
  expect(source.value).toBe('Changed');
});

test('a session that ended saves changes, then reloads to leave nothing decrypted', async () => {
  let {session} = await vaultWith([text('a.txt', 'secret')]);
  const {app, document} = session;
  await click(document.querySelector('#dashboard .note-item'));
  await until(() => expect(visible(document.querySelector('#note-content'))).toBe(true));
  fill(document.querySelector('#note-content'), 'Changed');
  endSession(session);
  await app.hooks.api('/api/check').catch(() => {});
  await until(() => expect(app.reloads()).toBe(1));
  session = await session.reload({startupSync: false});
  // Signing in goes back to the note, with the change.
  const again = session.document;
  fill(again.querySelector('#login-password'), VAULT_PASSWORD);
  await click(again.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(again.querySelector('#note-content'))).toBe(true));
  await until(() => expect(again.querySelector('#note-content').value).toBe('Changed'));
});
