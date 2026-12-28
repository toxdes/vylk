import {expect, test} from 'vitest';
import {createMarked, createZen, readMarked} from './zen-fixture.js';

const source = '| Name | Status |\n| --- | :---: |\n| API | Done |\n| UI | In progress |';

function clipboard(window, values = {}) {
  const store = new Map(Object.entries(values));
  return {
    types: Object.keys(values),
    getData: (type) => store.get(type) || '',
    setData: (type, value) => store.set(type, value),
    store,
  };
}

function dispatch(editor, window, type, values) {
  const data = clipboard(window, values);
  const event = new window.Event(type, {bubbles: true, cancelable: true});
  Object.defineProperty(event, 'clipboardData', {value: data});
  editor.element.dispatchEvent(event);
  return data;
}

const paste = (editor, window, values) => dispatch(editor, window, 'paste', values);
const copy = (editor, window) => dispatch(editor, window, 'copy', {});

function cell(element, row, column) {
  const rows = element.querySelectorAll('.zen-table-row');
  return rows[row]?.querySelector(`[data-column="${column}"]`);
}

function caret(editor) {
  const info = editor.currentCell();
  return info ? [info.line.index, info.column, info.visible] : null;
}

test('a GFM table renders header, body and alignment without its pipes', () => {
  const {editor, element} = createZen(source);
  expect(editor.value).toBe(source);
  expect(element.querySelectorAll('table')).toHaveLength(1);
  expect(element.querySelectorAll('.zen-table-header th')).toHaveLength(2);
  expect(element.querySelectorAll('.zen-table-body td')).toHaveLength(4);
  expect(element.querySelector('.zen-table-delimiter')).not.toBeNull();
  expect(element.querySelector('.zen-table-delimiter').getAttribute('aria-hidden')).toBe('true');
  expect(element.textContent).not.toContain('|---');
  expect(element.textContent).toContain('Name');
  expect(element.textContent).toContain('In progress');
  expect(cell(element, 0, 1).dataset.align).toBe('center');
  expect(cell(element, 2, 1).dataset.align).toBe('center');
  expect(cell(element, 1, 0).dataset.align).toBeUndefined();
});

test('hand-written tables round-trip byte-for-byte', () => {
  const variants = [
    'Name | Status\n--- | ---:\nalpha | beta',
    '| a   |   b |\n| --- | --- |\n| c | d |',
    '| a | b |\n|:-:|--:|\n| 1 | 2 |',
    '| a | b |\n| --- | --- |\n| c |',
    '| a | b |\n| --- | --- |\n| c | d | extra',
    '| a | b |\n| --- | --- |\n| c \\| d | e<br>f |',
    '| a | b |\n| --- | --- |\n|  |  |',
  ];
  for (const value of variants) {
    const {editor, element} = createZen(value);
    expect(editor.value).toBe(value);
    expect(element.querySelector('table')).not.toBeNull();
  }
  const {element} = createZen('   | a | b |\n| --- | --- |\n| c | d |');
  expect(element.querySelector('table')).not.toBeNull();
});

test('the slash menu inserts a table below the text it is asked for in', () => {
  const empty = createZen('', 0, 0);
  empty.type('/table');
  empty.key('Enter');
  expect(empty.editor.value).toBe('|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n');
  expect(caret(empty.editor)).toEqual([0, 0, 0]);

  const before = createZen('abc ', 4, 4);
  before.type('/table');
  before.key('Enter');
  expect(before.editor.value).toBe('abc\n\n|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n');
  expect(caret(before.editor)).toEqual([2, 0, 0]);

  const both = createZen('abc def', 4, 4);
  both.type('/table');
  both.key('Enter');
  expect(both.editor.value).toBe('abc def\n\n|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n');

  both.editor.undo();
  expect(both.editor.value).toBe('abc /tabledef');
});

