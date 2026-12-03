import {beforeAll, expect, test} from 'bun:test';

beforeAll(async () => {
  await import('./device-state.js');
});

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

// An in-memory /api/device-state for one device.
function fakeServer(saved = {}) {
  let online = true;
  const server = {
    saved,
    puts: 0,
    setOnline: (value) => (online = value),
    async api(path, options = {}) {
      if (!online) throw new Error('offline');
      if (options.method === 'PUT') {
        server.puts++;
        server.saved = JSON.parse(options.body);
      }
      return {...server.saved};
    },
  };
  return server;
}

const create = (options) => globalThis.VylkDeviceState.create({saveDelay: 0, ...options});

test('reads synchronously from the local copy and saves edits to the server', async () => {
  const server = fakeServer();
  const storage = memoryStorage();
  const state = create({api: server.api, storage});
  state.set('noteLayout', 'grid');
  expect(state.get('noteLayout')).toBe('grid');
  await state.save();
  expect(server.saved).toEqual({noteLayout: 'grid'});
  expect(create({api: server.api, storage}).get('noteLayout')).toBe('grid');
});

test('the server copy replaces the local one and reports the change', async () => {
  const server = fakeServer({panelRatio: 0.6});
  let changed = 0;
  const state = create({api: server.api, storage: memoryStorage(), onChange: () => changed++});
  await state.load();
  expect(state.get('panelRatio')).toBe(0.6);
  await state.load();
  expect(changed).toBe(1);
});

test('edits made offline upload on the next load instead of being overwritten', async () => {
  const server = fakeServer({noteSort: 'updated'});
  const storage = memoryStorage();
  server.setOnline(false);
  const state = create({api: server.api, storage});
  state.set('noteSort', 'title');
  await state.save();
  server.setOnline(true);
  const reloaded = create({api: server.api, storage});
  await reloaded.load();
  expect(reloaded.get('noteSort')).toBe('title');
  expect(server.saved).toEqual({noteSort: 'title'});
});

test('adopts the browser-only keys once and removes them', async () => {
  const server = fakeServer();
  const storage = memoryStorage({
    'vylk-note-view': 'split',
    'vylk-panel-ratio': '0.4',
    'vylk-ai-panel-width': '300',
  });
  const state = create({api: server.api, storage});
  expect([state.get('noteLayout'), state.get('panelRatio'), state.get('aiPanelWidth')]).toEqual([
    'split',
    0.4,
    300,
  ]);
  expect(storage.values.has('vylk-panel-ratio')).toBe(false);
  await state.load();
  expect(server.saved).toEqual({noteLayout: 'split', panelRatio: 0.4, aiPanelWidth: 300});
});

test('renames noteView in a cache saved before the rename', () => {
  const storage = memoryStorage({
    'vylk-device-state': JSON.stringify({state: {noteView: 'grid'}, dirty: false}),
  });
  const state = create({api: fakeServer().api, storage});
  expect([state.get('noteLayout'), state.get('noteView')]).toEqual(['grid', undefined]);
});

test('rapid edits, such as dragging a divider, send one request', async () => {
  const server = fakeServer();
  const state = globalThis.VylkDeviceState.create({api: server.api, storage: memoryStorage()});
  for (const ratio of [0.3, 0.35, 0.4]) state.set('panelRatio', ratio);
  await state.save();
  expect(server.puts).toBe(1);
  expect(server.saved).toEqual({panelRatio: 0.4});
});
