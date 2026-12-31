import {describe, expect, test, vi} from 'vitest';
import {IDBObjectStore} from 'fake-indexeddb';
import {createApp, response} from './app-harness.js';
import {installAppLifecycle} from './frontend-test-context.js';

const track = installAppLifecycle();

function peerChannel() {
  let receive;
  return {
    channel: class {
      addEventListener(type, listener) {
        if (type === 'message') receive = listener;
      }
      postMessage() {}
      close() {}
    },
    send: (data) => receive({data: {...data, sender: 'another-tab'}}),
  };
}

describe('typed API outcomes', () => {
  test('preserves server status, stable code, and retry policy', async () => {
    const app = track(
      await createApp({
        fetchImpl: async () =>
          response(409, JSON.stringify({error: 'note changed', code: 'note_revision_conflict'})),
      }),
    );
    app.window.console.error = () => {};

    await expect(app.hooks.api('/api/notes/note-a')).rejects.toMatchObject({
      kind: 'http',
      responseStatus: 409,
      code: 'note_revision_conflict',
      retryable: false,
    });
  });

  test('classifies transport failures separately from HTTP errors', async () => {
    const app = track(
      await createApp({
        fetchImpl: async () => {
          throw new TypeError('network unavailable');
        },
      }),
    );
    app.window.console.error = () => {};

    await expect(app.hooks.api('/api/check')).rejects.toMatchObject({
      kind: 'network',
      responseStatus: 0,
      retryable: true,
    });
  });
});

