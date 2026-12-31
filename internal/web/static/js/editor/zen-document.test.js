import {expect, test} from 'bun:test';

await import('./zen-callout-types.js');
await import('./zen-table-model.js');
await import('./zen-places.js');
await import('./zen-document.js');

const doc = globalThis.VylkZenDocument;
const none = {kind: 'none', next: null};

// Reads a note the way the Rich editor does: each line knows the one before it and the text
// of the one after it.
function read(...lines) {
  const read = [];
  for (const [index, text] of lines.entries()) {
    const previous = read[index - 1];
    const state = doc.readState(text, previous, index, lines[index + 1]);
    read.push({...state, block: doc.describe(text, state.fence, previous?.block, state)});
  }
  return read;
}
const types = (...lines) => read(...lines).map((line) => line.block.type);

test('derived blocks describe real node types', () => {
  expect(doc.describe('# Title', none)).toMatchObject({
    type: 'heading',
    tag: 'h1',
    prefix: '# ',
    body: 'Title',
  });
  expect(doc.describe('## Title', none)).toMatchObject({type: 'heading', tag: 'h2'});
  expect(doc.describe('### Title', none)).toMatchObject({type: 'heading', tag: 'h3'});
  expect(doc.describe('- item', none)).toMatchObject({type: 'bullet', tag: 'li', prefix: '- '});
  expect(doc.describe('3. item', none)).toMatchObject({type: 'ordered', tag: 'li'});
  expect(doc.describe('[] item', none)).toMatchObject({type: 'todo', checked: false});
  expect(doc.describe('- [x] done', none)).toMatchObject({type: 'todo', checked: true});
  expect(doc.describe('2. [x] done', none)).toMatchObject({
    type: 'ordered',
    prefix: '2. [x] ',
    body: 'done',
    checked: true,
  });
  expect(doc.describe('2. [link](url)', none)).toMatchObject({body: '[link](url)'});
  expect(doc.describe('> quoted', none)).toMatchObject({type: 'quote', tag: 'blockquote'});
  expect(doc.describe('> - item', none).inner).toMatchObject({type: 'bullet'});
  expect(doc.describe('---', none)).toMatchObject({type: 'divider'});
  expect(doc.describe('plain', none)).toMatchObject({type: 'paragraph', tag: 'p'});
});

test('fence state keeps code literal until a matching closer', () => {
  const open = doc.fenceState('```js', null);
  expect(open.kind).toBe('open');
  expect(open.language).toBe('js');
  expect(doc.fenceState('- not a list', open.next).kind).toBe('inside');
  expect(doc.fenceState('**stars**', open.next).kind).toBe('inside');
  expect(doc.fenceState('```', open.next).kind).toBe('close');
  expect(doc.fenceState('~~~', doc.fenceState('~~~', null).next).kind).toBe('close');
});

test('a plain line after a list item or quote with text continues it', () => {
  const item = doc.describe('- item', none);
  expect(doc.continuable(item)).toBe(true);
  expect(doc.continuable(doc.describe('- ', none))).toBe(false);
  expect(doc.continuable(doc.describe('plain', none))).toBe(false);
  expect(doc.describe('more', none, item)).toMatchObject({type: 'continuation', body: 'more'});
  expect(doc.describe('- next', none, item)).toMatchObject({type: 'bullet'});
  expect(doc.describe('', none, item)).toMatchObject({type: 'blank'});
});

test('emphasis rules stay text and only spaced rules are dividers', () => {
  expect(doc.describe('***', none)).toMatchObject({type: 'divider'});
  expect(doc.describe('___', none)).toMatchObject({type: 'divider'});
  expect(doc.describe('***both***', none)).toMatchObject({type: 'paragraph'});
});

test('a bare > is a quoted blank line', () => {
  expect(doc.describe('>', none)).toMatchObject({type: 'quote', prefix: '>', body: ''});
  expect(doc.describe('>text', none)).toMatchObject({type: 'paragraph'});
});

test('a blank line takes the gap its neighbours name', () => {
  const block = (type, values = {}) => ({type, ...values});
  const gap = (previous, next) => doc.blankGap(previous, next);
  expect(gap(block('paragraph'), block('heading', {level: 2}))).toBe('heading');
  expect(gap(block('paragraph'), block('heading', {level: 3}))).toBe('block');
  expect(gap(block('heading'), block('paragraph'))).toBe('none');
  expect(gap(block('details-summary'), block('paragraph'))).toBe('none');
  expect(gap(block('callout'), block('paragraph'))).toBe('none');
  expect(gap(block('paragraph'), block('details-close'))).toBe('none');
  expect(gap(block('paragraph'), block('details-summary'))).toBe('none');
  for (const type of ['bullet', 'table', 'quote', 'code', 'divider', 'math', 'details-close'])
    expect(gap(block(type), block('paragraph'))).toBe('block');
});