test('typing |-- inserts the same table and undo restores the typed trigger', () => {
  const {editor, type} = createZen('', 0, 0);
  type('|');
  type('-');
  expect(editor.value).toBe('|-');
  type('-');
  expect(editor.value).toBe('|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n');
  expect(caret(editor)).toEqual([0, 0, 0]);
  editor.undo();
  expect(editor.value).toBe('|--');
  editor.redo();
  expect(editor.value).toBe('|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n');
});

test('Tab moves row-major, appends a row in the last cell and clamps at the start', () => {
  const {editor, key} = createZen('| a | b |\n| --- | --- |\n| c | d |', 2, 2);
  expect(caret(editor)).toEqual([0, 0, 0]);
  // The caret goes after the text, ready to add to it, in both directions.
  key('Tab');
  expect(caret(editor)).toEqual([0, 1, 1]);
  key('Tab');
  expect(caret(editor)).toEqual([2, 0, 1]);
  key('Tab');
  expect(caret(editor)).toEqual([2, 1, 1]);
  key('Tab');
  expect(editor.value).toBe('| a | b |\n| --- | --- |\n| c | d |\n|  |  |');
  expect(caret(editor)).toEqual([3, 0, 0]);
  editor.undo();
  expect(editor.value).toBe('| a | b |\n| --- | --- |\n| c | d |');

  const first = createZen('| a | b |\n| --- | --- |\n| c | d |', 2, 2);
  first.key('Tab', {shiftKey: true});
  expect(caret(first.editor)).toEqual([0, 0, 0]);
  first.key('Tab');
  first.key('Tab', {shiftKey: true});
  expect(caret(first.editor)).toEqual([0, 0, 1]);
});

test('Enter inserts <br> in the cell and typing a pipe stores the escape', () => {
  const {editor, element, type, press} = createZen('| a | b |\n| --- | --- |\n| c | d |', 3, 3);
  expect(editor.value).toBe('| a | b |\n| --- | --- |\n| c | d |');
  type('X');
  press('insertParagraph');
  type('Y');
  expect(editor.value).toBe('| aX<br>Y | b |\n| --- | --- |\n| c | d |');
  expect(cell(element, 0, 0).textContent).toMatch(/^aX\nY/);
  press('insertLineBreak');
  type('Z');
  expect(editor.value).toBe('| aX<br>Y<br>Z | b |\n| --- | --- |\n| c | d |');
  type('|');
  expect(editor.value).toBe('| aX<br>Y<br>Z\\| | b |\n| --- | --- |\n| c | d |');
  expect(editor.lines[0].state.cells[0].state.text).toBe('aX\nY\nZ|');
  editor.undo();
  expect(editor.value).toBe('| aX<br>Y<br> | b |\n| --- | --- |\n| c | d |');
});

test('Backspace after a cell break and Delete before one remove the break', () => {
  const table = '| apple | b |\n| --- | --- |\n| c | d |';
  const {editor, type, press} = createZen(table, 4, 4);
  press('insertParagraph');
  expect(editor.value).toBe('| ap<br>ple | b |\n| --- | --- |\n| c | d |');
  press('deleteContentBackward');
  expect(editor.value).toBe(table);
  press('insertParagraph');
  type('X');
  expect(editor.value).toBe('| ap<br>Xple | b |\n| --- | --- |\n| c | d |');

  // The caret at the end of the text before a break, where a click puts it.
  const before = '| ab<br>cd | b |\n| --- | --- |\n| c | d |';
  const end = createZen(before);
  end.window.getSelection().collapse(cell(end.element, 0, 0).firstChild, 2);
  end.press('deleteContentForward');
  expect(end.editor.value).toBe('| abcd | b |\n| --- | --- |\n| c | d |');
});