describe('cross-tab session notifications', () => {
  test('local sign-out locks peer tabs without trusting their still-valid cookie', async () => {
    const requests = [];
    const peer = peerChannel();
    const app = track(
      await createApp({
        broadcastChannel: peer.channel,
        fetchImpl: async (path) => {
          requests.push(path);
          return response(200, {ok: true});
        },
      }),
    );
    await app.hooks.restoreRoute({fetchRemote: false});
    peer.send({type: 'local-signout'});
    await app.hooks.lockRevokedSession(false);
    expect(app.window.document.querySelector('#login-screen').classList.contains('hidden')).toBe(
      false,
    );
    expect(requests).not.toContain('/api/check');
  });

  test('local sign-out survives reload even while the server cookie remains valid', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          requests.push(path);
          return response(200, {mode: 'legacy', instance_id: 'current'});
        },
      }),
    );
    app.window.localStorage.setItem('vylk-local-signout', '1');
    await app.hooks.init();
    expect(requests).toEqual(['/api/vault/bootstrap']);
    expect(app.window.document.querySelector('#login-screen').classList.contains('hidden')).toBe(
      false,
    );
    expect(app.window.document.querySelector('#dashboard').classList.contains('hidden')).toBe(true);
  });

  test('a new-session lock is not swallowed by a superseded pending lock', async () => {
    const app = track(await createApp({fetchImpl: async () => response(200, {ok: true})}));
    await app.hooks.restoreRoute({fetchRemote: false});
    const oldLock = app.hooks.lockRevokedSession(false);
    // Starting sign-in advances the revision synchronously, before old cleanup.
    const login = app.hooks.api('/api/login', {method: 'POST', body: '{}'});
    const currentLock = app.hooks.lockRevokedSession(false);
    expect(currentLock).not.toBe(oldLock);
    expect(app.hooks.lockRevokedSession(false)).toBe(currentLock);
    await Promise.all([login, oldLock, currentLock]);
    expect(app.window.document.querySelector('#login-screen').classList.contains('hidden')).toBe(
      false,
    );
  });

  test('a start without a session asks for the vault settings once', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          requests.push(path);
          return path === '/api/check'
            ? response(401, {error: 'unauthorized'})
            : response(200, {mode: 'legacy', instance_id: 'current'});
        },
      }),
    );
    await app.hooks.init();
    expect(app.window.document.querySelector('#login-screen').classList.contains('hidden')).toBe(
      false,
    );
    expect(requests).toEqual(['/api/vault/bootstrap', '/api/check']);
  });

  test('a superseded pending lock cannot replace the new session with sign-in', async () => {
    const app = track(await createApp({fetchImpl: async () => response(200, {ok: true})}));
    await app.hooks.restoreRoute({fetchRemote: false});
    const oldLock = app.hooks.lockRevokedSession(false);
    await app.hooks.api('/api/login', {method: 'POST', body: '{}'});
    await oldLock;
    expect(app.window.document.querySelector('#dashboard').classList.contains('hidden')).toBe(
      false,
    );
  });

  test('verifies the current database instead of applying a peer configuration', async () => {
    const requests = [];
    const peer = peerChannel();
    const app = track(
      await createApp({
        broadcastChannel: peer.channel,
        fetchImpl: async (path) => {
          requests.push(path);
          return response(200, {instance_id: 'current', mode: 'legacy'});
        },
      }),
    );
    await app.hooks.inspectDataset({instance_id: 'current', mode: 'legacy'});
    peer.send({type: 'dataset-changed', config: {instance_id: 'obsolete', mode: 'legacy'}});
    await app.hooks.verifyPeerDataset();
    expect(requests).toEqual(['/api/vault/bootstrap']);
    expect(
      app.window.document.querySelector('#dataset-switch-modal').classList.contains('hidden'),
    ).toBe(true);
    expect(app.window.document.querySelector('[inert]')).toBeNull();
  });

  test('ignores a lock notification when the current server session is valid', async () => {
    const requests = [];
    const peer = peerChannel();
    const app = track(
      await createApp({
        broadcastChannel: peer.channel,
        fetchImpl: async (path) => {
          requests.push(path);
          return response(200, {instance_id: 'current', mode: 'legacy'});
        },
      }),
    );
    await app.hooks.inspectDataset({instance_id: 'current', mode: 'legacy'});
    await app.hooks.restoreRoute({fetchRemote: false});
    peer.send({type: 'session-locked'});
    await Promise.all([app.hooks.verifyPeerSession(), app.hooks.verifyPeerSession()]);
    expect(requests).toEqual(['/api/vault/bootstrap', '/api/check']);
    expect(app.window.document.querySelector('#dashboard').classList.contains('hidden')).toBe(
      false,
    );
  });

  test('drops a peer verification response superseded by a new sign-in', async () => {
    let resolveBootstrap;
    const app = track(
      await createApp({
        fetchImpl: async (path) =>
          String(path) === '/api/vault/bootstrap'
            ? new Promise((resolve) => {
                resolveBootstrap = resolve;
              })
            : response(200, {ok: true}),
      }),
    );
    await app.hooks.inspectDataset({instance_id: 'current', mode: 'legacy'});
    const verification = app.hooks.verifyPeerDataset();
    await app.hooks.api('/api/login', {method: 'POST', body: '{}'});
    resolveBootstrap(response(200, {instance_id: 'obsolete', mode: 'legacy'}));
    expect(await verification).toBe(false);
    expect(
      app.window.document.querySelector('#dataset-switch-modal').classList.contains('hidden'),
    ).toBe(true);
  });

  test('a delayed startup 401 cannot hide the dashboard after a new sign-in', async () => {
    let resolveCheck;
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          if (String(path) === '/api/check')
            return new Promise((resolve) => {
              resolveCheck = resolve;
            });
          return response(200, {instance_id: 'current', mode: 'legacy'});
        },
      }),
    );
    await app.hooks.restoreRoute({fetchRemote: false});
    const startup = app.hooks.init();
    await vi.waitFor(() => expect(resolveCheck).toBeTypeOf('function'));
    await app.hooks.api('/api/login', {method: 'POST', body: '{}'});
    resolveCheck(response(401, {error: 'unauthorized'}));
    await startup;
    expect(app.window.document.querySelector('#dashboard').classList.contains('hidden')).toBe(
      false,
    );
    expect(app.window.document.querySelector('#alert-message').textContent).not.toContain(
      'Could not start',
    );
  });

  test('pauses on a verified database change before checking the old session', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          requests.push(path);
          return response(200, {instance_id: 'replacement', mode: 'legacy'});
        },
      }),
    );
    await app.hooks.inspectDataset({instance_id: 'original', mode: 'legacy'});
    await expect(app.hooks.verifyPeerSession()).rejects.toMatchObject({
      code: 'server_instance_changed',
    });
    expect(requests).toEqual(['/api/vault/bootstrap']);
    expect(
      app.window.document.querySelector('#dataset-switch-modal').classList.contains('hidden'),
    ).toBe(false);
  });

  test('a verified current 401 still opens sign-in', async () => {
    const app = track(
      await createApp({
        fetchImpl: async (path) =>
          String(path) === '/api/vault/bootstrap'
            ? response(200, {instance_id: 'current', mode: 'legacy'})
            : response(401, {error: 'unauthorized'}),
      }),
    );
    app.window.console.error = () => {};
    await app.hooks.inspectDataset({instance_id: 'current', mode: 'legacy'});
    await app.hooks.restoreRoute({fetchRemote: false});
    await expect(app.hooks.verifyPeerSession()).rejects.toMatchObject({responseStatus: 401});
    expect(app.window.document.querySelector('#login-screen').classList.contains('hidden')).toBe(
      false,
    );
  });
});

