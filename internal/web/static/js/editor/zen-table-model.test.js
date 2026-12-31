import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./zen-table-model.js');

const model = globalThis.VylkZenTableModel;
const none = {kind: 'none', next: null};

test('splits rows at unescaped pipes and keeps cell content offsets', () => {
  const outer = model.splitRow('| Name | Status |');
  expect(outer.cells.map((cell) => cell.raw)).toEqual(['Name', 'Status']);
  expect(outer.pipes).toEqual([0, 7, 16]);
  expect(outer.cells[0]).toMatchObject({start: 2, end: 6, segmentStart: 1, segmentEnd: 7});

  const bare = model.splitRow('Name | Status');
  expect(bare.outerStart).toBe(false);
  expect(bare.outerEnd).toBe(false);
  expect(bare.cells.map((cell) => cell.raw)).toEqual(['Name', 'Status']);

  const spaces = model.splitRow('  a   |   b  ');
  expect(spaces.cells.map((cell) => cell.raw)).toEqual(['a', 'b']);

  const escaped = model.splitRow('a \\| b | c');
  expect(escaped.pipes).toEqual([7]);
  expect(escaped.cells.map((cell) => cell.raw)).toEqual(['a \\| b', 'c']);

  const odd = model.splitRow('x \\\\\\| y | z');
  expect(odd.cells).toHaveLength(2);
  expect(odd.cells[0].raw).toBe('x \\\\\\| y');

  const single = model.splitRow('only');
  expect(single.cells.map((cell) => cell.raw)).toEqual(['only']);

  expect(model.splitRow('|  |  |').cells.map((cell) => cell.raw)).toEqual(['', '']);
  expect(model.splitRow('|').cells).toEqual([]);
});

test('delimiter rows accept GFM forms and reject invalid ones', () => {
  expect(model.delimiter('| --- | :---: | ---: | :--- |').map((cell) => cell.align)).toEqual([
    null,
    'center',
    'right',
    'left',
  ]);
  expect(model.delimiter('--- | -- | :- | --:').map((cell) => cell.align)).toEqual([
    null,
    null,
    'left',
    'right',
  ]);
  expect(model.delimiter('| - - - | --- |')).toBeNull();
  expect(model.delimiter('---')).toBeNull();
  expect(model.delimiter(':---')).toHaveLength(1);
  for (const row of ['|-', ':-', '-:', '-|', '| -']) expect(model.delimiter(row)).toBeNull();
  for (const row of ['|--', ':--', '|-|', '--|']) expect(model.delimiter(row)).toHaveLength(1);
  expect(model.delimiter('| --- |').map((cell) => cell.align)).toEqual([null]);
});

test('table state follows marked: header, delimiter, body until a block starts', () => {
  const lines = [
    '| Name | Status |',
    '| --- | :---: |',
    '| API | Done |',
    '| UI | In progress |',
    '',
    'next',
  ];
  let previous = null;
  const states = lines.map((line, index) => {
    const state = model.state(line, none, previous, index, lines[index + 1]);
    previous = state;
    return state;
  });
  expect(states[0]).toMatchObject({row: 'header', columns: 2, aligns: [null, 'center']});
  expect(states[1]).toMatchObject({row: 'delimiter', columns: 2});
  expect(states[2]).toMatchObject({row: 'body', anchor: 0});
  expect(states[3]).toMatchObject({row: 'body', anchor: 0});
  expect(states[4]).toBeNull();
  expect(states[5]?.row).not.toBe('body');

  const plain = model.state('Name | Status', none, null, 0, '--- | ---:');
  expect(plain).toMatchObject({row: 'header', aligns: [null, 'right']});
});

test('canonical tables pad ragged rows and keep alignment', () => {
  expect(model.canonicalTable([['a'], ['b', 'c'], []], ['left'])).toBe(
    '| a |  |\n| :--- | --- |\n| b | c |\n|  |  |',
  );
  expect(model.canonicalRow(['a', ''])).toBe('| a |  |');
  expect(model.canonicalRow([])).toBe('|  |');
  expect(model.marker(null)).toBe('---');
  expect(model.marker('left')).toBe(':---');
  expect(model.marker('center')).toBe(':---:');
  expect(model.marker('right')).toBe('---:');
});

test('parses Markdown tables, TSV and HTML tables without dropping cells', () => {
  const markdown = model.parseMarkdownTable(
    'Name | Status\n--- | ---:\nzebra | Done\nalpha | In progress | extra',
  );
  expect(markdown).toEqual({
    rows: [
      ['Name', 'Status', ''],
      ['zebra', 'Done', ''],
      ['alpha', 'In progress', 'extra'],
    ],
    aligns: [null, 'right', null],
  });
  expect(model.parseMarkdownTable('| a |\n| --- |')).toEqual({
    rows: [['a']],
    aligns: [null],
  });
  expect(model.parseMarkdownTable('| a |\n| --- |\n\nnext')).toBeNull();
  expect(model.parseMarkdownTable('plain text')).toBeNull();
  expect(model.parseMarkdownTable('| a | b |\n| --- |\n| c |')).toBeNull();

  expect(model.parseTSV('p\tq\nr\ts')).toEqual([
    ['p', 'q'],
    ['r', 's'],
  ]);
  expect(model.parseTSV('no tabs')).toBeNull();

  const dom = new JSDOM('');
  const html = model.parseHTMLTable(
    dom.window.document,
    '<table><tr><th align="center">h1</th><th>h2</th></tr><tr><td align="center">x</td><td>z</td></tr></table>',
    (cell) => cell.textContent,
  );
  expect(html.rows).toEqual([
    ['h1', 'h2'],
    ['x', 'z'],
  ]);
  expect(html.aligns).toEqual(['center', null]);
  expect(model.parseHTMLTable(dom.window.document, '<p>none</p>')).toBeNull();
});