test('Backspace and Delete never merge cells, and select the table from beside it', () => {
  const table = '| a | b |\n| --- | --- |\n| c | d |';
  const start = createZen(table, 2, 2);
  start.press('deleteContentBackward');
  expect(start.editor.value).toBe(table);
  const end = createZen(table, 7, 7);
  end.press('deleteContentForward');
  expect(end.editor.value).toBe(table);

  const after = createZen(`${table}\n\nnext`, table.length + 2, table.length + 2);
  after.press('deleteContentBackward');
  expect(after.editor.value).toBe(`${table}\n\nnext`);
  expect(after.editor.nodeSelection.label).toBe('Table');
  after.press('deleteContentBackward');
  expect(after.editor.value).toBe('next');

  const empty = createZen(`${table}\n\n`, table.length + 2, table.length + 2);
  // An empty line goes first, and the caret moves into the table.
  empty.press('deleteContentBackward');
  expect(empty.editor.value).toBe(table);
  expect(caret(empty.editor)).toEqual([2, 1, 1]);

  const before = createZen(`above\n\n${table}`, 5, 5);
  before.press('deleteContentForward');
  expect(before.editor.value).toBe(`above\n\n${table}`);
  expect(before.editor.nodeSelection.label).toBe('Table');

  const blank = createZen(`\n\n${table}`, 0, 0);
  blank.press('deleteContentForward');
  expect(blank.editor.value).toBe(table);
  expect(caret(blank.editor)).toEqual([0, 0, 0]);
});

test('Enter twice in the last row leaves the table for a new line', () => {
  const table = '| a | b |\n| --- | --- |\n| c | d |';
  for (const rest of ['', '\n\nnext']) {
    const {editor, press} = createZen(table + rest, 2, 2);
    editor.cellCaret(2, 1, 1);
    press('insertParagraph');
    expect(editor.value).toBe('| a | b |\n| --- | --- |\n| c | d<br> |' + rest);
    press('insertParagraph');
    expect(editor.value).toBe(table + '\n\n' + rest);
    expect(caret(editor)).toBeNull();
    expect(editor.selection().start).toBe(table.length + 2);
    editor.undo();
    expect(editor.value).toBe('| a | b |\n| --- | --- |\n| c | d<br> |' + rest);
  }
  // An empty last-row cell leaves at once, onto the empty line already there.
  const {editor, press} = createZen('| a |\n| --- |\n|  |\n\n', 2, 2);
  editor.cellCaret(2, 0, 0);
  press('insertParagraph');
  expect(editor.value).toBe('| a |\n| --- |\n|  |\n\n');
  expect(editor.selection().start).toBe(editor.value.length);
  // Earlier rows keep Enter as a line break in the cell.
  editor.cellCaret(0, 0, 1);
  press('insertParagraph');
  expect(editor.value.startsWith('| a<br> |')).toBe(true);
});

test('arrows move between cells, out of the table and remember the column', () => {
  const value = `${source}\n`;
  const {editor, key, window} = createZen(value, 2, 2);
  editor.cellCaret(0, 0, 4);
  key('ArrowRight');
  expect(caret(editor)).toEqual([0, 1, 0]);
  key('ArrowLeft');
  expect(caret(editor)).toEqual([0, 0, 4]);
  key('ArrowDown');
  expect(caret(editor)).toEqual([2, 0, 0]);
  key('ArrowDown');
  expect(caret(editor)).toEqual([3, 0, 0]);
  key('ArrowDown');
  expect(caret(editor)).toBeNull();
  // An empty paragraph opens below, and goes when the caret leaves it unused.
  expect(editor.value).toBe(value);
  key('ArrowUp');
  expect(editor.value).toBe(value);
  expect(caret(editor)).toEqual([3, 0, 2]);
  key('ArrowUp');
  key('ArrowUp');
  expect(caret(editor)).toEqual([0, 0, 4]);
  // Above it too.
  key('ArrowUp');
  expect(caret(editor)).toBeNull();
  expect(editor.value).toBe(value);
  key('ArrowDown');
  window.document.dispatchEvent(new window.Event('selectionchange'));
  expect(caret(editor)).toEqual([0, 0, 0]);
});

