import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

// `|` marks the caret in a note's source.
function open(marked, options) {
  const at = marked.indexOf('|');
  return createZen(marked.replace('|', ''), at, at, options);
}

function shown({editor}) {
  const {start} = editor.selection();
  return `${editor.value.slice(0, start)}|${editor.value.slice(start)}`;
}

// Runs one action, checks the source and caret, then that a single undo and
// redo go back and forth between the two.
function becomes(before, action, after) {
  const zen = open(before);
  const source = zen.editor.value;
  action(zen);
  expect(shown(zen), before).toBe(after);
  zen.editor.undo();
  expect(zen.editor.value, `undo of ${before}`).toBe(source);
  zen.editor.redo();
  expect(shown(zen), `redo of ${before}`).toBe(after);
  return zen;
}

const enter = (zen) => zen.press('insertParagraph');
const softBreak = (zen) => zen.press('insertLineBreak');
const backspace = (zen) => zen.press('deleteContentBackward');
const tab = (zen) => zen.key('Tab');
const shiftTab = (zen) => zen.key('Tab', {shiftKey: true});
const block = (kind) => (zen) => {
  zen.editor.setBlock(kind);
  zen.editor.settle();
};

// The nesting of a note's lists, as `text` or `[text, [children]]`.
function outline(root) {
  const items = (list) =>
    [...list.children].map((item) => {
      const nested = [...item.children].filter((child) => child.matches('ul, ol'));
      const own = [...item.childNodes]
        .filter((node) => !nested.includes(node))
        .map((node) => node.textContent)
        .join('')
        .trim();
      return nested.length ? [own, nested.flatMap(items)] : own;
    });
  return [...root.querySelectorAll('ul, ol')]
    .filter((list) => !list.parentElement.closest('li'))
    .map(items);
}

test('Rich nests list items as Preview does', () => {
  for (const source of [
    '- a\n  - b\n    - c\n- d',
    '- a\n    - b\n        - c',
    '- a\n\t- b\n\t\t- c',
    '1. a\n   1. b\n      1. c\n2. d',
    '1. a\n  2. b',
    '10. a\n    - b',
    '10. a\n   - b',
    '- [ ] a\n  - [x] b',
    '- a\n   - b\n  - c',
    '> - a\n>   - b\n> - c',
    '> 1. a\n>    - b',
  ]) {
    const {element, window} = createZen(source);
    const preview = window.document.createElement('div');
    preview.innerHTML = window.marked.parse(source, {gfm: true});
    expect(outline(element), source).toEqual(outline(preview));
  }
});

test('Tab nests an item with everything under it, and Shift+Tab lifts it back', () => {
  becomes('- a\n- o|ne\n  - kid\n- z', tab, '- a\n  - o|ne\n    - kid\n- z');
  becomes('- a\n  - o|ne\n    - kid\n- z', shiftTab, '- a\n- o|ne\n  - kid\n- z');
  becomes('- a\n- o|ne\n  more\n- z', tab, '- a\n  - o|ne\n    more\n- z');
  becomes('> - a\n> - o|ne\n>   - kid', tab, '> - a\n>   - o|ne\n>     - kid');
  // The first item has nothing to nest in.
  const first = open('- o|ne\n- two');
  expect(tab(first).defaultPrevented).toBe(true);
  expect(shown(first)).toBe('- o|ne\n- two');
});

test('Tab moves the items of a selection together', () => {
  const mixed = createZen('1. a\n- b\n- c', 5, 12);
  tab(mixed);
  expect(mixed.editor.value).toBe('1. a\n   - b\n   - c');
  const {editor, key} = createZen('- a\n- b\n- c\n- d', 6, 11);
  key('Tab');
  expect(editor.value).toBe('- a\n  - b\n  - c\n- d');
  expect(editor.selection()).toMatchObject({start: 8, end: 15});
  key('Tab', {shiftKey: true});
  expect(editor.value).toBe('- a\n- b\n- c\n- d');
  // The first cannot move, and does not hold back the others either way.
  const all = createZen('- a\n- b\n  - c', 2, 13);
  all.key('Tab');
  expect(all.editor.value).toBe('- a\n  - b\n    - c');
  all.key('Tab', {shiftKey: true});
  expect(all.editor.value).toBe('- a\n- b\n  - c');
  all.key('Tab', {shiftKey: true});
  expect(all.editor.value).toBe('- a\n- b\n- c');
});

test('a nested item after a blank line is set in', () => {
  const {element} = createZen('- a\n\n  - b\n\n- c');
  const depths = [...element.children[0].children].map((box) =>
    box.style.getPropertyValue('--zen-list-depth'),
  );
  expect(depths).toEqual(['', '', '1', '', '']);
});

test('what was nested in an item stays a list when the item becomes text', () => {
  becomes('- |a\n    - kid\n- z', backspace, '|a\n\n- kid\n- z');
  becomes('- a\n  - |b\n    - kid', backspace, '- a\n- |b\n  - kid');
  becomes('10. |a\n    - kid', backspace, '|a\n\n- kid');
});

