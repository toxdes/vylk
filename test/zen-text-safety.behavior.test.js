import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const table = '| a | b |\n| --- | --- |\n| c | d |';
const code = '```js\nabc\ndef\n```';

// Selects from the start of `from` to the end of `to`, or its start.
function select(editor, from, to, edge = 'end') {
  const end = editor.value.indexOf(to) + (edge === 'end' ? to.length : 0);
  editor.setSelection(editor.value.indexOf(from), end);
}

// The browser writes composed text at the caret itself, then reports the end.
function compose(zen, text) {
  const {element, window} = zen;
  const fire = (type) => element.dispatchEvent(new window.Event(type, {bubbles: true}));
  fire('compositionstart');
  const selection = window.getSelection();
  const {focusNode, focusOffset} = selection;
  expect(focusNode.nodeType).toBe(3);
  focusNode.insertData(focusOffset, text);
  selection.collapse(focusNode, focusOffset + text.length);
  fire('compositionend');
}

test.each([
  ['', 'Hello there'],
  ['First\n\n', 'First\n\nHello there'],
  ['- one\n- ', '- one\n- Hello there'],
  ['- [ ] ', '- [ ] Hello there'],
  ['> one\n> ', '> one\n> Hello there'],
])('text composed on an empty line is saved: %j', (source, result) => {
  const zen = createZen(source, source.length);
  compose(zen, 'Hello');
  zen.type(' there');
  expect(zen.editor.value).toBe(result);
  expect(zen.element.textContent).toContain('Hello there');
});

test('text composed in a table cell stays in that cell', () => {
  const zen = createZen('| a |  |\n| --- | --- |\n|  | d |');
  zen.editor.cellCaret(0, 1);
  compose(zen, 'né');
  zen.type('x');
  zen.editor.cellCaret(2, 0);
  compose(zen, 'to');
  zen.editor.cellCaret(2, 1, 1);
  compose(zen, 'e');
  expect(zen.editor.value).toBe('| a | néx |\n| --- | --- |\n| to | de |');
});

test('composing on a selected divider or image starts a paragraph after it', () => {
  const zen = createZen('---\n\nBye');
  zen.editor.selectNodeUnit(zen.editor.blockUnitAt(0));
  compose(zen, 'né');
  expect(zen.editor.value).toBe('---\n\nné\n\nBye');

  zen.editor.setValue('![cat](https://a.test/c.png)\n\nBye', 2);
  zen.editor.selectImage(zen.element.querySelector('.zen-image'));
  compose(zen, 'né');
  expect(zen.editor.value).toBe('![cat](https://a.test/c.png)\n\nné\n\nBye');
});

test.each([
  '- a\n- one\n  - kid\n- z',
  '- a\n- one\n  - kid\n    - deep\n- z',
  '> - a\n> - one\n>   - kid\n> - z',
])('indenting an item with sub-items and back keeps every item on screen: %j', (source) => {
  const zen = createZen(source, source.indexOf('one'));
  const before = zen.html();
  zen.key('Tab');
  expect(zen.element.textContent).toContain('kid');
  zen.key('Tab', {shiftKey: true});
  expect(zen.editor.value).toBe(source);
  expect(zen.html()).toBe(before);
  zen.key('Tab');
  zen.editor.undo();
  expect(zen.html()).toBe(before);
});

test('text typed at a code block never reaches its opening fence', () => {
  const zen = createZen(code);
  const fence = zen.element.querySelector('.zen-code-first');
  zen.window.getSelection().collapse(fence, 0);
  zen.type('x');
  expect(zen.editor.value).toBe('```js\nxabc\ndef\n```');

  zen.editor.setValue('```\n```');
  zen.type('x');
  expect(zen.editor.value).toBe('```\nx\n```');
});

test('Left at the start of a code block goes to the text before it', () => {
  const zen = createZen(`Hi\n\n${code}`, 10);
  expect(zen.key('ArrowLeft').defaultPrevented).toBe(true);
  zen.type('!');
  expect(zen.editor.value).toBe(`Hi!\n\n${code}`);

  zen.editor.setValue(code, 6);
  zen.key('ArrowLeft');
  zen.type('x');
  expect(zen.editor.value).toBe('```js\nxabc\ndef\n```');
});