test('collapsible sections need an opener and its immediate summary', () => {
  const open = ['<details open>', '<summary>Title</summary>', 'Body', '</details>', 'After'];
  const [opener, summary, body, close, after] = read(...open);
  expect(opener.details).toMatchObject({kind: 'open', open: true, hidden: false});
  expect(summary.details).toMatchObject({kind: 'summary', open: true, title: 'Title'});
  expect(body.details).toMatchObject({kind: 'none', depth: 1, firstBody: true, hidden: false});
  expect(close.details).toMatchObject({kind: 'close', depth: 0, hidden: true});
  expect(after.details).toMatchObject({kind: 'none', depth: 0, hidden: false, firstBody: false});
  const closed = read('<details>', ...open.slice(1));
  expect(closed.map((line) => line.details.hidden)).toEqual([false, false, true, true, false]);
});

test('a section can start on one line, in any case; other shapes stay text', () => {
  expect(read('<details open><summary>T</summary>')[0].details).toMatchObject({
    kind: 'summary',
    combined: true,
    open: true,
    title: 'T',
  });
  const kinds = (...lines) => read(...lines).map((line) => line.details.kind);
  expect(kinds('  <DETAILS  OPEN  >', '  <SUMMARY>x</SUMMARY>')).toEqual(['open', 'summary']);
  const title = '<summary>x</summary>';
  for (const lines of [
    ['<details class="x">', title],
    ['<details>', ''],
    ['<details>', 'Body', title],
    ['    <details>', title],
    ['</details>'],
    ['```', '<details>', title, '</details>', '```'],
  ])
    expect(kinds(...lines)).toEqual(lines.map(() => 'none'));
  // Only the first line below an opener is its title, and code in a section stays code.
  expect(kinds('<details>', title, title, '```', '</details>', '```', '</details>')).toEqual([
    'open',
    'summary',
    'none',
    'none',
    'none',
    'none',
    'close',
  ]);
});

test('a closed section hides the open one in it', () => {
  const lines = read(
    '<details>',
    '<summary>Outer</summary>',
    '<details open>',
    '<summary>In</summary>',
    'x',
    '</details>',
    '</details>',
  );
  expect(lines.map((line) => line.details.hidden)).toEqual([false, false, ...Array(5).fill(true)]);
  expect(lines.map((line) => line.details.depth)).toEqual([0, 0, 1, 1, 2, 1, 0]);
  // Where the caret goes from hidden text: the closed section's title.
  expect(lines[4].details.collapsedSummary).toBe(1);
});

test('a callout needs a blockquote start and a quoted body line', () => {
  const callouts = (...lines) => read(...lines).map((line) => line.callout?.kind ?? null);
  expect(types('> [!NOTE]', '> Body')).toEqual(['callout', 'quote']);
  expect(callouts('> [!NOTE]', '> Body', 'lazy', '', 'After')).toEqual([
    'NOTE',
    'NOTE',
    'NOTE',
    null,
    null,
  ]);
  expect(callouts('>[!tip]', '> Body')).toEqual(['TIP', 'TIP']);
  expect(callouts('> [!NOTE]')).toEqual([null]);
  expect(callouts('> [!NOTE]', 'Body')).toEqual([null, null]);
  expect(callouts('>[!tip]', '>Body')).toEqual([null, null]);
  // A line after an empty one is not part of it, and a later marker is text.
  expect(callouts('> [!NOTE]', '>', 'plain')).toEqual(['NOTE', 'NOTE', null]);
  expect(callouts('> plain', '> [!NOTE]', '> body')).toEqual([null, null, null]);
  expect(callouts('```', '> [!NOTE]', '> Body', '```')).toEqual([null, null, null, null]);
});

test('a GFM table needs a matching delimiter row and inherits its alignment', () => {
  const rows = read('| Name | Status |', '| --- | :---: |', '| API | Done |', '', '| a | b |');
  expect(rows.map((line) => line.table?.row ?? null)).toEqual([
    'header',
    'delimiter',
    'body',
    null,
    null,
  ]);
  expect(rows[2].table).toMatchObject({anchor: 0, columns: 2, aligns: [null, 'center']});
  expect(rows[2].block).toMatchObject({type: 'table', tag: 'tr'});
  expect(types('| a | b |', '| --- |')).toEqual(['paragraph', 'paragraph']);
  // Below an item's text the rows go on with it.
  expect(types('- item', '| a | b |', '| --- | --- |')).toEqual([
    'bullet',
    'continuation',
    'continuation',
  ]);
});

test('a math fence is one block from opener to closer', () => {
  const lines = read('```math', 'E = mc^2', '```', 'plain');
  expect(lines.map((line) => line.math?.role ?? null)).toEqual(['open', 'body', 'close', null]);
  expect(lines[1].block).toMatchObject({type: 'math', prefix: '', body: 'E = mc^2'});
  expect(read('```js', 'x', '```').map((line) => line.math)).toEqual([null, null, null]);
});
