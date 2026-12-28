import {beforeAll, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

beforeAll(async () => {
  await import('./icon.js');
  await import('./tags.js');
  await import('./tag-colors.js');
  await import('./tag-manager.js');
});

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

async function setup(initial) {
  const dom = new JSDOM(`<div id="tags-modal" class="hidden">
    <p id="tags-summary"></p>
    <form id="tags-new-form"><input id="tags-new-name"><button type="submit">Add</button></form>
    <ul id="tags-list"></ul></div>`);
  const document = dom.window.document;
  let notes = initial;
  const tagColors = globalThis.VylkTagColors.create({storage: memoryStorage()});
  tagColors.assign(notes.flatMap((note) => globalThis.VylkTags.split(note.tags)));
  // Problems with a typed name belong to that field; other failures are toasts.
  const fieldErrors = [];
  const toasts = [];
  const manager = globalThis.VylkTagManager.create({
    document,
    errors: {field: (target, text) => fieldErrors.push([target, text])},
    showToast: (text, kind) => toasts.push([text, kind]),
    loadNotes: async () => notes,
    modal: {open: (node) => node.classList.remove('hidden'), close: () => {}},
    onChange: () => {},
    retag: async (from, to) => {
      const hit = notes.filter((note) => globalThis.VylkTags.split(note.tags).includes(from));
      notes = notes.map((note) => ({
        ...note,
        tags: globalThis.VylkTags.replace(note.tags, from, to),
      }));
      return {changed: hit.length, skipped: 0};
    },
    tagColors,
  });
  await manager.open();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const rows = () =>
    [...document.querySelectorAll('.tag-row')].map(
      (row) => `${row.dataset.tag}:${row.querySelector('.tag-row-count').textContent}`,
    );
  const row = (tag) =>
    [...document.querySelectorAll('.tag-row')].find((r) => r.dataset.tag === tag);
  const key = (target, name) =>
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key: name, bubbles: true}));
  return {document, fieldErrors, notes: () => notes, row, rows, key, settle, tagColors, toasts};
}

test('lists the most used tags as the bar, then the rest alphabetically', async () => {
  const view = await setup([{tags: 'work, Blog'}, {tags: 'work'}]);
  view.tagColors.assign(['zero']);
  view.document.querySelector('#tags-new-name').value = 'Ideas';
  view.document
    .querySelector('#tags-new-form')
    .dispatchEvent(new view.document.defaultView.Event('submit'));
  await view.settle();
  expect(view.rows()).toEqual(['work:2 notes', 'Blog:1 note', 'Ideas:0 notes', 'zero:0 notes']);
  expect(view.tagColors.get('Ideas')).toBeTruthy();
});

test('refuses to add a tag that exists in another case', async () => {
  const view = await setup([{tags: 'work'}]);
  view.document.querySelector('#tags-new-name').value = 'WORK';
  view.document
    .querySelector('#tags-new-form')
    .dispatchEvent(new view.document.defaultView.Event('submit'));
  await view.settle();
  expect(view.rows()).toEqual(['work:1 note']);
  const [[field, text]] = view.fieldErrors;
  expect(field.id).toBe('tags-new-name');
  expect(text).toMatch(/already exists/);
});

test('renames a tag on every note and keeps its colour', async () => {
  const view = await setup([{tags: 'work, a'}, {tags: 'work'}]);
  const color = view.tagColors.get('work');
  const name = view.row('work').querySelector('.tag-row-name');
  name.value = 'job';
  view.key(name, 'Enter');
  await view.settle();
  expect(view.notes().map((note) => note.tags)).toEqual(['job,a', 'job']);
  expect(view.tagColors.get('job')).toBe(color);
  expect(view.document.activeElement.value).toBe('job');
});

