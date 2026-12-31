import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {IDBFactory} from 'fake-indexeddb';
import {expect, test, vi} from 'vitest';
import {createCacheStorage} from './cache-storage.js';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const serviceWorkerSource = fs.readFileSync(
  path.join(testDirectory, '..', 'internal', 'web', 'static', 'sw.js'),
  'utf8',
);

const shell = fs
  .readFileSync(path.join(testDirectory, '../internal/web/static/index.html'), 'utf8')
  .replace('__VYLK_APP_REVISION__', 'new');
const assetResponse = (request) =>
  new Response(request === '/index.html' ? shell : 'asset ' + request);

test('rejects an update shell served from a different deployment revision', async () => {
  const worker = loadWorker({
    caches: createCacheStorage(),
    fetchImpl: async (asset) =>
      new Response(
        asset === '/' || asset === '/index.html'
          ? '<meta name="vylk-revision" content="old">'
          : 'asset',
      ),
  });
  await expect(worker.install()).rejects.toThrow('app shell does not match');
  expect(worker.self.skipWaiting).not.toHaveBeenCalled();
});

test('uploads and saves go past the worker, which would hold on to their bodies', async () => {
  const fetchImpl = async (request) => assetResponse(request);
  const routes = [];
  const addRoutes = vi.fn(async (route) => routes.push(route));
  await loadWorker({caches: createCacheStorage(), fetchImpl}).install({addRoutes});
  expect(routes).toEqual([{condition: {not: {requestMethod: 'GET'}}, source: 'network'}]);
  // A browser that does not know such a rule still installs the worker.
  const refused = loadWorker({caches: createCacheStorage(), fetchImpl});
  await refused.install({addRoutes: () => Promise.reject(new TypeError('unknown condition'))});
  expect(refused.self.skipWaiting).toHaveBeenCalled();
});

