import {expect, test, vi} from 'vitest';
import '../internal/web/static/js/core/asset-fetch.js';

const {create} = globalThis.VylkAssetFetch;
const path = '/assets/ab3dkq7mzx2vlp5r6yfh4wncte';

// A server that names where a file is when asked to, and a bucket that answers as told.
function network(bucket) {
  return vi.fn(async (url, options) => {
    if (url.startsWith('https://bucket.test/')) return bucket(options);
    if (url === path) return new Response('through the server');
    return Response.json(
      {
        url: 'https://bucket.test/key?signature',
        range: 'bytes=0-3',
        status: 206,
        headers: {'Content-Type': 'text/plain', 'Content-Security-Policy': 'sandbox'},
      },
      {headers: {'Vylk-Direct': '1'}},
    );
  });
}

test("reads the bytes from the bucket under the server's own headers", async () => {
  const fetch = network(
    () => new Response('byte', {status: 206, headers: {'Content-Type': 'text/html'}}),
  );
  const response = await create(fetch)(path, {headers: {Range: 'bytes=0-', Secret: 'x'}});
  expect([response.status, await response.text()]).toEqual([206, 'byte']);
  expect(response.headers.get('Content-Type')).toBe('text/plain');
  expect(response.headers.get('Content-Security-Policy')).toBe('sandbox');
  // Nothing of this session goes to the bucket.
  expect(fetch.mock.calls[1][1]).toEqual({
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    headers: {Range: 'bytes=0-3'},
  });
});

test('reads through the server when the bucket cannot be reached, and stops trying it', async () => {
  const fetch = network(() => Promise.reject(new TypeError('Failed to fetch')));
  const read = create(fetch);
  expect(await (await read(path)).text()).toBe('through the server');
  fetch.mockClear();
  expect(await (await read(path)).text()).toBe('through the server');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([path]);
});

test('reads through the server when the bucket refuses this request', async () => {
  const fetch = network(() => new Response('<Error>', {status: 403}));
  const read = create(fetch);
  expect(await (await read(path)).text()).toBe('through the server');
  expect(await (await read(path)).text()).toBe('through the server');
  expect(fetch.mock.calls.filter(([url]) => url.startsWith('https://bucket'))).toHaveLength(2);
});

test('passes on what the server sends itself', async () => {
  const read = create(async () => new Response('small', {status: 200}));
  expect(await (await read(path)).text()).toBe('small');
});
