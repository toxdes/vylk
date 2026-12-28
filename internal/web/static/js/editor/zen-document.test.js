import {expect, test} from 'bun:test';

await import('./zen-callout-types.js');
await import('./zen-table-model.js');
await import('./zen-places.js');
await import('./zen-document.js');

const doc = globalThis.VylkZenDocument;
const none = {kind: 'none', next: null};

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

test('collapsible sections need an opener and its immediate summary', () => {
  const open = doc.detailsState('<details open>', none, null, 0, '<summary>Title</summary>');
  expect(open).toMatchObject({kind: 'open', open: true, depth: 0, anchor: 0});
  const summary = doc.detailsState('<summary>Title</summary>', none, open, 1, 'Body');
  expect(summary).toMatchObject({
    kind: 'summary',
    open: true,
    depth: 0,
    anchor: 0,
    summaryLine: 1,
    prefix: '<summary>',
    suffix: '</summary>',
    title: 'Title',
  });
  const body = doc.detailsState('Body', none, summary, 2, '</details>');
  expect(body).toMatchObject({kind: 'none', depth: 1, anchor: 0, summaryLine: 1, firstBody: true});
  const close = doc.detailsState('</details>', none, body, 3, null);
  expect(close).toMatchObject({kind: 'close', depth: 0, anchor: 0, hidden: true});
  expect(close.stack).toEqual([]);
});

test('collapsible variants: combined, case, spaces, and rejected shapes', () => {
  const combined = doc.detailsState('<details open><summary>T</summary>', none, null, 0, null);
  expect(combined).toMatchObject({
    kind: 'summary',
    combined: true,
    open: true,
    prefix: '<details open><summary>',
    suffix: '</summary>',
    title: 'T',
    summaryLine: 0,
  });
  const spaced = doc.detailsState('  <DETAILS  OPEN  >', none, null, 4, '<SUMMARY>x</SUMMARY>');
  expect(spaced).toMatchObject({kind: 'open', open: true});
  expect(doc.detailsState('<details class="x">', none, null, 0, '<summary>x</summary>').kind).toBe(
    'none',
  );
  expect(doc.detailsState('<details>', none, null, 0, '').kind).toBe('none');
  expect(doc.detailsState('<details>', none, null, 0, 'Body').kind).toBe('none');
  expect(doc.detailsState('    <details>', none, null, 0, '<summary>x</summary>').kind).toBe(
    'none',
  );
  expect(doc.detailsState('<summary>x</summary>', none, null, 0, null).kind).toBe('none');
  expect(doc.detailsState('</details>', none, null, 0, null).kind).toBe('none');
});

test('nested sections carry depth and a closed ancestor hides its body', () => {
  const outer = doc.detailsState('<details>', none, null, 0, '<summary>Outer</summary>');
  const outerSummary = doc.detailsState('<summary>Outer</summary>', none, outer, 1, '<details>');
  const nested = doc.detailsState('<details open>', none, outerSummary, 2, '<summary>In</summary>');
  expect(nested).toMatchObject({kind: 'open', depth: 1, hidden: true, collapsedSummary: 1});
  const nestedSummary = doc.detailsState('<summary>In</summary>', none, nested, 3, 'x');
  expect(nestedSummary).toMatchObject({
    kind: 'summary',
    depth: 1,
    hidden: true,
    open: true,
    summaryLine: 3,
  });
  const body = doc.detailsState('x', none, nestedSummary, 4, '</details>');
  expect(body).toMatchObject({depth: 2, hidden: true, firstBody: true});
  const nestedClose = doc.detailsState('</details>', none, body, 5, '</details>');
  expect(nestedClose).toMatchObject({kind: 'close', depth: 1, anchor: 2});
  const outerClose = doc.detailsState('</details>', none, nestedClose, 6, null);
  expect(outerClose).toMatchObject({kind: 'close', depth: 0, anchor: 0, hidden: true});
});

