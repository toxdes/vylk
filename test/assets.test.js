import 'fake-indexeddb/auto';
import {beforeEach, describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/indexeddb.js';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/asset-response-policy.js';
import '../internal/web/static/js/core/asset-fetch.js';
import '../internal/web/static/js/core/http.js';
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
    if (url.startsWith('https://bucket.test/')) return this.bucket(url, body);
    const id = url.split('/')[3];
    const asset = this.assets.get(id);
    if (url.endsWith('/parts')) return this.parts(id, asset);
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

// The server's side of an upload that goes straight to its bucket, in parts of four bytes.
class FakeBucketServer extends FakeServer {
  constructor() {
    super();
    this.held = new Map();
    this.unreachable = false;
    // Loses the part at this offset once.
    this.lose = null;
  }
  parts(id, asset) {
    const size = asset.size;
    const parts = [];
    let stored = 0;
    for (let start = 0; start < size; start += 4) {
      const end = Math.min(start + 4, size);
      if (this.held.get(start)?.length === end - start) stored += end - start;
      else parts.push({url: `https://bucket.test/${start}`, start, end});
    }
    this.requests.push(`PARTS ${stored}`);
    if (!parts.length) asset.state = 'ready';
    return {status: 200, body: {stored, parts: parts.slice(0, 2)}};
  }
  async bucket(url, body) {
    const start = Number(url.split('/').at(-1));
    this.requests.push(`PUT ${start}`);
    if (this.unreachable) return {status: 0};
    if (this.lose === start) {
      this.lose = null;
      return {status: 0};
    }
    this.held.set(start, await body.text());
    return {status: 200};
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
  ...options
} = {}) {
  return create({
    window: {
      // Idle timeouts never fire here; retries run when a test calls them.
      setTimeout: (callback, ms) => (ms < 60_000 ? timers.push(callback) : 0),
      clearTimeout: () => {},
      navigator: {},
      Blob,
      URL,
    },
    indexedDB,
    queueOperation: async (operation) => queued.push(operation),
    prepareFile: async (file) => ({blob: file, name: file.name, mime: file.type, image: false}),
    request,
    cipher,
    XMLHttpRequest: fakeXHR(server),
    ...options,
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

  test('renames a file at once, on the server and in what this device keeps', async () => {
    const id = 'a'.repeat(26);
    const meta = {name: 'q4.pdf', mime: 'application/pdf', size: 1};
    const page = {sequence: 3, assets: [{id, state: 'ready', size: 1, meta, notes: []}]};
    const offline = async () => {
      throw new Error('offline');
    };
    const assets = service({request: async () => page});
    await assets.refresh();
    const changed = [];
    assets.subscribe((ids) => changed.push(...ids));
    await assets.rename(id, 'Annual.pdf');
    expect(assets.info(id).meta).toEqual({...meta, name: 'Annual.pdf'});
    expect(changed).toEqual([id]);
    expect(queued).toEqual([
      {type: 'asset.rename', note_id: '__assets__', asset: {id, meta: {name: 'Annual.pdf'}}},
    ]);
    // The next start without a connection still knows the name.
    const later = service({request: offline});
    await later.init();
    expect(later.info(id).meta.name).toBe('Annual.pdf');
  });

  test('renames a file that is still waiting to upload', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([new File(['hello'], 'notes.txt')]);
    const [, id] = markdown.match(/\/assets\/([a-z2-7]{26})/);
    await assets.rename(id, 'Plan.txt');
    expect(queued.map(({type}) => type)).toEqual(['asset.create', 'asset.rename']);
    expect(assets.info(id).meta).toMatchObject({name: 'Plan.txt', size: 5});
    const later = service();
    await later.init();
    expect(later.info(id).meta.name).toBe('Plan.txt');
  });

  test('never changes the extension of a file', async () => {
    const assets = service();
    const [markdown] = await assets.addFiles([new File(['hello'], 'notes.txt')]);
    const [, id] = markdown.match(/\/assets\/([a-z2-7]{26})/);
    for (const name of ['notes.html', 'notes', 'notes.txt.exe', 'notes.TXT'])
      await expect(assets.rename(id, name)).rejects.toThrow('extension');
    expect(queued).toHaveLength(1);
    expect(assets.info(id).meta.name).toBe('notes.txt');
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

  describe('with a bucket', () => {
    const direct = () =>
      service({
        request: async () => ({
          sequence: 1,
          assets: [],
          deleted: [],
          storage: 's3',
          direct_over: 6,
        }),
      });
    async function add(assets, content) {
      await assets.refresh();
      const [markdown] = await assets.addFiles([new File([content], 'a.bin')]);
      const id = markdown.slice(-27, -1);
      server.announce(id, content.length);
      return id;
    }
    beforeEach(() => {
      server = new FakeBucketServer();
    });

    test('sends a large file straight there, a few parts at a time, until none are missing', async () => {
      const assets = direct();
      const id = await add(assets, '0123456789');
      const percents = [];
      assets.subscribe(
        (ids, {progress} = {}) => progress && percents.push(assets.info(id).percent),
      );
      assets.resume();
      await settle();
      expect(server.requests).toEqual([
        'HEAD',
        'PARTS 0',
        'PUT 0',
        'PUT 4',
        'PARTS 8',
        'PUT 8',
        'PARTS 10',
      ]);
      expect([...server.held.values()].join('')).toBe('0123456789');
      expect(percents).toEqual([40, 80, 100]);
      expect(assets.info(id)).toBeNull();
      expect(server.assets.get(id)).toMatchObject({state: 'ready', bytes: new Uint8Array(0)});
    });

    test('sends a small file through the server', async () => {
      const assets = direct();
      await add(assets, '012345');
      assets.resume();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PATCH 0']);
    });

    test('resumes with the parts the bucket lacks after a lost connection', async () => {
      const assets = direct();
      const id = await add(assets, '0123456789');
      server.lose = 4;
      assets.resume();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PARTS 0', 'PUT 0', 'PUT 4']);
      expect(assets.info(id).local).toBe(true);
      server.requests = [];
      timers.shift()();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PARTS 4', 'PUT 4', 'PUT 8', 'PARTS 10']);
      expect(assets.info(id)).toBeNull();
    });

    test('goes through the server when the bucket cannot be reached, and stops trying it', async () => {
      const assets = direct();
      server.unreachable = true;
      const first = await add(assets, '0123456789');
      assets.resume();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PARTS 0', 'PUT 0', 'PUT 4', 'PATCH 0']);
      expect(new TextDecoder().decode(server.assets.get(first).bytes)).toBe('0123456789');
      server.requests = [];
      await add(assets, 'abcdefghij');
      assets.resume();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PATCH 0']);
    });

    test('waits instead of sending parts the bucket keeps refusing to count', async () => {
      const assets = direct();
      await add(assets, '0123456789');
      server.bucket = async () => ({status: 200});
      assets.resume();
      await settle();
      expect(server.requests).toEqual(['HEAD', 'PARTS 0', 'PARTS 0']);
      expect(timers.length).toBe(1);
    });

    test('tries the bucket again once the server has no room', async () => {
      const errors = [];
      const assets = service({
        request: async () => ({
          sequence: 1,
          assets: [],
          deleted: [],
          storage: 's3',
          direct_over: 6,
        }),
        onUploadError: (message) => errors.push(message),
      });
      await add(assets, '0123456789');
      server.unreachable = true;
      const handle = server.handle.bind(server);
      server.handle = async (method, ...rest) =>
        method === 'PATCH' ? {status: 507} : handle(method, ...rest);
      assets.resume();
      await settle();
      expect(errors).toEqual(['Not enough space on the server for 10 bytes. Vylk will try again.']);
      server.unreachable = false;
      timers.shift()();
      await settle();
      expect([...server.held.values()].join('')).toBe('0123456789');
    });
  });

  test('refuses a file over the server limit before keeping or announcing it', async () => {
    const assets = service({maxSize: 4});
    await assets.refresh();
    await expect(assets.addFiles([new File(['12345'], 'big.bin')])).rejects.toThrow(
      'big.bin is larger than 4 bytes, the limit on this server.',
    );
    expect(queued).toEqual([]);
  });

  test('refuses a large file the server has no room for before keeping or announcing it', async () => {
    let status = 507;
    const asked = [];
    const assets = service({
      request: async (path) => {
        asked.push(path);
        throw new globalThis.VylkHTTP.APIError('refused', {status});
      },
    });
    const large = () => new File([new Uint8Array(6 << 20)], 'big.bin');
    await expect(assets.addFiles([large()])).rejects.toThrow(
      'Not enough space on the server for big.bin.',
    );
    expect(queued).toEqual([]);
    expect(asked).toEqual([`/api/assets/room?size=${6 << 20}`]);
    // Offline, the file waits on this device.
    status = 0;
    await assets.addFiles([large()]);
    expect(queued).toHaveLength(1);
    // A small file does not wait for an answer.
    await assets.addFiles([new File(['1'], 'small.bin')]);
    expect(asked).toHaveLength(2);
  });

  test('reports a full device instead of inserting a link', async () => {
    const quota = {
      open: () => {
        const request = globalThis.indexedDB.open('vylk-assets', 2);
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

  // A server that answers `since` like the real one, keeping what was asked.
  function indexServer(rows, sequence) {
    const state = {rows, sequence, urls: []};
    state.request = async (url) => {
      state.urls.push(url);
      const since = Number(new URL(url, 'http://vylk').searchParams.get('since'));
      const assets = state.rows.filter((row) => row.at > since);
      return {sequence: state.sequence, assets, deleted: since ? state.deleted || [] : []};
    };
    return state;
  }
  const indexRow = (letter, at) => ({
    id: letter.repeat(26),
    size: 1,
    at,
    state: 'ready',
    notes: [],
    meta: {name: `${letter}.txt`},
  });
  const names = (assets) => assets.list().map((file) => file.name);

  test('a reload asks only for what changed since the index this device saved', async () => {
    const index = indexServer([indexRow('a', 1), indexRow('b', 2)], 2);
    await service(index).init();
    index.rows.push(indexRow('c', 3));
    index.deleted = ['a'.repeat(26)];
    index.sequence = 4;
    const reloaded = service(index);
    const shown = [];
    reloaded.subscribe(() => shown.push(names(reloaded)));
    await reloaded.init();
    expect(index.urls).toEqual(['/api/assets?since=0', '/api/assets?since=2']);
    // The saved files show before the server answers.
    expect(shown.find((list) => list.length)).toEqual(['a.txt', 'b.txt']);
    expect(names(reloaded)).toEqual(['b.txt', 'c.txt']);
    index.deleted = [];
    const later = service(index);
    await later.init();
    expect(names(later)).toEqual(['b.txt', 'c.txt']);

    // A restored database is behind this device, so its files are listed afresh.
    index.rows = [indexRow('a', 1)];
    index.deleted = [];
    index.sequence = 1;
    index.urls.length = 0;
    const restored = service(index);
    await restored.init();
    expect(index.urls).toEqual(['/api/assets?since=4', '/api/assets?since=0']);
    expect(names(restored)).toEqual(['a.txt']);
    const again = service(index);
    await again.init();
    expect(names(again)).toEqual(['a.txt']);
  });

  test('an index saved before the files were encrypted, or under an old key, is not used', async () => {
    const index = indexServer([indexRow('a', 1)], 1);
    await service(index).init();
    const openMeta = async (id, meta) => meta;
    for (const epoch of [1, 2]) {
      index.urls.length = 0;
      index.rows = [{...indexRow('b', 1), epoch}];
      const sealed = service({...index, cipher: () => ({epoch, openMeta})});
      await sealed.init();
      expect(index.urls).toEqual(['/api/assets?since=0']);
      expect(names(sealed)).toEqual(['b.txt']);
    }
  });

  test('sends a few files at once, new ones without asking, and ones added meanwhile', async () => {
    const files = (...list) => list.map((name) => new File([name], name));
    const rows = [];
    const assets = service({request: async () => ({sequence: 1, assets: rows, deleted: []})});
    const announce = async (markdown) => {
      const id = markdown.slice(-27, -1);
      server.announce(id, 1);
      rows.push({id, size: 1, state: 'pending', notes: [], meta: {}});
      return id;
    };
    const ids = [];
    for (const link of await assets.addFiles(files('a', 'b', 'c', 'd')))
      ids.push(await announce(link));
    await assets.refresh();
    let running = 0;
    let most = 0;
    let late = null;
    const handle = server.handle.bind(server);
    server.handle = async (...args) => {
      most = Math.max(most, ++running);
      late ||= assets.addFiles(files('e')).then(async ([link]) => ids.push(await announce(link)));
      await late;
      await settle();
      running--;
      return handle(...args);
    };
    assets.resume();
    for (let i = 0; i < 10; i++) await settle();
    expect(most).toBe(3);
    expect(ids.map((id) => server.assets.get(id).state)).toEqual(Array(5).fill('ready'));
    // The page knows the bytes arrived, so it does not wait for the next listing to say so.
    for (const id of ids.slice(0, 4))
      expect(assets.info(id)).toMatchObject({state: 'ready', local: false});
    expect(server.requests.filter((request) => request === 'HEAD')).toHaveLength(1);
  });

  test('makes a preview from its own copy when the server lists the file first', async () => {
    let assets;
    let row = null;
    const fetched = [];
    const image = {image: true, width: 40, height: 30, mime: 'image/png', name: 'a.png'};
    assets = service({
      prepareFile: async (blob) => ({...image, blob}),
      thumbnails: () => true,
      makeThumb: async (blob) => new Blob(['thumb of ', blob]),
      request: async () => ({sequence: row ? 2 : 1, assets: row ? [row] : [], deleted: []}),
      fetch: async (url, {method = 'GET', body}) => {
        fetched.push([method, url, await body?.text()]);
        return {ok: true, blob: async () => new Blob(['downloaded'])};
      },
    });
    const [markdown] = await assets.addFiles([new File(['mine'], 'a.png')]);
    const [, id] = markdown.match(/\/assets\/([a-z2-7]{26})/);
    server.announce(id, 4);
    const handle = server.handle.bind(server);
    server.handle = async (...args) => {
      const response = await handle(...args);
      if (args[0] !== 'PATCH') return response;
      row = {id, state: 'ready', size: 4, meta: {...image, w: 40, h: 30}, notes: []};
      await assets.refresh();
      return response;
    };
    assets.resume();
    for (let i = 0; i < 5; i++) await settle();
    expect(fetched).toEqual([['PUT', `/api/assets/${id}/thumb`, 'thumb of mine']]);
    expect(assets.info(id)).toMatchObject({state: 'ready', local: false});
  });

  test('reports an upload once for each percent sent', async () => {
    const SIZE = 1000;
    class SteppingXHR extends fakeXHR(server) {
      send(body) {
        for (let sent = 1; body && sent <= SIZE; sent++) this.upload.onprogress({loaded: sent});
        super.send(body);
      }
    }
    const assets = service({XMLHttpRequest: SteppingXHR});
    const [markdown] = await assets.addFiles([new File(['x'.repeat(SIZE)], 'a.txt')]);
    const id = markdown.match(/([a-z2-7]{26})\)$/)[1];
    const seen = [];
    assets.subscribe((ids, {progress}) => {
      if (progress) seen.push(assets.info(ids[0]).percent);
    });
    server.announce(id, SIZE);
    assets.resume();
    await settle();
    expect(seen).toEqual(Array.from({length: 100}, (_, index) => index + 1));
  });

  test('keeps the thumbnails shown last and lets go of older ones', async () => {
    const ids = Array.from({length: 302}, (_, index) =>
      `${index}`.padStart(26, 'a').replace(/[0189]/g, (digit) => 'bcde'['0189'.indexOf(digit)]),
    );
    expect(new Set(ids).size).toBe(302);
    const [create, revoke] = [URL.createObjectURL, URL.revokeObjectURL];
    let made = 0;
    const revoked = [];
    URL.createObjectURL = () => `blob:${made++}`;
    URL.revokeObjectURL = (url) => revoked.push(url);
    try {
      const assets = service({
        assets: ids.map((id) => ({id, state: 'ready', size: 1, meta: {}, notes: [], thumb: true})),
        fetch: async () => ({ok: true, blob: async () => new Blob(['x'])}),
      });
      await assets.refresh();
      for (const id of ids.slice(0, 300)) await assets.thumbnail(id);
      // The first is shown again, so the second is now the oldest.
      expect(await assets.thumbnail(ids[0])).toBe('blob:0');
      await assets.thumbnail(ids[300]);
      await assets.thumbnail(ids[301]);
      expect(revoked).toEqual(['blob:1', 'blob:2']);
      expect(await assets.thumbnail(ids[0])).toBe('blob:0');
      expect(await assets.thumbnail(ids[1])).toBe('blob:302');
    } finally {
      [URL.createObjectURL, URL.revokeObjectURL] = [create, revoke];
    }
  });

  test('asks for one listing at a time, and once more for changes that arrive meanwhile', async () => {
    const waiting = [];
    const assets = service({
      request: () =>
        new Promise((resolve) => waiting.push(() => resolve({sequence: 1, assets: []}))),
    });
    for (let sequence = 1; sequence < 6; sequence++) assets.onServerChange(sequence);
    await settle();
    expect(waiting).toHaveLength(1);
    waiting.shift()();
    await settle();
    // More that arrive right after it wait too, for the same next listing.
    for (let sequence = 6; sequence < 9; sequence++) assets.onServerChange(sequence);
    await settle();
    expect(waiting).toHaveLength(0);
    timers.shift()();
    await settle();
    expect(waiting).toHaveLength(1);
    waiting.shift()();
    await settle();
    timers.shift()();
    await settle();
    expect(waiting).toHaveLength(0);
  });
});
