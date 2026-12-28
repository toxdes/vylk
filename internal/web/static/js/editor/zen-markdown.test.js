import {expect, test} from 'bun:test';

await import('./zen-callout-types.js');
await import('./zen-table-model.js');
await import('./zen-places.js');
await import('./zen-document.js');
await import('./zen-markdown.js');

const doc = globalThis.VylkZenDocument;
const markdown = globalThis.VylkZenMarkdown;
const none = {kind: 'none', next: null};

test('input rules fire on the third delimiter and close code fences', () => {
  expect(markdown.inputRule('-', '-', '')).toBeNull();
  expect(markdown.inputRule('--', '-', 'after')).toEqual({
    source: '---\n\nafter',
    caret: 5,
    divider: true,
  });
  expect(markdown.inputRule('``', '`', 'code')).toEqual({
    source: '```\ncode\n```',
    caret: 4,
    fence: true,
  });
  expect(markdown.inputRule('a-', '-', '')).toBeNull();
  expect(markdown.inputRule('--', '-', '', true)).toBeNull();
  expect(markdown.inputRule('**', '*', '')).toBeNull();
  expect(markdown.inputRule('#', ' ', '')).toBeNull();
});

test('Enter continues lists, quotes, and code blocks', () => {
  expect(markdown.continuation(doc.describe('- item', none))).toBe('- ');
  expect(markdown.continuation(doc.describe('2. item', none))).toBe('3. ');
  expect(markdown.continuation(doc.describe('> - item', none))).toBe('> - ');
  expect(markdown.continuation(doc.describe('- [ ] task', none))).toBe('- [ ] ');
  expect(markdown.continuation(doc.describe('# Title', none))).toBe('');
});

test('a line break keeps the next line in the item or quote', () => {
  expect(markdown.lineBreak(doc.describe('text', none))).toBe('\n');
  expect(markdown.lineBreak(doc.describe('- item', none))).toBe('\n  ');
  expect(markdown.lineBreak(doc.describe('10. item', none))).toBe('\n    ');
  expect(markdown.lineBreak(doc.describe('> text', none))).toBe('\n> ');
  expect(markdown.lineBreak(doc.describe('> - item', none))).toBe('\n>   ');
});

test('block sources put the body after the block syntax', () => {
  expect(markdown.blockSource('heading-2', 'Title')).toEqual({source: '## Title', bodyStart: 3});
  expect(markdown.blockSource('todo', 'task')).toEqual({source: '- [ ] task', bodyStart: 6});
  expect(markdown.blockSource('paragraph', 'text')).toEqual({source: 'text', bodyStart: 0});
  expect(markdown.blockSource('code', 'x')).toEqual({source: '```\nx\n```', bodyStart: 4});
  expect(markdown.blockSource('table', 'x')).toEqual({
    source: '| x |  |\n| --- | --- |\n|  |  |\n|  |  |',
    bodyStart: 2,
  });
  expect(markdown.blockSource('table', '')).toEqual({
    source: '|  |  |\n| --- | --- |\n|  |  |\n|  |  |',
    bodyStart: 2,
  });
});

test('+++ sections convert to canonical Markdown', () => {
  expect(markdown.expandCollapsibleFences('+++ One\n\nBody\n\n+++')).toBe(
    '<details open>\n<summary>One</summary>\n\nBody\n\n</details>',
  );
  expect(markdown.expandCollapsibleFences('+++ Outer\n\n+++ Inner\n\nx\n\n+++\n\n+++')).toBe(
    '<details open>\n<summary>Outer</summary>\n\n<details open>\n<summary>Inner</summary>\n\nx\n\n</details>\n\n</details>',
  );
  expect(markdown.expandCollapsibleFences('```\n+++ kept\n+++\n```')).toBe(
    '```\n+++ kept\n+++\n```',
  );
  expect(markdown.expandCollapsibleFences('no fences')).toBe('no fences');
  expect(markdown.expandCollapsibleFences('+++ Open\n\nx')).toBe(
    '<details open>\n<summary>Open</summary>\n\nx\n</details>',
  );
  expect(markdown.expandCollapsibleFences('+++\n+++')).toBe('+++\n+++');
});

test('a callout is written with its marker above the text', () => {
  expect(markdown.blockSource('callout', 'Body')).toEqual({
    source: '> [!NOTE]\n> Body',
    bodyStart: '> [!NOTE]\n> '.length,
  });
  expect(markdown.blockSource('callout', '')).toEqual({
    source: '> [!NOTE]\n> ',
    bodyStart: '> [!NOTE]\n> '.length,
  });
});
