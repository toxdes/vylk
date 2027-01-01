import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {indexedDB, IDBKeyRange} from 'fake-indexeddb';
import {vi} from 'vitest';
import {profileCaches} from './cache-storage.js';
import {markOperationAttempted} from './offline-store-fixture.js';
import {reflectContentEditable, shell, shellScripts} from './zen-scripts.js';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const staticDirectory = path.join(testDirectory, '..', 'internal', 'web', 'static');

// The app loads its ES modules with import('/js/...'). Each is bundled once and evaluated
// inside the test's window, so it shares that window's globals like the browser copy does.
const moduleScripts = new Map();
function moduleScript(urlPath) {
  if (!moduleScripts.has(urlPath))
    moduleScripts.set(
      urlPath,
      buildSync({
        entryPoints: [path.join(staticDirectory, urlPath)],
        bundle: true,
        format: 'iife',
        globalName: '__vylkModule',
        write: false,
      }).outputFiles[0].text,
    );
  return moduleScripts.get(urlPath);
}
const moduleImport = /\bimport\('(\/js\/[^']+\.js)'\)/g;
const scripts = new Map(
  [...shellScripts, 'vendor/temml.min.js'].map((file) => [
    file,
    fs.readFileSync(path.join(staticDirectory, file), 'utf8'),
  ]),
);
const appSource = scripts.get('js/app.js');

const testHookSource = `
globalThis.__vylkTestHooks = {
  saveCurrentNote,
  queueOperation,
  flushPendingChanges,
  saveLocalNoteAndQueue,
  toggleNotePin,
  getNoteSummaries,
  pendingOperations,
  markOperationAttempted: id => window.__vylkTestFixtures.markOperationAttempted(offlineStore, id),
  removePendingOperationIfIdentityMatches,
  withSyncLeadership,
  registerServiceWorker,
  acknowledgeCompactedOperation,
  applySyncAcknowledgement,
  applyRemoteSnapshot: remoteNotes.applySnapshot,
  removeLocalNoteAndSupersede,
  savePref,
  applyFonts: appearance.applyFonts,
  loadPrefs,
  applyRemoteChangePage: remoteNotes.applyChangePage,
  getLocalNote,
  getOfflineDatabaseInfo: async () => {
    const db = await offlineStore.openOfflineDB();
    return {
      version: db.version,
      queueIndexes: [...db.transaction('queue', 'readonly').objectStore('queue').indexNames],
    };
  },
  getOfflineState,
  setOfflineState: offlineStore.setOfflineState,
  api,
  cancelActiveSyncRequests,
  scheduleSync,
  syncNow,
  handleServerChangeEvent: serverEventClient.handleChange,
  putLocalNote,
  init,
  inspectDataset: config => datasetSwitch.inspect(config),
  verifyPeerDataset,
  verifyPeerSession,
  lockRevokedSession,
  restoreRoute,
  getState: () => ({
    currentNoteId,
    currentRevision,
    currentBaseRevision,
    isDirty,
    savedSnapshot: {...savedSnapshot},
    editorSessionGeneration,
  }),
  setEditorState(state = {}) {
    editorSessionGeneration++;
    currentNoteId = state.id ?? null;
    currentRevision = state.revision ?? 0;
    currentBaseRevision = state.baseRevision ?? null;
    isDirty = state.dirty ?? false;
    savedSnapshot = {...(state.savedSnapshot || {title: '', tags: '', content: ''})};
    $('#note-title').value = state.title ?? savedSnapshot.title ?? '';
    tagInput.setValue(state.tags ?? savedSnapshot.tags ?? '');
    setEditorSourceValue(state.content ?? savedSnapshot.content ?? '');
  },
  markDirty,
  showNoteInEditor,
  lockVault: () => vaultSession.lock(),
  updatePreview,
  setPanelState,
  executeShortcutCommand,
  getShortcutBinding: id => shortcutController.bindingFor(shortcutController.commandsByID.get(id)),
  getShortcutPrefix: shortcutController.prefixBinding,
  shortcutCommands: () => shortcutController.commands.map(command => command.id),
  setInteractiveSourceLocked,
  getInteractivePreviewState: () => ({
    pending: Boolean(previewDrag.active()),
    dragging: Boolean(previewDrag.active()?.armed),
    sourceLocked: interactivePreviewSession.locked(),
    ghostTransform: previewDrag.active()?.ghost?.style.transform || '',
    outside: document.documentElement.classList.contains('preview-drag-outside'),
  }),
  highlightBlock: previewHighlighter.highlight,
  closeDatabase: closeOfflineDatabaseConnection,
  assets: assetService,
  zenEditor: () => editorSource.zenEditor(),
  cancelScheduledSave: noteSaver.cancelScheduled,
  hasPendingSave: noteSaver.hasPendingSave,
  cancelScheduledSync: syncCoordinator.cancelScheduled,
  waitForSyncIdle: syncCoordinator.waitForIdle,
  syncScheduled: syncCoordinator.scheduled,
  waitForPreferenceIdle: window.__vylkTestFixtures.waitForPreferences,
};
`;

