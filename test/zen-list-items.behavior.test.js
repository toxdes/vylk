import {expect, test} from 'vitest';
import {afterKeys, createMarked, createZen, readMarked} from './zen-fixture.js';

const list = 'Intro\n\n- [ ] one\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter';

const entryFor = (editor, text) =>
  editor.blockEntries().find((entry) => editor.value.startsWith(text, entry.start));

const up = 'Alt+Shift+ArrowUp';
const down = 'Alt+Shift+ArrowDown';

// The note after a block action on the block at the caret, or on the one whose handle is at
// line `handle`.
function afterAction(marked, action, handle = null) {
  const zen = createMarked(marked);
  zen.editor.openBlockMenu(null, handle);
  const buttons = [...zen.window.document.querySelectorAll('.zen-menu-item')];
  const button = buttons.find((item) => item.textContent === action);
  if (button.disabled) return 'disabled';
  button.click();
  return readMarked(zen);
}

function drop({editor, window}, from, to, placement) {
  const moving = entryFor(editor, from);
  const target = entryFor(editor, to);
  return window.VylkInteractive.moveMarkdownUnit(
    editor.value,
    editor.blockEntries(),
    moving.start,
    moving.scope,
    target.start,
    target.scope,
    placement,
  )?.source;
}

test('a list offers each item, with its nested items, as its own drag entry', () => {
  const {editor} = createZen(list);
  const items = editor.blockEntries().filter((entry) => entry.kind === 'list-item');
  expect(items.map((entry) => editor.value.slice(entry.start, entry.end).trim())).toEqual([
    '- [ ] one',
    '- [ ] two\n  - [ ] nested',
    '- [ ] nested',
    '- [x] three',
  ]);
  const two = entryFor(editor, '- [ ] two');
  expect(two.label).toBe('task');
  expect(two.dragElements).toHaveLength(1);
  expect(two.afterElement.textContent).toBe('nested');
});

test('a dropped item joins the list it lands in and leaves its own list whole', () => {
  const zen = createZen(list);
  expect(drop(zen, '- [x] three', '- [ ] one', 'before')).toBe(
    'Intro\n\n- [x] three\n- [ ] one\n- [ ] two\n  - [ ] nested\n\nAfter',
  );
  expect(drop(zen, '  - [ ] nested', '- [ ] one', 'before')).toBe(
    'Intro\n\n- [ ] nested\n- [ ] one\n- [ ] two\n- [x] three\n\nAfter',
  );
  expect(drop(zen, '- [ ] one', 'After', 'after')).toBe(
    'Intro\n\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter\n\n- [ ] one',
  );
});

test('an empty item keeps its marker when it moves', () => {
  const zen = createZen('- a\n- b\n- ');
  expect(drop(zen, '- a', '- b', 'after')).toBe('- b\n- a\n- ');
  const last = createZen('- a\n- b\n- ');
  last.editor.setSelection(last.editor.length);
  last.editor.moveBlock(-1);
  last.editor.moveBlock(-1);
  expect(last.editor.value).toBe('- \n- a\n- b');
});

test('block actions on an item move, copy and delete that item only', () => {
  const caret = list.indexOf('one');
  const moved = createZen(list, caret);
  expect(moved.editor.moveBlock(1)).toBe(true);
  expect(moved.editor.value).toBe(
    'Intro\n\n- [ ] two\n  - [ ] nested\n- [ ] one\n- [x] three\n\nAfter',
  );
  expect(moved.editor.selection().start).toBe(moved.editor.value.indexOf('one'));
  moved.editor.undo();
  expect(moved.editor.value).toBe(list);

  const copied = createZen(list, caret);
  expect(copied.editor.duplicateBlock()).toBe(true);
  expect(copied.editor.value).toBe(
    'Intro\n\n- [ ] one\n- [ ] one\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter',
  );

  const deleted = createZen(list, list.indexOf('two'));
  expect(deleted.editor.deleteBlock()).toBe(true);
  expect(deleted.editor.value).toBe('Intro\n\n- [ ] one\n- [x] three\n\nAfter');
});

