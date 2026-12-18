import {beforeAll, describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

beforeAll(async () => {
  await import('./tags.js');
  await import('./tag-input.js');
});

const notes = [{tags: 'work, planning'}, {tags: 'work'}, {tags: 'books'}];

async function setup(value = '') {
  const dom = new JSDOM(
    `<div class="note-tags-field"><input type="hidden" id="note-tags" value="${value}"><input id="note-tags-entry"></div><button id="after">after</button>`,
  );
  const document = dom.window.document;
  const field = document.querySelector('#note-tags');
  const entry = document.querySelector('#note-tags-entry');
  const saves = [];
  field.addEventListener('input', () => saves.push(field.value));
  const input = globalThis.VylkTagInput.create({
    document,
    field,
    entry,
    loadNotes: async () => notes,
    tagColors: {assign: () => {}, get: () => 'blue', names: () => ['ideas']},
  });
  entry.focus();
  await new Promise((resolve) => setTimeout(resolve));
  const key = (target, name) =>
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key: name, bubbles: true}));
  const type = (text) => {
    entry.value += text;
    entry.dispatchEvent(new dom.window.Event('input', {bubbles: true}));
  };
  const chips = () =>
    [...document.querySelectorAll('.tag-input-chips .tag')].map((c) => c.dataset.tag);
  const options = () =>
    [...document.querySelectorAll('.tag-suggestion')].map((item) => item.textContent);
  return {document, entry, field, input, key, type, chips, options, saves};
}

describe('suggestions', () => {
  const counts = new Map([
    ['work', 5],
    ['planning', 2],
    ['homework', 3],
  ]);
  const pick = (query, selected = []) =>
    globalThis.VylkTagInput.suggestions(counts, query, selected).map((option) =>
      option.create ? `+${option.tag}` : option.tag,
    );

  test('rank prefix matches first, then use count, and offer to create new text', () => {
    expect(pick('wo')).toEqual(['work', 'homework', '+wo']);
  });

  test('skip tags on the note and never offer a tag that exists in another case', () => {
    expect(pick('', ['work'])).toEqual(['homework', 'planning']);
    expect(pick('WORK')).toEqual(['work', 'homework']);
    expect(pick('Work', ['work'])).toEqual(['homework']);
  });
});

describe('tag input', () => {
  test('shows saved tags as chips without rewriting the saved value', async () => {
    const view = await setup('work,  planning,work');
    expect(view.chips()).toEqual(['work', 'planning']);
    expect(view.field.value).toBe('work,  planning,work');
    expect(view.saves).toEqual([]);
  });

  test('the field is marked while it has tags', async () => {
    const empty = await setup('');
    expect(empty.entry.closest('.note-tags-field').classList.contains('has-tags')).toBe(false);
    const tagged = await setup('work');
    expect(tagged.entry.closest('.note-tags-field').classList.contains('has-tags')).toBe(true);
  });

  test('Enter and commas add tags; repeats in any case are refused', async () => {
    const view = await setup();
    view.type('Deep  work');
    view.key(view.entry, 'Enter');
    view.type('ideas, IDEAS, deep work,');
    expect(view.chips()).toEqual(['Deep work', 'ideas']);
    expect(view.entry.value).toBe('');
    expect(view.field.value).toBe('Deep work,ideas');
    expect(view.document.querySelector('[aria-live]').textContent).toMatch(/already on this note/);
  });

  test('pasting a list adds every tag and keeps the unfinished one in the entry', async () => {
    const view = await setup();
    view.type('a, b,, c, d');
    expect(view.chips()).toEqual(['a', 'b', 'c']);
    expect(view.entry.value).toBe('d');
  });

  test('picking a suggestion uses its spelling', async () => {
    const view = await setup();
    view.type('PLAN');
    expect(view.options()[0]).toMatch(/^planning/);
    view.key(view.entry, 'Enter');
    expect(view.chips()).toEqual(['planning']);
  });

  test('leaving the field keeps typed text as a tag', async () => {
    const view = await setup('work');
    view.type('draft');
    view.document.querySelector('#after').focus();
    expect(view.chips()).toEqual(['work', 'draft']);
    expect(view.saves.at(-1)).toBe('work,draft');
  });

  test('the entry asks for one more tag beside chips, and for tags when there are none', async () => {
    const view = await setup('work');
    expect(view.entry.placeholder).toBe('Add tag');
    view.input.setValue('');
    expect(view.entry.placeholder).toBe('Add tags');
  });

  test('Alt+Arrow moves the selected chip, saves the order and keeps it selected', async () => {
    const view = await setup('a, b, c');
    const alt = (target, key) =>
      target.dispatchEvent(
        new view.document.defaultView.KeyboardEvent('keydown', {key, altKey: true, bubbles: true}),
      );
    view.key(view.entry, 'Backspace');
    alt(view.document.activeElement, 'ArrowLeft');
    expect(view.chips()).toEqual(['a', 'c', 'b']);
    expect(view.saves.at(-1)).toBe('a,c,b');
    expect(view.document.activeElement.closest('.tag').dataset.tag).toBe('c');
    alt(view.document.activeElement, 'ArrowLeft');
    alt(view.document.activeElement, 'ArrowLeft');
    expect(view.chips()).toEqual(['c', 'a', 'b']);
    expect(view.document.querySelector('[aria-live]').textContent).toBe(
      'Moved c to position 1 of 3.',
    );
  });

  test('Backspace selects the last chip first and deletes it on the second press', async () => {
    const view = await setup('a, b');
    view.key(view.entry, 'Backspace');
    expect(view.chips()).toEqual(['a', 'b']);
    expect(view.document.activeElement.getAttribute('aria-label')).toBe('Remove b');
    view.key(view.document.activeElement, 'Backspace');
    expect(view.chips()).toEqual(['a']);
    expect(view.document.activeElement.getAttribute('aria-label')).toBe('Remove a');
    view.key(view.document.activeElement, 'Backspace');
    expect(view.chips()).toEqual([]);
    expect(view.document.activeElement).toBe(view.entry);
    expect(view.saves).toEqual(['a', '']);
  });

  test('Escape cancels typed text, so leaving afterwards adds nothing', async () => {
    const view = await setup();
    view.type('pla');
    view.key(view.entry, 'Escape');
    expect(view.entry.value).toBe('');
    view.document.querySelector('#after').focus();
    expect(view.chips()).toEqual([]);
    expect(view.saves).toEqual([]);
  });

  test('a read-only field refuses every change', async () => {
    const view = await setup('a');
    view.entry.readOnly = true;
    view.type('b,');
    view.key(view.entry, 'Backspace');
    view.document.querySelector('.tag-remove').click();
    expect(view.chips()).toEqual(['a']);
    expect(view.saves).toEqual([]);
  });

  test('loading another note replaces the chips', async () => {
    const view = await setup('a');
    view.type('half');
    view.input.setValue('x, y');
    expect(view.chips()).toEqual(['x', 'y']);
    expect(view.entry.value).toBe('');
  });
});