test('column operations keep the header and every cell', () => {
  const rows = [
    ['a', 'b'],
    ['c', 'd'],
    ['e', 'f'],
  ];
  expect(model.insertColumn(rows, ['left', null], 1)).toEqual({
    rows: [
      ['a', '', 'b'],
      ['c', '', 'd'],
      ['e', '', 'f'],
    ],
    aligns: ['left', null, null],
  });
  expect(model.removeColumn(rows, [null, 'right'], 0)).toEqual({
    rows: [['b'], ['d'], ['f']],
    aligns: ['right'],
  });
});

test('a widths comment after the last row is part of the table only when it fits', () => {
  const header = model.state('| a | b |', none, null, 0, '| --- | --- |');
  const delimiter = model.state('| --- | --- |', none, header, 1, '| 1 | 2 |');
  const body = model.state('| 1 | 2 |', none, delimiter, 2, '<!-- vylk:columns 30 70 -->');
  const widths = model.state('<!-- vylk:columns 30 70 -->', none, body, 3, 'after');
  expect(widths).toMatchObject({anchor: 0, row: 'widths', widths: [30, 70]});
  expect(model.state('| 3 | 4 |', none, widths, 4, '')).toBeNull();
  expect(model.state('<!-- vylk:columns 30 70 10 -->', none, body, 3, '')).toBeNull();
  expect(model.state('<!-- note -->', none, body, 3, '')).toBeNull();
});

test('widths are written as whole percentages and follow column edits', () => {
  expect(model.widthsLine([40, 40, 40])).toBe('<!-- vylk:columns 34 33 33 -->');
  expect(model.widthsLine([33.3, 33.4, 33.2])).toBe('<!-- vylk:columns 33 34 33 -->');
  // Columns that add up to less than the width keep a narrower table.
  expect(model.widthsLine([20.4, 30.2, 10])).toBe('<!-- vylk:columns 21 30 10 -->');
  expect(model.canonicalTable([['a', 'b']], [], [25, 75])).toBe(
    '| a | b |\n| --- | --- |\n<!-- vylk:columns 25 75 -->',
  );
  expect(model.canonicalTable([['a', 'b']], [], [100])).toBe('| a | b |\n| --- | --- |');
  expect(model.insertColumn([['a', 'b']], [null, null], 1, [20, 80]).widths).toEqual([20, 50, 80]);
  expect(model.removeColumn([['a', 'b']], [null, null], 0, [20, 80]).widths).toEqual([80]);
});

const gridOf = (html) => {
  const table = new JSDOM(`<table>${html}</table>`).window.document.querySelector('table');
  return model.gridOf(table, (cell) => cell.textContent);
};

test('cells over several rows or columns keep the rest under their own headers', () => {
  expect(
    gridOf(
      `<tr><th>Name</th><th>Start</th><th>End</th></tr>
       <tr><td rowspan="2">Alice</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr>
       <tr><td colspan="2">Bob</td><td>5</td></tr>`,
    ).rows,
  ).toEqual([
    ['Name', 'Start', 'End'],
    ['Alice', '1', '2'],
    ['', '3', '4'],
    ['Bob', '', '5'],
  ]);
  // A cell in both directions, one that ends with its section, and rows that are too short.
  expect(
    gridOf(
      `<thead><tr><th rowspan="9">h</th><th>i</th></tr></thead>
       <tbody><tr><td rowspan="2" colspan="2">a</td><td>b</td></tr><tr><td>c</td></tr>
       <tr><td rowspan="0">d</td></tr><tr><td>e</td></tr></tbody>`,
    ).rows,
  ).toEqual([
    ['h', 'i', ''],
    ['a', '', 'b'],
    ['', '', 'c'],
    ['d', '', ''],
    ['', 'e', ''],
  ]);
});

test('spans from a page can neither fail nor grow without bound', () => {
  expect(gridOf('<tr><td colspan="-3" rowspan="x">a</td><td colspan="0">b</td></tr>').rows).toEqual(
    [['a', 'b']],
  );
  expect(gridOf('<tr><td colspan="99999999">a</td></tr>').rows[0]).toHaveLength(1000);
});

test('a column keeps the alignment that its cells agree on, past a wide cell', () => {
  const {aligns} = gridOf(
    `<tr><td colspan="2">a</td><td align="right">b</td></tr>
     <tr><td align="center">c</td><td align="left">d</td><td align="right">e</td></tr>
     <tr><td align="left">f</td><td align="left">g</td><td>h</td></tr>`,
  );
  expect(aligns).toEqual([null, 'left', 'right']);
});
