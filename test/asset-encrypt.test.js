// Encrypting stored files in the browser, against a server with a bucket. Encrypting here only
// turns text to upper case, so parts and their places stay easy to read.
import 'fake-indexeddb/auto';
import {beforeEach, expect, test} from 'vitest';
import '../internal/web/static/js/core/indexeddb.js';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/asset-response-policy.js';
import '../internal/web/static/js/core/asset-fetch.js';
import '../internal/web/static/js/core/asset-encrypt.js';
import '../internal/web/static/js/core/asset-uploads.js';
import '../internal/web/static/js/core/assets.js';

const PART = 4;
let files;
let copies;
let log;
let committed;
let timers;
let idles;
// Lets a test answer a request itself.
let answer;

const decode = (bytes) => new TextDecoder().decode(bytes);
const cipher = {
  epoch: 1,
  openMeta: async (id, meta) => meta,
  sealMeta: async (id, meta) => meta,
  sealedSize: (size) => size,
  sealPart: async (id, size, span, read) => new Blob([decode(await read(span)).toUpperCase()]),
  storedPart: (size, start) => ({start, end: Math.min(size, start + PART)}),
  async checkPart(id, size, start, bytes) {
    if (/[a-z]/.test(decode(bytes))) throw new Error('not encrypted');
  },
};

const index = () => ({
  sequence: 1,
  storage: 's3',
  deleted: [],
  assets: [...files].map(([id, {size, plain, claimed}]) => ({
    id,
    size,
    epoch: 1,
    plain: plain || claimed,
    state: 'ready',
    notes: [],
    sequence: 1,
    meta: {name: id, mime: '', size, plain},
  })),
});

async function request(path, {method = 'GET', body} = {}) {
  if (method === 'GET')
    return path.startsWith('/api/assets?') ? index() : {url: 'https://bucket.test/any'};
  const id = path.split('/')[3];
  const line = `${method} ${path.split('/').slice(3).join('/')}`;
  log.push(line);
  await answer(line);
  if (body) committed.push(JSON.parse(body));
  const copy = copies.get(id);
  copies.delete(id);
  if (method === 'POST') files.set(id, {content: copy.parts.join(''), size: copy.size});
  return null;
}

async function fetch(url, {headers, signal} = {}) {
  if (url === 'https://bucket.test/any') return new Response('x', {status: 206});
  const id = url.split('/')[3].split('?')[0];
  const [start, end] = headers.Range.match(/\d+/g).map(Number);
  log.push(`READ ${id} ${start}`);
  const own = await answer(`READ ${id} ${start}`, signal);
  if (own) return own;
  const copy = [...copies.values()].find((held) => held.id === id);
  const content = copy ? copy.parts.join('') : files.get(id).content;
  return new Response(content.slice(start, end + 1), {
    status: 206,
    headers: {'Content-Range': `bytes ${start}-${end}/${content.length}`},
  });
}

async function send(method, url, body) {
  if (url.startsWith('https://')) {
    const [id, at] = url.split('/').slice(3);
    log.push(`PUT ${id} ${at}`);
    [...copies.values()].find((copy) => copy.id === id).parts[at / PART] = await body.text();
    return [200];
  }
  const [id, action] = url.split('/').slice(3);
  if (action === 'copy') {
    if (!files.get(id)?.plain) return [404];
    log.push(`COPY ${id}`);
    if (!copies.has(id))
      copies.set(id, {id: `${id}${++made}`, size: files.get(id).size, parts: []});
    const {id: copy, size} = copies.get(id);
    return [200, {id: copy, size, state: 'pending'}];
  }
  const copy = [...copies.values()].find((held) => held.id === id);
  if (!copy) return [404];
  if (action === 'upload') return [200, {}, '0'];
  const parts = [];
  for (let start = 0; start < copy.size; start += PART)
    if (!copy.parts[start / PART])
      parts.push({
        url: `https://bucket.test/${id}/${start}`,
        start,
        end: Math.min(copy.size, start + PART),
      });
  return [200, {stored: copy.parts.join('').length, parts: parts.slice(0, 2)}];
}

