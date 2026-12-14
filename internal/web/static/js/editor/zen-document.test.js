import {expect, test} from 'bun:test';

await import('./zen-callout-types.js');
await import('./zen-table-model.js');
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

test('input rules fire on the third delimiter and close code fences', () => {
  expect(doc.inputRule('-', '-', '')).toBeNull();
  expect(doc.inputRule('--', '-', 'after')).toEqual({source: '---\nafter', caret: 4});
  expect(doc.inputRule('``', '`', 'code')).toEqual({source: '```\ncode\n```', caret: 4});
  expect(doc.inputRule('a-', '-', '')).toBeNull();
  expect(doc.inputRule('--', '-', '', true)).toBeNull();
  expect(doc.inputRule('**', '*', '')).toBeNull();
  expect(doc.inputRule('#', ' ', '')).toBeNull();
});

test('Enter continues lists, quotes, and code blocks', () => {
  expect(doc.continuation(doc.describe('- item', none))).toBe('- ');
  expect(doc.continuation(doc.describe('2. item', none))).toBe('3. ');
  expect(doc.continuation(doc.describe('> - item', none))).toBe('> - ');
  expect(doc.continuation(doc.describe('- [ ] task', none))).toBe('- [ ] ');
  expect(doc.continuation(doc.describe('# Title', none))).toBe('');
});

test('indent and outdent move list prefixes only', () => {
  const block = doc.describe('- item', none);
  expect(doc.indentSource('- item', block, 1)).toBe('  - item');
  expect(doc.indentSource('  - item', doc.describe('  - item', none), -1)).toBe('- item');
  expect(doc.indentSource('- item', block, -1)).toBeNull();
});