test('the first item has nothing above it, and a one-item list moves as a block', () => {
  const first = createZen(list, list.indexOf('one'));
  expect(first.editor.moveBlock(-1)).toBe(false);
  expect(first.editor.value).toBe(list);

  const single = 'Intro\n\n- [ ] only';
  const alone = createZen(single, single.indexOf('only'));
  expect(alone.editor.moveBlock(-1)).toBe(true);
  expect(alone.editor.value).toBe('- [ ] only\n\nIntro');
});

test('an item moves with everything in it, from any of its lines', () => {
  const code = '```\n  x\n  ```';
  for (const item of ['- a¦\n  b\n\n  c', '- a\n  b¦\n\n  c', '- a\n  b\n\n  c¦'])
    expect(afterKeys(`${item}\n- d`, down)).toBe(`- d\n${item}`);
  expect(afterKeys(`- a¦\n  ${code}\n- d`, down)).toBe(`- d\n- a¦\n  ${code}`);
  expect(afterKeys('- a\n\n  - b\n\n    c¦\n  - d', down)).toBe('- a\n\n  - d\n  - b\n\n    c¦');
  // The whole list moves past other blocks, and an empty line moves nothing.
  expect(afterKeys('- a¦\n\n  b\n\nText', down)).toBe('Text\n\n- a¦\n\n  b');
  expect(afterKeys('- a\n¦\n- b\n\nText', down)).toBe('- a\n¦\n- b\n\nText');
  const between = createMarked('- a\n¦\n- b');
  expect(between.editor.openBlockMenu()).toBe(false);
  // Bullets and numbers are lists of their own.
  expect(afterKeys('- x\n  - a\n  1. b¦\n  2. c', up)).toBe('- x\n  - a\n  1. b¦\n  2. c');
});

test('numbers and the space between items stay where they are', () => {
  expect(afterKeys('5. a\n6. b¦\n\n7. c', up)).toBe('5. b¦\n6. a\n\n7. c');
  expect(afterKeys('9. a¦\n\n   x\n10. b', down)).toBe('9. b\n10. a¦\n\n    x');
  expect(drop(createZen('- a\n- b\n\n- c\n\nEnd'), '- c', '- a', 'before')).toBe(
    '- c\n- a\n\n- b\n\nEnd',
  );
});

test('a paragraph moves with its line breaks, and the space around it stays', () => {
  expect(afterKeys('A\n\nb¦\nc\n\n\nD', down)).toBe('A\n\nD\n\n\nb¦\nc');
  expect(afterKeys('A\n\nb\nc¦', up)).toBe('b\nc¦\n\nA');
  // Text never joins what it lands below.
  expect(afterKeys('- a\n# H\n\nb¦', up)).toBe('- a\n\nb¦\n\n# H');
  expect(afterKeys('A¦\n\n# H\nb', down)).toBe('# H\n\nA¦\n\nb');
  expect(afterKeys('A\n\n¦b\n¦\nC', down)).toBe('A\n\nC\n\n¦b');
  expect(afterAction('A\n# H¦\n1. b', 'Delete')).toBe('A¦\n1. b');
  expect(afterAction('A\n# H¦\n3. b', 'Delete')).toBe('A¦\n\n3. b');
  expect(afterAction('A\n\nb¦\nc', 'Delete')).toBe('A¦');
  expect(afterAction('b¦\nc\n\nA', 'Duplicate')).toBe('b\nc\n\nb¦\nc\n\nA');
});