test('Shift+Arrow selects cells, and typing or Backspace works on the range', () => {
  const {editor, element, key, press} = createZen(source, 2, 2);
  editor.cellCaret(0, 0, 4);
  key('ArrowRight', {shiftKey: true});
  expect(element.querySelectorAll('.is-table-selected')).toHaveLength(2);
  press('deleteContentBackward');
  expect(editor.value).toBe('|  |  |\n| --- | :---: |\n| API | Done |\n| UI | In progress |');
  editor.undo();
  expect(editor.value).toBe(source);

  const typed = createZen(source, 2, 2);
  typed.editor.cellCaret(0, 0, 4);
  typed.key('ArrowRight', {shiftKey: true});
  typed.type('X');
  expect(typed.editor.value).toBe(
    '| X |  |\n| --- | :---: |\n| API | Done |\n| UI | In progress |',
  );
  typed.editor.undo();
  expect(typed.editor.value).toBe(source);
});

test('row and column menus insert, delete, move and align with one undo step each', () => {
  const {editor, element, window} = createZen(source);
  const openRow = () => {
    element.querySelector('.zen-table-body [data-zen-table-menu="row"]').click();
    return window.document.querySelector('.zen-menu');
  };
  let menu = openRow();
  expect([...menu.querySelectorAll('.zen-menu-item')].map((item) => item.textContent)).toEqual([
    'Insert row above',
    'Insert row below',
    'Move row up',
    'Move row down',
    'Delete row',
  ]);
  menu.querySelector('[data-menu-action="row-below"]').click();
  expect(editor.value).toBe(
    '| Name | Status |\n| --- | :---: |\n| API | Done |\n|  |  |\n| UI | In progress |',
  );
  editor.undo();
  expect(editor.value).toBe(source);

  menu = openRow();
  menu.querySelector('[data-menu-action="row-delete"]').click();
  expect(editor.value).toBe('| Name | Status |\n| --- | :---: |\n| UI | In progress |');
  editor.undo();
  expect(editor.value).toBe(source);

  const openColumn = (column) => {
    element
      .querySelector(`.zen-table-header [data-zen-table-menu="column"][data-column="${column}"]`)
      .click();
    return window.document.querySelector('.zen-menu');
  };
  menu = openColumn(0);
  expect([...menu.querySelectorAll('.zen-menu-item')].map((item) => item.textContent)).toEqual([
    'Insert column left',
    'Insert column right',
    'Move column left',
    'Move column right',
    'Sort ascending',
    'Sort descending',
    'Align default',
    'Align left',
    'Align center',
    'Align right',
    'Delete column',
  ]);
  menu.querySelector('[data-menu-action="column-right"]').click();
  expect(editor.value).toBe(
    '| Name |  | Status |\n| --- | --- | :---: |\n| API |  | Done |\n| UI |  | In progress |',
  );
  editor.undo();
  expect(editor.value).toBe(source);

  menu = openColumn(1);
  menu.querySelector('[data-menu-action="align-right"]').click();
  expect(editor.value).toBe(
    '| Name | Status |\n| --- | ---: |\n| API | Done |\n| UI | In progress |',
  );
  editor.undo();
  expect(editor.value).toBe(source);

  menu = openColumn(1);
  menu.querySelector('[data-menu-action="sort-desc"]').click();
  expect(editor.value).toBe(
    '| Name | Status |\n| --- | :---: |\n| UI | In progress |\n| API | Done |',
  );
  editor.undo();
  expect(editor.value).toBe(source);

  menu = openColumn(0);
  menu.querySelector('[data-menu-action="column-delete"]').click();
  expect(editor.value).toBe('| Status |\n| :---: |\n| Done |\n| In progress |');
  editor.undo();
  expect(editor.value).toBe(source);
});