const testHookMarker = '/* __VYLK_TEST_HOOKS__ */\n  init();';

function response(status, body = '') {
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: status === 404 ? 'Not Found' : status === 503 ? 'Service Unavailable' : 'OK',
    text: async () => body,
    json: async () => (typeof body === 'string' ? JSON.parse(body || '{}') : body),
  };
}

async function defaultFetch(path, options = {}) {
  const value = String(path);
  if (value.startsWith('/api/sync?'))
    return response(200, {changes: [], nextSequence: 0, hasMore: false});
  if (value === '/api/vault/bootstrap') return response(200, {mode: 'legacy'});
  if (value.startsWith('/api/assets?'))
    return response(200, {sequence: 0, assets: [], deleted: [], max_size: 100 << 20});
  if (value === '/api/sync/push') {
    const request = JSON.parse(options.body || '{}');
    const operations = Array.isArray(request.operations) ? request.operations : [];
    return response(200, {
      acknowledged: operations.map((operation) => ({
        client_sequence: operation.client_sequence,
        op_id: operation.op_id,
        status: 'applied',
        revision: Number(operation.base_revision || 0) + 1,
      })),
      expected_sequence: operations.at(-1)?.client_sequence + 1 || 1,
    });
  }
  return response(200, '{}');
}

export async function deleteOfflineDatabase() {
  for (const name of ['vylk-offline', 'vylk-assets'])
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error(`${name} test database is blocked`));
    });
}

// jsdom has no EventSource. This one streams through the window's fetch, so server
// events reach the app the way they do in a browser (without reconnects).
function installEventSource(window, sources) {
  window.EventSource = class EventSource extends window.EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.onopen = this.onmessage = this.onerror = null;
      this.abort = new window.AbortController();
      sources.add(this);
      void this.stream();
    }

    async stream() {
      try {
        const response = await window.fetch(this.url, {
          headers: {Accept: 'text/event-stream'},
          signal: this.abort.signal,
        });
        if (!response.ok) throw new Error(`event stream ${response.status}`);
        this.readyState = 1;
        this.emit(new window.Event('open'));
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, {stream: true}).replaceAll('\r\n', '\n');
          for (let end; (end = buffer.indexOf('\n\n')) >= 0;) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            let type = 'message';
            const data = [];
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) type = line.slice(6).trim();
              else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            if (data.length) this.emit(new window.MessageEvent(type, {data: data.join('\n')}));
          }
        }
      } catch {
        // Closed, aborted or refused: all end the stream.
      }
      if (this.readyState === 2) return;
      this.readyState = 2;
      sources.delete(this);
      this.emit(new window.Event('error'));
    }

    emit(event) {
      this.dispatchEvent(event);
      this[`on${event.type}`]?.call(this, event);
    }

    close() {
      this.readyState = 2;
      sources.delete(this);
      this.abort.abort();
    }
  };
}

