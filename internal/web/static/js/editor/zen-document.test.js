import {expect, test} from 'bun:test';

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
  expect(doc.blockSource('table', 'x')).toBeNull();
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

test('quote transforms on the separating space, not the bracket', () => {
  expect(doc.describe('>text', none)).toMatchObject({type: 'paragraph'});
  expect(doc.describe('> text', none)).toMatchObject({type: 'quote', tag: 'blockquote'});
});

test('bare checklists canonicalize to valid Markdown at the bracket', () => {
  for (const before of ['[', '[ ', '- ['])
    expect(doc.inputRule(before, ']', '').source).toBe('- [ ] ');
  expect(doc.inputRule('[X', ']', ' task').source).toBe('- [x] task');
  expect(doc.inputRule('  [', ']', '').source).toBe('  - [ ] ');
  expect(doc.inputRule('[link', ']', '')).toBeNull();
  expect(doc.describe('[] item', none)).toMatchObject({type: 'todo'});
});

test('only Markdown blocks can be inserted from the slash menu', () => {
  const items = doc.slashItems();
  const insertable = items.filter((item) => item.block).map((item) => item.label);
  expect(insertable).toContain('Heading 1');
  expect(insertable).toContain('Code block');
  for (const label of ['Table', 'Collapsible section', 'LaTeX math block'])
    expect(insertable).not.toContain(label);
  expect(items.filter((item) => item.hidden).map((item) => item.label)).toEqual([
    'Heading 4',
    'Page',
  ]);
  for (const item of items.filter((entry) => entry.block))
    expect(doc.blockSource(item.block, 'x')).not.toBeNull();
});