describe('sync scheduling while hidden', () => {
  test('keeps pending sync work dormant until the tab becomes visible', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (url) => {
          requests.push(url);
          const path = String(url);
          if (path.includes('/api/sync'))
            return response(200, {changes: [], nextSequence: 0, hasMore: false});
          if (path.endsWith('/api/notes')) return response(200, []);
          return response(200, {});
        },
      }),
    );
    const setVisibility = (value) =>
      Object.defineProperty(app.window.document, 'visibilityState', {value, configurable: true});

    setVisibility('hidden');
    app.hooks.scheduleSync({reconcile: true});
    expect(requests).toHaveLength(0);

    setVisibility('visible');
    app.window.document.dispatchEvent(new app.window.Event('visibilitychange'));
    await vi.waitFor(() =>
      expect(requests.some((url) => String(url).includes('/api/sync'))).toBe(true),
    );
  });
});

describe('server change invalidation', () => {
  test('retries an incomplete replacement snapshot even after its identity was recorded', async () => {
    let snapshots = 0;
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          if (String(path).startsWith('/api/sync?'))
            return response(200, {
              changes: [],
              nextSequence: 0,
              hasMore: false,
              instance_id: 'replacement',
            });
          if (String(path) === '/api/notes') {
            if (++snapshots === 1) throw new TypeError('snapshot download interrupted');
            return response(200, []);
          }
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    // The replacement was explicitly accepted; snapshot retry is still required.
    await app.hooks.setOfflineState('serverInstanceID', 'replacement');
    await app.hooks.setOfflineState('serverReconciliationRequired', true);
    await expect(app.hooks.syncNow()).resolves.toBe(false);
    await expect(app.hooks.getOfflineState('serverReconciliationRequired')).resolves.toBe(true);
    await expect(app.hooks.syncNow()).resolves.toBe(true);
    expect(snapshots).toBe(2);
    expect(await app.hooks.getOfflineState('serverReconciliationRequired')).toBeFalsy();
    app.hooks.cancelScheduledSync();
  });

  test('preserves pending edits and pauses until the original database returns', async () => {
    let instance = 'replacement';
    let pushes = 0;
    const app = track(
      await createApp({
        fetchImpl: async (path, options) => {
          if (String(path).startsWith('/api/sync?'))
            return response(200, {
              changes: [],
              nextSequence: 0,
              hasMore: false,
              instance_id: instance,
            });
          if (String(path) === '/api/notes') return response(200, []);
          if (String(path) === '/api/sync/push') {
            pushes++;
            expect(options.headers['X-Vylk-Instance-ID']).toBe('original');
            return response(200, {
              acknowledged: JSON.parse(options.body).operations.map((op) => ({
                op_id: op.op_id,
                status: 'applied',
                revision: 1,
              })),
            });
          }
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    await app.hooks.setOfflineState('serverInstanceID', 'original');
    await app.hooks.setOfflineState('syncSequence', 42);
    await app.hooks.queueOperation({
      type: 'note.save',
      note_id: 'pending-note',
      base_revision: 0,
      note: {id: 'pending-note', title: 'Offline note', content: 'keep this', tags: ''},
    });
    await expect(app.hooks.syncNow()).resolves.toBe(false);
    expect(pushes).toBe(0);
    await expect(app.hooks.getOfflineState('serverInstanceID')).resolves.toBe('original');
    await expect(app.hooks.getOfflineState('syncSequence')).resolves.toBe(42);
    expect(await app.hooks.pendingOperations()).toHaveLength(1);
    await expect(app.hooks.syncNow({retryPaused: true})).resolves.toBe(false);
    expect(pushes).toBe(0);
    instance = 'original';
    await app.hooks.inspectDataset({instance_id: instance, mode: 'legacy'});
    await app.hooks.setOfflineState('syncSequence', 0);
    await expect(app.hooks.syncNow({retryPaused: true})).resolves.toBe(true);
    expect(pushes).toBe(1);
    expect(await app.hooks.pendingOperations()).toHaveLength(0);
  });

  test('drops events from a replaced database before checking for more changes', async () => {
    let pulls = 0;
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          if (String(path).startsWith('/api/sync?')) {
            pulls++;
            if (pulls > 8) throw new Error('sync kept polling an empty replacement database');
            return response(200, {
              changes: [],
              nextSequence: 0,
              hasMore: false,
              instance_id: 'replacement-database',
            });
          }
          if (String(path) === '/api/notes') return response(200, []);
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    app.window.console.warn = () => {};
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await app.hooks.applyRemoteChangePage([], new Map(), 42);
    await app.hooks.handleServerChangeEvent({type: 'notes', sequence: 43});

    await expect(app.hooks.syncNow()).resolves.toBe(true);
    expect(pulls).toBe(1);
    await expect(app.hooks.getOfflineState('syncSequence')).resolves.toBe(0);
  });

  test('resets the sync cursor when the server database instance changes', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          requests.push(String(path));
          if (String(path).startsWith('/api/sync?'))
            return response(200, {
              changes: [],
              nextSequence: 42,
              hasMore: false,
              instance_id: 'new-database-instance',
            });
          if (String(path) === '/api/notes') return response(200, []);
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );

    await app.hooks.applyRemoteChangePage([], new Map(), 42);
    await expect(app.hooks.syncNow()).resolves.toBe(true);
    expect(requests).toContain('/api/sync?since=42&limit=100');
    await expect(app.hooks.getOfflineState('syncSequence')).resolves.toBe(0);
  });

  test('refreshes preferences without scheduling an unrelated note sync', async () => {
    const requests = [];
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          requests.push(String(path));
          if (String(path) === '/api/prefs')
            return response(200, {revision: 2, theme: 'default-light'});
          if (String(path).startsWith('/api/sync?'))
            return response(200, {changes: [], nextSequence: 0, hasMore: false});
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });

    await expect(
      app.hooks.handleServerChangeEvent({type: 'preferences', revision: 2}),
    ).resolves.toBe(true);
    await vi.waitFor(() =>
      expect(requests.filter((path) => path === '/api/prefs')).toHaveLength(1),
    );
    await vi.waitFor(() =>
      expect(JSON.parse(app.window.localStorage.getItem('vylk-prefs')).revision).toBe(2),
    );
    expect(requests.some((path) => path.startsWith('/api/sync?'))).toBe(false);
  });

  test('ignores a note event already covered by the local sync cursor', async () => {
    const app = track(await createApp());
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await app.hooks.applyRemoteChangePage([], new Map(), 42);

    await expect(app.hooks.handleServerChangeEvent({type: 'notes', sequence: 42})).resolves.toBe(
      false,
    );

    await expect(app.hooks.handleServerChangeEvent({type: 'notes', sequence: 43})).resolves.toBe(
      true,
    );
    app.hooks.cancelScheduledSync();
  });

  test('pulls again when a newer note event arrives during sync completion', async () => {
    let pullRequests = 0;
    const app = track(
      await createApp({
        deferredSyncCompletion: true,
        fetchImpl: async (path) => {
          if (!String(path).startsWith('/api/sync?'))
            throw new Error(`unexpected request: ${path}`);
          pullRequests++;
          return response(200, {
            changes: [],
            nextSequence: pullRequests > 1 ? 1 : 0,
            hasMore: false,
          });
        },
      }),
    );
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });

    const sync = app.hooks.syncNow();
    await app.syncCompletionStarted;
    await app.hooks.handleServerChangeEvent({type: 'notes', sequence: 1});
    app.releaseSyncCompletion();
    await sync;

    await vi.waitFor(() => expect(pullRequests).toBe(2));
  });
});