test('the table actions menu and buttons add rows and columns and delete the table', () => {
  const {editor, element, window} = createZen(source);
  element.querySelector('.zen-table-add-row').click();
  expect(editor.value).toBe(`${source}\n|  |  |`);
  editor.undo();
  expect(editor.value).toBe(source);

  element.querySelector('.zen-table-add-column').click();
  expect(editor.value).toBe(
    '| Name | Status |  |\n| --- | :---: | --- |\n| API | Done |  |\n| UI | In progress |  |',
  );
  editor.undo();
  expect(editor.value).toBe(source);

  element.querySelector('.zen-table-actions').click();
  const menu = window.document.querySelector('.zen-menu');
  expect([...menu.querySelectorAll('.zen-menu-item')].map((item) => item.textContent)).toEqual([
    'Add row',
    'Add column',
    'Row actions',
    'Column actions',
    'Copy table',
    'Delete table',
  ]);
  menu.querySelector('[data-menu-action="table-delete"]').click();
  expect(editor.value).toBe('');
  editor.undo();
  expect(editor.value).toBe(source);
});

test('row and column move shortcuts reorder only body rows and columns', () => {
  const {editor, key} = createZen(source, 2, 2);
  editor.cellCaret(2, 0, 0);
  key('ArrowDown', {ctrlKey: true, altKey: true, shiftKey: true});
  expect(editor.value).toBe(
    '| Name | Status |\n| --- | :---: |\n| UI | In progress |\n| API | Done |',
  );
  editor.undo();
  key('ArrowRight', {ctrlKey: true, altKey: true, shiftKey: true});
  expect(editor.value).toBe(
    '| Status | Name |\n| :---: | --- |\n| Done | API |\n| In progress | UI |',
  );
  editor.undo();
  expect(editor.value).toBe(source);
});

test('a copied range carries HTML, TSV and Markdown; paste fills cells and expands', () => {
  const {editor, window, key} = createZen(source, 2, 2);
  key('a', {ctrlKey: true});
  key('a', {ctrlKey: true});
  const data = copy(editor, window);
  expect(data.store.get('text/plain')).toBe('Name\tStatus\nAPI\tDone\nUI\tIn progress');
  expect(data.store.get('text/markdown')).toBe(source);
  expect(data.store.get('text/html')).toContain('<table>');
  expect(data.store.get('text/html')).toContain('align="center"');

  const tsv = createZen(source, 2, 2);
  paste(tsv.editor, tsv.window, {'text/plain': 'p\tq\nr\ts'});
  expect(tsv.editor.value).toBe('| p | q |\n| --- | :---: |\n| r | s |\n| UI | In progress |');
  tsv.editor.undo();
  expect(tsv.editor.value).toBe(source);

  const markdown = createZen(source, 2, 2);
  paste(markdown.editor, markdown.window, {
    'text/plain': '| a | b |\n| :-: | --- |\n| c | d |',
  });
  expect(markdown.editor.value).toBe('| a | b |\n| --- | :---: |\n| c | d |\n| UI | In progress |');
});

test('Ctrl+A pressed again outside a table keeps the whole note selected', () => {
  const {editor, key, type} = createZen('Text\n\n| A | B |\n| --- | --- |\n| c | d |');
  editor.setSelection(0);
  key('a', {ctrlKey: true});
  key('a', {ctrlKey: true});
  type('z');
  expect(editor.value).toBe('z');
});

test('pasting a table outside the table inserts a real table and keeps alignment', () => {
  const tsv = createZen('', 0, 0);
  paste(tsv.editor, tsv.window, {'text/plain': 'p\tq\nr\ts'});
  expect(tsv.editor.value).toBe('| p | q |\n| --- | --- |\n| r | s |\n');

  const markdown = createZen('', 0, 0);
  paste(markdown.editor, markdown.window, {
    'text/plain': 'Name | Status\n--- | ---:\nzebra | Done\nalpha | In progress | extra',
  });
  expect(markdown.editor.value).toBe(
    '| Name | Status |  |\n| --- | ---: | --- |\n| zebra | Done |  |\n| alpha | In progress | extra |\n',
  );

  const html = createZen('', 0, 0);
  paste(html.editor, html.window, {
    'text/html':
      '<table><tr><th align="center">h1</th><th>h2</th></tr><tr><td align="center">x</td><td>y</td></tr></table>',
  });
  expect(html.editor.value).toBe('| h1 | h2 |\n| :---: | --- |\n| x | y |\n');

  const split = createZen('before after', 7, 7);
  paste(split.editor, split.window, {'text/plain': 'a\tb'});
  expect(split.editor.value).toBe('before\n\n| a | b |\n| --- | --- |\n\nafter');
});

