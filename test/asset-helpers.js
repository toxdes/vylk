// Browser pieces jsdom lacks, for tests that paste files and images.
import {expect} from 'vitest';
import {newNote, openNoteID, saveNote} from './app-session.js';
import {click, until} from './user.js';

// jsdom's XHR would bypass the device's cookies; this one relays through the page's fetch.
export function relayXHR(window) {
  window.XMLHttpRequest = class {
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
      return this.response?.headers.get(name) ?? null;
    }
    abort() {}
    async send(body) {
      try {
        const bytes = body ? new Uint8Array(await new Response(body).arrayBuffer()) : undefined;
        this.response = await window.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body: bytes,
        });
        this.status = this.response.status;
        this.responseText = await this.response.text();
        if (bytes) this.upload.onprogress?.({loaded: bytes.length});
        this.onload();
      } catch {
        this.onerror();
      }
    }
  };
}

export function paste(document, target, files) {
  const event = new document.defaultView.Event('paste', {bubbles: true, cancelable: true});
  Object.defineProperty(event, 'clipboardData', {
    value: {files, types: ['Files'], getData: () => ''},
  });
  target.dispatchEvent(event);
  return event;
}

// Pastes files; images the page can draw open in the image editor, and are inserted as they are.
export async function pasteAndInsert(document, target, files) {
  paste(document, target, files);
  const drawable = /^image\/(png|jpeg|webp|avif)$/;
  if (!document.defaultView.createImageBitmap || !files.some((file) => drawable.test(file.type)))
    return;
  const modal = document.querySelector('#image-edit-modal');
  await until(() => expect(modal.classList.contains('hidden')).toBe(false));
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(modal.classList.contains('hidden')).toBe(true));
}

// Just enough canvas for the image code: pixels are opaque white, files grow with the area.
// Returns the blobs behind the object URLs the page made.
export function fakeImages(window) {
  relayXHR(window);
  window.Blob = Blob;
  // A drawn file decodes at the size it was drawn; a pasted one at 400 × 300.
  const sizes = new WeakMap();
  window.File = class extends File {
    constructor(parts, name, options) {
      super(parts, name, options);
      if (sizes.has(parts[0])) sizes.set(this, sizes.get(parts[0]));
    }
  };
  window.createImageBitmap = async (blob) => ({
    width: 400,
    height: 300,
    ...sizes.get(blob),
    close() {},
  });
  window.HTMLCanvasElement.prototype.getContext = function () {
    return {
      drawImage() {},
      fillRect() {},
      scale() {},
      translate() {},
      rotate() {},
      getImageData: (x, y, w, h) => ({data: new Uint8ClampedArray(w * h * 4).fill(255)}),
    };
  };
  // A PNG takes a tenth of a byte a pixel; a JPEG, a hundredth.
  window.HTMLCanvasElement.prototype.toBlob = function (done, type) {
    const bytes = (this.width * this.height) / (type === 'image/png' ? 10 : 100);
    const size = Math.round(bytes);
    // A decodable one-pixel JPEG, padded to the simulated canvas size.
    const jpeg = atob(
      '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=',
    );
    const head = type === 'image/jpeg' ? jpeg.slice(0, size) : '';
    const blob = new Blob([latin1(head), 'x'.repeat(size - head.length)], {type});
    sizes.set(blob, {width: this.width, height: this.height});
    done(blob);
  };
  const urls = new Map();
  let made = 0;
  window.URL.createObjectURL = (blob) => {
    const url = `blob:fake/${++made}`;
    urls.set(url, blob);
    return url;
  };
  window.URL.revokeObjectURL = (url) => urls.delete(url);
  return urls;
}

const latin1 = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));

// A saved note with the files pasted at its end, and the IDs they were given.
export async function noteWithFiles(session, text, files) {
  const source = await newNote(session.document, text);
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(session.document, source, files);
  await until(() => expect(source.value).toContain('/assets/'));
  await saveNote(session);
  return {
    id: openNoteID(session),
    assets: [...source.value.matchAll(/\/assets\/([a-z2-7]{26})/g)].map((m) => m[1]),
  };
}

// The page side of the service worker channel: what the app posts, and a way to ask it.
export function workerChannel(window) {
  const channel = new window.EventTarget();
  channel.posted = [];
  channel.controller = {postMessage: (message) => channel.posted.push(message)};
  channel.register = async () => null;
  Object.defineProperty(window.navigator, 'serviceWorker', {value: channel, configurable: true});
  channel.requestKeys = () =>
    new Promise((resolve) => {
      const event = new window.MessageEvent('message', {data: {type: 'vylk-asset-keys-request'}});
      Object.defineProperty(event, 'source', {value: {postMessage: resolve}});
      channel.dispatchEvent(event);
      setTimeout(() => resolve(null), 500);
    });
  return channel;
}

export const vaultHeaders = {'X-Vylk-Vault-Protocol': '1'};

export async function workerReader(session, {fetch = session.fetchImpl} = {}) {
  await import('../internal/web/static/js/core/vault-crypto.js');
  await import('../internal/web/static/js/core/remembered-key.js');
  await import('../internal/web/static/js/core/asset-fetch.js');
  await import('../internal/web/static/js/core/asset-reader.js');
  await import('../internal/web/static/js/core/asset-response-policy.js');
  return globalThis.VylkAssetReader.create({
    indexedDB: session.indexedDB,
    // The devices' fetch takes paths; the worker passes page requests on as they are.
    fetch: (input, options) =>
      fetch(typeof input === 'string' ? input : new URL(input.url).pathname, options),
    clients: {matchAll: async () => []},
    origin: 'http://localhost:8080',
    setTimeout,
  });
}

export async function openWithWorker(session, channel, id, options) {
  const keys = await channel.requestKeys();
  expect(keys).toMatchObject({type: 'vylk-asset-keys', epoch: 1});
  const reader = await workerReader(session, options);
  reader.receive(keys, {type: 'window', url: 'http://localhost:8080/'});
  return reader.respond(new Request(`http://localhost:8080/assets/${id}`), id);
}