test('a callout needs a blockquote start and a quoted body line', () => {
  const header = doc.calloutState('> [!NOTE]', none, null, 0, '> Body');
  expect(header).toEqual({anchor: 0, kind: 'NOTE', header: true});
  expect(doc.calloutState('> [!NOTE]', none, null, 0, 'Body')).toBeNull();
  expect(doc.calloutState('> [!NOTE]', none, null, 0, null)).toBeNull();
  expect(doc.calloutState('>[!tip]', none, null, 3, '>Body')).toBeNull();
  expect(doc.calloutState('>[!tip]', none, null, 3, '> Body')).toEqual({
    anchor: 3,
    kind: 'TIP',
    header: true,
  });

  const headerBlock = doc.describe('> [!NOTE]', none, null, {callout: header});
  expect(headerBlock).toMatchObject({type: 'callout', body: '', callout: {kind: 'NOTE'}});
  const body = doc.calloutState('> Body', none, headerBlock, 1, '> Next');
  expect(body).toEqual({anchor: 0, kind: 'NOTE', header: false});
  expect(doc.describe('> Body', none, headerBlock, {callout: body})).toMatchObject({
    type: 'quote',
    prefix: '> ',
    body: 'Body',
    callout: {anchor: 0, kind: 'NOTE', header: false},
  });

  const quote = doc.describe('> plain', none);
  expect(doc.calloutState('> [!NOTE]', none, quote, 1, '> body')).toBeNull();
  const lazy = doc.calloutState(
    'lazy',
    none,
    doc.describe('> Body', none, null, {callout: body}),
    2,
  );
  expect(lazy).toMatchObject({anchor: 0, header: false});
  expect(
    doc.describe('lazy', none, doc.describe('> Body', none, null, {callout: body}), {
      callout: lazy,
    }),
  ).toMatchObject({type: 'continuation', callout: {anchor: 0}});
  const emptyBody = doc.describe('>', none, null, {
    callout: {anchor: 0, kind: 'NOTE', header: false},
  });
  expect(doc.calloutState('plain', none, emptyBody, 2)).toBeNull();
  expect(
    doc.calloutState('', none, doc.describe('> Body', none, null, {callout: body}), 2),
  ).toBeNull();

  const fenced = doc.fenceState('```', null);
  expect(doc.calloutState('> [!NOTE]', fenced, null, 0, '> Body')).toBeNull();
});

test('a bare > is a quoted blank line', () => {
  expect(doc.describe('>', none)).toMatchObject({type: 'quote', prefix: '>', body: ''});
  expect(doc.describe('>text', none)).toMatchObject({type: 'paragraph'});
});

test('a GFM table needs a matching delimiter row and inherits its alignment', () => {
  const header = doc.tableState('| Name | Status |', none, null, 0, '| --- | :---: |');
  expect(header).toMatchObject({anchor: 0, row: 'header', columns: 2, aligns: [null, 'center']});
  const delimiter = doc.tableState('| --- | :---: |', none, header, 1, '| API | Done |');
  expect(delimiter).toMatchObject({anchor: 0, row: 'delimiter', columns: 2});
  const body = doc.tableState('| API | Done |', none, delimiter, 2, '');
  expect(body).toMatchObject({anchor: 0, row: 'body', columns: 2, aligns: [null, 'center']});
  expect(doc.tableState('| a | b |', none, null, 0, '| --- |')).toBeNull();
  expect(doc.describe('| a | b |', none, null, {table: header})).toMatchObject({
    type: 'table',
    tag: 'tr',
    table: {row: 'header'},
  });
  expect(doc.describe('| a | b |', none)).toMatchObject({type: 'paragraph'});
});

test('a math fence carries one anchor across opener, body and closer', () => {
  const open = doc.fenceState('```math', null);
  expect(open).toMatchObject({kind: 'open', language: 'math'});
  const opener = doc.mathState(open, null, 0);
  expect(opener).toMatchObject({anchor: 0, role: 'open', depth: 0});
  expect(doc.describe('```math', open, null, {math: opener})).toMatchObject({
    type: 'math-open',
    prefix: '```math',
    math: {anchor: 0, role: 'open'},
  });
  const body = doc.mathState(doc.fenceState('E = mc^2', open.next), opener, 1);
  expect(body).toMatchObject({anchor: 0, role: 'body'});
  expect(doc.describe('E = mc^2', none, null, {math: body})).toMatchObject({
    type: 'math',
    prefix: '',
    body: 'E = mc^2',
  });
  const close = doc.mathState(doc.fenceState('```', open.next), body, 2);
  expect(close).toMatchObject({anchor: 0, role: 'close'});
  expect(doc.mathState(doc.fenceState('plain', close.next), close, 3)).toBeNull();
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
