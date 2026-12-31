// A signed-in app against the real server, for tests that navigate and sync.
import {expect, onTestFinished} from 'vitest';
import {IDBFactory, IDBObjectStore} from 'fake-indexeddb';
import {createApp} from './app-harness.js';
import {installAppLifecycle} from './frontend-test-context.js';
import {PASSWORD, device, startServer} from './server-harness.js';
import {click, fill, get, select, until, visible} from './user.js';

export {PASSWORD, startServer};

// Each test is a whole page life against a real server; parallel files share the CPU.
export const track = installAppLifecycle();

export async function json(fetchImpl, path, options = {}) {
  const response = await fetchImpl(path, {
    ...options,
    headers: {'Content-Type': 'application/json', ...options.headers},
    body: options.body && JSON.stringify(options.body),
  });
  expect(response.ok, `${options.method || 'GET'} ${path} -> ${response.status}`).toBe(true);
  return response.status === 204 ? null : response.json();
}

export async function preferences(fetchImpl, values) {
  const current = await json(fetchImpl, '/api/prefs');
  await json(fetchImpl, '/api/prefs', {
    method: 'PATCH',
    headers: {'If-Match': String(current.revision)},
    body: {...current, ...values},
  });
}

// `intercept(path, options, send)` may answer a request itself, hold it, or relay it with
// `send()` and replace what comes back. `startupSync: false` suits launches that cannot sync.
export async function open(
  server,
  {
    url,
    intercept,
    media,
    realMarked,
    realMerge,
    broadcastChannel,
    secureContext,
    signIn = true,
    startupSync = true,
    preferences: prefs,
    setupWindow,
  } = {},
) {
  const signedIn = device(server);
  if (signIn) {
    await json(signedIn, '/api/login', {method: 'POST', body: {password: PASSWORD}});
    // Flows type into the Markdown source unless a test picks another view.
    await preferences(signedIn, {startView: 'editor', ...prefs});
  }
  const requests = [];
  const session = {
    cookies: signedIn.cookies,
    fetchImpl: signedIn,
    requests,
    indexedDB: new IDBFactory(),
  };
  const fetchImpl = async (input, options) => {
    const path = String(input);
    requests.push(path);
    const send = () => signedIn(path, options);
    return intercept ? intercept(path, options, send) : send();
  };
  // Starts the app on this device, or restarts it in place like a page reload.
  session.start = async (url, {startupSync: wait = startupSync} = {}) => {
    // A browser profile keeps localStorage across reloads; each jsdom window starts clean.
    let savedStorage = null;
    if (session.app) {
      const previous = session.app.window.localStorage;
      savedStorage = {};
      for (let index = 0; index < previous.length; index++) {
        const key = previous.key(index);
        savedStorage[key] = previous.getItem(key);
      }
      await session.app.close();
    }
    session.app = track(
      await createApp({
        broadcastChannel,
        events: true,
        fetchImpl,
        idbFactory: session.indexedDB,
        media,
        preferences: {},
        realMarked,
        realMerge,
        secureContext,
        setupWindow,
        storage: savedStorage || {},
        url,
      }),
    );
    await session.app.hooks.init();
    session.document = session.app.window.document;
    // Every startup leaves the boot class behind once the cached screen is interactive.
    await until(() =>
      expect(session.document.querySelector('#app').classList.contains('booting')).toBe(false),
    );
    if (wait) {
      // Act on a settled page: the startup sync has run, as it has by the time a person acts.
      await until(() => expect(requests.some((path) => path.startsWith('/api/sync?'))).toBe(true));
      await session.app.hooks.waitForSyncIdle();
    }
    return session;
  };
  session.reload = (options = {}) => session.start(session.app.window.location.href, options);
  return session.start(url);
}

export async function newNote(document, content) {
  await click(document.querySelector('#new-note-btn'));
  const source = document.querySelector('#note-content');
  await until(() => expect(visible(source)).toBe(true));
  if (content !== undefined) fill(source, content);
  return source;
}

export async function renameNote(document, title) {
  await click(document.querySelector('#note-options-btn'));
  const input = document.querySelector('#note-options-title');
  await until(() => expect(visible(input)).toBe(true));
  fill(input, title);
  await click(document.querySelector('#note-options-save'));
  await until(() =>
    expect(document.querySelector('#note-options-modal').classList).toContain('hidden'),
  );
}