class FakeXHR {
  upload = {};
  open(method, url) {
    Object.assign(this, {method, url});
  }
  setRequestHeader() {}
  getResponseHeader = () => this.offset;
  abort() {}
  send(body) {
    void send(this.method, this.url, body).then(([status, value = {}, offset]) => {
      Object.assign(this, {status, offset, responseText: JSON.stringify(value)});
      if (body) this.upload.onprogress({loaded: body.size});
      this.onload();
    });
  }
}

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

async function page() {
  const assets = globalThis.VylkAssets.create({
    window: {
      setTimeout: (run, ms) => (ms < 60_000 ? timers : idles).push(run),
      clearTimeout: () => {},
      navigator: {},
      Blob,
      URL,
    },
    indexedDB,
    queueOperation: async () => {},
    request,
    cipher: () => cipher,
    XMLHttpRequest: FakeXHR,
    fetch,
  });
  await assets.refresh();
  return assets;
}

let made;
beforeEach(async () => {
  files = new Map([
    ['a', {content: 'abcdefghij', size: 10, plain: true}],
    ['b', {content: 'klm', size: 3, plain: true}],
  ]);
  copies = new Map();
  [log, committed, timers, idles, made] = [[], [], [], [], 0];
  answer = async () => null;
  await new Promise((resolve) => {
    const deletion = indexedDB.deleteDatabase('vylk-assets');
    deletion.onsuccess = deletion.onerror = deletion.onblocked = resolve;
  });
});

test('reads, sends and checks one file at a time, and then puts the copy in its place', async () => {
  const assets = await page();
  const seen = [];
  assets.subscribe(() => {
    const [entry] = assets.uploads();
    if (entry?.encrypts === 'a') seen.push([entry.sent + entry.checked, entry.direct]);
  });
  await assets.encrypt(['a', 'b']);
  await settle();
  const encrypting = (id, copy, starts) => [
    ...starts.map((start) => `READ ${id} ${start}`),
    ...starts.map((start) => `PUT ${copy} ${start}`),
    ...starts.map((start) => `READ ${copy} ${start}`),
  ];
  const ofA = log.filter((line) => /^\w+ a/.test(line) && !line.startsWith('COPY'));
  expect(ofA.slice(0, -1).sort()).toEqual(encrypting('a', 'a1', [0, 4, 8]).sort());
  expect(ofA.at(-1)).toBe('POST a/copy/commit');
  // Every part is stored before the first one is checked.
  expect(ofA.indexOf('READ a1 0')).toBeGreaterThan(ofA.indexOf('PUT a1 8'));
  expect(log.indexOf('COPY b')).toBeGreaterThan(log.indexOf('POST a/copy/commit'));
  expect(files.get('a')).toEqual({content: 'ABCDEFGHIJ', size: 10});
  expect(files.get('b')).toEqual({content: 'KLM', size: 3});
  // The new details no longer say the file is unencrypted, so the server cannot claim it later.
  expect(committed[0]).toEqual({copy: 'a1', meta: {name: 'a', mime: '', size: 10}, sequence: 1});
  const amounts = seen.map(([amount]) => amount);
  expect(amounts).toEqual([...amounts].sort((x, y) => x - y));
  expect(amounts).toEqual(expect.arrayContaining([4, 8, 10, 14, 18]));
  // Only the bytes that are sent go straight to the bucket's own chip.
  expect(seen.find(([amount]) => amount === 8)[1]).toBe(true);
  expect(seen.find(([amount]) => amount === 14)[1]).toBe(false);
});

test('a file that cannot be read now is tried again, still through the bucket', async () => {
  const assets = await page();
  let failed = false;
  answer = async (line) => {
    if (line !== 'READ a 0' || failed) return null;
    failed = true;
    throw new TypeError('Failed to fetch');
  };
  await assets.encrypt(['a']);
  await settle();
  expect(files.get('a').plain).toBe(true);
  timers.shift()();
  await settle();
  expect(files.get('a').content).toBe('ABCDEFGHIJ');
  expect(copies.size + made).toBe(1);
});

