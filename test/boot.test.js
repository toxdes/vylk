import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {expect, test, vi} from 'vitest';

const source = fs.readFileSync(
  new URL('../internal/web/static/js/boot.js', import.meta.url),
  'utf8',
);
const bundles = (document) => [...document.querySelectorAll('script[src="/js/bundle.js"]')];

// The page of a release build, up to where boot.js runs.
function boot({controller = null, fetch}) {
  const dom = new JSDOM('<div id="boot-progress" class="progress"></div>', {
    runScripts: 'outside-only',
  });
  const {document, navigator} = dom.window;
  Object.defineProperty(navigator, 'serviceWorker', {value: {controller}});
  const script = document.createElement('script');
  Object.assign(script.dataset, {bundle: '/js/bundle.js', size: '200'});
  Object.defineProperty(document, 'currentScript', {value: script});
  dom.window.fetch = fetch;
  dom.window.eval(source);
  return {document, bar: document.querySelector('#boot-progress')};
}

test('a first visit shows how much of the app arrived, and then starts it', async () => {
  let stream;
  const body = new ReadableStream({start: (controller) => (stream = controller)});
  const {document, bar} = boot({fetch: async () => new Response(body)});
  await vi.waitFor(() => expect(bar.dataset.loading).toBe(''));
  stream.enqueue(new Uint8Array(50));
  await vi.waitFor(() => expect(bar.style.getPropertyValue('--progress')).toBe('0.25'));
  expect(bundles(document)).toHaveLength(0);
  stream.enqueue(new Uint8Array(150));
  await vi.waitFor(() => expect(bar.style.getPropertyValue('--progress')).toBe('1'));
  stream.close();
  await vi.waitFor(() => expect(bundles(document)).toHaveLength(1));
});

test('a later launch starts the stored app without a bar', () => {
  const fetch = vi.fn();
  const {document, bar} = boot({controller: {}, fetch});
  expect(bundles(document)).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  expect(bar.dataset.loading).toBeUndefined();
});

test.each([
  ['the connection fails', async () => Promise.reject(new TypeError('offline'))],
  ['the server refuses', async () => new Response('', {status: 500})],
])('the app is still asked for when %s', async (_, fetch) => {
  const {document} = boot({fetch});
  await vi.waitFor(() => expect(bundles(document)).toHaveLength(1));
});
