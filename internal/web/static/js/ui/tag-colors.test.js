import {readFileSync} from 'node:fs';
import {beforeAll, expect, test} from 'bun:test';

beforeAll(async () => {
  await import('./tag-colors.js');
});

// An in-memory /api/tag-settings with per-row revisions, like the server.
function fakeServer() {
  const rows = new Map();
  const calls = [];
  let online = true;
  const conflict = () => Object.assign(new Error('changed'), {responseStatus: 409});
  return {
    rows,
    calls,
    setOnline(value) {
      online = value;
    },
    remote: {
      async list() {
        if (!online) throw new Error('offline');
        return [...rows.values()].map((row) => ({...row}));
      },
      async put(id, setting, revision) {
        if (!online) throw new Error('offline');
        calls.push(['put', id, setting.name, setting.color]);
        if ((rows.get(id)?.revision || 0) !== revision) throw conflict();
        const row = {id, ...setting, revision: revision + 1};
        rows.set(id, row);
        return {...row};
      },
      async remove(id, revision) {
        if (!online) throw new Error('offline');
        calls.push(['remove', id]);
        if ((rows.get(id)?.revision || 0) !== revision) throw conflict();
        rows.delete(id);
      },
    },
  };
}

function memoryCache() {
  let saved = null;
  return {read: async () => saved, write: async (state) => (saved = structuredClone(state))};
}

test('keeps only palette colours from legacy browser data', () => {
  expect(globalThis.VylkTagColors.parse('{"blog":"red","x":"neon","":"blue"}')).toEqual({
    blog: 'red',
  });
  expect(globalThis.VylkTagColors.parse('not json')).toEqual({});
  expect(globalThis.VylkTagColors.parse('[1]')).toEqual({});
});

test('sets and clears a colour, syncing each change to the server', async () => {
  const server = fakeServer();
  const colors = globalThis.VylkTagColors.create({remote: server.remote});
  colors.set('blog', 'red');
  colors.set('blog', 'neon');
  expect(colors.get('blog')).toBe('red');
  await colors.flush();
  expect([...server.rows.values()].map(({name, color}) => [name, color])).toEqual([
    ['blog', 'red'],
  ]);
  colors.set('blog', null);
  expect(colors.get('blog')).toBeNull();
  await colors.flush();
  expect(server.rows.size).toBe(0);
});

test('another device sees the colours after a refresh', async () => {
  const server = fakeServer();
  const first = globalThis.VylkTagColors.create({remote: server.remote});
  first.set('work', 'blue');
  await first.flush();
  let changed = 0;
  const second = globalThis.VylkTagColors.create({
    remote: server.remote,
    onChange: () => changed++,
  });
  await second.load();
  expect(second.get('work')).toBe('blue');
  expect(changed).toBe(1);
});

test('edits made offline wait in the queue and survive a refresh', async () => {
  const server = fakeServer();
  const cache = memoryCache();
  const colors = globalThis.VylkTagColors.create({remote: server.remote, cache});
  server.setOnline(false);
  colors.set('trip', 'green');
  await colors.flush();
  expect(server.rows.size).toBe(0);
  // A reload while still offline restores the queued edit from the offline copy.
  const reloaded = globalThis.VylkTagColors.create({remote: server.remote, cache});
  await reloaded.load();
  expect(reloaded.get('trip')).toBe('green');
  server.setOnline(true);
  await reloaded.refresh();
  await reloaded.flush();
  expect([...server.rows.values()].map(({name, color}) => [name, color])).toEqual([
    ['trip', 'green'],
  ]);
});

test('a change made elsewhere does not block this edit; the latest edit wins', async () => {
  const server = fakeServer();
  const mine = globalThis.VylkTagColors.create({remote: server.remote});
  mine.set('work', 'blue');
  await mine.flush();
  const theirs = globalThis.VylkTagColors.create({remote: server.remote});
  await theirs.load();
  theirs.set('work', 'red');
  await theirs.flush();
  mine.set('work', 'green');
  await mine.flush();
  expect([...server.rows.values()].map(({color}) => color)).toEqual(['green']);
});

test('one tag created on two devices collapses to a single row', async () => {
  const server = fakeServer();
  const first = globalThis.VylkTagColors.create({remote: server.remote});
  const second = globalThis.VylkTagColors.create({remote: server.remote});
  first.set('work', 'blue');
  second.set('work', 'red');
  await first.flush();
  await second.flush();
  expect(server.rows.size).toBe(2);
  await first.refresh();
  await first.flush();
  expect([...server.rows.values()].map(({name}) => name)).toEqual(['work']);
  expect(first.names()).toEqual(['work']);
});

test('adopts colours from the browser-only version once', async () => {
  const server = fakeServer();
  const colors = globalThis.VylkTagColors.create({remote: server.remote});
  colors.set('kept', 'pink');
  colors.adopt('{"kept":"red","old":"teal"}');
  expect([colors.get('kept'), colors.get('old')]).toEqual(['pink', 'teal']);
  await colors.flush();
  expect(server.rows.size).toBe(2);
});