test('editing one cell changes only that cell bytes and structural undo restores ragged bytes', () => {
  const value = 'Name | Status\n--- | ---:\nalpha | beta\ngamma | delta | extra';
  const at = value.indexOf('alpha') + 'alpha'.length;
  const {editor, type} = createZen(value, at, at);
  type(' one');
  expect(editor.value).toBe('Name | Status\n--- | ---:\nalpha one | beta\ngamma | delta | extra');
  editor.undo();
  expect(editor.value).toBe(value);

  const ragged = createZen(value);
  ragged.element.querySelector('.zen-table-add-column').click();
  expect(ragged.editor.value).toBe(
    '| Name | Status |  |  |\n| --- | ---: | --- | --- |\n| alpha | beta |  |  |\n| gamma | delta | extra |  |',
  );
  ragged.editor.undo();
  expect(ragged.editor.value).toBe(value);
});

test('incremental rendering matches a fresh render around tables', () => {
  const live = createZen(source);
  const fresh = () => {
    const target = live.window.document.createElement('div');
    const oracle = new live.window.VylkZenEditor(target);
    oracle.setValue(live.editor.value);
    oracle.destroy();
    return live.html(target);
  };
  expect(live.html()).toBe(fresh());
  live.type('X');
  expect(live.html()).toBe(fresh());
  live.editor.undo();
  expect(live.html()).toBe(fresh());
  live.element.querySelector('.zen-table-add-row').click();
  expect(live.html()).toBe(fresh());
  live.element.querySelector('.zen-table-add-column').click();
  expect(live.html()).toBe(fresh());
  live.element
    .querySelector('.zen-table-header [data-zen-table-menu="column"][data-column="1"]')
    .click();
  live.window.document.querySelector('[data-menu-action="align-right"]').click();
  expect(live.html()).toBe(fresh());
});

test('deleting a table keeps one blank line between its neighbours', () => {
  const value = 'above\n\n| a |\n| --- |\n| c |\n\nbelow';
  const {editor, element, window} = createZen(value);
  element.querySelector('.zen-table-actions').click();
  window.document.querySelector('[data-menu-action="table-delete"]').click();
  expect(editor.value).toBe('above\n\nbelow');
  editor.undo();
  expect(editor.value).toBe(value);

  const start = createZen('| a |\n| --- |\n| c |\n\nbelow');
  start.element.querySelector('.zen-table-actions').click();
  start.window.document.querySelector('[data-menu-action="table-delete"]').click();
  expect(start.editor.value).toBe('below');
});

test('every slash block follows the same list-item rule', () => {
  const code = createZen('- item ', 7, 7);
  code.type('/code');
  code.key('Enter');
  expect(code.editor.value).toBe('- item\n\n```\n\n```');
  expect(code.editor.selection().start).toBe('- item\n\n```\n'.length);

  const callout = createZen('- item ', 7, 7);
  callout.type('/callout');
  callout.key('Enter');
  expect(callout.editor.value).toBe('- item\n\n> [!NOTE]\n> ');

  const empty = createZen('- ', 2, 2);
  empty.type('/code');
  empty.key('Enter');
  expect(empty.editor.value).toBe('```\n\n```');
});

