import {expect, test} from 'vitest';
import {checkEdits, createZen} from './zen-fixture.js';

const formulas = (element) => [...element.querySelectorAll('.zen-md-math')];
const rendered = (formula) => formula.firstChild.shadowRoot.querySelector('math');
// The formulas that show their source.
const open = (element) =>
  formulas(element)
    .filter((formula) => formula.classList.contains('is-editing'))
    .map((formula) => formula.textContent);

test('a formula within text renders, and its source stays part of the text', () => {
  const source = 'So $x^2$ and **bold $y_1$**, $5 and $10';
  const {editor, element} = createZen(source, source.length);
  expect(formulas(element).map((formula) => formula.textContent)).toEqual(['$x^2$', '$y_1$']);
  expect(rendered(formulas(element)[0]).querySelector('msup')).not.toBeNull();
  expect(rendered(formulas(element)[0]).getAttribute('display')).not.toBe('block');
  expect(element.textContent).toBe('So $x^2$ and bold $y_1$, $5 and $10');
  expect(editor.value).toBe(source);
  expect(open(element)).toEqual([]);
});

test('the source shows while the caret touches the formula, and edits render again', () => {
  const zen = createZen('So $x$ is', 0);
  const {editor, element, type} = zen;
  zen.key('Shift');
  for (const [caret, shown] of [
    [2, []],
    [3, ['$x$']],
    [4, ['$x$']],
    [6, ['$x$']],
    [7, []],
  ]) {
    editor.setSelection(caret);
    expect(open(element), `caret at ${caret}`).toEqual(shown);
  }
  editor.setSelection(5);
  type('^3');
  expect(editor.value).toBe('So $x^3$ is');
  expect(open(element)).toEqual(['$x^3$']);
  expect(rendered(formulas(element)[0]).textContent).toBe('x3');
  editor.setSelection(8);
  type(',');
  expect(editor.value).toBe('So $x^3$, is');
  expect(open(element)).toEqual([]);

  // The browser puts a caret after the formula in the text that follows it.
  const {document} = zen.window;
  document.getSelection().collapse(formulas(element)[0].nextSibling, 0);
  document.dispatchEvent(new zen.window.Event('selectionchange'));
  expect(open(element)).toEqual(['$x^3$']);

  // A selection leaves the formulas as they are and marks those in it.
  editor.setSelection(0);
  editor.setSelection(0, 3);
  expect(open(element)).toEqual([]);
  editor.setSelection(0, editor.length);
  expect(open(element)).toEqual([]);
  expect(formulas(element)[0].classList.contains('is-range-selected')).toBe(true);
});

test('a note that opens with a formula shows it rendered', () => {
  const zen = createZen('$x$ is');
  zen.window.document.dispatchEvent(new zen.window.Event('selectionchange'));
  expect(open(zen.element)).toEqual([]);
  zen.key('ArrowRight');
  expect(open(zen.element)).toEqual(['$x$']);
});

test('a click on a formula puts the caret at the end of its source', () => {
  const {editor, element, window, type} = createZen('So $x$ is\n\n| $y$ | b |\n| --- | --- |');
  const click = (formula) => {
    const view = formula.firstChild;
    view.dispatchEvent(new window.MouseEvent('mousedown', {bubbles: true, composed: true}));
    // The source is shown by now, so the release can land elsewhere.
    formula.parentNode.dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  };
  click(formulas(element)[0]);
  type('+1');
  expect(editor.value).toContain('So $x+1$ is');
  click(formulas(element)[1]);
  type('+2');
  expect(editor.value).toContain('| $y+2$ | b |');
  expect(open(element)).toEqual(['$y+2$']);
});

test('the arrow keys pass a formula one character at a time', () => {
  for (const [source, at] of [
    ['a $x$ b', 1],
    ['| c | a $x$ b |\n| --- | --- |', 7],
  ]) {
    const {editor, element, key} = createZen(source, at + 1);
    const steps = (name) =>
      Array.from({length: 3}, () => key(name) && editor.selection().start - at);
    expect(steps('ArrowRight'), source).toEqual([2, 3, 4]);
    key('ArrowRight');
    expect(open(element), source).toEqual([]);
    editor.setSelection(at + 4);
    expect(steps('ArrowLeft'), source).toEqual([3, 2, 1]);
  }
});

test('Home and End measure the row over plain source', () => {
  const {editor, element, window, key} = createZen('$x$ is', 6);
  const selection = window.getSelection();
  const seen = [];
  // jsdom has no layout; the browser's part is recorded instead.
  Object.getPrototypeOf(selection).modify = (...how) => seen.push([...how, open(element).length]);
  expect(key('Home').defaultPrevented).toBe(true);
  expect(key('End', {shiftKey: true}).defaultPrevented).toBe(true);
  expect(seen).toEqual([
    ['move', 'backward', 'lineboundary', 1],
    ['extend', 'forward', 'lineboundary', 1],
  ]);
  expect(open(element)).toEqual([]);
  expect(editor.value).toBe('$x$ is');
});

test('a formula that cannot render shows its source and why', () => {
  const {element, editor} = createZen('Bad $\\frac{$ one', 0);
  const [formula] = formulas(element);
  expect(formula.dataset.state).toBe('error');
  expect(formula.title).toContain('Unexpected end of input');
  editor.replaceRange(11, 11, 'a}{b}');
  expect(formulas(element)[0].dataset.state).toBe('ready');
  expect(formulas(element)[0].hasAttribute('title')).toBe(false);
});

test('one undo after the closing dollar keeps the text as typed', () => {
  const {editor, element, type} = createZen('');
  type('from $a to b$');
  expect(formulas(element)).toHaveLength(1);
  editor.undo();
  expect(editor.value).toBe('from \\$a to b\\$');
  expect(element.textContent).toBe('from $a to b$');
  expect(formulas(element)).toHaveLength(0);

  const row = '| a | b |\n| --- | --- |';
  const cell = createZen(row, 3);
  cell.type(' $w$');
  cell.editor.undo();
  expect(cell.editor.value).toBe(row.replace('a', 'a \\$w\\$'));
});

test('formatting around a formula keeps it', () => {
  const {editor, element} = createZen('So $x_1$ is', 0, 11);
  editor.applyFormat('strong');
  expect(editor.value).toBe('**So $x_1$ is**');
  expect(rendered(formulas(element)[0])).not.toBeNull();
});

test('incremental edits around formulas render like a fresh document', () => {
  const pieces = ['$x$', '$y^2$', '$', ' ', 'a', '5', '**', '- ', '| $z$ | b |', '\\', '`', '\n'];
  checkEdits(pieces, {seed: 11, rounds: 12, steps: 30});
});
