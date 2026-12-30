// The IndexedDB sync lease, used where Web Locks are missing.
import {expect, test, vi} from 'vitest';

await import('../internal/web/static/js/sync/leadership.js');

test('another tab syncs only once the lease of a closed tab has expired', async () => {
  const rows = new Map();
  const tab = (tabID) =>
    globalThis.VylkSyncLeadership.create({
      navigator: {},
      onUnavailable: () => {},
      requestValue: async (value) => value,
      tabID,
      window: {setInterval: () => 1, clearInterval: () => {}},
      withOfflineStore: async (_names, _mode, work) =>
        work({
          state: {
            get: (key) => rows.get(key),
            put: (row) => rows.set(row.key, row),
            delete: (key) => rows.delete(key),
          },
        }),
    });
  vi.useFakeTimers({toFake: ['Date']});
  try {
    // The first tab closes during its sync.
    void tab('closed').run(() => new Promise(() => {}));
    await vi.waitFor(() => {
      expect(rows.has('syncLease')).toBe(true);
    });
    const work = vi.fn(async () => 'synced');
    vi.setSystemTime(Date.now() + 59_000);
    expect(await tab('other').run(work)).toBe(false);
    expect(work).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 2_000);
    expect(await tab('other').run(work)).toBe('synced');
  } finally {
    vi.useRealTimers();
  }
});

test('a vault locked during the sync leaves the lease to expire instead of failing the sync', async () => {
  let locked = false;
  const rows = new Map();
  const leadership = globalThis.VylkSyncLeadership.create({
    navigator: {},
    onUnavailable: () => {},
    requestValue: async (value) => value,
    tabID: 'tab-1',
    window: globalThis,
    withOfflineStore: async (_names, _mode, work) => {
      if (locked) throw new Error('local vault is locked');
      return work({
        state: {
          get: (key) => rows.get(key),
          put: (row) => rows.set(row.key, row),
          delete: (key) => rows.delete(key),
        },
      });
    },
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await leadership.run(async () => {
    locked = true;
    return 'synced';
  });
  expect(result).toBe('synced');
  expect(rows.get('syncLease').value.owner).toBe('tab-1');
  warn.mockRestore();

  // Unlocked, the same tab releases its lease.
  locked = false;
  expect(await leadership.run(async () => 'again')).toBe('again');
  expect(rows.has('syncLease')).toBe(false);
});