export async function createApp({
  broadcastChannel = null,
  // Server events over /api/events; only a real server serves them.
  events = false,
  deferredSave = false,
  deferredSyncCompletion = false,
  fetchImpl = defaultFetch,
  // Each browser profile has its own IndexedDB; tests that model two devices pass one each.
  idbFactory = indexedDB,
  url = 'http://localhost:8080/',
  // Media queries the window matches, e.g. (query) => query.includes('max-width: 640px').
  media = () => false,
  serviceWorker = null,
  realMarked = false,
  realMerge = false,
  // A page on plain HTTP: the vault refuses to set up or unlock without HTTPS.
  secureContext = true,
  // jsdom lacks platform APIs (Web Crypto, workers); a test may install them here.
  setupWindow = null,
  // Entries a browser profile already holds when the page's scripts start.
  storage = {},
  preferences = {
    startView: 'split',
    hideSaveButton: false,
    interactivePreview: false,
    zenFontFamily: 'system-monospace',
    zenFontFamilyGoogle: false,
    zenFontSize: '1rem',
    zenWordCount: false,
  },
} = {}) {
  const dom = new JSDOM(shell, {
    url,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const {window} = dom;
  // jsdom cannot reload; it reports each try.
  let reloads = 0;
  dom.virtualConsole.on('jsdomError', (error) => {
    if (error.message.includes('navigation')) reloads++;
  });
  window.Response ??= Response;
  if (secureContext) window.caches = profileCaches(idbFactory);
  if (setupWindow) await setupWindow(window);
  // jsdom's selector engine walks the whole tree for '#id'; its getElementById is indexed.
  // Plain id lookups dominate app startup, so route them through the index.
  const plainID = /^#[A-Za-z][\w-]*$/;
  const querySelector = window.Document.prototype.querySelector;
  window.Document.prototype.querySelector = function (selector) {
    return plainID.test(selector)
      ? this.getElementById(selector.slice(1))
      : querySelector.call(this, selector);
  };
  // Existing interaction tests exercise an explicit split-view setup, not
  // first-run policy. Pass preferences: {} to exercise production defaults.
  window.localStorage.setItem('vylk-prefs', JSON.stringify(preferences));
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  // JSDOM omits this browser property; its localhost test origin is trustworthy.
  Object.defineProperty(window, 'isSecureContext', {configurable: true, value: secureContext});
  if (secureContext)
    Object.defineProperty(window.crypto, 'subtle', {
      configurable: true,
      value: globalThis.crypto.subtle,
    });
  const preferenceTasks = new Set();
  window.__vylkTestFixtures = {
    markOperationAttempted,
    waitForPreferences: async () => {
      while (preferenceTasks.size) await Promise.allSettled([...preferenceTasks]);
    },
  };
  window.indexedDB = idbFactory;
  window.IDBKeyRange = IDBKeyRange;
  window.TextEncoder = TextEncoder;
  window.TextDecoder = TextDecoder;
  // Like a page unload, teardown leaves requests unanswered: a real server can still be
  // replying, and the app must not act on it after the test has moved on.
  let unloaded = false;
  const unanswered = new Promise(() => {});
  window.fetch = async (...args) => {
    if (unloaded) return unanswered;
    const result = await fetchImpl(...args);
    return unloaded ? unanswered : result;
  };
  if (broadcastChannel) window.BroadcastChannel = broadcastChannel;
  // jsdom has no named form properties; browsers expose each named control on its form.
  for (const form of window.document.querySelectorAll('form')) {
    for (const control of form.querySelectorAll('[name]')) {
      const name = control.getAttribute('name');
      if (!name || name in form) continue;
      Object.defineProperty(form, name, {
        configurable: true,
        get: () => form.elements.namedItem(name),
      });
    }
  }
  reflectContentEditable(window);
  // jsdom collapses the document selection when focus moves; a browser keeps a text
  // selection that lives in a contenteditable.
  const focusElement = window.HTMLElement.prototype.focus;
  window.HTMLElement.prototype.focus = function (options) {
    const selection = window.getSelection();
    const saved = selection?.rangeCount
      ? {
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
        }
      : null;
    focusElement.call(this, options);
    const edited =
      saved?.anchorNode?.parentElement?.closest?.('[contenteditable="true"]') ||
      (this.getAttribute('contenteditable') === 'true' && this.contains(saved?.anchorNode));
    if (edited && saved.anchorNode.isConnected)
      selection.setBaseAndExtent(
        saved.anchorNode,
        saved.anchorOffset,
        saved.focusNode,
        saved.focusOffset,
      );
  };
  const eventSources = new Set();
  if (events) installEventSource(window, eventSources);
  if (serviceWorker)
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: serviceWorker,
      configurable: true,
    });
  for (const [file, source] of scripts) {
    if (file === 'js/app.js' || (!realMerge && file === 'js/editor/merge.js')) continue;
    window.eval(source);
  }
  // Observe asynchronous preference work in the fixture, without shipping
  // test lifecycle bookkeeping in the application.
  for (const [module, methods] of [
    [window.VylkPreferencesStore, ['save', 'saveMany']],
    [window.VylkAppearance, ['applyFonts']],
  ]) {
    const create = module.create;
    module.create = (options) => {
      const instance = create(options);
      for (const method of methods) {
        const original = instance[method];
        instance[method] = (...args) => {
          const task = Promise.resolve(original(...args));
          preferenceTasks.add(task);
          void task.then(
            () => preferenceTasks.delete(task),
            () => preferenceTasks.delete(task),
          );
          return task;
        };
      }
      return instance;
    };
  }
  if (!realMarked) window.marked = {...window.marked, parse: () => ''};
  const mediaListeners = new Set();
  window.matchMedia = (query) => ({
    get matches() {
      return media(query);
    },
    media: query,
    addEventListener: (_, listener) => mediaListeners.add(listener),
    removeEventListener: (_, listener) => mediaListeners.delete(listener),
  });
  window.__vylkImport = async (urlPath) => {
    window.eval(moduleScript(urlPath));
    const module = window.__vylkModule;
    delete window.__vylkModule;
    return module;
  };
  // jsdom has no native undo history for textareas.
  window.document.queryCommandEnabled ??= () => false;
  // jsdom has no layout, so size and visibility observers never fire.
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Nor can a range measure itself; the app anchors its selection affordance from one.
  window.Range.prototype.getBoundingClientRect ??= () => ({
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    toJSON() {},
  });
  window.Range.prototype.getClientRects ??= () => [];
  window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  window.scrollTo = () => {};
  Object.defineProperty(window.document, 'fonts', {
    value: {load: async () => [{}], addEventListener() {}, removeEventListener() {}},
    configurable: true,
  });
  // JSDOM does not download stylesheets. Resolve the first-run font locally;
  // custom-font tests still control their own stylesheet load/error events.
  const defaultFontObserver = new window.MutationObserver((records) => {
    for (const record of records) {
      for (const element of record.addedNodes) {
        if (element.dataset?.vylkFont === 'Inter') {
          element.dispatchEvent(new window.Event('load'));
        }
      }
    }
  });
  defaultFontObserver.observe(window.document.head, {childList: true});

  let resolveFirstSaveStarted;
  let releaseFirstSave;
  const firstSaveStarted = new Promise((resolve) => {
    resolveFirstSaveStarted = resolve;
  });
  const firstSaveGate = new Promise((resolve) => {
    releaseFirstSave = resolve;
  });
  const saveCalls = [];
  if (deferredSave) {
    const createSaver = window.VylkNoteSaver.create;
    window.VylkNoteSaver.create = (options) =>
      createSaver({
        ...options,
        persistLocalNote: async (note, operation) => {
          saveCalls.push({note: structuredClone(note), operation: structuredClone(operation)});
          if (saveCalls.length === 1) {
            resolveFirstSaveStarted();
            await firstSaveGate;
          }
        },
      });
  }

  let resolveSyncCompletionStarted;
  let releaseSyncCompletion;
  const syncCompletionStarted = new Promise((resolve) => {
    resolveSyncCompletionStarted = resolve;
  });
  const syncCompletionGate = new Promise((resolve) => {
    releaseSyncCompletion = resolve;
  });
  let syncCompletionCalls = 0;
  if (deferredSyncCompletion) {
    const createLeadership = window.VylkSyncLeadership.create;
    window.VylkSyncLeadership.create = (options) => {
      const leadership = createLeadership(options);
      return {
        run: async (...args) => {
          const result = await leadership.run(...args);
          if (++syncCompletionCalls === 1) {
            resolveSyncCompletionStarted();
            await syncCompletionGate;
          }
          return result;
        },
      };
    };
  }

  if (!appSource.includes(testHookMarker)) throw new Error('app test hook marker was not found');
  const source = appSource
    .replace(testHookMarker, testHookSource)
    .replace(moduleImport, "window.__vylkImport('$1')");
  if (source.includes('import('))
    throw new Error('app.js has a module import the harness does not route');
  window.eval(source);

  let closing;
  return {
    window,
    hooks: window.__vylkTestHooks,
    reloads: () => reloads,
    // Tells the app that `media` answers differently now, as resizing the window does.
    mediaChanged: () => mediaListeners.forEach((listener) => listener({})),
    saveCalls,
    firstSaveStarted,
    releaseFirstSave,
    syncCompletionStarted,
    releaseSyncCompletion,
    // A reload closes the app before the test's teardown does.
    close: () => (closing ??= unload()),
  };

  async function unload() {
    defaultFontObserver.disconnect();
    window.__vylkTestHooks.cancelScheduledSave();
    await vi.waitFor(
      () => {
        if (window.__vylkTestHooks.hasPendingSave()) throw new Error('Note save is still pending');
      },
      {timeout: 5000},
    );
    window.__vylkTestHooks.cancelScheduledSync();
    window.__vylkTestHooks.cancelActiveSyncRequests();
    await window.__vylkTestHooks.waitForPreferenceIdle();
    // Preference writes can schedule sync while teardown is awaiting them.
    window.__vylkTestHooks.cancelScheduledSync();
    await window.__vylkTestHooks.waitForSyncIdle();
    window.__vylkTestHooks.cancelScheduledSync();
    unloaded = true;
    for (const source of eventSources) source.close();
    await window.__vylkTestHooks.closeDatabase();
    window.close();
  }
}

export {response};