test('gives up a read that stalls', async () => {
  const assets = await page();
  let stalled = null;
  answer = (line, signal) => {
    if (line !== 'READ a 0' || stalled) return Promise.resolve(null);
    stalled = signal;
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  };
  await assets.encrypt(['a']);
  await settle();
  for (const run of idles) run();
  await settle();
  expect(stalled.aborted).toBe(true);
  timers.shift()();
  await settle();
  expect(files.get('a').content).toBe('ABCDEFGHIJ');
});

test('pausing ends the read, and the next file goes on at once', async () => {
  const assets = await page();
  let reading = null;
  answer = (line, signal) => {
    if (line !== 'READ a 0' || reading) return Promise.resolve(null);
    reading = signal;
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  };
  await assets.encrypt(['a', 'b']);
  await settle();
  await assets.pauseUpload('encrypt:a');
  await settle();
  expect(reading.aborted).toBe(true);
  expect(files.get('b').content).toBe('KLM');
  expect(assets.uploads()).toMatchObject([{encrypts: 'a', state: 'paused'}]);
  expect(timers).toEqual([]);
  await assets.resumeUpload('encrypt:a');
  await settle();
  expect(files.get('a').content).toBe('ABCDEFGHIJ');
});

test('a cancel that did not reach the server does not end encrypting the file again', async () => {
  const assets = await page();
  answer = async (line) => {
    if (line === 'READ a 0' || line === 'DELETE a/copy') throw new TypeError('Failed to fetch');
  };
  await assets.encrypt(['a']);
  await settle();
  await assets.cancelUpload('encrypt:a');
  await settle();
  await assets.encrypt(['a']);
  await settle();
  [log, answer] = [[], async () => null];
  await assets.refresh();
  await settle();
  expect(log).not.toContain('DELETE a/copy');
  timers.at(-1)();
  await settle();
  expect(files.get('a').content).toBe('ABCDEFGHIJ');
});

test('checking goes on after a reload, but starts over for another copy', async () => {
  for (const lost of [false, true]) {
    files.set('a', {content: 'abcdefghij', size: 10, plain: true});
    let assets = await page();
    answer = async (line) => {
      if (/^READ a\d 4$/.test(line)) throw new TypeError('Failed to fetch');
    };
    await assets.encrypt(['a']);
    await settle();
    const copy = copies.get('a');
    if (lost) copies.delete('a');
    [log, answer] = [[], async () => null];
    assets = await page();
    await assets.init();
    await settle();
    expect(files.get('a').content).toBe('ABCDEFGHIJ');
    const checked = log.filter((line) => /^READ a\d/.test(line));
    const next = `a${made}`;
    expect(next === copy.id).toBe(!lost);
    expect(checked).toEqual((lost ? [0, 4, 8] : [4, 8]).map((at) => `READ ${next} ${at}`));
  }
});

test('another tab goes on with checking where this one stopped', async () => {
  const [first, second] = [await page(), await page()];
  answer = async (line) => {
    if (line.startsWith('READ a ') || line === 'READ a1 4') throw new TypeError('Failed to fetch');
  };
  await first.encrypt(['a']);
  await first.pauseUpload('encrypt:a');
  // The other tab knows the file from before any of it was sent.
  await second.init();
  await settle();
  answer = async (line) => {
    if (line === 'READ a1 4') throw new TypeError('Failed to fetch');
  };
  await first.resumeUpload('encrypt:a');
  await settle();
  [log, answer] = [[], async () => null];
  await second.resumeUpload('encrypt:a');
  await settle();
  expect(files.get('a').content).toBe('ABCDEFGHIJ');
  expect(log.filter((line) => line.startsWith('READ a1'))).toEqual(['READ a1 4', 'READ a1 8']);
});

test('a file is not taken for an unencrypted one on the word of the server alone', async () => {
  files.set('a', {content: 'abcdefghij', size: 10, claimed: true});
  const assets = await page();
  expect(assets.info('a').plain).toBe(false);
  expect(assets.list().find(({id}) => id === 'a').plain).toBe(false);
  await assets.encrypt(['a']);
  expect(assets.uploads()).toEqual([]);
});
