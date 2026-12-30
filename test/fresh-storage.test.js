import {IDBFactory} from 'fake-indexeddb';
import sodium from 'libsodium-wrappers-sumo';
import {beforeEach, expect, test, vi} from 'vitest';
import {createCacheStorage} from './cache-storage.js';

for (const module of [
  'indexeddb',
  'vault-crypto',
  'vault-local',
  'remembered-key',
  'note-summary',
  'offline-store',
  'fresh-storage',
])
  await import(`../internal/web/static/js/core/${module}.js`);
await sodium.ready;
globalThis.VylkSodium = sodium;

const {VylkVaultCrypto: vault, VylkFreshStorage: freshStorage} = globalThis;
const vaultID = vault.toBase64(vault.randomBytes(16));
const rawKey = vault.randomBytes(32);
const rootKey = await vault.importRoot(rawKey);
const encrypted = {instance_id: 'server', mode: 'encrypted', vault_id: vaultID, epoch: 1};
const legacy = {instance_id: 'server', mode: 'legacy'};

let indexedDB;
let offlineStore;
let settings;
let cleared;
let tabs;

const newStore = () =>
  globalThis.VylkOfflineStore.create({indexedDB, createID: () => crypto.randomUUID()});

beforeEach(() => {
  globalThis.caches = createCacheStorage();
  indexedDB = new IDBFactory();
  offlineStore = newStore();
  settings = new Map([
    ['theme', 'dark'],
    ['vylk-persist-asked', '1'],
  ]);
  cleared = vi.fn();
  tabs = 1;
});

// Stands in for the browser, which deletes everything when the server's answer arrives.
async function clearBrowser(path, options) {
  cleared(path, options);
  for (const {name} of await indexedDB.databases()) indexedDB.deleteDatabase(name);
  globalThis.caches = createCacheStorage();
  settings.clear();
}

const run = (options = {}) =>
  freshStorage.run({
    offlineStore,
    indexedDB,
    localStorage: Object.defineProperty(Object.fromEntries(settings), 'setItem', {
      value: (key, value) => settings.set(key, value),
    }),
    serviceWorker: {
      controller: {postMessage: (message, [port]) => port.postMessage(tabs)},
    },
    storage: {persisted: async () => true},
    request: clearBrowser,
    ...options,
  });

// A device that kept notes before another one turned encryption on.
async function usedBeforeEncryption({remember = rawKey} = {}) {
  await offlineStore.inspectDataset(legacy);
  await offlineStore.putLocalNote({id: 'note', title: 'Old', content: 'Readable'});
  await offlineStore.cacheVaultBootstrap(encrypted);
  await offlineStore.unlockVaultLocal(rootKey, vaultID, remember, 1);
  // As on every visit.
  await offlineStore.inspectDataset(encrypted);
}

async function putKey(record) {
  const database = await offlineStore.openOfflineDB();
  const store = database.transaction('keys', 'readwrite').objectStore('keys');
  await globalThis.VylkIndexedDB.requestValue(store.put(record));
}

function putUpload() {
  return new Promise((resolve) => {
    const request = indexedDB.open('vylk-assets', 2);
    request.onupgradeneeded = () => {
      for (const name of ['uploads', 'index'])
        request.result.createObjectStore(name, {keyPath: 'id'});
    };
    request.onsuccess = () => {
      const transaction = request.result.transaction('uploads', 'readwrite');
      transaction.objectStore('uploads').put({id: 'file'});
      transaction.oncomplete = () => resolve(request.result.close());
    };
  });
}

test('clears once what a device kept before encryption, and stays signed in', async () => {
  await usedBeforeEncryption();
  expect(await run()).toEqual({signIn: false});
  expect(cleared).toHaveBeenCalledTimes(1);
  expect(cleared).toHaveBeenCalledWith('/api/vault/clear-browser', {
    method: 'POST',
    headers: {'X-Vylk-Vault-Protocol': '1'},
  });
  // Asking again for storage that lasts: the browser forgot its answer.
  expect(Object.fromEntries(settings)).toEqual({theme: 'dark'});

  offlineStore = newStore();
  expect(await offlineStore.cachedVaultBootstrap()).toEqual(encrypted);
  // The next answer that names no encryption is still refused.
  expect(await offlineStore.inspectDataset(legacy)).toMatchObject({lostEncryption: true});
  // Without this, the app would not use the remembered key.
  expect(await offlineStore.vaultLocalMetadata()).toMatchObject({value: 1, vaultID, epoch: 1});
  const {key} = await offlineStore.rememberedVaultRoot();
  await offlineStore.unlockVaultLocal(key, vaultID, null, 1, {resuming: true});
  expect(await offlineStore.getNoteSummaries()).toEqual([]);
  expect(await run()).toBeNull();
  expect(cleared).toHaveBeenCalledTimes(1);
});