test('Enter at the end of a line starts an item with the lines below it', () => {
  becomes('- a|\n  more\n- z', enter, '- a\n- |more\n- z');
});

test('Shift+Tab takes the items below along as nested ones', () => {
  becomes('- a\n  1. |b\n  2. c', shiftTab, '- a\n- |b\n  1. c');
  becomes('- a\n  1. |b\n\n  2. c', shiftTab, '- a\n- |b\n\n  1. c');
});

test('a nested number starts at the text of its parent and counts from 1', () => {
  becomes('1. one\n2. t|wo\n3. three', tab, '1. one\n   1. t|wo\n2. three');
  becomes('1. one\n   1. t|wo\n   2. x\n2. three', shiftTab, '1. one\n2. t|wo\n   1. x\n3. three');
  becomes('10. ten\n11. n|ext', tab, '10. ten\n    1. n|ext');
});

test('Enter numbers the items after the new one', () => {
  becomes('1. a|\n5) z', enter, '1. a\n2. |\n5) z');
  becomes('1. one|\n2. two\n3. three', enter, '1. one\n2. |\n3. two\n4. three');
  becomes('1) one|', enter, '1) one\n2) |');
  // A wider number moves what is nested under it.
  becomes('8. a|\n9. b\n   - kid\n10. c', enter, '8. a\n9. |\n10. b\n    - kid\n11. c');
  becomes('* one|', enter, '* one\n* |');
});

test('removing or joining items keeps the numbers in order', () => {
  becomes('1. one\n2. |two\n3. three', backspace, '1. one\n\n|two\n\n2. three');
  const {editor, press} = createZen('1. one\n2. two\n3. three', 0, 7);
  press('deleteContentBackward');
  expect(editor.value).toBe('1. two\n2. three');
});

test('Enter at the start of an item opens one above and leaves its text alone', () => {
  becomes('- [x] |done\n- [ ] next', enter, '- [ ] \n- [x] |done\n- [ ] next');
  becomes('1. |one\n2. two', enter, '1. \n2. |one\n3. two');
  becomes('- |one\n  - kid', enter, '- \n- |one\n  - kid');
  becomes('> - |one', enter, '> - \n> - |one');
});

test('Enter on an empty item leaves the list with a blank line on both sides', () => {
  const zen = open('1. one\n2. two|\n3. three');
  enter(zen);
  enter(zen);
  expect(shown(zen)).toBe('1. one\n2. two\n\n|\n\n3. three');
  zen.type('para');
  const html = zen.window.marked.parse(zen.editor.value, {gfm: true});
  expect(html).toContain('<p>para</p>');
  expect(html).toContain('<ol start="3">');
});

test('Enter leaves a list in a quote, then the quote', () => {
  const zen = open('> - one|');
  enter(zen);
  expect(shown(zen)).toBe('> - one\n> - |');
  enter(zen);
  expect(shown(zen)).toBe('> - one\n>\n> |');
  enter(zen);
  expect(shown(zen)).toBe('> - one\n\n|');
});

test('Shift+Enter adds a line to the same item, quote or callout', () => {
  becomes('- a\n- |b', softBreak, '- a\n- \n- |b');
  for (const [before, after, kept] of [
    ['- one|\n- two', '- one\n  n|\n- two', 2],
    ['1. one\n2. two|\n3. three', '1. one\n2. two\n   n|\n3. three', 3],
    ['- [ ] one|\n- [ ] two', '- [ ] one\n  n|\n- [ ] two', 2],
    ['- a\n  - b|\n- c', '- a\n  - b\n    n|\n- c', 3],
    ['> - one|\n> - two', '> - one\n>   n|\n> - two', 2],
  ]) {
    const zen = open(before);
    softBreak(zen);
    zen.type('n');
    expect(shown(zen)).toBe(after);
    expect(zen.element.querySelectorAll('li'), before).toHaveLength(kept);
    const items = zen.window.document.createElement('div');
    items.innerHTML = zen.window.marked.parse(zen.editor.value, {gfm: true});
    expect(items.querySelectorAll('li'), before).toHaveLength(kept);
  }
  becomes('> one|\n> two', softBreak, '> one\n> |\n> two');
  // The new line is empty: Enter starts the next item, Backspace takes it back.
  const pending = open('- one|\n- two');
  softBreak(pending);
  expect(pending.element.querySelectorAll('ul')).toHaveLength(1);
  enter(pending);
  expect(shown(pending)).toBe('- one\n- |\n- two');
  const numbered = open('1. one|\n2. two');
  softBreak(numbered);
  enter(numbered);
  expect(shown(numbered)).toBe('1. one\n2. |\n3. two');
  const back = open('- one|\n- two');
  softBreak(back);
  backspace(back);
  expect(shown(back)).toBe('- one|\n- two');
});