test('renaming onto another tag asks before merging', async () => {
  const view = await setup([{tags: 'work, job'}, {tags: 'work'}]);
  const name = view.row('work').querySelector('.tag-row-name');
  name.value = 'JOB';
  view.key(name, 'Enter');
  expect(view.document.querySelector('.tag-row-confirm').textContent).toMatch(
    /Merge “work” into “job”/,
  );
  view.document.querySelector('.tag-row-confirm [data-action="confirm"]').click();
  await view.settle();
  expect(view.notes().map((note) => note.tags)).toEqual(['job', 'job']);
  expect(view.rows()).toEqual(['job:2 notes']);
});

test('deleting a used tag asks first; Escape backs out without closing', async () => {
  const view = await setup([{tags: 'work, a'}]);
  view.row('work').querySelector('.tag-row-delete').click();
  expect(view.document.querySelector('.tag-row-confirm').textContent).toMatch(
    /Remove “work” from 1 note/,
  );
  view.key(view.document.activeElement, 'Escape');
  expect(view.document.querySelector('.tag-row-confirm')).toBeNull();
  view.row('work').querySelector('.tag-row-delete').click();
  view.document.querySelector('.tag-row-confirm [data-action="confirm"]').click();
  await view.settle();
  expect(view.notes()[0].tags).toBe('a');
  expect(view.rows()).toEqual(['a:1 note']);
  expect(view.tagColors.get('work')).toBeNull();
});

test('rejects a name with a comma and restores the old one', async () => {
  const view = await setup([{tags: 'work'}]);
  const name = view.row('work').querySelector('.tag-row-name');
  name.value = 'a, b';
  view.key(name, 'Enter');
  expect(name.value).toBe('work');
  const [[field, text]] = view.fieldErrors;
  expect(field).toBe(name);
  expect(text).toMatch(/commas/);
  expect(view.notes()[0].tags).toBe('work');
});

test('recolours from the palette', async () => {
  const view = await setup([{tags: 'work'}]);
  view.row('work').querySelector('.tag-row-color').click();
  view.document.querySelector('.tag-swatch[data-swatch="pink"]').click();
  expect(view.tagColors.get('work')).toBe('pink');
  expect(view.row('work').dataset.color).toBe('pink');
});

test('confirms a change with a success toast instead of a status line', async () => {
  const view = await setup([{tags: 'work'}]);
  view.document.querySelector('#tags-new-name').value = 'ideas';
  view.document
    .querySelector('#tags-new-form')
    .dispatchEvent(new view.document.defaultView.Event('submit'));
  await view.settle();
  expect(view.toasts).toEqual([['Added “ideas”.', 'success']]);
  expect(view.fieldErrors).toEqual([]);
});

test('arrow keys on a handle move a tag through the bar and out of it', async () => {
  const view = await setup([{tags: 'a, b'}, {tags: 'a'}, {tags: 'c'}]);
  view.document.querySelector('#tags-new-name').value = 'd';
  view.document
    .querySelector('#tags-new-form')
    .dispatchEvent(new view.document.defaultView.Event('submit'));
  await view.settle();
  const handle = (tag) => view.row(tag).querySelector('.tag-row-handle');
  const groups = () =>
    [...view.document.querySelectorAll('.tag-row, .tags-group-hidden')].map((node) =>
      node.classList.contains('tag-row') ? node.dataset.tag : '|',
    );
  expect(groups()).toEqual(['a', 'b', 'c', '|', 'd']);
  view.key(handle('a'), 'ArrowDown');
  expect(groups()).toEqual(['b', 'a', 'c', '|', 'd']);
  expect(view.tagColors.bar()).toEqual(['b', 'a', 'c']);
  view.key(handle('c'), 'ArrowDown');
  expect(groups()).toEqual(['b', 'a', '|', 'c', 'd']);
  view.key(handle('d'), 'ArrowUp');
  expect(groups()).toEqual(['b', 'a', 'd', '|', 'c']);
  expect(view.document.activeElement).toBe(handle('d'));
});
