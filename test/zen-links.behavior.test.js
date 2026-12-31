// Links in Rich: the list that `@` and `[[` open, and the link box.
import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';
import {open, pipes, shown} from './zen-marked.js';
import {click, fill, get, press, until} from './user.js';

const file = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const notes = [
  {id: 'pipe', title: 'This | that', updated_at: '2025-01-01T10:00:00Z'},
  {id: 'list', title: 'Shopping list', updated_at: '2026-12-20T10:00:00Z'},
  {id: 'hours', title: 'Bike shop hours', updated_at: '2026-03-01T10:00:00Z'},
  {id: 'diary1', title: 'Diary', updated_at: '2026-01-02T10:00:00Z'},
  {id: 'diary2', title: 'Diary', updated_at: '2026-01-01T10:00:00Z'},
  {id: 'here', title: 'Shop open now', updated_at: '2026-12-21T10:00:00Z'},
];
const files = [
  {id: file, name: 'shop-front.webp', kind: 'image', size: 430080, createdAt: '2026-12-01'},
];

function connect(window, read = async () => notes, stores = true) {
  const created = [];
  let reads = 0;
  window.VylkLinkTargets.connect({
    notes: () => {
      reads++;
      return read();
    },
    files: () => files,
    note: async (id) => notes.find((note) => note.id === id) || null,
    currentNoteID: () => 'here',
    when: () => '2 days ago',
    createNote(title) {
      created.push(title);
      return stores ? 'made' : null;
    },
  });
  window.VylkAssets = {formatBytes: () => '420 KB'};
  return {created, reads: () => reads};
}

const panel = (window) => window.document.querySelector('.zen-mention');
const rows = (window) =>
  panel(window).hidden
    ? null
    : [...panel(window).querySelectorAll('.zen-suggest-label')].map((row) => row.textContent);
const highlighted = (window) =>
  panel(window).querySelector('.is-selected .zen-suggest-label')?.textContent ?? null;

