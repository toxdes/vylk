// A signed-in app against the real server, for tests that navigate and sync.
import {expect} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {createApp} from './app-harness.js';
import {installAppLifecycle} from './frontend-test-context.js';
import {PASSWORD, device, startServer} from './server-harness.js';
import {click, fill, until, visible} from './user.js';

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