test('Sort descending orders the body numerically and keeps every row byte', () => {
  const padded = '| n | t |\n| ---- | -----: |\n| 1 | c |\n| 2 | b |\n| 10 | a |';
  const {editor, element, window} = createZen(padded);
  const open = (column) => {
    element
      .querySelector(`.zen-table-header [data-zen-table-menu="column"][data-column="${column}"]`)
      .click();
    return window.document.querySelector('.zen-menu');
  };
  let menu = open(0);
  menu.querySelector('[data-menu-action="sort-desc"]').click();
  expect(editor.value).toBe('| n | t |\n| ---- | -----: |\n| 10 | a |\n| 2 | b |\n| 1 | c |');
  editor.undo();
  expect(editor.value).toBe(padded);

  menu = open(0);
  menu.querySelector('[data-menu-action="sort-asc"]').click();
  expect(editor.value).toBe('| n | t |\n| ---- | -----: |\n| 1 | c |\n| 2 | b |\n| 10 | a |');
});

test('a body edit keeps unaffected cells and updates the source mapping', () => {
  const {editor, element} = createZen('| a | b | c |\n| - | - | - |\n| d | e | f |');
  const first = element.querySelector('td');
  const at = editor.value.indexOf(' e ') + 2;
  editor.replaceRange(at, at, 'dit');
  expect(element.querySelector('td')).toBe(first);
  expect(editor.lines[2].state.cells[2].start + editor.offsets.prefix(2)).toBe(
    editor.value.indexOf('f'),
  );
  editor.undo();
  expect(editor.value.endsWith('| d | e | f |')).toBe(true);
});

test('copied prose that contains a table pastes as its text, not as the table alone', () => {
  const {editor, window} = createZen('');
  dispatch(editor, window, 'paste', {
    'text/plain': '# Notes\n\n| a |\n| --- |\n| 1 |\n\nAfter',
    'text/html': '<h1>Notes</h1><table><tr><th>a</th></tr><tr><td>1</td></tr></table><p>After</p>',
  });
  expect(editor.value).toBe('# Notes\n\n| a |\n| --- |\n| 1 |\n\nAfter');
});

test('stored column widths size the columns, stay hidden and follow column edits', () => {
  const widths = '<!-- vylk:columns 30 70 -->';
  const {editor, element} = createZen(`${source}\n${widths}\n\nAfter`);
  expect(element.textContent).not.toContain('vylk:columns');
  const cols = [...element.querySelectorAll('.zen-table > colgroup > col')];
  expect(cols.map((col) => col.style.width)).toEqual(['30%', '70%']);
  // One handle per column edge, the last sizing the table.
  expect(element.querySelectorAll('.zen-table-resize')).toHaveLength(2);
  expect(element.querySelector('.zen-table').getAttribute('aria-rowcount')).toBe('3');

  const anchor = 0;
  editor.tableInsertColumn(anchor, 1, 'right');
  expect(editor.value).toContain('<!-- vylk:columns 20 47 33 -->');
  editor.undo();
  expect(editor.value).toBe(`${source}\n${widths}\n\nAfter`);
  editor.moveColumnBy(anchor, 0, 1);
  expect(editor.value).toContain('<!-- vylk:columns 70 30 -->');
});

test('resizing writes the widths comment once and even columns remove it', () => {
  const {editor} = createZen(`${source}\n\nAfter`, source.length + 2);
  expect(editor.setTableWidths(0, [40, 60])).toBe(true);
  expect(editor.value).toBe(`${source}\n<!-- vylk:columns 40 60 -->\n\nAfter`);
  expect(editor.selection().start).toBe(editor.value.indexOf('After'));
  expect(editor.setTableWidths(0, [55, 45])).toBe(true);
  expect(editor.value).toBe(`${source}\n<!-- vylk:columns 55 45 -->\n\nAfter`);
  expect(editor.setTableWidths(0, null)).toBe(true);
  expect(editor.value).toBe(`${source}\n\nAfter`);
  editor.undo();
  editor.undo();
  expect(editor.value).toBe(`${source}\n<!-- vylk:columns 40 60 -->\n\nAfter`);
});

test('an empty cell is one line high, and a cell ending in a break has two', () => {
  const {element} = createZen('| a |\n| --- |\n|  |\n| x<br> |');
  const [, empty, broken] = element.querySelectorAll('.zen-table-cell');
  expect(empty.textContent).toBe('\u200b');
  expect(broken.textContent).toBe('x\n\u200b');
});