test.each([
  ['a table', table],
  ['a callout', '> [!NOTE]\n> hi'],
  ['a divider', '---\n\nBye'],
  ['a section', '<details>\n<summary>S</summary>\n\nbody\n</details>'],
])('typing or clicking above %s starts a paragraph', (_name, source) => {
  const zen = createZen(source);
  const {element, editor, window} = zen;
  window.getSelection().collapse(element, 0);
  zen.type('Xy');
  expect(editor.value).toBe(`Xy\n\n${source}`);

  editor.setValue(source);
  for (const line of editor.lines)
    line.element.getBoundingClientRect = () => ({top: 40, bottom: 60, height: 20});
  element.dispatchEvent(new window.MouseEvent('click', {bubbles: true, clientY: 10}));
  zen.type('Xy');
  expect(editor.value).toBe(`Xy\n\n${source}`);
});

test('typing at a clicked divider starts a paragraph after it', () => {
  const zen = createZen('Hi\n\n---\nBye');
  zen.editor.setSelection(4);
  zen.element
    .querySelector('.zen-block-divider')
    .dispatchEvent(new zen.window.MouseEvent('click', {bubbles: true}));
  zen.type('Xy');
  expect(zen.editor.value).toBe('Hi\n\n---\n\nXy\n\nBye');

  zen.editor.setValue('');
  zen.type('***');
  zen.editor.selectNodeUnit(zen.editor.blockUnitAt(0));
  zen.type('Xy');
  expect(zen.editor.value).toBe('***\n\nXy');

  zen.editor.setValue('');
  zen.type('***both***');
  expect(zen.editor.value).toBe('***both***');
});

test('a selection that crosses a table edge takes the whole table', () => {
  const source = `Hi\n\n${table}\n\nBye`;
  const {editor, element, press, type} = createZen(source);
  const outlined = () => element.querySelectorAll('.is-range-selected').length;
  select(editor, 'Hi', 'c');
  expect(outlined()).toBe(1);
  press('deleteContentBackward');
  expect(editor.value).toBe('\n\nBye');
  editor.undo();
  expect(editor.value).toBe(source);

  select(editor, 'b |', 'Bye');
  expect(outlined()).toBe(1);
  type('X');
  expect(editor.value).toBe('Hi\n\nX');

  // Ending at the table's first letter takes none of it.
  editor.setValue(source);
  select(editor, 'i', 'a |', 'start');
  expect(outlined()).toBe(0);
  type('X');
  expect(editor.value).toBe(`HX\n\n${table}\n\nBye`);
});

test('deleting part of a code block keeps its fences', () => {
  const {editor, press, type} = createZen(`Hi\n\n${code}\n\nBye\n\nMore`);
  select(editor, 'def', 'Bye');
  press('deleteContentBackward');
  type('X');
  expect(editor.value).toBe('Hi\n\n```js\nabc\nX\n```\n\n\n\nMore');

  editor.setValue(`Hi\n\n${code}\n\nBye`);
  select(editor, 'i', 'ab');
  type('X');
  expect(editor.value).toBe('HX\n\n```js\nc\ndef\n```\n\nBye');
});

test.each([
  ['> [!NOTE]\n> text', '\n\n> [!NOTE]\n> text'],
  [code, `\n\n${code}`],
  ['- text\n- two', 'text\n- two'],
  ['## text', 'text'],
])('typing over a selection that ends where %j starts keeps its syntax hidden', (block, rest) => {
  const {editor, type} = createZen(`Top\n\n${block}`);
  select(editor, 'p', block === code ? 'abc' : 'text', 'start');
  type('X');
  expect(editor.value).toBe(`ToX${rest}`);
});

test('deleting a whole list line leaves no marker behind', () => {
  const {editor, press} = createZen('- a one\n- b two\n- c three');
  select(editor, 'b two', 'c three', 'start');
  press('deleteContentBackward');
  expect(editor.value).toBe('- a one\n- c three');
});

test('Backspace after a closed section selects it instead of hiding the text', () => {
  const source = '<details>\n<summary>S</summary>\n\nbody\n</details>\n\nBelow';
  const {editor, press} = createZen(source, source.indexOf('Below'));
  press('deleteContentBackward');
  expect(editor.value).toBe(source);
  expect(editor.nodeSelection?.label).toBe('Section');
});

test('a table pasted inside text gets its own block, and a last paragraph joins the text', () => {
  const {editor, paste} = createZen('ab', 1);
  paste(table);
  expect(editor.value).toBe(`a\n\n${table}\n\nb`);
  editor.setValue('ab', 1);
  paste(`${table}\n\nBye`);
  expect(editor.value).toBe(`a\n\n${table}\n\nByeb`);
});