test('an item is copied and deleted with everything in it', () => {
  expect(afterAction('- a\n\n  b¦\n- c', 'Duplicate')).toBe('- a\n\n  b\n- a\n\n  b¦\n- c');
  expect(afterAction('- a\n- b\n\n  c¦\n- d', 'Delete')).toBe('- a¦\n- d');
  expect(afterAction('- a\n\n- b¦\n\n- c', 'Delete')).toBe('- a¦\n\n- c');
  expect(afterAction('1. a\n2. b¦\n3. c', 'Delete')).toBe('1. a¦\n2. c');
  expect(afterAction('- a\n  1. b¦\n  2. c\n  3. d', 'Delete')).toBe('- a¦\n  1. c\n  2. d');
});

test('the handle of a block in an item acts on that block, inside the item', () => {
  const note = '- a¦\n  more\n\n  text\n  ```\n  x\n  ```\n- b';
  const code = '  ```\n  x\n  ```';
  // Beside any line of an item's own text it is the item's.
  expect(afterAction(note, 'Move down', 1)).toBe(`- b\n- a¦\n  more\n\n  text\n${code}`);
  expect(afterAction(note, 'Move up', 5)).toBe(
    `- a\n  more\n\n  \`\`\`\n  ¦x\n  \`\`\`\n\n  text\n- b`,
  );
  expect(afterAction(note, 'Move down', 5)).toBe('disabled');
  expect(afterAction(note, 'Move up', 3)).toBe('disabled');
  // Also in a section without its end.
  const section = '<details open>\n<summary>T</summary>\n\n- a¦\n- b';
  expect(afterAction(section, 'Move down', 3)).toContain('- b\n- a¦\n</details>');
  expect(afterAction(note, 'Delete', 5)).toBe('- a\n  more\n\n  text¦\n- b');
});

test('what is dropped in a list goes as deep as what it lands beside', () => {
  const note = '1. a\n   - b\n\n   text\n2. c\n\nEnd';
  expect(drop(createZen(note), 'End', '   - b', 'before')).toBe(
    '1. a\n\n   End\n\n   - b\n\n   text\n2. c',
  );
  expect(drop(createZen(note), '   text', 'End', 'after')).toBe(
    '1. a\n   - b\n\n2. c\n\nEnd\n\ntext',
  );
  expect(drop(createZen(note), '1. a', 'End', 'after')).toBe(
    '1. c\n\nEnd\n\n1. a\n   - b\n\n   text',
  );
  // A numbered item takes the number of its new place.
  expect(drop(createZen('- a\n  - b\n\n1. c\n2. d'), '2. d', '  - b', 'after')).toBe(
    '- a\n  - b\n  1. d\n\n1. c',
  );
  expect(drop(createZen('1. a\n2. b\n\nx\n\n1. c'), '1. c', '2. b', 'after')).toBe(
    '1. a\n2. b\n3. c\n\nx',
  );
  // An item can hold any block.
  expect(drop(createZen('- a\n  - b\n\n# H'), '# H', '  - b', 'before')).toBe(
    '- a\n\n  # H\n\n  - b',
  );
  const table = '| c | d |\n| - | - |\n| 1 | 2 |';
  expect(drop(createZen(`- a\n\n  b\n\n${table}`), '| c', '  b', 'after')).toBe(
    `- a\n\n  b\n\n${table.replace(/^/gm, '  ')}`,
  );
  expect(drop(createZen('- a\n\n  > b\n  > c\n\nEnd'), '  > b', 'End', 'after')).toBe(
    '- a\n\nEnd\n\n> b\n> c',
  );
  expect(drop(createZen('- a\n  ```\n  x\n  ```\n  - b\n\nEnd'), '  ```', 'End', 'after')).toBe(
    '- a\n  - b\n\nEnd\n\n```\nx\n```',
  );
});

test('an outer item after a blank line and a nested one is drawn at its own depth', () => {
  const {editor} = createZen('- a\n\n  - b\n- c');
  const lists = [...editor.element.querySelectorAll('.zen-list')];
  expect(lists.map((element) => [element.dataset.indent, element.textContent])).toEqual([
    ['0', 'a'],
    ['1', 'b'],
    ['0', 'c'],
  ]);
});