function note(marked, options) {
  const zen = options ? createZen(marked, 0, 0, options) : open(marked);
  return {...zen, service: connect(zen.window)};
}
// Types and waits until the notes have been read, so that a closed list is a closed list.
async function type(zen, text) {
  zen.type(text);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test('@ lists the notes and files that fit, best first, and Enter links the first', async () => {
  const zen = note('Pack |');
  await type(zen, '@shop');
  expect(rows(zen.window)).toEqual([
    'Shopping list',
    'shop-front.webp',
    'Bike shop hours',
    'New note “shop”',
    'New file…',
  ]);
  expect(highlighted(zen.window)).toBe('Shopping list');
  expect(panel(zen.window).querySelector('b').textContent).toBe('Shop');
  expect(panel(zen.window).querySelector('small').textContent).toBe('2 days ago');
  zen.key('Enter');
  expect(shown(zen)).toBe('Pack [Shopping list|](/list)');
  expect(rows(zen.window)).toBeNull();
  zen.type(' and');
  expect(zen.editor.value).toBe('Pack [Shopping list](/list) and');
  zen.editor.undo();
  zen.editor.undo();
  // Undone, the typed name is text again and the list stays away.
  expect(shown(zen)).toBe('Pack @shop|');
  await type(zen, 'p');
  expect(rows(zen.window)).toBeNull();
  expect(zen.service.reads()).toBe(1);
});

test('the arrows, Tab and a click choose a row; Escape and moving away keep the text', async () => {
  const start = async () => {
    const zen = note('|');
    await type(zen, '@shop');
    return zen;
  };
  let zen = await start();
  zen.key('ArrowDown');
  zen.key('Tab');
  expect(zen.editor.value).toBe(`[shop-front.webp](/assets/${file})`);

  zen = await start();
  zen.key('ArrowUp');
  zen.key('ArrowUp');
  zen.key('Enter');
  await until(() => expect(zen.editor.value).toBe('[shop](/made)'));
  expect(zen.service.created).toEqual(['shop']);

  zen = await start();
  const row = panel(zen.window).querySelectorAll('.zen-suggest-row')[2];
  row.dispatchEvent(new zen.window.MouseEvent('pointerdown', {bubbles: true, cancelable: true}));
  row.click();
  expect(zen.editor.value).toBe('[Bike shop hours](/hours)');

  zen = await start();
  zen.key('Escape');
  expect(rows(zen.window)).toBeNull();
  await type(zen, 's');
  expect(rows(zen.window)).toBeNull();
  await type(zen, ' @di');
  expect(rows(zen.window)).toEqual(['Diary', 'Diary', 'New note “di”', 'New file…']);
  // A title that a note already has offers no second one.
  await type(zen, 'ary');
  expect(rows(zen.window)).toEqual(['Diary', 'Diary', 'New file…']);

  zen = await start();
  zen.key('ArrowLeft');
  expect(rows(zen.window)).toBeNull();
  expect(zen.editor.value).toBe('@shop');

  zen = await start();
  const outside = new zen.window.Event('pointerdown', {bubbles: true});
  zen.window.document.body.dispatchEvent(outside);
  expect(rows(zen.window)).toBeNull();
});

test('the list ranks names by how they match, then by date', async () => {
  const zen = note('|');
  await type(zen, '@');
  expect(rows(zen.window)).toEqual([
    'Shopping list',
    'Bike shop hours',
    'Diary',
    'Diary',
    'This | that',
    'New file…',
  ]);
  await type(zen, 'h');
  // The start of a word comes before the middle of a newer name.
  expect(rows(zen.window)[0]).toBe('Bike shop hours');
  expect(zen.service.reads()).toBe(1);
});

test('on a phone the best match is at the bottom, and the arrows follow the screen', async () => {
  const zen = note('|');
  zen.window.matchMedia = (query) => ({matches: query.includes('max-width')});
  await type(zen, '@shop');
  expect(panel(zen.window).classList.contains('is-docked')).toBe(true);
  zen.key('ArrowUp');
  expect(highlighted(zen.window)).toBe('shop-front.webp');
  zen.key('ArrowDown');
  expect(highlighted(zen.window)).toBe('Shopping list');
});

test('New file takes what was typed away and asks the app for a file to link', async () => {
  const zen = note('Meet |');
  const asked = [];
  zen.window.document.addEventListener('zen-slash-action', ({detail}) => asked.push(detail));
  await type(zen, '@shop');
  zen.key('ArrowUp');
  expect(highlighted(zen.window)).toBe('New file…');
  zen.key('Enter');
  expect(asked).toEqual([{action: 'link-file'}]);
  expect(shown(zen)).toBe('Meet |');
  expect(rows(zen.window)).toBeNull();

  // With nothing to link to, Enter ends the line.
  zen.window.VylkLinkTargets.connect({
    notes: async () => [],
    files: () => [],
    currentNoteID: () => null,
  });
  await type(zen, '@');
  expect(rows(zen.window)).toEqual(['New file…']);
  expect(highlighted(zen.window)).toBeNull();
});

test('Enter after a name nobody has creates that note', async () => {
  const zen = note('Meet me |');
  await type(zen, '@noon');
  expect(rows(zen.window)).toEqual(['New note “noon”', 'New file…']);
  expect(highlighted(zen.window)).toBe('New note “noon”');
  zen.key('Enter');
  await until(() => expect(zen.editor.value).toBe('Meet me [noon](/made)'));
  expect(zen.service.created).toEqual(['noon']);
});

test('the name stays text when its note was not stored, in the list and in the link box', async () => {
  let zen = note('Meet me |');
  connect(zen.window, undefined, false);
  await type(zen, '@noon');
  const before = zen.editor.value;
  zen.key('Enter');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(zen.editor.value).toBe(before);

  zen = note(before, {toolbar: true});
  connect(zen.window, undefined, false);
  zen.editor.setSelection(0, 4);
  zen.toolbar.format('link');
  const field = get(zen.window.document, 'combobox', 'Link to a note, file or web address');
  fill(field, '@Boats');
  await until(() =>
    expect(zen.window.document.querySelector('.is-selected').textContent).toContain('Boats'),
  );
  await click(get(zen.window.document, 'button', 'Apply link'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(zen.editor.value).toBe(before);
  expect(zen.window.document.querySelector('#zen-link-popup').hidden).toBe(false);
});

test('Enter after several words that match nothing ends the line, and creates no note', async () => {
  let zen = note('|');
  await type(zen, 'mail @kim today');
  expect(rows(zen.window)).toEqual(['New note “kim today”', 'New file…']);
  expect(highlighted(zen.window)).toBeNull();
  expect(zen.key('Enter').defaultPrevented).toBe(false);
  expect(zen.service.created).toEqual([]);
  expect(zen.editor.value).toBe('mail @kim today');

  // It can still be chosen, and brackets always ask for a link.
  zen = note('|');
  await type(zen, '@kim today');
  zen.key('ArrowDown');
  zen.key('Enter');
  expect(zen.service.created).toEqual(['kim today']);
  zen = note('|');
  await type(zen, '[[kim today');
  expect(highlighted(zen.window)).toBe('New note “kim today”');
});

test('text that goes on after an @ stops being a search', async () => {
  let zen = note('|');
  await type(zen, '@home, then');
  expect(rows(zen.window)).toBeNull();
  zen = note('|');
  await type(zen, '@home we will all go out');
  expect(rows(zen.window)).toBeNull();
  // Words of a title keep it open.
  zen = note('|');
  await type(zen, '@hours bike');
  expect(rows(zen.window)[0]).toBe('Bike shop hours');
});

test('an @ inside a word, before a space, or in code is only an @', async () => {
  for (const [before, text] of [
    ['mail |', 'ana@shop'],
    ['|', '@ shop'],
    ['```\n|\n```', '@shop'],
    ['a `b|c` d', ' @shop'],
    ['```math\nx|\n```', ' @shop'],
    ['see [the |docs](/x)', '@shop'],
  ]) {
    const zen = note(before);
    await type(zen, text);
    expect(rows(zen.window), before + text).toBeNull();
  }
});

test('a link goes in wherever text does', async () => {
  for (const [before, expected] of [
    ['|', '[Shopping list|](/list)'],
    ['# |', '# [Shopping list|](/list)'],
    ['- a\n- |', '- a\n- [Shopping list|](/list)'],
    ['- [ ] |', '- [ ] [Shopping list|](/list)'],
    ['> |', '> [Shopping list|](/list)'],
    ['> [!NOTE]\n> |', '> [!NOTE]\n> [Shopping list|](/list)'],
    ['one | two', 'one [Shopping list|](/list) two'],
    ['**bold | x**', '**bold [Shopping list|](/list) x**'],
    ['**bold |**', '**bold [Shopping list](/list)**|'],
    ['**| bold**', '**[Shopping list|](/list) bold**'],
    ['¦ a ¦ b ¦\n¦ - ¦ - ¦\n¦ | ¦ d ¦', '¦ a ¦ b ¦\n¦ - ¦ - ¦\n¦ [Shopping list|](/list) ¦ d ¦'],
  ]) {
    const zen = note(before);
    await type(zen, '@shopp');
    expect(highlighted(zen.window), before).toBe('Shopping list');
    zen.key('Enter');
    expect(shown(zen), before).toBe(pipes(expected));
  }
});

test('a cell starts a new text: an @ at its start opens the list', async () => {
  const zen = note('¦ a ¦ b ¦\n¦ - ¦ - ¦\n¦ c| ¦ d ¦');
  zen.editor.cellCaret(2, 1, 0);
  await type(zen, '@shopp');
  zen.key('Enter');
  expect(zen.editor.value.split('\n')[2]).toBe('| c | [Shopping list](/list)d |');
});

test('a title with a pipe stays inside its table cell', async () => {
  const zen = note('¦ a ¦ b ¦\n¦ - ¦ - ¦\n¦ | ¦ d ¦');
  await type(zen, '@this');
  zen.key('Enter');
  expect(zen.editor.value.split('\n')[2]).toBe('| [This \\| that](/pipe) | d |');
});

test('[[ opens the same list, and a title typed in full becomes its link', async () => {
  let zen = note('See|');
  await type(zen, '[[shop');
  expect(rows(zen.window)[0]).toBe('Shopping list');
  zen.key('Enter');
  expect(shown(zen)).toBe('See[Shopping list|](/list)');

  zen = note('See |');
  await type(zen, '[[shopping list]]');
  await until(() => expect(shown(zen)).toBe('See [shopping list|](/list)'));
  zen.editor.undo();
  expect(shown(zen)).toBe('See [[shopping list]]|');
  await type(zen, ' x');
  expect(zen.editor.value).toBe('See [[shopping list]] x');

  // Two notes share this title, so it stays text.
  zen = note('|');
  await type(zen, '[[Diary]]');
  expect(zen.editor.value).toBe('[[Diary]]');
});

test('notes that are read late change neither the caret nor what was typed since', async () => {
  const late = async (keys) => {
    const zen = open('See |');
    let done = null;
    connect(zen.window, () => new Promise((resolve) => (done = () => resolve(notes))));
    await keys(zen);
    done();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return zen;
  };
  let zen = await late((zen) => type(zen, '[[shopping list]] and eggs'));
  expect(shown(zen)).toBe('See [shopping list](/list) and eggs|');
  zen.editor.undo();
  expect(shown(zen)).toBe('See [[shopping list]] and eggs|');

  // The title was changed before the notes came.
  zen = await late(async (zen) => {
    await type(zen, '[[shopping list]]');
    zen.press('deleteContentBackward');
  });
  expect(shown(zen)).toBe('See [[shopping list]|');

  zen = await late((zen) => type(zen, '@shop'));
  expect(rows(zen.window)[0]).toBe('Shopping list');
  zen = await late(async (zen) => {
    await type(zen, '@shop');
    zen.key('ArrowLeft');
  });
  expect(rows(zen.window)).toBeNull();
  zen = await late(async (zen) => {
    await type(zen, '@shop');
    zen.key('Escape');
    await type(zen, 's');
  });
  expect(rows(zen.window)).toBeNull();
  expect(shown(zen)).toBe('See @shops|');
  zen = await late(async (zen) => {
    await type(zen, '@shop');
    zen.editor.undo();
    zen.editor.redo();
  });
  expect(rows(zen.window)).toBeNull();
});

test('the link box finds notes and files, and shows a note by its title', async () => {
  const {editor, window, toolbar} = note('Pack the usual things today', {toolbar: true});
  const box = window.document.querySelector('#zen-link-popup');
  const field = () => get(window.document, 'combobox', 'Link to a note, file or web address');
  const listed = () => [...box.querySelectorAll('.zen-suggest-label')].map((e) => e.textContent);
  const chosen = () => box.querySelector('.is-selected .zen-suggest-label')?.textContent;
  editor.setSelection(9, 21);
  toolbar.format('link');
  // An untouched or empty field lists nothing.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(listed()).toEqual([]);
  fill(field(), '@');
  expect(listed()[0]).toBe('Shopping list');
  const all = listed().length;
  fill(field(), '');
  expect(listed()).toEqual([]);
  fill(field(), '@bike');
  expect(listed()).toEqual(['Bike shop hours', 'New note “bike”']);
  expect(all).toBeGreaterThan(2);
  fill(field(), 'shop');
  expect(listed()).toEqual([
    'Shopping list',
    'shop-front.webp',
    'Bike shop hours',
    'New note “shop”',
  ]);
  expect(chosen()).toBe('Shopping list');
  press(field(), 'ArrowDown');
  press(field(), 'ArrowDown');
  expect(chosen()).toBe('Bike shop hours');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('Pack the [usual things](/hours) today');

  // Opened again it names the note, and the same text and note change nothing.
  editor.setSelection(12);
  toolbar.format('link');
  await until(() => expect(field().value).toBe('Bike shop hours'));
  await until(() => expect(listed()).toEqual([]));
  fill(field(), '');
  expect(listed()).toEqual([]);
  fill(field(), 'Bike shop hours');
  fill(get(window.document, 'textbox', 'Link text'), 'opening times');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('Pack the [opening times](/hours) today');

  // An address needs no list, unless something else fits it too.
  editor.setSelection(12);
  toolbar.format('link');
  await until(() => expect(field().value).toBe('Bike shop hours'));
  // A file's name can read like an address; the file comes first.
  fill(field(), 'shop-front.webp');
  expect(listed()).toEqual(['shop-front.webp', 'shop-front.webp']);
  expect(box.querySelector('.is-selected .zen-suggest-detail').textContent).toBe('420 KB');
  fill(field(), 'shop.example');
  expect(listed()).toEqual([]);
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('Pack the [opening times](https://shop.example) today');
});

test('the link box makes a note from a new name, and never a link to nowhere', async () => {
  const {editor, window, toolbar, service} = note('Ask Ana', {toolbar: true});
  const box = window.document.querySelector('#zen-link-popup');
  const field = () => get(window.document, 'combobox', 'Link to a note, file or web address');
  editor.setSelection(0, 3);
  toolbar.format('link');
  const list = box.querySelector('[role="listbox"]');
  fill(field(), '@');
  await until(() => expect(list.hidden).toBe(false));
  // Escape closes the list first; then nothing is chosen.
  press(field(), 'Escape');
  expect([list.hidden, box.hidden]).toEqual([true, false]);
  await click(get(window.document, 'button', 'Apply link'));
  expect(box.querySelector('[role="alert"]').textContent).toContain('No match');
  expect(editor.value).toBe('Ask Ana');
  fill(field(), '@Boats');
  expect(box.querySelector('.is-selected').textContent).toContain('New note “Boats”');
  // The list belongs to its own field.
  get(window.document, 'textbox', 'Link text').focus();
  expect(list.hidden).toBe(true);
  field().focus();
  expect(list.hidden).toBe(false);
  await click(get(window.document, 'button', 'Apply link'));
  await until(() => expect(editor.value).toBe('[Ask](/made) Ana'));
  expect(service.created).toEqual(['Boats']);
});

test('what is typed while the note is looked up stays', async () => {
  const {editor, window, toolbar} = note('[Ana](/list)', {toolbar: true});
  editor.setSelection(2);
  toolbar.format('link');
  const field = get(window.document, 'combobox', 'Link to a note, file or web address');
  fill(field, 'Di');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(field.value).toBe('Di');
});

test('an address of this app is stored as the note it names', async () => {
  const {editor, window, toolbar} = note('Ana', {toolbar: true});
  editor.setSelection(0, 3);
  toolbar.format('link');
  const address = `${window.location.origin}/list`;
  fill(get(window.document, 'combobox', 'Link to a note, file or web address'), address);
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Ana](/list)');
});

test('a caret that moves into a link gets the toolbar and the link’s card, and typing hides them', async () => {
  const pinned = [];
  const {editor, window, key, type} = note('a [link](/list) here', {
    toolbar: true,
    onLink: (link) => pinned.push(link?.textContent ?? null),
  });
  const toolbar = window.document.querySelector('#zen-selection-toolbar');
  const shown = () => [!toolbar.hidden, pinned.at(-1)];
  const move = async (start, end = start) => {
    editor.setSelection(start, end);
    window.document.dispatchEvent(new window.Event('selectionchange'));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await move(0);
  expect(shown()).toEqual([false, null]);
  await move(5);
  expect(shown()).toEqual([true, 'link']);
  type('x');
  await move(6);
  await move(6);
  expect(shown()).toEqual([false, null]);
  await move(5);
  expect(shown()).toEqual([true, 'lixnk']);
  // Escape hides both until the caret moves.
  key('Escape');
  await move(5);
  expect(shown()).toEqual([false, null]);
  await move(6);
  expect(shown()).toEqual([true, 'lixnk']);
  // A selection in the link has them too; one elsewhere has only the toolbar.
  await move(3, 8);
  expect(shown()).toEqual([true, 'lixnk']);
  await move(18, 20);
  expect(shown()).toEqual([true, null]);
  // The link box takes the place of both.
  await move(5);
  get(window.document, 'button', 'Edit link').click();
  expect(shown()).toEqual([false, null]);
  expect(window.document.querySelector('#zen-link-popup').hidden).toBe(false);
});

test('a finger in a link gets neither: a tap has the link’s sheet', async () => {
  const pinned = [];
  const {editor, window} = note('a [link](/list) here', {
    toolbar: true,
    onLink: (link) => pinned.push(link),
  });
  editor.touched = true;
  editor.setSelection(5);
  window.document.dispatchEvent(new window.Event('selectionchange'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(window.document.querySelector('#zen-selection-toolbar').hidden).toBe(true);
  expect(pinned.every((link) => link === null)).toBe(true);
});