describe('sync coordinator', () => {
  test('keeps a durable queued edit in Saving until the server acknowledges it', async () => {
    const app = track(await createApp());
    app.hooks.setEditorState({
      id: 'note-a',
      dirty: false,
      title: 'Note',
      content: 'local edit',
      savedSnapshot: {title: '', tags: '', content: ''},
    });

    app.hooks.markDirty();
    expect(app.window.document.querySelector('#editor-status').dataset.state).toBe('saving');
    expect(
      app.window.document.querySelector('#editor-status .sync-indicator-label').textContent,
    ).toBe('Saving');

    await app.hooks.saveCurrentNote(false);
    await vi.waitFor(() => {
      const status = app.window.document.querySelector('#editor-status');
      expect(status).toMatchObject({
        dataset: expect.objectContaining({state: 'local'}),
        title: 'Saved on this device; waiting to sync',
      });
      expect(status.querySelector('.sync-indicator-label').textContent).toBe('Saving');
      expect(status.getAttribute('aria-label')).toBe('Saved on this device; waiting to sync');
    });
  });

  test('does not claim an edit was saved when local persistence fails', async () => {
    const app = track(await createApp());
    app.window.console.error = () => {};
    app.hooks.setEditorState({
      id: 'note-a',
      title: 'Note',
      content: 'unsaved edit',
      savedSnapshot: {title: '', tags: '', content: ''},
    });

    app.hooks.markDirty();
    expect(app.window.document.querySelector('#editor-status').dataset.state).toBe('saving');
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    try {
      await expect(app.hooks.saveCurrentNote(false)).resolves.toBe(false);
    } finally {
      put.mockRestore();
    }
    const status = app.window.document.querySelector('#editor-status');
    expect(status.dataset.state).toBe('unsaved');
    expect(status.querySelector('.sync-indicator-label').textContent).toBe('Not saved');
  });

  test('does not run a redundant follow-up for requests made during an idle sync', async () => {
    let markSyncStarted;
    let releaseSync;
    const syncStarted = new Promise((resolve) => {
      markSyncStarted = resolve;
    });
    const syncGate = new Promise((resolve) => {
      releaseSync = resolve;
    });
    let syncRequests = 0;
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          if (String(path).startsWith('/api/sync?')) {
            syncRequests++;
            if (syncRequests === 1) {
              markSyncStarted();
              await syncGate;
            }
            return response(200, {changes: [], nextSequence: 0, hasMore: false});
          }
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });

    const sync = app.hooks.syncNow();
    await syncStarted;
    app.hooks.scheduleSync();
    app.hooks.scheduleSync();
    releaseSync();
    await sync;
    expect(syncRequests).toBe(1);
  });

  test('keeps one logical syncing state across pull, push, and final pull', async () => {
    let markPushStarted;
    let releasePush;
    const pushStarted = new Promise((resolve) => {
      markPushStarted = resolve;
    });
    const pushGate = new Promise((resolve) => {
      releasePush = resolve;
    });
    const app = track(
      await createApp({
        fetchImpl: async (path, options) => {
          const value = String(path);
          if (value.startsWith('/api/sync?'))
            return response(200, {changes: [], nextSequence: 0, hasMore: false});
          if (value === '/api/sync/push') {
            const request = JSON.parse(options.body);
            markPushStarted();
            await pushGate;
            return response(200, {
              acknowledged: request.operations.map((operation) => ({
                client_sequence: operation.client_sequence,
                op_id: operation.op_id,
                status: 'applied',
                revision: 1,
              })),
              expected_sequence: request.operations.at(-1).client_sequence + 1,
            });
          }
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await app.hooks.putLocalNote({
      id: 'note-a',
      title: 'Note',
      tags: '',
      content: 'body',
      revision: 0,
      pending: true,
      base_revision: 0,
    });
    await app.hooks.queueOperation({
      type: 'note.save',
      note_id: 'note-a',
      base_revision: 0,
      note: {id: 'note-a', title: 'Note', tags: '', content: 'body', revision: 0},
    });

    const states = [];
    const status = app.window.document.querySelector('#sync-status');
    const observer = new app.window.MutationObserver(() => states.push(status.dataset.state));
    observer.observe(status, {attributes: true, subtree: true, childList: true});
    const sync = app.hooks.syncNow();
    await pushStarted;
    try {
      await vi.waitFor(() => expect(status.dataset.state).toBe('syncing'));
    } finally {
      releasePush();
    }
    await sync;
    await Promise.resolve();
    observer.disconnect();

    expect(states.filter((state, index) => index === 0 || state !== states[index - 1])).toEqual([
      'syncing',
      'online',
    ]);
  });

  test('flushes a local edit made during sync without starting an empty extra cycle', async () => {
    let markFirstPushStarted;
    let releaseFirstPush;
    const firstPushStarted = new Promise((resolve) => {
      markFirstPushStarted = resolve;
    });
    const firstPushGate = new Promise((resolve) => {
      releaseFirstPush = resolve;
    });
    let app;
    let pullRequests = 0;
    let pushRequests = 0;
    const fetchImpl = async (path, options) => {
      const value = String(path);
      if (value.startsWith('/api/sync?')) {
        pullRequests++;
        return response(200, {changes: [], nextSequence: 0, hasMore: false});
      }
      if (value === '/api/sync/push') {
        pushRequests++;
        const request = JSON.parse(options.body);
        if (pushRequests === 1) {
          markFirstPushStarted();
          await firstPushGate;
        }
        return response(200, {
          acknowledged: request.operations.map((operation) => ({
            client_sequence: operation.client_sequence,
            op_id: operation.op_id,
            status: 'applied',
            revision: 1,
          })),
          expected_sequence: request.operations.at(-1).client_sequence + 1,
        });
      }
      throw new Error(`unexpected request: ${path}`);
    };
    app = track(await createApp({fetchImpl}));
    Object.defineProperty(app.window.document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    const first = {id: 'note-a', title: 'Note', tags: '', content: 'first', revision: 0};
    await app.hooks.putLocalNote({...first, pending: true, base_revision: 0});
    await app.hooks.queueOperation({
      type: 'note.save',
      note_id: first.id,
      base_revision: 0,
      note: first,
    });

    const sync = app.hooks.syncNow();
    await firstPushStarted;
    const second = {...first, content: 'second', pending: true, base_revision: 0};
    await app.hooks.putLocalNote(second);
    await app.hooks.queueOperation({
      type: 'note.save',
      note_id: second.id,
      base_revision: 0,
      note: second,
    });
    app.hooks.scheduleSync();
    releaseFirstPush();
    await sync;
    await vi.waitFor(() => expect(pushRequests).toBe(2));
    expect(pushRequests).toBe(2);
    expect(pullRequests).toBe(2);
  });

  test('shows a loading state instead of a final empty state during initial hydration', async () => {
    let markCheckStarted;
    let releaseCheck;
    const checkStarted = new Promise((resolve) => {
      markCheckStarted = resolve;
    });
    const checkGate = new Promise((resolve) => {
      releaseCheck = resolve;
    });
    const app = track(
      await createApp({
        fetchImpl: async (path) => {
          if (String(path) === '/api/check') {
            markCheckStarted();
            await checkGate;
            return response(503, 'offline');
          }
          throw new Error(`unexpected request: ${path}`);
        },
      }),
    );
    app.window.console.error = () => {};

    const startup = app.hooks.init();
    await checkStarted;
    expect(app.window.document.querySelector('#note-list').textContent).toContain('Loading notes');
    releaseCheck();
    await startup;
  });
});
