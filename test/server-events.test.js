import {afterEach, beforeEach, expect, test, vi} from 'vitest';

await import('../internal/web/static/js/sync/server-events.js');

let connections;
let syncNow;
let events;

// A connection the test opens, feeds and fails by hand.
class Connection extends EventTarget {
  constructor() {
    super();
    connections.push(this);
  }
  close() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  connections = [];
  syncNow = vi.fn(async () => true);
  events = globalThis.VylkServerEvents.create({
    cacheVersion: () => {},
    getOfflineState: async () => 0,
    getPreferenceRevision: () => 0,
    isSyncInFlight: () => false,
    loadPreferences: () => {},
    onHeartbeat: () => {},
    scheduleSync: () => {},
    syncNow,
    window: {
      EventSource: Connection,
      clearInterval,
      clearTimeout,
      setInterval,
      setTimeout,
    },
  });
  events.connect();
});

afterEach(() => {
  events.disconnect();
  vi.useRealTimers();
});

test('a dropped connection is replaced within five seconds', async () => {
  connections[0].dispatchEvent(new Event('heartbeat'));
  connections[0].onerror();
  await vi.advanceTimersByTimeAsync(5000);
  expect(connections).toHaveLength(2);
  expect(syncNow).toHaveBeenCalledTimes(1);
});

test('events that never get through are tried less and less often', async () => {
  const fail = async (ms) => {
    connections.at(-1).onerror();
    await vi.advanceTimersByTimeAsync(ms);
    return connections.length;
  };
  expect(await fail(5000)).toBe(2);
  expect(await fail(5000)).toBe(2);
  expect(await fail(5000)).toBe(3);
  for (let i = 0; i < 10; i++) await fail(305_000);
  const settled = connections.length;
  // Still tried at least every five minutes, and a heartbeat starts over.
  expect(await fail(295_000)).toBe(settled);
  expect(await fail(10_000)).toBe(settled + 1);
  connections.at(-1).dispatchEvent(new Event('heartbeat'));
  expect(await fail(5000)).toBe(settled + 2);
});
