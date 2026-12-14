import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {indexedDB, IDBKeyRange} from 'fake-indexeddb';
import {vi} from 'vitest';
import {markOperationAttempted} from './offline-store-fixture.js';
import {zenScripts} from './zen-scripts.js';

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
const appSource = fs.readFileSync(path.join(staticDirectory, 'js', 'app.js'), 'utf8');
const themesSource = fs.readFileSync(path.join(staticDirectory, 'js', 'ui', 'themes.js'), 'utf8');
const dashboardSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'dashboard.js'),
  'utf8',
);
const dashboardControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'dashboard-controller.js'),
  'utf8',
);
const deviceStateSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'device-state.js'),
  'utf8',
);
const tagColorsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'tag-colors.js'),
  'utf8',
);
const tagSources = ['tags.js', 'tag-input.js', 'tag-manager.js'].map((file) =>
  fs.readFileSync(path.join(staticDirectory, 'js', 'ui', file), 'utf8'),
);
const authSource = fs.readFileSync(path.join(staticDirectory, 'js', 'ui', 'auth.js'), 'utf8');
const motionSource = fs.readFileSync(path.join(staticDirectory, 'js', 'core', 'motion.js'), 'utf8');
const datasetSwitchSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'dataset-switch.js'),
  'utf8',
);
const devicesSource = fs.readFileSync(path.join(staticDirectory, 'js', 'ui', 'devices.js'), 'utf8');
const recoveryEntrySource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'recovery-entry.js'),
  'utf8',
);
const labeledInputSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'labeled-input.js'),
  'utf8',
);
const preferencesSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'preferences.js'),
  'utf8',
);
const preferencesDialogSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'preferences-dialog.js'),
  'utf8',
);
const preferencesStoreSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'preferences-store.js'),
  'utf8',
);
const appearanceSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'appearance.js'),
  'utf8',
);
const modalSource = fs.readFileSync(path.join(staticDirectory, 'js', 'ui', 'modal.js'), 'utf8');
const errorsSource = fs.readFileSync(path.join(staticDirectory, 'js', 'ui', 'errors.js'), 'utf8');
const conflictResolverSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'conflict-resolver.js'),
  'utf8',
);
const feedbackSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'feedback.js'),
  'utf8',
);
const viewSwitchSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'view-switch.js'),
  'utf8',
);
const panelControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'panel-controller.js'),
  'utf8',
);
const navigationControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'navigation-controller.js'),
  'utf8',
);
const markedSource = fs.readFileSync(path.join(staticDirectory, 'vendor', 'marked.min.js'), 'utf8');
const temmlSource = fs.readFileSync(path.join(staticDirectory, 'vendor', 'temml.min.js'), 'utf8');
const mathRenderSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'math-render.js'),
  'utf8',
);
const mergeSource = fs.readFileSync(path.join(staticDirectory, 'js', 'editor', 'merge.js'), 'utf8');
const httpSource = fs.readFileSync(path.join(staticDirectory, 'js', 'core', 'http.js'), 'utf8');
const apiClientSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'api-client.js'),
  'utf8',
);
const routesSource = fs.readFileSync(path.join(staticDirectory, 'js', 'core', 'routes.js'), 'utf8');
const indexedDBSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'indexeddb.js'),
  'utf8',
);
const noteSummarySource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'note-summary.js'),
  'utf8',
);
const offlineStoreSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'offline-store.js'),
  'utf8',
);
const vaultCryptoSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'vault-crypto.js'),
  'utf8',
);
const vaultLocalSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'vault-local.js'),
  'utf8',
);
const vaultSessionSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'vault-session.js'),
  'utf8',
);
const vaultSetupSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'vault-setup.js'),
  'utf8',
);
const encryptionStatusSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'ui', 'encryption-status.js'),
  'utf8',
);
const syncBatchSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'core', 'sync-batch.js'),
  'utf8',
);
const serverEventsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'server-events.js'),
  'utf8',
);
const conflictActionsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'conflict-actions.js'),
  'utf8',
);
const compactedOperationsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'compacted-operations.js'),
  'utf8',
);
const conflictWorkflowSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'conflict-workflow.js'),
  'utf8',
);
const acknowledgementsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'acknowledgements.js'),
  'utf8',
);
const syncPusherSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'pusher.js'),
  'utf8',
);
const preferenceConflictsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'preference-conflicts.js'),
  'utf8',
);
const syncLeadershipSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'leadership.js'),
  'utf8',
);
const remoteNotesSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'remote-notes.js'),
  'utf8',
);
const syncCoordinatorSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'sync', 'coordinator.js'),
  'utf8',
);
const interactivePreviewSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'interactive-preview.js'),
  'utf8',
);
const interactivePreviewSessionSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'interactive-preview-session.js'),
  'utf8',
);
const previewContentSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-content.js'),
  'utf8',
);
const previewMarkdownSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-markdown.js'),
  'utf8',
);
const previewDOMSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-dom.js'),
  'utf8',
);
const previewNavigationSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-navigation.js'),
  'utf8',
);
const previewWorkerClientSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-worker-client.js'),
  'utf8',
);
const previewHighlighterSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-highlighter.js'),
  'utf8',
);
const previewRendererSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-renderer.js'),
  'utf8',
);
const previewDecorationSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-decoration.js'),
  'utf8',
);
const previewModelSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-model.js'),
  'utf8',
);
const previewDragLayoutSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-drag-layout.js'),
  'utf8',
);
const previewDragControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'preview-drag-controller.js'),
  'utf8',
);
const markdownFormattingSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'markdown-formatting.js'),
  'utf8',
);
const noteSaverSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'note-saver.js'),
  'utf8',
);
const shortcutsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'shortcuts.js'),
  'utf8',
);
const shortcutControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'shortcut-controller.js'),
  'utf8',
);
const defaultCommandsSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'default-commands.js'),
  'utf8',
);
const editorSourceAdapterSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'source-adapter.js'),
  'utf8',
);
const zenOverlaysSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'zen-overlays.js'),
  'utf8',
);
const caretControllerSource = fs.readFileSync(
  path.join(staticDirectory, 'js', 'editor', 'caret-controller.js'),
  'utf8',
);

