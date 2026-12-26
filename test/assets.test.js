import 'fake-indexeddb/auto';
import {beforeEach, describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/indexeddb.js';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/asset-response-policy.js';
import '../internal/web/static/js/core/assets.js';

const {AssetError, create} = globalThis.VylkAssets;

// The server side of the upload protocol, with the same offset rules as internal/asset.
class FakeServer {
  constructor() {
    this.assets = new Map();
    this.failNextPatchAfter = null;
    this.requests = [];
  }
  announce(id, size) {
    this.assets.set(id, {size, bytes: new Uint8Array(0), state: 'pending'});
  }
  async handle(method, url, headers, body) {
    const id = url.split('/')[3];
    const asset = this.assets.get(id);
    this.requests.push(`${method} ${headers['Upload-Offset'] ?? ''}`.trim());
    if (!asset) return {status: 404};
    const state = () => ({'Upload-Offset': String(asset.bytes.length)});
    if (method === 'HEAD') return {status: 200, headers: state()};
    const offset = Number(headers['Upload-Offset']);
    if (offset > asset.bytes.length)
      return {status: 409, body: {code: 'upload_offset_mismatch'}, headers: state()};
    let incoming = new Uint8Array(await body.arrayBuffer());
    if (this.failNextPatchAfter !== null) {
      incoming = incoming.subarray(0, this.failNextPatchAfter);
      this.failNextPatchAfter = null;
      asset.bytes = Uint8Array.from([...asset.bytes.subarray(0, offset), ...incoming]);
      return {status: 0};
    }
    asset.bytes = Uint8Array.from([...asset.bytes.subarray(0, offset), ...incoming]);
    if (asset.bytes.length === asset.size) asset.state = 'ready';
    return {status: 204, headers: state()};
  }
}

function fakeXHR(server) {
  return class {
    constructor() {
      this.headers = {};
      this.upload = {};
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name, value) {
      this.headers[name] = value;
    }
    getResponseHeader(name) {
      return this.responseHeaders?.[name] ?? null;
    }
    abort() {}
    send(body) {
      void server.handle(this.method, this.url, this.headers, body).then((response) => {
        this.status = response.status;
        this.responseHeaders = response.headers || {};
        this.responseText = JSON.stringify(response.body || {});
        if (body) this.upload.onprogress?.({loaded: body.size});
        if (response.status === 0) this.onerror();
        else this.onload();
      });
    }
  };
}

let server;
let queued;
let timers;

function service({
  maxSize = 0,
  indexedDB = globalThis.indexedDB,
  cipher,
  assets = [],
  request = async () => ({sequence: 1, assets, deleted: [], max_size: maxSize}),
} = {}) {
  return create({
    window: {
      // Idle timeouts never fire here; retries run when a test calls them.
      setTimeout: (callback, ms) => (ms < 60_000 ? timers.push(callback) : 0),
      clearTimeout: () => {},
      navigator: {},
    },
    indexedDB,
    queueOperation: async (operation) => queued.push(operation),
    prepareFile: async (file) => ({blob: file, name: file.name, mime: file.type, image: false}),
    request,
    cipher,
    XMLHttpRequest: fakeXHR(server),
  });
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  server = new FakeServer();
  queued = [];
  timers = [];
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('vylk-assets');
    request.onsuccess = request.onerror = request.onblocked = resolve;
  });
});