test('block sources put the body after the block syntax', () => {
  expect(doc.blockSource('heading-2', 'Title')).toEqual({source: '## Title', bodyStart: 3});
  expect(doc.blockSource('todo', 'task')).toEqual({source: '- [ ] task', bodyStart: 6});
  expect(doc.blockSource('paragraph', 'text')).toEqual({source: 'text', bodyStart: 0});
  expect(doc.blockSource('code', 'x')).toEqual({source: '```\nx\n```', bodyStart: 4});
  expect(doc.blockSource('table', 'x')).toEqual({
    source: '| x |  |\n| --- | --- |\n|  |  |\n|  |  |',
    bodyStart: 2,
  });
  expect(doc.blockSource('table', '')).toEqual({
    source: '|  |  |\n| --- | --- |\n|  |  |\n|  |  |',
    bodyStart: 2,
  });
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
  expect(doc.isDetailsOpener('<details>')).toBe(true);
  expect(doc.isDetailsOpener('plain')).toBe(false);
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

test('+++ sections convert to canonical Markdown', () => {
  expect(doc.expandCollapsibleFences('+++ One\n\nBody\n\n+++')).toBe(
    '<details open>\n<summary>One</summary>\n\nBody\n\n</details>',
  );
  expect(doc.expandCollapsibleFences('+++ Outer\n\n+++ Inner\n\nx\n\n+++\n\n+++')).toBe(
    '<details open>\n<summary>Outer</summary>\n\n<details open>\n<summary>Inner</summary>\n\nx\n\n</details>\n\n</details>',
  );
  expect(doc.expandCollapsibleFences('```\n+++ kept\n+++\n```')).toBe('```\n+++ kept\n+++\n```');
  expect(doc.expandCollapsibleFences('no fences')).toBe('no fences');
  expect(doc.expandCollapsibleFences('+++ Open\n\nx')).toBe(
    '<details open>\n<summary>Open</summary>\n\nx\n</details>',
  );
  expect(doc.expandCollapsibleFences('+++\n+++')).toBe('+++\n+++');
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

  const headerBlock = doc.describe('> [!NOTE]', none, null, null, header);
  expect(headerBlock).toMatchObject({type: 'callout', body: '', callout: {kind: 'NOTE'}});
  const body = doc.calloutState('> Body', none, headerBlock, 1, '> Next');
  expect(body).toEqual({anchor: 0, kind: 'NOTE', header: false});
  expect(doc.describe('> Body', none, headerBlock, null, body)).toMatchObject({
    type: 'quote',
    prefix: '> ',
    body: 'Body',
    callout: {anchor: 0, kind: 'NOTE', header: false},
  });

  const quote = doc.describe('> plain', none);
  expect(doc.calloutState('> [!NOTE]', none, quote, 1, '> body')).toBeNull();
  const lazy = doc.calloutState('lazy', none, doc.describe('> Body', none, null, null, body), 2);
  expect(lazy).toMatchObject({anchor: 0, header: false});
  expect(
    doc.describe('lazy', none, doc.describe('> Body', none, null, null, body), null, lazy),
  ).toMatchObject({type: 'continuation', callout: {anchor: 0}});
  const emptyBody = doc.describe('>', none, null, null, {anchor: 0, kind: 'NOTE', header: false});
  expect(doc.calloutState('plain', none, emptyBody, 2)).toBeNull();
  expect(doc.calloutState('', none, doc.describe('> Body', none, null, null, body), 2)).toBeNull();

  const fenced = doc.fenceState('```', null);
  expect(doc.calloutState('> [!NOTE]', fenced, null, 0, '> Body')).toBeNull();
});

test('a bare > is a quoted blank line and callouts build canonical Markdown', () => {
  expect(doc.describe('>', none)).toMatchObject({type: 'quote', prefix: '>', body: ''});
  expect(doc.describe('>text', none)).toMatchObject({type: 'paragraph'});
  expect(doc.blockSource('callout', 'Body')).toEqual({
    source: '> [!NOTE]\n> Body',
    bodyStart: '> [!NOTE]\n> '.length,
  });
  expect(doc.blockSource('callout', '')).toEqual({
    source: '> [!NOTE]\n> ',
    bodyStart: '> [!NOTE]\n> '.length,
  });
});

test('a GFM table needs a matching delimiter row and inherits its alignment', () => {
  const header = doc.tableState('| Name | Status |', none, null, 0, '| --- | :---: |');
  expect(header).toMatchObject({anchor: 0, row: 'header', columns: 2, aligns: [null, 'center']});
  const delimiter = doc.tableState('| --- | :---: |', none, header, 1, '| API | Done |');
  expect(delimiter).toMatchObject({anchor: 0, row: 'delimiter', columns: 2});
  const body = doc.tableState('| API | Done |', none, delimiter, 2, '');
  expect(body).toMatchObject({anchor: 0, row: 'body', columns: 2, aligns: [null, 'center']});
  expect(doc.tableState('| a | b |', none, null, 0, '| --- |')).toBeNull();
  expect(doc.isTableHeaderCandidate('| a | b |')).toBe(true);
  expect(doc.isTableHeaderCandidate('# a | b')).toBe(false);
  expect(doc.describe('| a | b |', none, null, null, null, header)).toMatchObject({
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
  expect(doc.describe('```math', open, null, null, null, null, opener)).toMatchObject({
    type: 'math-open',
    prefix: '```math',
    math: {anchor: 0, role: 'open'},
  });
  const body = doc.mathState(doc.fenceState('E = mc^2', open.next), opener, 1);
  expect(body).toMatchObject({anchor: 0, role: 'body'});
  expect(doc.describe('E = mc^2', none, null, null, null, null, body)).toMatchObject({
    type: 'math',
    prefix: '',
    body: 'E = mc^2',
  });
  const close = doc.mathState(doc.fenceState('```', open.next), body, 2);
  expect(close).toMatchObject({anchor: 0, role: 'close'});
  expect(doc.mathState(doc.fenceState('plain', close.next), close, 3)).toBeNull();
});

test('$$ blocks convert on paste and never inline', () => {
  expect(doc.expandMathFences('$$E = mc^2$$')).toBe('```math\nE = mc^2\n```');
  expect(doc.expandMathFences('$$ E = mc^2 $$')).toBe('```math\nE = mc^2\n```');
  expect(doc.expandMathFences('$$\nE = mc^2\n$$')).toBe('```math\nE = mc^2\n```');
  expect(doc.expandMathFences('$$\na+b\nc+d\n$$')).toBe('```math\na+b\nc+d\n```');
  expect(doc.expandMathFences('$$\n\nE\n\n$$')).toBe('```math\nE\n```');
  expect(doc.expandMathFences('$$\nE = mc^2')).toBe('$$\nE = mc^2');
  expect(doc.expandMathFences('a $$x$$ b')).toBe('a $$x$$ b');
  expect(doc.expandMathFences('```\n$$x$$\n```')).toBe('```\n$$x$$\n```');
  expect(doc.expandMathFences('~~~\n$$\nx\n$$\n~~~')).toBe('~~~\n$$\nx\n$$\n~~~');
  expect(doc.expandMathFences('$$\na\n$$\n\n$$\nb\n$$')).toBe('```math\na\n```\n\n```math\nb\n```');
  expect(doc.expandMathFences('no math')).toBe('no math');
});

test('a blank line takes the gap its neighbours name', () => {
  const block = (type, values = {}) => ({type, ...values});
  const gap = (previous, next, options) => doc.blankGap(previous, next, options);
  expect(gap(null, block('paragraph'), {first: true})).toBe('first');
  expect(gap(block('paragraph'), block('paragraph'), {afterBlank: true})).toBe('none');
  expect(gap(block('paragraph'), block('heading', {level: 2}))).toBe('heading');
  expect(gap(block('paragraph'), block('heading', {level: 3}))).toBe('block');
  expect(gap(block('heading'), block('paragraph'))).toBe('none');
  expect(gap(block('details-summary'), block('paragraph'))).toBe('none');
  expect(gap(block('paragraph'), block('details-close'))).toBe('none');
  expect(gap(block('paragraph'), block('details-summary'))).toBe('none');
  for (const type of [
    'bullet',
    'table',
    'callout',
    'quote',
    'code',
    'divider',
    'math',
    'details-close',
  ])
    expect(gap(block(type), block('paragraph'))).toBe('block');
});