test('the arrow keys open a submenu of the table menu and go back', () => {
  const {editor, key, window} = createZen('| a |\n| --- |\n| b |', 18, 18);
  const {document} = window;
  const press = (name) =>
    document.activeElement.dispatchEvent(
      new window.KeyboardEvent('keydown', {key: name, bubbles: true, cancelable: true}),
    );
  const focused = () => document.activeElement.textContent.trim();
  key('F10', {altKey: true});
  press('ArrowRight');
  expect(focused()).toBe('Add row');
  press('ArrowDown');
  press('ArrowDown');
  press('ArrowRight');
  expect(focused()).toBe('Back');
  press('ArrowLeft');
  expect(focused()).toBe('Row actions');

  // A chosen submenu keeps the focus, so the arrows choose in it.
  document.activeElement.click();
  press('ArrowDown');
  expect(focused()).toBe('Insert row above');
  document.activeElement.click();
  expect(editor.value).toBe('| a |\n| --- |\n|  |\n| b |');
  expect(document.activeElement).toBe(editor.element);
});

test('text dragged into a cell is moved with its formatting, and undo selects it again', () => {
  const rows = '| a | b |\n| --- | --- |\n| c |  |\n\n';
  const drop = (note, column) => {
    const zen = createMarked(rows + note);
    const {editor, element, window} = zen;
    const before = readMarked(zen);
    const send = (type, data) =>
      element.dispatchEvent(
        Object.assign(new window.Event(type, {bubbles: true, cancelable: true}), data),
      );
    const dataTransfer = {types: ['text/plain'], getData: () => ''};
    send('dragstart');
    send('drop');
    send('beforeinput', {inputType: 'deleteByDrag'});
    editor.cellCaret(2, column, column ? 0 : 1);
    send('beforeinput', {inputType: 'insertFromDrop', dataTransfer});
    const {source} = editor;
    editor.undo();
    expect(readMarked(zen)).toBe(before);
    return source.slice(rows.indexOf('| c'));
  };
  expect(drop('one ¦**two**¦', 0)).toBe('| c**two** |  |\n\none ');
  expect(drop('x `¦a|b¦`', 0)).toBe('| c`a\\|b` |  |\n\nx ');
  expect(drop('¦one\ntwo¦ x', 0)).toBe('| cone<br>two |  |\n\n x');
  expect(drop('¦one¦ x', 1)).toBe('| c | one |\n\n x');
});

test('the selected text of a cell is that cell alone, also right after formatting it', () => {
  const rows = '| a | b |\n| --- | --- |\n| c | ¦d e¦ |\n|  | f |';
  const zen = createMarked(rows);
  zen.editor.applyFormat('strong');
  const bold = readMarked(zen);
  expect(bold).toBe(rows.replace('¦d e¦', '**¦d e**¦'));
  expect(cell(zen.element, 1, 1).classList.contains('is-caret-cell')).toBe(true);
  zen.type('x');
  expect(zen.editor.source).toBe(rows.replace('¦d e¦', '**x**'));
  zen.editor.undo();
  expect(readMarked(zen)).toBe(bold);
  // The start of a cell is not the end of the one before.
  for (const at of ['| c | ¦d', '| ¦ | f |']) {
    const placed = rows.replaceAll('¦', '').replace(at.replace('¦', ''), at);
    expect(readMarked(createMarked(placed))).toBe(placed);
  }
});

test('a table command that moves a row next to text is one undo step', () => {
  const quoted = '> | b | c |\n> | --- | --- |\n> | d | f |\n> | - | - |\np';
  const {editor, element, window, key} = createZen(quoted, 4);
  element.querySelector('.zen-table-header [data-zen-table-menu="column"]').click();
  window.document.querySelector('.zen-menu [data-menu-action="sort-asc"]').click();
  expect(editor.value).toBe('> | b | c |\n> | --- | --- |\n> | - | - |\n> | d | f |\n\np');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe(quoted);
});
