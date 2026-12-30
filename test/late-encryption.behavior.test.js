// A device that was away while another turned encryption on, against the real server.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {json, newNote, open, saveNote, startServer} from './app-session.js';
import {paste, relayXHR, vaultHeaders} from './asset-helpers.js';
import {click, fill, until, visible} from './user.js';
import {VAULT_PASSWORD, encryptVault, installVaultPlatform} from './vault-platform.js';

vi.setConfig({testTimeout: 60000});
let server;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => {
  await server.stop();
});

const setupWindow = async (window) => {
  relayXHR(window);
  await installVaultPlatform(window);
  Object.assign(window, {Blob, Response, TransformStream});
};

// What this device keeps of the files it has not sent, and of the files on the server.
async function kept(session) {
  const db = await new Promise((resolve, reject) => {
    const request = session.indexedDB.open('vylk-assets');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const all = (name) =>
    new Promise((resolve) => {
      const request = db.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
    });
  const found = {uploads: await all('uploads'), index: await all('index')};
  db.close();
  return found;
}

async function away(blocked) {
  const device = {sent: [], blocked};
  device.session = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow,
    intercept: (path, options, send) => {
      if (device.blocked(path, options)) throw new TypeError('offline');
      if (options?.body) device.sent.push(options.body);
      return send();
    },
  });
  return device;
}

async function attach(session, name, content) {
  const source = await newNote(session.document, 'Report:');
  source.selectionStart = source.selectionEnd = source.value.length;
  paste(session.document, source, [new File([content], name, {type: 'text/plain'})]);
  await until(() => expect(source.value).toContain('/assets/'));
  await saveNote(session);
  return source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
}

async function encryptElsewhere() {
  const other = await open(server, {setupWindow});
  await encryptVault(other);
}

async function comeBack(device) {
  device.sent.length = 0;
  // The first launch finds out that the server has changed, and reloads the page.
  await device.session.reload({startupSync: false});
  await device.session.reload({startupSync: false});
  const {document} = device.session;
  fill(document.querySelector('#login-password'), VAULT_PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(false));
}

const listed = async (session, id) =>
  (await json(session.fetchImpl, '/api/assets', {headers: vaultHeaders})).assets.find(
    (row) => row.id === id,
  );
const texts = async (parts) =>
  (await Promise.all(parts.map((part) => new Response(part).text()))).join('\n');

test('files added while away are encrypted before anything of them is sent', async () => {
  const device = await away(() => false);
  const {session} = device;
  const there = await attach(session, 'there.txt', 'known to the server');
  await until(async () => {
    const {assets} = await json(session.fetchImpl, '/api/assets');
    expect(assets.find(({id}) => id === there)?.state).toBe('ready');
  });
  await session.app.hooks.assets.refresh();

  device.blocked = (path) => path.startsWith('/api/');
  await click(session.document.querySelector('#back-btn'));
  const id = await attach(session, 'diagnosis.txt', 'private words');
  await session.app.hooks.assets.rename(id, 'results.txt');
  await session.app.hooks.assets.rename(there, 'renamed.txt');
  expect(JSON.stringify((await kept(session)).uploads)).toContain('results.txt');
  await encryptElsewhere();

  // Nothing of the file leaves before this device has read the list of files again.
  device.blocked = (path) => path.startsWith('/api/assets');
  await comeBack(device);
  await until(async () => {
    const {uploads, index} = await kept(session);
    expect(uploads[0].epoch).toBe(1);
    expect(await uploads[0].blob.text()).not.toContain('private words');
    expect(JSON.stringify([uploads, index])).not.toMatch(/results|diagnosis|there\.txt|renamed/);
  });

  device.blocked = () => false;
  session.app.window.dispatchEvent(new session.app.window.Event('online'));
  await until(async () =>
    expect(await listed(session, id)).toMatchObject({state: 'ready', epoch: 1}),
  );
  const row = await listed(session, id);
  expect(row.plain).toBeUndefined();
  expect(await texts(device.sent)).not.toMatch(/results|diagnosis|renamed|private words/);
  await session.app.hooks.assets.refresh();
  const {assets} = session.app.hooks;
  await until(() =>
    expect(assets.info(id)).toMatchObject({local: false, meta: {name: 'results.txt'}}),
  );
  expect(await (await assets.read(id)).text()).toBe('private words');
  await until(() => expect(assets.info(there).meta.name).toBe('renamed.txt'));
  expect(await (await assets.read(there)).text()).toBe('known to the server');
});