test('paragraphs become a tight list and go back to paragraphs', () => {
  for (const [kind, list] of [
    ['bullet', '- one\n- two\n- three'],
    ['ordered', '1. one\n2. two\n3. three'],
    ['todo', '- [ ] one\n- [ ] two\n- [ ] three'],
  ]) {
    const source = 'one\n\ntwo\n\nthree';
    const {editor} = createZen(source, 0, source.length);
    block(kind)({editor});
    expect(editor.value).toBe(list);
    block(kind)({editor});
    expect(editor.value).toBe(source);
  }
});

test('changing the kind of a list keeps nesting, ticks and numbers', () => {
  const nested = '- a\n  - b\n- c';
  const {editor} = createZen(nested, 0, nested.length);
  block('ordered')({editor});
  expect(editor.value).toBe('1. a\n   1. b\n2. c');
  block('todo')({editor});
  expect(editor.value).toBe('- [ ] a\n  - [ ] b\n- [ ] c');
  // One item takes what is nested in it along.
  becomes('- a|\n  - kid\n- z', block('ordered'), '1. a|\n   - kid\n- z');
  becomes('- a\n- b|\n- c', block('bullet'), '- a\n\nb|\n\n- c');
  becomes('one\n\n|', block('bullet'), 'one\n\n- |');
  const ticked = createZen('- [x] a\n- b', 0, 11);
  block('todo')(ticked);
  expect(ticked.editor.value).toBe('- [x] a\n- [ ] b');
});

test('ticking a task leaves the caret where it was', () => {
  const press = createZen('- [ ] one');
  const down = new press.window.Event('pointerdown', {bubbles: true, cancelable: true});
  press.element.querySelector('.zen-todo-checkbox').dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  const {editor, element, type} = createZen('- [ ] one\n- [ ] two', 19, 19);
  element.querySelector('.zen-todo-checkbox').click();
  expect(editor.value).toBe('- [x] one\n- [ ] two');
  type('X');
  expect(editor.value).toBe('- [x] one\n- [ ] twoX');
  // `[]` grows by the tick.
  const short = createZen('- [] one\n- [] two', 17, 17);
  short.element.querySelector('.zen-todo-checkbox').click();
  short.type('X');
  expect(short.editor.value).toBe('- [x] one\n- [] twoX');
});

test('a divider goes below the text, apart from it', () => {
  becomes('Text|', block('divider'), 'Text\n\n---\n\n|');
  becomes('Text|\n\nNext', block('divider'), 'Text\n\n---\n\n|\n\nNext');
  const slash = open('Text |');
  slash.type('/divider');
  slash.key('Enter');
  expect(shown(slash)).toBe('Text\n\n---\n\n|');
  // Typed right under text, it would make the text a heading.
  const typed = open('Agenda|');
  softBreak(typed);
  typed.type('---');
  expect(shown(typed)).toBe('Agenda\n\n---\n\n|');
});

test('lines pasted in a list become items', () => {
  const paste = (text) => (zen) => zen.paste(text);
  becomes('- item|', paste('one\ntwo\nthree\n'), '- itemone\n- two\n- three|');
  becomes('- |', paste('- a\n- b'), '- a\n- b|');
  becomes('1. x\n2. |\n3. y', paste('a\nb'), '1. x\n2. a\n3. b|\n4. y');
  becomes('- item|\n- last', paste('- a\n  - b'), '- item\n- a\n  - b|\n- last');
  becomes('- [x] do|ne', paste('one\ntwo'), '- [x] doone\n- [ ] two|ne');
  // Another block gets its own lines.
  const {editor, paste: insert} = open('- item|');
  insert('# Title\ntext');
  expect(editor.value).toBe('- item\n\n# Title\ntext');
});

test('a numbered task shows its number and a box to tick', () => {
  const {editor, element} = createZen('1. [ ] one\n2. two\n3. [x] three');
  expect(element.querySelectorAll('ol > li')).toHaveLength(3);
  const boxes = element.querySelectorAll('.zen-todo-checkbox');
  expect([...boxes].map((box) => box.checked)).toEqual([false, true]);
  expect(element.querySelector('ol').textContent).not.toContain('[');
  boxes[0].click();
  expect(editor.value).toBe('1. [x] one\n2. two\n3. [x] three');
});

test('a list that starts at zero shows zero', () => {
  const {element} = createZen('0. a\n1. b');
  expect(element.querySelector('ol').getAttribute('start')).toBe('0');
});

test('a list with `)` after one with `.` is a list of its own, as in Preview', () => {
  const lists = ({element}) =>
    [...element.querySelectorAll('ol')].map((list) => [
      list.start,
      list.querySelectorAll(':scope > li').length,
    ]);
  const zen = createZen('1. a\n2. b\n5) c\n6) d');
  expect(lists(zen)).toEqual([
    [1, 2],
    [5, 2],
  ]);
  // One sign changed by hand joins and parts them in the same way.
  const {editor} = zen;
  editor.replaceRange(6, 7, ')');
  expect(editor.value).toBe('1. a\n2) b\n5) c\n6) d');
  expect(lists(zen)).toEqual([
    [1, 1],
    [2, 3],
  ]);
  expect(lists(createZen('- x\n  1. a\n  2. b\n  7) c'))).toEqual([
    [1, 2],
    [7, 1],
  ]);
});