test('a key that an older version stored goes, and the person signs in again', async () => {
  await offlineStore.inspectDataset(encrypted);
  await offlineStore.unlockVaultLocal(rootKey, vaultID, null, 1);
  await putKey({id: 'root', vaultID, epoch: 1, key: rootKey});
  expect(await offlineStore.rememberedVaultRoot()).toMatchObject({vaultID, epoch: 1});
  expect(await run()).toEqual({signIn: true});
  offlineStore = newStore();
  expect(await offlineStore.rememberedVaultRoot()).toBeUndefined();
  expect(await offlineStore.vaultLocalFormat()).toBe(false);
});

test('a signed-out device is cleared too', async () => {
  await usedBeforeEncryption({remember: null});
  offlineStore.lockVaultLocal();
  expect(await run()).toEqual({signIn: false});
  offlineStore = newStore();
  expect(await offlineStore.vaultLocalFormat()).toBe(false);
});

test('a device that only ever kept encrypted notes is left alone', async () => {
  await offlineStore.inspectDataset(encrypted);
  await offlineStore.unlockVaultLocal(rootKey, vaultID, rawKey, 1);
  await offlineStore.putLocalNote({id: 'note', title: 'New'});
  expect(await run()).toBeNull();
  await offlineStore.discardVaultLocalData();
  expect(await run()).toBeNull();
  expect(cleared).not.toHaveBeenCalled();
});

test.each([
  [
    'a note waits to be sent',
    () => offlineStore.queueOperation({type: 'note.delete', note_id: 'note', base_revision: 1}),
  ],
  [
    'a conflict waits for a decision',
    () => offlineStore.setUnresolvedConflict({note_id: 'note', local: {}}),
  ],
  ['the server refused a change', () => offlineStore.setOfflineState('rejectedSync:1', {})],
  ['a file waits to be sent', putUpload],
  // Turning on encryption empties the server's.
  ['tag colours were not sent since', () => offlineStore.setOfflineState('tagSettings', {})],
  ['a tag colour waits to be sent', () => offlineStore.saveTagSettings({}, {sent: false})],
  ['another tab is open', () => (tabs = 2)],
])('waits while %s', async (_, given) => {
  await usedBeforeEncryption();
  await given();
  expect(await run()).toBeNull();
  expect(cleared).not.toHaveBeenCalled();
  expect((await offlineStore.getLocalNote('note')).content).toBe('Readable');
});

test('clears once the server has the tag colours again', async () => {
  await usedBeforeEncryption();
  await offlineStore.saveTagSettings({}, {sent: true});
  await offlineStore.saveTagSettings({}, {sent: false});
  expect(await run()).toBeNull();
  await offlineStore.saveTagSettings({}, {sent: true});
  expect(await run()).toEqual({signIn: false});
});

test('tries again a day later when the browser keeps a database', async () => {
  await usedBeforeEncryption();
  const keeps = new Proxy(indexedDB, {
    get: (target, name) =>
      name === 'deleteDatabase'
        ? () => {
            const request = {};
            queueMicrotask(() => request.onerror());
            return request;
          }
        : target[name].bind(target),
  });
  const request = vi.fn(async () => true);
  vi.useFakeTimers({toFake: ['Date']});
  try {
    expect(await run({request, indexedDB: keeps})).toEqual({signIn: false});
    // The page reloads now, and must not do so forever.
    expect(await freshStorage.due(offlineStore)).toBe(false);
    expect(await run({request, indexedDB: keeps})).toBeNull();
    vi.advanceTimersByTime(25 * 60 * 60 * 1000);
    expect(await run({request})).toEqual({signIn: false});
    vi.advanceTimersByTime(25 * 60 * 60 * 1000);
    offlineStore = newStore();
    expect(await run({request})).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test('waits when it cannot tell whether another tab is open', async () => {
  await usedBeforeEncryption();
  expect(await run({serviceWorker: undefined})).toBeNull();
  expect(await run({serviceWorker: {controller: null}})).toBeNull();
  vi.useFakeTimers({toFake: ['setTimeout']});
  try {
    const silent = run({serviceWorker: {controller: {postMessage() {}}}});
    await vi.waitFor(() => {
      expect(vi.getTimerCount()).toBeGreaterThan(0);
    });
    vi.runAllTimers();
    expect(await silent).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  expect(cleared).not.toHaveBeenCalled();
});

test('keeps everything while the server cannot be reached', async () => {
  await usedBeforeEncryption();
  const request = () => Promise.reject(new Error('offline'));
  expect(await run({request})).toBeNull();
  const {key} = await offlineStore.rememberedVaultRoot();
  await offlineStore.unlockVaultLocal(key, vaultID, null, 1, {resuming: true});
  expect((await offlineStore.getLocalNote('note')).content).toBe('Readable');
});

test('a browser that ignores the answer loses its databases all the same, once', async () => {
  await usedBeforeEncryption();
  const request = vi.fn(async () => true);
  expect(await run({request})).toEqual({signIn: false});
  offlineStore = newStore();
  const {key} = await offlineStore.rememberedVaultRoot();
  await offlineStore.unlockVaultLocal(key, vaultID, null, 1, {resuming: true});
  expect(await offlineStore.getNoteSummaries()).toEqual([]);
  expect(await run({request})).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
