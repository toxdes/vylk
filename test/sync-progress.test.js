import {expect, test, vi} from 'vitest';

await import('../internal/web/static/js/sync/coordinator.js');
await import('../internal/web/static/js/sync/leadership.js');
await import('../internal/web/static/js/core/http.js');
await import('../internal/web/static/js/sync/pusher.js');
await import('../internal/web/static/js/sync/remote-notes.js');

function createCoordinator(overrides = {}) {
  const diagnostic = {detail: ''};
  const dependencies = {
    apiClient: {consumeCancellation: () => false},
    authenticationRequired: () => false,
    clearDiagnostic: () => {},
    connectEvents: () => {},
    document: {visibilityState: 'visible'},
    feedback: {getDiagnostic: () => diagnostic, cancelStatusPresentation: () => {}},
    finishStatus: vi.fn(),
    flush: async () => false,
    getCursor: async () => 0,
    getHydrationState: () => 'ready',
    getPendingOperations: async () => [],
    hideSyncPaused: () => {},
    isDashboardVisible: () => false,
    isEditorVisible: () => false,
    leadership: (work) => work(),
    localStorage: {setItem: () => {}},
    notifyCompleted: () => {},
    onOffline: vi.fn(),
    pull: async () => {},
    serverEventsConnected: () => true,
    serverWorkRemains: () => true,
    setDiagnostic: (detail) => {
      diagnostic.detail = detail;
    },
    setHydrationState: () => {},
    showToast: vi.fn(),
    startStatus: () => {},
    window: {setTimeout: vi.fn(() => 1), clearTimeout: vi.fn()},
    ...overrides,
  };
  return {dependencies, coordinator: globalThis.VylkSyncCoordinator.create(dependencies)};
}

test('pauses a non-advancing reset/event loop and requires an explicit retry', async () => {
  let pulls = 0;
  let remaining = true;
  const {coordinator, dependencies} = createCoordinator({
    serverWorkRemains: () => remaining,
    pull: async () => {
      if (++pulls > 5) throw new Error('test guard: an infinite sync loop');
    },
  });
  await expect(coordinator.now()).resolves.toBe(false);
  expect(pulls).toBe(2);
  expect(dependencies.showToast).toHaveBeenCalledWith(expect.stringContaining('paused'), 'warning');
  expect(dependencies.onOffline).not.toHaveBeenCalled();
  coordinator.schedule();
  await expect(coordinator.now()).resolves.toBe(false);
  expect(pulls).toBe(2);
  expect(dependencies.window.setTimeout).not.toHaveBeenCalled();
  remaining = false;
  await expect(coordinator.now({retryPaused: true})).resolves.toBe(true);
  expect(pulls).toBe(3);
});

test('allows long sync histories while the cursor keeps advancing', async () => {
  let cursor = 0;
  const {coordinator} = createCoordinator({
    pull: async () => {
      cursor++;
    },
    getCursor: async () => cursor,
    serverWorkRemains: () => cursor < 25,
  });
  await expect(coordinator.now()).resolves.toBe(true);
  expect(cursor).toBe(25);
});

test('coalesces requests while leadership is being acquired and retains their intent', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const leadership = vi.fn(async (work) => {
    await gate;
    return work();
  });
  const reconcileLocal = vi.fn(async () => {});
  const {coordinator} = createCoordinator({
    leadership,
    reconcileLocal,
    serverWorkRemains: () => false,
  });
  const first = coordinator.now();
  const second = coordinator.now({reconcile: true});
  const attempts = leadership.mock.calls.length;
  release();
  await Promise.all([first, second]);
  await coordinator.waitForIdle();
  expect(attempts).toBe(1);
  expect(reconcileLocal).toHaveBeenCalledOnce();
});