export async function saveNote(session) {
  const {window} = session.app;
  window.document.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await until(() => expect(session.app.window.location.pathname).toMatch(/^\/[A-Za-z0-9_-]+$/));
}

// No sync running or waiting on its short start timer: what a person sees a moment later.
export async function syncSettled(app) {
  do {
    await until(() => expect(app.hooks.syncScheduled()).toBe(false));
    await app.hooks.waitForSyncIdle();
  } while (app.hooks.syncScheduled());
}

export const synced = (document) =>
  until(() => expect(document.querySelector('#sync-status').dataset.state).toBe('online'));

export const toasts = (document) =>
  [...document.querySelectorAll('#toast-region .toast')]
    .map((toast) => toast.textContent)
    .join(' ');

export const openNoteID = (session) => session.app.window.location.pathname.slice(1);

// The local copy another tab would read.
export async function storedNote(indexedDB, noteID) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const get = db.transaction('notes', 'readonly').objectStore('notes').get(noteID);
    return await new Promise((resolve) => {
      get.onsuccess = () => resolve(get.result);
    });
  } finally {
    db.close();
  }
}

// Another device saving the note the page has open.
export async function saveRemote(fetchImpl, noteID, content) {
  const current = await json(fetchImpl, `/api/notes/${noteID}`);
  return json(fetchImpl, '/api/notes', {
    method: 'POST',
    body: {
      id: current.id,
      title: current.title,
      tags: current.tags,
      content,
      base_revision: current.revision,
    },
  });
}

// The signal a browser page gets when the network goes away and comes back.
export function setOffline(app, offline) {
  Object.defineProperty(app.window.navigator, 'onLine', {configurable: true, value: !offline});
  app.window.dispatchEvent(new app.window.Event(offline ? 'offline' : 'online'));
}

// Another signed-in device of the same person.
export async function otherDevice(server) {
  const fetchImpl = device(server);
  await json(fetchImpl, '/api/login', {method: 'POST', body: {password: PASSWORD}});
  return fetchImpl;
}

// Another tab of the session's browser: the same database, settings and tab channel. Both tabs
// need `broadcastChannel`; `requests` collects what the new tab sends.
export async function openTab(session, {requests = [], ...options} = {}) {
  const {localStorage, location} = session.app.window;
  const app = track(
    await createApp({
      events: true,
      preferences: JSON.parse(localStorage.getItem('vylk-prefs')),
      idbFactory: session.indexedDB,
      fetchImpl: (path, init) => {
        requests.push(String(path));
        return session.fetchImpl(path, init);
      },
      url: location.href,
      setupWindow: (window) =>
        Object.defineProperty(window, 'localStorage', {value: localStorage, configurable: true}),
      ...options,
    }),
  );
  await app.hooks.init();
  await syncSettled(app);
  return app;
}

// A tab channel whose instances the test closes with `closeAll()`.
export function tabChannel() {
  const open = new Set();
  return class extends BroadcastChannel {
    constructor(name) {
      super(name);
      this.unref?.();
      open.add(this);
    }
    static closeAll() {
      for (const channel of open) channel.close();
      open.clear();
    }
  };
}

// Fails every write of a note that matches, as a full disk does, until `freeSpace()`.
export function failNoteWrites(matches) {
  const {put} = IDBObjectStore.prototype;
  let failures = 0;
  const freeSpace = () => {
    IDBObjectStore.prototype.put = put;
  };
  IDBObjectStore.prototype.put = function (value, ...rest) {
    if (this.name !== 'notes' || !matches(value)) return put.call(this, value, ...rest);
    failures++;
    throw new DOMException('No space left', 'QuotaExceededError');
  };
  onTestFinished(freeSpace);
  return {freeSpace, failures: () => failures};
}

export async function backToNotes(document) {
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
}

export async function openFromList(session, id) {
  await click(() => session.document.querySelector(`.note-item[data-id="${id}"]`));
  await until(() => expect(openNoteID(session)).toBe(id));
}

export async function stopAutomaticSync({document, app}) {
  const inEditor = document.querySelector('#editor-prefs-btn');
  await click(visible(inEditor) ? inEditor : document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-editor'));
  const mode = document.querySelector('#pref-sync-mode');
  select(mode, 'manual');
  const warning = await until(() => get(document, 'dialog', 'Turn off automatic sync?'));
  await click(get(warning, 'button', 'Turn off sync'));
  await until(() => expect(mode.value).toBe('manual'));
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(document.querySelector('#prefs-modal'))).toBe(false));
  await syncSettled(app);
}