describe('asset service', () => {
  test('keeps a new file locally and announces it before any bytes upload', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([
      new File(['hello'], 'notes.txt', {type: 'text/plain'}),
    ]);
    const id = markdown.match(/\/assets\/([a-z2-7]{26})\)$/)[1];
    expect(markdown).toBe(`[notes.txt](/assets/${id})`);
    expect(queued).toEqual([
      {
        type: 'asset.create',
        note_id: '__assets__',
        asset: {id, size: 5, meta: {name: 'notes.txt', mime: 'text/plain', size: 5}},
      },
    ]);
    expect(assets.info(id)).toMatchObject({local: true, state: 'ready'});
  });

  test('reads a file still waiting to upload from its local copy', async () => {
    const cipher = () => ({
      epoch: 1,
      seal: async (id, blob, meta) => ({blob: new Blob(['sealed:', blob]), meta}),
      openMeta: async (id, meta) => meta,
      open: async (id, stored, epoch, {size}) => stored.slice(stored.size - size),
    });
    const assets = service({cipher});
    const [markdown] = await assets.addFiles([new File(['hello'], 'notes.txt')]);
    const [, id] = markdown.match(/\/assets\/([a-z2-7]{26})/);
    expect(await (await assets.read(id)).text()).toBe('hello');
    await expect(assets.read('f'.repeat(26))).rejects.toThrow('unknown file');
  });

  test('calls a linked file gone only once a later listing still lacks it', async () => {
    const [arriving, lost] = ['a'.repeat(26), 'b'.repeat(26)];
    const row = {id: arriving, state: 'ready', size: 1, meta: {name: 'a.txt'}, notes: []};
    const pages = [{assets: [row]}, {assets: [{...row, id: lost}]}, {deleted: [lost]}];
    let sequence = 0;
    const assets = service({
      request: async () => ({sequence: ++sequence, assets: [], deleted: [], ...pages.shift()}),
    });
    const changed = [];
    assets.subscribe((ids) => changed.push(...ids));
    // Asked before the first listing: that listing answers.
    assets.verify(arriving);
    assets.verify(lost);
    expect(assets.info(lost)).toBeNull();
    await assets.refresh();
    expect(assets.info(arriving)).toMatchObject({state: 'ready'});
    expect(assets.info(lost)).toMatchObject({state: 'gone', local: false});
    expect(changed).toContain(lost);
    // A file that turns up later is back, and one the server drops is gone.
    await assets.refresh();
    expect(assets.info(lost)).toMatchObject({state: 'ready'});
    await assets.refresh();
    expect(assets.info(lost)).toMatchObject({state: 'gone'});
    // One asked about after the first listing gets a listing of its own.
    const later = 'c'.repeat(26);
    assets.verify(later);
    await settle();
    expect(sequence).toBe(4);
    expect(assets.info(later)).toMatchObject({state: 'gone'});
    assets.verify(later);
    await settle();
    expect(sequence).toBe(4);
  });

  test('leaves a file unknown while offline, or while another tab holds it', async () => {
    let online = true;
    const assets = service({
      request: async () => {
        if (!online) throw new Error('offline');
        return {sequence: 1, assets: [], deleted: []};
      },
    });
    await assets.refresh();
    online = false;
    const id = 'd'.repeat(26);
    assets.verify(id);
    await settle();
    expect(assets.info(id)).toBeNull();
    online = true;
    const [markdown] = await service().addFiles([new File(['x'], 'other-tab.txt')]);
    const held = markdown.match(/\/assets\/([a-z2-7]{26})/)[1];
    assets.verify(held);
    await settle();
    expect(assets.info(held)).toBeNull();
    expect(assets.info(id)).toMatchObject({state: 'gone'});
  });

  test('hides deleted files from the listing until they are restored', async () => {
    const id = 'e'.repeat(26);
    const calls = [];
    let deleteAfter = '2027-01-01T00:00:00Z';
    const assets = service({
      request: async (path, options) => {
        if (options?.method) calls.push(`${options.method} ${path}`);
        if (options?.method === 'POST') deleteAfter = undefined;
        const row = {id, state: 'ready', size: 1, meta: {name: 'e.txt'}, notes: []};
        return {sequence: 1, assets: [{...row, delete_after: deleteAfter}], deleted: []};
      },
    });
    await assets.refresh();
    expect(assets.list()).toEqual([]);
    expect(assets.info(id).deleteAfter).toBe('2027-01-01T00:00:00Z');
    await assets.restore(id);
    expect(calls).toEqual([`POST /api/assets/${id}/restore`]);
    expect(assets.list()).toMatchObject([{id, name: 'e.txt'}]);
  });

  test('waits for the server to know the file, then uploads it and lets the local copy go', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([new File(['abcdef'], 'a.bin')]);
    const id = markdown.slice(-27, -1);
    await settle();
    // Nothing to ask until the sync that pushes asset.create completes.
    expect(server.requests).toEqual([]);
    assets.resume();
    await settle();
    expect(server.requests).toEqual(['HEAD']);
    expect(assets.info(id)?.local).toBe(true);

    server.announce(id, 6);
    assets.resume();
    await settle();
    expect(new TextDecoder().decode(server.assets.get(id).bytes)).toBe('abcdef');
    expect(assets.info(id)).toBeNull();
  });

  test('resumes an interrupted upload from the bytes the server holds', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([new File(['0123456789'], 'a.bin')]);
    const id = markdown.slice(-27, -1);
    server.announce(id, 10);
    server.failNextPatchAfter = 4;
    assets.resume();
    await settle();
    expect(server.assets.get(id).bytes.length).toBe(4);
    expect(timers.length).toBe(1);

    timers.shift()();
    await settle();
    expect(server.requests).toEqual(['HEAD', 'PATCH 0', 'HEAD', 'PATCH 4']);
    expect(new TextDecoder().decode(server.assets.get(id).bytes)).toBe('0123456789');
  });

  test('follows the server back when it holds fewer bytes than the client sent', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([new File(['0123456789'], 'a.bin')]);
    const id = markdown.slice(-27, -1);
    server.announce(id, 10);
    const handle = server.handle.bind(server);
    let first = true;
    server.handle = async (method, url, headers, body) => {
      // A HEAD answered before a restart lost staged bytes.
      if (method === 'HEAD' && first) {
        first = false;
        server.requests.push('HEAD');
        return {status: 200, headers: {'Upload-Offset': '6'}};
      }
      return handle(method, url, headers, body);
    };
    assets.resume();
    await settle();
    expect(server.requests).toEqual(['HEAD', 'PATCH 6', 'PATCH 0']);
    expect(new TextDecoder().decode(server.assets.get(id).bytes)).toBe('0123456789');
  });

  test('refuses a file over the server limit before keeping or announcing it', async () => {
    const assets = service({maxSize: 4});
    await assets.refresh();
    await expect(assets.addFiles([new File(['12345'], 'big.bin')])).rejects.toThrow(
      'big.bin is larger than 4 bytes, the limit on this server.',
    );
    expect(queued).toEqual([]);
  });

  test('reports a full device instead of inserting a link', async () => {
    const quota = {
      open: () => {
        const request = globalThis.indexedDB.open('vylk-assets', 1);
        request.addEventListener('success', () => {
          const database = request.result;
          const transaction = database.transaction.bind(database);
          database.transaction = (...args) => {
            const tx = transaction(...args);
            const store = tx.objectStore.bind(tx);
            tx.objectStore = (name) => {
              const object = store(name);
              object.put = () => {
                throw new DOMException('full', 'QuotaExceededError');
              };
              return object;
            };
            return tx;
          };
        });
        return request;
      },
      deleteDatabase: (name) => globalThis.indexedDB.deleteDatabase(name),
    };
    const assets = service({indexedDB: quota});
    const failure = assets.addFiles([new File(['x'], 'a.bin')]);
    await expect(failure).rejects.toBeInstanceOf(AssetError);
    await expect(failure).rejects.toThrow('Not enough space on this device');
    expect(queued).toEqual([]);
  });

  test('in an encrypted vault keeps and sends only sealed files, and opens them after a reload', async () => {
    const opened = (envelope) => JSON.parse(envelope.sealed);
    const cipher = () => ({
      epoch: 3,
      seal: async (id, blob, meta) => ({
        blob: new Blob(['sealed:', blob]),
        meta: {sealed: JSON.stringify({...meta, id})},
      }),
      openMeta: async (id, envelope, epoch) => {
        expect(epoch).toBe(3);
        const meta = opened(envelope);
        if (meta.id !== id) throw new Error('authentication');
        return meta;
      },
    });
    const [markdown] = await service({cipher}).addFiles([new File(['hello'], 'notes.txt')]);
    const id = markdown.slice(-27, -1);
    expect(queued[0].asset).toEqual({
      id,
      size: 12,
      meta: {sealed: JSON.stringify({name: 'notes.txt', mime: '', size: 5, id})},
    });

    const reloaded = service({
      cipher,
      assets: [{id: 'b'.repeat(26), state: 'ready', epoch: 3, meta: queued[0].asset.meta}],
    });
    await reloaded.init();
    expect(reloaded.info(id).meta).toMatchObject({name: 'notes.txt'});
    // A row sealed for another file does not open as this one.
    expect(reloaded.info('b'.repeat(26)).meta).toEqual({});
  });

  test('reads the file index page by page until the server has no more', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((letter) => letter.repeat(26));
    const row = (id) => ({id, size: 1, state: 'ready', notes: [], meta: {name: `${id[0]}.txt`}});
    const pages = [
      {sequence: 5, assets: [row(a), row(b)], deleted: [], more: true},
      {sequence: 9, assets: [row(c)], deleted: [a], more: false},
    ];
    const urls = [];
    const assets = service({
      request: async (url) => {
        urls.push(url);
        return pages.shift();
      },
    });
    await assets.init();
    expect(urls).toEqual(['/api/assets?since=0', '/api/assets?since=5']);
    expect(assets.list().map((file) => file.id)).toEqual([b, c]);
  });
});