test('retains follow-up work until leadership cleanup finishes', async () => {
  let release;
  let completed;
  const cleanupGate = new Promise((resolve) => {
    release = resolve;
  });
  const workCompleted = new Promise((resolve) => {
    completed = resolve;
  });
  const timers = [];
  const reconcileLocal = vi.fn(async () => {});
  let first = true;
  const {coordinator} = createCoordinator({
    serverWorkRemains: () => false,
    reconcileLocal,
    window: {
      setTimeout: (callback) => {
        timers.push(callback);
        return timers.length;
      },
      clearTimeout: () => {},
    },
    leadership: async (work) => {
      const result = await work();
      if (first) {
        coordinator.schedule({reconcile: true}, 0);
        first = false;
        completed();
        await cleanupGate;
      }
      return result;
    },
  });
  const initial = coordinator.now();
  await workCompleted;
  // Execute any prematurely scheduled timer while the leadership lease is held.
  if (timers.length) await timers.shift()();
  release();
  await initial;
  expect(timers).toHaveLength(1);
  await timers.shift()();
  await coordinator.waitForIdle();
  expect(reconcileLocal).toHaveBeenCalledOnce();
  expect(timers).toHaveLength(0);
});

test.each(['Web Locks', 'IndexedDB lease'])(
  'waits between refused %s attempts, then syncs once the other tab releases ownership',
  async (mechanism) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-19T00:00:00Z'));
    let coordinator;
    try {
      let heldByOtherTab = true;
      const state = new Map([
        [
          'syncLease',
          {key: 'syncLease', value: {owner: 'other-tab', expiresAt: Date.now() + 60_000}},
        ],
      ]);
      const window = {
        setTimeout: vi.fn((callback, delay) => setTimeout(callback, delay)),
        clearTimeout: (timer) => clearTimeout(timer),
        setInterval: (callback, delay) => setInterval(callback, delay),
        clearInterval: (timer) => clearInterval(timer),
      };
      const leadership = globalThis.VylkSyncLeadership.create({
        navigator:
          mechanism === 'Web Locks'
            ? {
                locks: {
                  request: async (_name, _options, work) => {
                    // Lock acquisition completes asynchronously in the browser. Keep
                    // that ordering deterministic without relying on elapsed real time.
                    await Promise.resolve();
                    return work(heldByOtherTab ? null : {});
                  },
                },
              }
            : {},
        onUnavailable: () => coordinator.schedule({}, 500),
        requestValue: async (request) => request,
        tabID: 'current-tab',
        window,
        withOfflineStore: async (_names, _mode, work) => {
          await Promise.resolve();
          return work({
            state: {
              get: (key) => state.get(key),
              put: (record) => state.set(record.key, record),
              delete: (key) => state.delete(key),
            },
          });
        },
      });
      const acquire = vi.fn(leadership.run);
      const pull = vi.fn(async () => {});
      const reconcileLocal = vi.fn(async () => {});
      ({coordinator} = createCoordinator({
        leadership: acquire,
        pull,
        reconcileLocal,
        serverWorkRemains: () => false,
        window,
      }));

      await expect(coordinator.now({reconcile: true})).resolves.toBe(false);
      for (let attempts = 1; attempts <= 3; attempts++) {
        expect(acquire).toHaveBeenCalledTimes(attempts);
        expect(vi.getTimerCount()).toBe(1);
        // Fail immediately on a zero-delay retry, before advancing a fake clock
        // through that loop. The regression cannot hang or exhaust timer limits.
        expect(window.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 500);
        await vi.advanceTimersByTimeAsync(499);
        expect(acquire).toHaveBeenCalledTimes(attempts);
        await vi.advanceTimersByTimeAsync(1);
        expect(acquire).toHaveBeenCalledTimes(attempts + 1);
        expect(pull).not.toHaveBeenCalled();
      }

      heldByOtherTab = false;
      state.delete('syncLease');
      await vi.advanceTimersByTimeAsync(499);
      expect(acquire).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      await coordinator.waitForIdle();
      expect(acquire).toHaveBeenCalledTimes(5);
      expect(pull).toHaveBeenCalledOnce();
      expect(reconcileLocal).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      coordinator?.cancelScheduled();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  },
);