test('serves required vault UI scripts after an offline reload', async () => {
  const caches = createCacheStorage();
  let offline = false;
  const worker = loadWorker({
    caches,
    fetchImpl: async (request) => {
      if (offline) throw new Error('network unavailable');
      return assetResponse(request);
    },
  });
  await worker.install();
  offline = true;
  const scripts = Array.from(shell.matchAll(/<script src="([^"]+)"/g), (match) => match[1]);
  expect(scripts.length).toBeGreaterThan(50);
  const restarted = loadWorker({
    caches,
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  for (const path of [...scripts, '/js/workers/preview-worker.js', '/vendor/temml.min.js']) {
    expect(await (await caches.open('vylk-shell-new')).match(path)).toBeDefined();
    const response = await restarted.fetch(new Request(`http://localhost:8080${path}`));
    expect(await response.text()).toBe(`asset ${path}`);
  }
});

function loadWorker({revision = 'new', caches, fetchImpl, indexedDB = undefined, windows = []}) {
  const handlers = new Map();
  const self = {
    location: new URL(`http://localhost:8080/sw.js?revision=${revision}`),
    addEventListener(type, handler) {
      handlers.set(type, handler);
    },
    skipWaiting: vi.fn(async () => {}),
    clients: {claim: vi.fn(async () => {}), matchAll: vi.fn(async () => windows)},
  };
  const context = {
    self,
    caches,
    fetch: fetchImpl,
    URL,
    Request,
    Response,
    Headers,
    console,
    indexedDB,
    TextEncoder,
    TextDecoder,
    Blob,
    atob,
    btoa,
    crypto: globalThis.crypto,
    ReadableStream,
    TransformStream,
    setTimeout,
  };
  context.globalThis = context;
  context.importScripts = (...paths) => {
    for (const script of paths)
      vm.runInNewContext(
        fs.readFileSync(path.join(testDirectory, '../internal/web/static', script), 'utf8'),
        context,
      );
  };
  vm.runInNewContext(serviceWorkerSource, context);
  return {
    self,
    async install(event = {}) {
      const promises = [];
      handlers.get('install')({
        ...event,
        waitUntil: (promise) => promises.push(Promise.resolve(promise)),
      });
      return Promise.all(promises);
    },
    async activate() {
      const promises = [];
      handlers.get('activate')({waitUntil: (promise) => promises.push(Promise.resolve(promise))});
      return Promise.all(promises);
    },
    message(data, source) {
      handlers.get('message')({data, source});
    },
    ask: (data) =>
      new Promise((resolve) =>
        handlers.get('message')({data, ports: [{postMessage: resolve}], waitUntil() {}}),
      ),
    async fetch(request) {
      let responsePromise;
      handlers.get('fetch')({
        request,
        respondWith: (promise) => {
          responsePromise = Promise.resolve(promise);
        },
      });
      return responsePromise;
    },
  };
}

test('a failed install leaves the active revision cache untouched', async () => {
  const caches = createCacheStorage();
  const oldCache = await caches.open('vylk-shell-old');
  await oldCache.put('/js/app.js', new Response('old app'));
  const fetchImpl = vi.fn(async (request, options) => {
    expect(options.headers['X-Vylk-Shell']).toBe('1');
    if (String(request).endsWith('/js/app.js')) throw new Error('asset unavailable');
    return assetResponse(request);
  });
  const worker = loadWorker({caches, fetchImpl});

  await expect(worker.install()).rejects.toThrow('asset unavailable');
  expect(await caches.keys()).toEqual(expect.arrayContaining(['vylk-shell-old', 'vylk-shell-new']));
  expect(await (await caches.open('vylk-shell-old')).match('/js/app.js')).toBeDefined();
  expect(worker.self.skipWaiting).not.toHaveBeenCalled();
});

test('activation promotes a complete revision and removes old shell caches', async () => {
  const caches = createCacheStorage();
  await caches.open('vylk-shell-old');
  await caches.open('vylk-shell');
  await caches.open('vylk-fonts');
  const worker = loadWorker({
    caches,
    fetchImpl: async (request) => assetResponse(request),
  });

  await worker.install();
  await worker.activate();

  expect(await caches.keys()).toEqual(expect.arrayContaining(['vylk-shell-new', 'vylk-fonts']));
  expect(await caches.keys()).not.toEqual(expect.arrayContaining(['vylk-shell-old', 'vylk-shell']));
  expect(worker.self.clients.claim).toHaveBeenCalledOnce();
});

test('navigation is served from the active shell cache without waiting for network', async () => {
  const caches = createCacheStorage();
  const shell = await caches.open('vylk-shell-new');
  await shell.put('/index.html', new Response('cached shell'));
  const fetchImpl = vi.fn(async () => {
    throw new Error('network unavailable');
  });
  const worker = loadWorker({caches, fetchImpl});

  const response = await worker.fetch({
    method: 'GET',
    mode: 'navigate',
    url: 'http://localhost:8080/note-a',
  });
  expect(await response.text()).toBe('cached shell');
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('caches Google Fonts CSS and font binaries for offline reloads', async () => {
  const caches = createCacheStorage();
  const fetchImpl = vi.fn(async (request) => {
    const url = typeof request === 'string' ? request : request.url;
    if (url.includes('fonts.googleapis.com')) return new Response('font css');
    if (url.includes('fonts.gstatic.com')) return new Response('font binary');
    throw new Error(`unexpected request: ${url}`);
  });
  const worker = loadWorker({caches, fetchImpl});
  const cssRequest = {method: 'GET', url: 'https://fonts.googleapis.com/css2?family=Inter'};
  const fontRequest = {method: 'GET', url: 'https://fonts.gstatic.com/s/inter/test.woff2'};

  expect(await (await worker.fetch(cssRequest)).text()).toBe('font css');
  expect(await (await worker.fetch(fontRequest)).text()).toBe('font binary');
  expect(await (await worker.fetch(cssRequest)).text()).toBe('font css');
  expect(await (await worker.fetch(fontRequest)).text()).toBe('font binary');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test.each(['put', 'match'])('returns a fetched font when cache %s rejects', async (method) => {
  const caches = createCacheStorage();
  const fonts = await caches.open('vylk-fonts');
  fonts[method] = vi.fn(async () => {
    throw new Error('cross-origin cache write rejected');
  });
  const fetchImpl = vi.fn(async () => new Response('font binary'));
  const worker = loadWorker({caches, fetchImpl});
  const fontRequest = {method: 'GET', url: 'https://fonts.gstatic.com/s/inter/test.woff2'};

  const response = await worker.fetch(fontRequest);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('font binary');
});

const assetURL = 'http://localhost:8080/assets/ab3dkq7mzx2vlp5r6yfh4wncte';

async function storeUpload(indexedDB, record) {
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('vylk-assets', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('uploads', {keyPath: 'id'});
    request.onsuccess = () => {
      const transaction = request.result.transaction('uploads', 'readwrite');
      transaction.objectStore('uploads').put(record);
      transaction.oncomplete = () => {
        request.result.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

test('serves a file this device is still uploading, under the asset response policy', async () => {
  const indexedDB = new IDBFactory();
  await storeUpload(indexedDB, {
    id: 'ab3dkq7mzx2vlp5r6yfh4wncte',
    blob: new Blob(['<svg onload=alert(1)>']),
    meta: {name: 'drawing.svg', mime: 'image/svg+xml'},
  });
  const fetchImpl = vi.fn();
  const worker = loadWorker({caches: createCacheStorage(), fetchImpl, indexedDB});
  const response = await worker.fetch(new Request(assetURL));
  expect(await response.text()).toBe('<svg onload=alert(1)>');
  expect(response.headers.get('Content-Security-Policy')).toMatch(/^sandbox;/);
  expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
  expect(response.headers.get('Content-Disposition')).toMatch(/^attachment;/);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('leaves the licences page to the server', async () => {
  const worker = loadWorker({
    caches: createCacheStorage(),
    fetchImpl: async () => new Response('server'),
  });
  const navigation = new Request('http://localhost:8080/licenses');
  Object.defineProperty(navigation, 'mode', {value: 'navigate'});
  expect(await worker.fetch(navigation)).toBeUndefined();
});

test('opens a file in a tab from the server, never as the cached app shell', async () => {
  const caches = createCacheStorage();
  await (await caches.open('vylk-shell-new')).put('/index.html', new Response('shell'));
  const indexedDB = new IDBFactory();
  const worker = loadWorker({
    caches,
    indexedDB,
    fetchImpl: async (url) =>
      new Response(`server ${new URL(url, 'http://localhost:8080').pathname}`),
  });
  const navigation = new Request(assetURL);
  Object.defineProperty(navigation, 'mode', {value: 'navigate'});
  const response = await worker.fetch(navigation);
  expect(await response.text()).toBe('server /assets/ab3dkq7mzx2vlp5r6yfh4wncte');
  // Looking for a local copy must not create the upload database.
  expect((await indexedDB.databases()).map((database) => database.name)).toEqual([]);
});

await import('../internal/web/static/js/core/vault-crypto.js');
await import('../internal/web/static/js/core/remembered-key.js');
const vault = globalThis.VylkVaultCrypto;
const assetID = 'ab3dkq7mzx2vlp5r6yfh4wncte';

async function storeOffline(indexedDB, records) {
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('vylk-offline', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys', {keyPath: 'id'});
    request.onsuccess = () => {
      const transaction = request.result.transaction('keys', 'readwrite');
      for (const record of records) transaction.objectStore('keys').put(record);
      transaction.oncomplete = () => {
        request.result.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

function storeIndex(indexedDB, row) {
  return new Promise((resolve) => {
    const request = indexedDB.open('vylk-assets', 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('uploads', {keyPath: 'id'});
      request.result.createObjectStore('index', {keyPath: 'id'});
    };
    request.onsuccess = () => {
      const transaction = request.result.transaction('index', 'readwrite');
      transaction.objectStore('index').put(row);
      transaction.oncomplete = () => resolve(request.result.close());
    };
  });
}

// An encrypted vault on the server, and the file it holds.
async function sealedVault({remember, plain = 'meeting notes', details = {}, row = {}}) {
  const vaultID = vault.toBase64(vault.randomBytes(16));
  const rawKey = vault.randomBytes(32);
  const rootKey = await vault.importRoot(rawKey);
  const caches = createCacheStorage();
  globalThis.caches = caches;
  const root =
    remember === true
      ? await globalThis.VylkRememberedKey.seal(rawKey, vaultID, 1)
      : {id: 'root', vaultID, epoch: 1, key: rootKey};
  const keys = await vault.assetKeys(rootKey, vaultID);
  const scope = {vaultID, id: assetID, epoch: 1};
  const meta = {name: 'notes.txt', mime: 'text/plain', size: plain.length, ...details};
  const blob = await vault.sealAsset(new Blob([plain]), keys.content, scope);
  const envelope = await vault.sealAssetMeta(meta, keys.meta, scope);
  const indexedDB = new IDBFactory();
  await storeOffline(indexedDB, [
    {id: 'bootstrap', value: {mode: 'encrypted', vault_id: vaultID, epoch: 1}},
    ...(remember ? [root] : []),
  ]);
  const requests = [];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input?.url ?? input);
    requests.push({url, protocol: new Headers(options.headers).get('X-Vylk-Vault-Protocol')});
    if (url.endsWith('/meta'))
      return Response.json({id: assetID, state: 'ready', epoch: 1, meta: envelope, ...row});
    if (url === `/api/assets/${assetID}`) {
      const [, from, to] = /(\d+)-(\d+)/.exec(new Headers(options.headers).get('Range')) || [];
      if (!from) return new Response(blob);
      return new Response(blob.slice(Number(from), Number(to) + 1), {status: 206});
    }
    return new Response('server shell');
  };
  return {vaultID, keys, blob, envelope, indexedDB, caches, fetchImpl, requests, plain};
}

test('counts the open tabs for the page that asks', async () => {
  const windows = [{}, {}];
  const worker = loadWorker({caches: createCacheStorage(), windows});
  expect(await worker.ask({type: 'vylk-count-tabs'})).toBe(2);
  expect(worker.self.clients.matchAll).toHaveBeenCalledWith({
    type: 'window',
    includeUncontrolled: true,
  });
});

test('opens a file with a key that an older version remembered', async () => {
  const sealed = await sealedVault({remember: 'as before'});
  const worker = loadWorker({...sealed, caches: createCacheStorage()});
  expect(await (await worker.fetch(new Request(assetURL))).text()).toBe(sealed.plain);
});

test('opens a file from an encrypted vault with the remembered key', async () => {
  const sealed = await sealedVault({remember: true});
  const worker = loadWorker({caches: createCacheStorage(), ...sealed});
  const response = await worker.fetch(new Request(assetURL));
  expect(await response.text()).toBe(sealed.plain);
  expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  expect(response.headers.get('Content-Security-Policy')).toMatch(/^sandbox;/);
  expect(sealed.requests).toEqual([
    {url: `/api/assets/${assetID}/meta`, protocol: '1'},
    {url: `/api/assets/${assetID}`, protocol: '1'},
  ]);
});

test('reads from the bucket only once the page found that this browser reaches it', async () => {
  for (const bucket of [undefined, false, true]) {
    const sealed = await sealedVault({remember: true});
    await storeIndex(sealed.indexedDB, {id: '#', bucket});
    const {fetchImpl} = sealed;
    sealed.fetchImpl = async (input, options) => {
      if (String(input).startsWith('https://bucket.test/')) return new Response(sealed.blob);
      if (!String(input).endsWith('?direct')) return fetchImpl(input, options);
      const answer = {url: 'https://bucket.test/a', status: 200, headers: {}};
      sealed.requests.push('direct');
      return Response.json(answer, {headers: {'Vylk-Direct': '1'}});
    };
    const worker = loadWorker({caches: createCacheStorage(), ...sealed});
    expect(await (await worker.fetch(new Request(assetURL))).text()).toBe(sealed.plain);
    expect(sealed.requests.includes('direct')).toBe(bucket === true);
  }
});

test('asks the server for a file whose upload was cancelled here', async () => {
  const indexedDB = new IDBFactory();
  await storeUpload(indexedDB, {id: assetID, cancelled: true});
  const fetchImpl = vi.fn(async () => new Response('server'));
  const worker = loadWorker({caches: createCacheStorage(), fetchImpl, indexedDB});
  expect(await (await worker.fetch(new Request(assetURL))).text()).toBe('server');
});

test("takes a sealed file's details from the index the page saved, if it is current", async () => {
  for (const [row, asks] of [
    [{state: 'ready', epoch: 1}, false],
    [{state: 'ready', epoch: 2}, true],
    [{state: 'pending', epoch: 1}, true],
  ]) {
    const sealed = await sealedVault({remember: true});
    await storeIndex(sealed.indexedDB, {id: assetID, meta: sealed.envelope, ...row});
    const worker = loadWorker({caches: createCacheStorage(), ...sealed});
    expect(await (await worker.fetch(new Request(assetURL))).text()).toBe(sealed.plain);
    expect(sealed.requests.some(({url}) => url.endsWith('/meta'))).toBe(asks);
  }
});

// The stored bytes of a file from before encryption, as the server sends them.
const plainBytes = (text) => async (input, options) => {
  const range = new Headers(options?.headers).get('Range');
  const [, from, to] = /(\d+)-(\d+)/.exec(range) || [];
  if (!from) return new Response(text, {headers: {'Content-Length': String(text.length)}});
  return new Response(text.slice(Number(from), Number(to) + 1), {
    status: 206,
    headers: {'Content-Range': `bytes ${from}-${to}/${text.length}`},
  });
};

test('opens a file from before encryption, whole or in part', async () => {
  const sealed = await sealedVault({remember: true, details: {plain: true}, row: {plain: true}});
  const bytes = plainBytes(sealed.plain);
  const {fetchImpl} = sealed;
  sealed.fetchImpl = (input, options) =>
    (input === `/api/assets/${assetID}` ? bytes : fetchImpl)(input, options);
  const worker = loadWorker({caches: createCacheStorage(), ...sealed});
  const response = await worker.fetch(new Request(assetURL));
  expect(await response.text()).toBe('meeting notes');
  expect(response.headers.get('Content-Security-Policy')).toMatch(/^sandbox;/);
  const part = await worker.fetch(new Request(assetURL, {headers: {Range: 'bytes=8-12'}}));
  expect([part.status, await part.text()]).toEqual([206, 'notes']);
});

test('does not take unencrypted bytes on the word of the server alone', async () => {
  const sealed = await sealedVault({remember: true, row: {plain: true}});
  const bytes = plainBytes(sealed.plain);
  const {fetchImpl} = sealed;
  sealed.fetchImpl = (input, options) =>
    (input === `/api/assets/${assetID}` ? bytes : fetchImpl)(input, options);
  const worker = loadWorker({caches: createCacheStorage(), ...sealed});
  const response = await worker.fetch(new Request(assetURL));
  expect(await response.text().catch(() => '')).not.toContain('meeting');
});

test('asks again when another device has encrypted the file since', async () => {
  for (const headers of [{}, {Range: 'bytes=8-12'}]) {
    const sealed = await sealedVault({remember: true});
    const saved = await vault.sealAssetMeta(
      {name: 'notes.txt', mime: 'text/plain', size: 13, plain: true},
      sealed.keys.meta,
      {vaultID: sealed.vaultID, id: assetID, epoch: 1},
    );
    const row = {id: assetID, state: 'ready', epoch: 1, plain: true, meta: saved};
    await storeIndex(sealed.indexedDB, row);
    const {fetchImpl} = sealed;
    sealed.fetchImpl = async (input, options) => {
      const response = await fetchImpl(input, options);
      if (input !== `/api/assets/${assetID}`) return response;
      const [name, value] = headers.Range
        ? ['Content-Range', `bytes 8-12/${sealed.blob.size}`]
        : ['Content-Length', String(sealed.blob.size)];
      return new Response(response.body, {status: response.status, headers: {[name]: value}});
    };
    const worker = loadWorker({caches: createCacheStorage(), ...sealed});
    const response = await worker.fetch(new Request(assetURL, {headers}));
    expect(await response.text()).toBe(headers.Range ? 'notes' : 'meeting notes');
  }
});

test('opens a sealed file this device is still uploading without the network', async () => {
  const sealed = await sealedVault({remember: true});
  await storeUpload(sealed.indexedDB, {
    id: assetID,
    blob: sealed.blob,
    meta: sealed.envelope,
    epoch: 1,
  });
  const worker = loadWorker({caches: createCacheStorage(), ...sealed});
  expect(await (await worker.fetch(new Request(assetURL))).text()).toBe(sealed.plain);
  expect(sealed.requests).toEqual([]);
});

test('takes keys only from an unlocked tab of this origin, and forgets them on lock', async () => {
  const sealed = await sealedVault({remember: false});
  const caches = createCacheStorage();
  await (await caches.open('vylk-shell-new')).put('/index.html', new Response('shell'));
  const keys = {type: 'vylk-asset-keys', vaultID: sealed.vaultID, epoch: 1, ...sealed.keys};
  let answer = 'foreign';
  const page = {type: 'window', url: 'http://localhost:8080/'};
  const windows = [
    {
      postMessage(data) {
        expect(data).toEqual({type: 'vylk-asset-keys-request'});
        if (answer === 'foreign') worker.message(keys, {type: 'window', url: 'http://evil.test/'});
        if (answer === 'page') worker.message(keys, page);
      },
    },
  ];
  const worker = loadWorker({...sealed, caches, windows});
  const navigate = () => {
    const request = new Request(assetURL);
    Object.defineProperty(request, 'mode', {value: 'navigate'});
    return worker.fetch(request);
  };
  // No tab could unlock: the app opens so the person can.
  expect(await (await navigate()).text()).toBe('shell');
  expect((await worker.fetch(new Request(assetURL))).status).toBe(503);

  answer = 'page';
  expect(await (await navigate()).text()).toBe(sealed.plain);
  worker.message({type: 'vylk-asset-keys-clear'}, page);
  answer = 'none';
  expect(await (await navigate()).text()).toBe('shell');
}, 15_000);

test('keys that were still being read when the vault locked are not kept', async () => {
  const sealed = await sealedVault({remember: true});
  const page = {type: 'window', url: 'http://localhost:8080/'};
  const worker = loadWorker({caches: createCacheStorage(), windows: [], ...sealed});
  const derive = crypto.subtle.deriveKey.bind(crypto.subtle);
  const spy = vi.spyOn(crypto.subtle, 'deriveKey').mockImplementation(async (...args) => {
    worker.message({type: 'vylk-asset-keys-clear'}, page);
    return derive(...args);
  });
  expect((await worker.fetch(new Request(assetURL))).status).toBe(503);
  spy.mockRestore();
  expect((await worker.fetch(new Request(assetURL))).status).toBe(200);
}, 15_000);

const part = (worker, range) => worker.fetch(new Request(assetURL, {headers: {Range: range}}));

test('a player gets the part it asks for of a file still uploading, plain or sealed', async () => {
  const plain = new IDBFactory();
  await storeUpload(plain, {
    id: assetID,
    blob: new Blob(['0123456789']),
    meta: {name: 'a.mp3', mime: 'audio/mpeg'},
  });
  const sealed = await sealedVault({remember: true, plain: '0123456789'});
  await storeUpload(sealed.indexedDB, {
    id: assetID,
    blob: sealed.blob,
    meta: sealed.envelope,
    epoch: 1,
  });
  for (const source of [{indexedDB: plain, fetchImpl: vi.fn()}, sealed]) {
    const worker = loadWorker({caches: createCacheStorage(), ...source});
    const response = await part(worker, 'bytes=3-6');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 3-6/10');
    expect(response.headers.get('Content-Length')).toBe('4');
    expect(await response.text()).toBe('3456');
    expect((await part(worker, 'bytes=10-')).status).toBe(416);
    const whole = await worker.fetch(new Request(assetURL));
    expect([whole.status, whole.headers.get('Accept-Ranges')]).toEqual([200, 'bytes']);
  }
});

test('a player reads a sealed file in bounded parts, fetching only the chunks it needs', async () => {
  const MiB = 1 << 20;
  const plain = 'x'.repeat(5 * MiB) + 'the end';
  const sealed = await sealedVault({remember: true, plain});
  const ranges = [];
  const {fetchImpl} = sealed;
  sealed.fetchImpl = (input, options) => {
    ranges.push(new Headers(options?.headers).get('Range'));
    return fetchImpl(input, options);
  };
  const worker = loadWorker({caches: createCacheStorage(), ...sealed});
  const first = await part(worker, 'bytes=0-');
  expect(first.headers.get('Content-Range')).toBe(`bytes 0-${4 * MiB - 1}/${plain.length}`);
  expect((await first.text()).length).toBe(4 * MiB);
  const last = await part(worker, `bytes=${5 * MiB}-`);
  expect(await last.text()).toBe('the end');
  // A part from inside a chunk ends with a whole one.
  const inside = await part(worker, 'bytes=100-');
  expect(inside.headers.get('Content-Range')).toBe(`bytes 100-${4 * MiB - 1}/${plain.length}`);
  expect((await inside.text()).length).toBe(4 * MiB - 100);
  const chunk = MiB + 28;
  expect(ranges.filter(Boolean)).toEqual([
    `bytes=8-${8 + 4 * chunk - 1}`,
    `bytes=${8 + 5 * chunk}-${sealed.blob.size - 1}`,
    `bytes=8-${8 + 4 * chunk - 1}`,
  ]);
});

test('a plain file answers a player through a bounded request of its own', async () => {
  const asked = [];
  const worker = loadWorker({
    caches: createCacheStorage(),
    indexedDB: new IDBFactory(),
    fetchImpl: async (input, options) => {
      asked.push([typeof input, options?.headers?.Range]);
      return new Response('3456', {status: 206, headers: {'Content-Range': 'bytes 3-6/10'}});
    },
  });
  const response = await part(worker, 'bytes=3-');
  expect([response.status, response.headers.get('Content-Range')]).toEqual([206, 'bytes 3-6/10']);
  expect(await response.text()).toBe('3456');
  await part(worker, 'bytes=3-6');
  expect(asked).toEqual([
    ['string', `bytes=3-${3 + 4 * (1 << 20) - 1}`],
    ['string', 'bytes=3-6'],
  ]);
});