test('reupload queues every tag again, e.g. after the vault becomes encrypted', async () => {
  const server = fakeServer();
  const colors = globalThis.VylkTagColors.create({remote: server.remote});
  colors.set('a', 'red');
  colors.set('b', 'blue');
  await colors.flush();
  server.rows.clear();
  await colors.reupload();
  expect([...server.rows.values()].map(({name}) => name).sort()).toEqual(['a', 'b']);
});

test('assigns new tags the least used hues, never gray, and keeps chosen ones', () => {
  const colors = globalThis.VylkTagColors.create({random: () => 0});
  colors.set('blog', 'red');
  expect(colors.assign(['blog', 'a', 'b', 'a'])).toBe(true);
  expect(colors.get('blog')).toBe('red');
  expect(colors.get('a')).toBe('orange');
  expect(colors.get('b')).toBe('brown');
  expect(colors.assign(['a'])).toBe(false);
  const hues = globalThis.VylkTagColors.PALETTE.length - 1;
  const many = globalThis.VylkTagColors.create();
  many.assign(Array.from({length: 2 * hues}, (_, index) => `t${index}`));
  const uses = new Map();
  for (const name of many.names()) uses.set(many.get(name), (uses.get(many.get(name)) || 0) + 1);
  expect(uses.has('gray')).toBe(false);
  expect([...uses.values()]).toEqual(Array(hues).fill(2));
});

test('a rename moves the colour; a merge keeps the target colour', () => {
  const colors = globalThis.VylkTagColors.create();
  colors.set('old', 'red');
  colors.set('kept', 'blue');
  colors.rename('old', 'new');
  expect([colors.get('old'), colors.get('new')]).toEqual([null, 'red']);
  colors.rename('new', 'kept');
  expect([colors.get('new'), colors.get('kept')]).toEqual([null, 'blue']);
});

test('the tag bar stays automatic until arranged, then keeps its order everywhere', async () => {
  const server = fakeServer();
  const first = globalThis.VylkTagColors.create({remote: server.remote});
  for (const tag of ['a', 'b', 'c']) first.set(tag, 'blue');
  expect(first.bar()).toBeNull();
  first.arrange(['c', 'a']);
  expect(first.bar()).toEqual(['c', 'a']);
  // A colour change or rename keeps the tag's place.
  first.set('c', 'red');
  first.rename('a', 'z');
  expect(first.bar()).toEqual(['c', 'z']);
  await first.flush();
  const second = globalThis.VylkTagColors.create({remote: server.remote});
  await second.load();
  expect(second.bar()).toEqual(['c', 'z']);
  // Hiding every tag still counts as arranged: the bar is empty, not automatic again.
  second.arrange([]);
  expect(second.bar()).toEqual([]);
});

test('a new device keeps saved settings for tags it shows before they load', async () => {
  const server = fakeServer();
  server.rows.set('saved', {id: 'saved', name: 'work', color: 'teal', bar: 1, revision: 4});
  const colors = globalThis.VylkTagColors.create({remote: server.remote});
  // The dashboard renders before the server answers.
  expect(colors.assign(['work'])).toBe(false);
  await colors.load();
  await colors.flush();
  expect([colors.get('work'), colors.bar()]).toEqual(['teal', ['work']]);
  expect(server.calls).toEqual([]);
});

test('an empty flush never blocks later edits from being sent', async () => {
  const server = fakeServer();
  const colors = globalThis.VylkTagColors.create({remote: server.remote});
  await colors.flush();
  colors.set('later', 'blue');
  await colors.flush();
  expect([...server.rows.values()].map(({name}) => name)).toEqual(['later']);
});

test('reads the retired purple as violet from every source', async () => {
  const {PALETTE, create, parse} = globalThis.VylkTagColors;
  expect(PALETTE.some((color) => color.id === 'purple')).toBe(false);
  expect(parse('{"blog":"purple"}')).toEqual({blog: 'violet'});

  // Encrypted vaults keep colours sealed, so old rows still arrive as purple.
  const server = fakeServer();
  server.rows.set('a', {id: 'a', name: 'synced', color: 'purple', revision: 1});
  const cache = memoryCache();
  await cache.write({
    rows: [{id: 'b', name: 'cached', color: 'purple', revision: 1}],
    pending: [{id: 'c', type: 'put', name: 'queued', color: 'purple'}],
  });
  const colors = create({remote: server.remote, cache});
  await colors.load();
  expect(colors.get('synced')).toBe('violet');
  expect(colors.get('queued')).toBe('violet');
});

test('every palette colour has a token and a data-color rule', () => {
  const css = readFileSync(new URL('../../style.css', import.meta.url), 'utf8');
  for (const {id} of globalThis.VylkTagColors.PALETTE) {
    expect(css).toContain(`--tag-${id}:`);
    expect(css).toContain(`[data-color='${id}']`);
  }
});