test('keeps delayed work when immediate requests overlap, then clears the consumed delay', async () => {
  vi.useFakeTimers();
  let coordinator;
  try {
    let completed = 0;
    const window = {
      setTimeout: vi.fn((callback, delay) => setTimeout(callback, delay)),
      clearTimeout: (timer) => clearTimeout(timer),
    };
    const pull = vi.fn(async () => {});
    const reconcileLocal = vi.fn(async () => {});
    ({coordinator} = createCoordinator({
      pull,
      reconcileLocal,
      serverWorkRemains: () => false,
      window,
      leadership: async (work) => {
        const result = await work();
        if (++completed === 1) {
          coordinator.schedule({reconcile: true}, 500);
          coordinator.schedule({}, 0);
        } else if (completed === 2) {
          coordinator.schedule({}, 0);
        }
        return result;
      },
    }));

    await coordinator.now();
    expect(window.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 500);
    await vi.advanceTimersByTimeAsync(499);
    expect(pull).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expect(window.setTimeout.mock.calls.map(([, delay]) => delay)).toEqual([500, 0]);
    expect(pull).toHaveBeenCalledTimes(3);
    expect(reconcileLocal).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    coordinator?.cancelScheduled();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('canceling pending work also clears its delay before a new immediate request', async () => {
  vi.useFakeTimers();
  let coordinator;
  try {
    let completed = 0;
    const window = {
      setTimeout: vi.fn((callback, delay) => setTimeout(callback, delay)),
      clearTimeout: (timer) => clearTimeout(timer),
    };
    const pull = vi.fn(async () => {});
    ({coordinator} = createCoordinator({
      pull,
      serverWorkRemains: () => false,
      window,
      leadership: async (work) => {
        const result = await work();
        if (++completed === 1) {
          coordinator.schedule({}, 500);
          coordinator.cancelScheduled();
          coordinator.schedule({}, 0);
        }
        return result;
      },
    }));

    await coordinator.now();
    expect(window.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 0);
    await vi.runAllTimersAsync();
    expect(pull).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    coordinator?.cancelScheduled();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test.each([409, 200])('bounds repeated identical push batches after HTTP %s', async (status) => {
  let requests = 0;
  const operation = {op_id: 'edit-1', client_sequence: 1, type: 'note.save', base_revision: 0};
  const flush = globalThis.VylkSyncPusher.create({
    APIError: globalThis.VylkHTTP.APIError,
    claimBatch: async () => [operation],
    getDeviceID: async () => 'device-a',
    serialize: (item) => item,
    repairSequenceGap: async () => true,
    showToast: () => {},
    applyAcknowledgement: async () => {},
    syncFetch: async () => {
      if (++requests > 5) throw new Error('test guard: an infinite push loop');
      return {
        response: {status, ok: status === 200},
        data: {
          expected_sequence: 1,
          acknowledged: [{op_id: operation.op_id, status: 'applied', revision: 1}],
        },
      };
    },
  });
  await expect(flush()).rejects.toMatchObject({code: 'sync_no_progress'});
  expect(requests).toBe(2);
});

test.each([
  {
    name: 'its own changes only',
    results: [
      [4, 5],
      [5, 6],
    ],
    complete: true,
  },
  {
    name: 'a change from elsewhere between batches',
    results: [
      [4, 5],
      [6, 7],
    ],
    complete: false,
  },
  {name: 'a server that does not say', results: [[], []], complete: false},
])('a push of two batches knows it holds every change: $name', async ({results, complete}) => {
  const batches = results.map((_, index) => [
    {op_id: `edit-${index}`, client_sequence: index + 1, type: 'noop'},
  ]);
  const flush = globalThis.VylkSyncPusher.create({
    APIError: globalThis.VylkHTTP.APIError,
    claimBatch: async () => batches.shift() || [],
    getDeviceID: async () => 'device-a',
    serialize: (item) => item,
    applyAcknowledgement: async () => {},
    syncFetch: async (_path, {body}) => {
      const [sync_from, sync_to] = results[body.operations[0].client_sequence - 1];
      const acknowledged = [{op_id: body.operations[0].op_id, status: 'applied'}];
      return {response: {status: 200, ok: true}, data: {acknowledged, sync_from, sync_to}};
    },
  });
  expect((await flush()).complete).toBe(complete);
});

test('an automatic upload stops before its next batch once manual sync is on; Sync now does not', async () => {
  const upload = async (options, turnsOff = true) => {
    const batches = [1, 2, 3].map((id) => [{op_id: `op-${id}`, client_sequence: id, type: 'noop'}]);
    let automatic = true;
    let sent = 0;
    const flush = globalThis.VylkSyncPusher.create({
      APIError: globalThis.VylkHTTP.APIError,
      claimBatch: async () => batches.shift() || [],
      getDeviceID: async () => 'device-a',
      serialize: (item) => item,
      applyAcknowledgement: async () => {},
      syncFetch: async (_path, {body}) => {
        sent++;
        if (turnsOff) automatic = false;
        const acknowledged = [{op_id: body.operations[0].op_id, status: 'applied'}];
        return {response: {status: 200, ok: true}, data: {acknowledged}};
      },
    });
    const {coordinator} = createCoordinator({
      canUpload: () => automatic,
      flush,
      getPendingOperations: async () => batches.flat(),
      hasPendingOperations: async () => batches.length > 0,
      serverWorkRemains: () => false,
    });
    await expect(coordinator.now(options)).resolves.toBe(true);
    return sent;
  };
  expect(await upload({})).toBe(1);
  expect(await upload({}, false)).toBe(3);
  expect(await upload({upload: true})).toBe(3);
});

test('does not repair sequences or discard edits when a push reaches a replacement database', async () => {
  const repairSequenceGap = vi.fn();
  const quarantine = vi.fn();
  const applyAcknowledgement = vi.fn();
  const flush = globalThis.VylkSyncPusher.create({
    APIError: globalThis.VylkHTTP.APIError,
    apiErrorFromPayload: globalThis.VylkHTTP.errorFromPayload,
    getDeviceID: async () => 'device-a',
    getInstanceID: async () => 'original',
    claimBatch: async () => [{op_id: 'edit-1', client_sequence: 1, type: 'noop'}],
    serialize: (item) => item,
    repairSequenceGap,
    quarantine,
    applyAcknowledgement,
    syncFetch: async (_path, options) => {
      expect(options.headers['X-Vylk-Instance-ID']).toBe('original');
      return {
        response: {status: 409, ok: false},
        data: {
          error: 'The server database changed',
          code: 'server_instance_changed',
          expected_sequence: 1,
        },
      };
    },
  });
  await expect(flush()).rejects.toMatchObject({
    code: 'server_instance_changed',
    responseStatus: 409,
  });
  expect(repairSequenceGap).not.toHaveBeenCalled();
  expect(quarantine).not.toHaveBeenCalled();
  expect(applyAcknowledgement).not.toHaveBeenCalled();
});

test.each([0, -1, 'invalid'])(
  'rejects a non-advancing download cursor %s',
  async (nextSequence) => {
    let requests = 0;
    const remote = globalThis.VylkRemoteNotes.create({
      api: async () => {
        requests++;
        return {changes: [], nextSequence, hasMore: true};
      },
      getOfflineState: async () => 0,
      handleServerIdentity: async () => false,
    });
    await expect(remote.pull()).rejects.toMatchObject({code: 'sync_no_progress'});
    expect(requests).toBe(1);
  },
);

test('manual sync downloads in the background and uploads only when asked', async () => {
  let queued = [{op_id: 'a', client_sequence: 1, note_id: 'n'}];
  const flush = vi.fn(async () => {
    const sent = queued.length > 0;
    queued = [];
    return sent;
  });
  const pull = vi.fn(async () => {});
  const {coordinator, dependencies} = createCoordinator({
    canUpload: () => false,
    flush,
    pull,
    getPendingOperations: async () => queued,
    serverWorkRemains: () => false,
  });
  // A background sync pulls, leaves the held change queued, and reports it as unsynced.
  await expect(coordinator.now()).resolves.toBe(true);
  expect(pull).toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(queued).toHaveLength(1);
  expect(dependencies.finishStatus).toHaveBeenLastCalledWith('unsynced');
  // The reader's Sync uploads it.
  await expect(coordinator.now({upload: true})).resolves.toBe(true);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(queued).toHaveLength(0);
  expect(dependencies.finishStatus).toHaveBeenLastCalledWith('online');
});

test('an upload someone asked for is not tried again later with newer edits', async () => {
  const timers = [];
  let failPull;
  const pull = vi.fn(() => new Promise((_, reject) => (failPull = reject)));
  const flush = vi.fn(async () => false);
  const {coordinator} = createCoordinator({
    canUpload: () => false,
    pull,
    flush,
    serverWorkRemains: () => false,
    getCursor: async () => 0,
    hasPendingOperations: async () => true,
    window: {setTimeout: (run) => timers.push(run), clearTimeout: () => {}},
  });
  const background = coordinator.now();
  await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(1));
  // Someone selects Sync now meanwhile, and the server cannot be reached.
  await coordinator.now({upload: true});
  failPull(new Error('offline'));
  await background;
  pull.mockRejectedValueOnce(new Error('offline'));
  await timers.shift()();
  // The retry only downloads.
  pull.mockResolvedValue(undefined);
  await timers.shift()();
  expect(pull).toHaveBeenCalledTimes(3);
  expect(flush).not.toHaveBeenCalled();
});

test('a page of changes is stored a batch at a time, and an interrupted one is read again', async () => {
  const changes = Array.from({length: 60}, (_, index) => ({
    note_id: `n${index}`,
    revision: 1,
    deleted: index === 59,
  }));
  const state = new Map();
  const notes = new Map([['n59', {id: 'n59', revision: 0}]]);
  // How many notes are stored when each batch is asked for.
  const storedAt = [];
  let broken = true;
  const table = (map, keyOf) => ({
    get: (key) => map.get(key),
    getAllKeys: () => [...map.keys()],
    put: (value) => map.set(keyOf(value), value),
    delete: (key) => map.delete(key),
  });
  vi.stubGlobal('VylkIndexedDB', {uniqueKeys: async () => new Set()});
  const remote = globalThis.VylkRemoteNotes.create({
    api: async (path) => {
      if (path.startsWith('/api/sync?')) return {changes, nextSequence: 60, hasMore: false};
      storedAt.push(notes.size);
      if (broken && storedAt.length === 2) throw new Error('offline');
      const ids = decodeURIComponent(path.split('ids=')[1]).split(',');
      return {notes: ids.map((id) => ({id, revision: 1})), missing: []};
    },
    getCurrentNoteID: () => null,
    getOfflineState: async (key) => state.get(key)?.value,
    handleServerIdentity: async () => false,
    isDirty: () => false,
    setOfflineState: async (key, value) => state.set(key, {key, value}),
    requestValue: async (value) => value,
    withOfflineStore: async (_names, _mode, work) =>
      work({
        notes: table(notes, (note) => note.id),
        note_meta: table(notes, (note) => note.id),
        queue: {index: () => null},
        state: table(state, (entry) => entry.key),
      }),
  });
  await expect(remote.pull()).rejects.toThrow('offline');
  expect(state.has('syncSequence')).toBe(false);
  // Until the rest is here, a note that is missing may still come.
  expect(state.get('notesComing').value).toBe(true);
  broken = false;
  await expect(remote.pull()).resolves.toEqual({changed: true});
  // The first try stored 25, which the second does not ask for again.
  expect(storedAt).toEqual([1, 26, 26, 51]);
  expect([notes.size, notes.has('n59')]).toEqual([59, false]);
  expect(state.get('syncSequence').value).toBe(60);
  expect(state.get('notesComing')?.value).toBeFalsy();
  vi.unstubAllGlobals();
});