const testHookSource = `
globalThis.__vylkTestHooks = {
  saveCurrentNote,
  queueOperation,
  flushPendingChanges,
  quarantineQueueOperation,
  saveLocalNoteAndQueue,
  toggleNotePin,
  getNoteSummaries,
  pendingOperations,
  pendingOperationsForNote,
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
  undoInteractivePreview,
  setInteractiveSourceLocked,
  getInteractivePreviewState: () => ({
    pending: Boolean(previewDrag.active()),
    dragging: Boolean(previewDrag.active()?.armed),
    sourceLocked: interactivePreviewSession.locked(),
    ghostTransform: previewDrag.active()?.ghost?.style.transform || '',
    outside: document.documentElement.classList.contains('preview-drag-outside'),
  }),
  previewAutoScrollDelta: previewDragLayout.autoScrollDelta,
  highlightBlock: previewHighlighter.highlight,
  calculatePreviewScrollAdjustment: previewNavigation.scrollAdjustment,
  closeDatabase: closeOfflineDatabaseConnection,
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
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('vylk-offline');
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('offline test database is blocked'));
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
  const dom = new JSDOM(fs.readFileSync(path.join(staticDirectory, 'index.html'), 'utf8'), {
    url,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const {window} = dom;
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
  // jsdom stores `contentEditable` as a plain property and does not reflect it to the
  // attribute that makes an element focusable. Browsers reflect it.
  if (!Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'contentEditable')) {
    Object.defineProperty(window.HTMLElement.prototype, 'contentEditable', {
      configurable: true,
      get() {
        return this.getAttribute('contenteditable') ?? 'inherit';
      },
      set(value) {
        this.setAttribute('contenteditable', String(value));
      },
    });
  }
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
  window.eval(themesSource);
  window.eval(motionSource);
  window.eval(httpSource);
  window.eval(apiClientSource);
  window.eval(routesSource);
  window.eval(indexedDBSource);
  window.eval(noteSummarySource);
  window.eval(offlineStoreSource);
  window.eval(vaultCryptoSource);
  window.eval(vaultLocalSource);
  window.eval(vaultSessionSource);
  window.eval(datasetSwitchSource);
  window.eval(syncBatchSource);
  window.eval(serverEventsSource);
  window.eval(conflictActionsSource);
  window.eval(compactedOperationsSource);
  window.eval(conflictWorkflowSource);
  window.eval(acknowledgementsSource);
  window.eval(syncPusherSource);
  window.eval(preferenceConflictsSource);
  window.eval(syncLeadershipSource);
  window.eval(remoteNotesSource);
  window.eval(syncCoordinatorSource);
  window.eval(mathRenderSource);
  window.eval(previewMarkdownSource);
  window.eval(previewContentSource);
  window.eval(previewDOMSource);
  window.eval(previewNavigationSource);
  window.eval(previewHighlighterSource);
  window.eval(previewWorkerClientSource);
  window.eval(previewRendererSource);
  window.eval(previewDecorationSource);
  window.eval(previewModelSource);
  window.eval(previewDragLayoutSource);
  window.eval(previewDragControllerSource);
  window.eval(interactivePreviewSource);
  window.eval(interactivePreviewSessionSource);
  window.eval(markdownFormattingSource);
  window.eval(noteSaverSource);
  window.eval(shortcutsSource);
  window.eval(shortcutControllerSource);
  window.eval(defaultCommandsSource);
  window.eval(
    fs.readFileSync(path.join(staticDirectory, 'js', 'editor', 'markdown-links.js'), 'utf8'),
  );
  for (const script of zenScripts)
    window.eval(fs.readFileSync(path.join(staticDirectory, script), 'utf8'));
  window.eval(editorSourceAdapterSource);
  window.eval(zenOverlaysSource);
  window.eval(caretControllerSource);
  window.eval(dashboardSource);
  window.eval(dashboardControllerSource);
  window.eval(deviceStateSource);
  window.eval(tagColorsSource);
  tagSources.forEach((source) => window.eval(source));
  window.eval(recoveryEntrySource);
  window.eval(authSource);
  window.eval(devicesSource);
  window.eval(labeledInputSource);
  window.eval(vaultSetupSource);
  window.eval(encryptionStatusSource);
  window.eval(preferencesSource);
  window.eval(preferencesDialogSource);
  window.eval(preferencesStoreSource);
  window.eval(appearanceSource);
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
  window.eval(modalSource);
  window.eval(errorsSource);
  window.eval(conflictResolverSource);
  window.eval(feedbackSource);
  window.eval(viewSwitchSource);
  window.eval(panelControllerSource);
  window.eval(navigationControllerSource);
  if (realMerge) window.eval(mergeSource);
  window.eval(markedSource);
  window.eval(temmlSource);
  if (!realMarked) window.marked = {...window.marked, parse: () => ''};
  window.matchMedia = (query) => ({
    matches: media(query),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  window.__vylkImport = async (urlPath) => {
    window.eval(moduleScript(urlPath));
    const module = window.__vylkModule;
    delete window.__vylkModule;
    return module;
  };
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
