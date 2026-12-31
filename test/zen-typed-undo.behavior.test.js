import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const shown = (editor) =>
  editor.lines.map((line) => line.element.textContent.replace(/\u200b/g, '')).join('\n');

// Typing in one go: a pause would start another undo step, also on a busy computer.
function createStill(...args) {
  const zen = createZen(...args);
  zen.window.performance.now = () => 0;
  return zen;
}

// Types `text`, then undoes it a step at a time. The first undo must show what was typed.
function undoTyped(text, {source = '', at = source.length} = {}) {
  const zen = createStill(source, at);
  zen.type(text);
  const changed = zen.editor.value;
  zen.editor.undo();
  return {...zen, changed};
}

test.each([
  ['- ', '- ', '\\- '],
  ['* ', '* ', '\\* '],
  ['1. ', '1. ', '1\\. '],
  ['2) ', '2) ', '2\\) '],
  ['## ', '## ', '\\## '],
  ['> ', '> ', '\\> '],
  ['[] ', '- [ ] ', '\\[]'],
  ['[x]', '- [x] ', '\\[x]'],
  ['---', '---\n\n', '\\---'],
  ['***', '***', '\\*\\*\\*'],
  ['```', '```\n\n```', '\\`\\`\\`'],
  ['**b**', '**b**', '\\*\\*b\\*\\*'],
  ['***b***', '***b***', '\\*\\*\\*b\\*\\*\\*'],
  ['2*3*', '2*3*', '2\\*3\\*'],
  ['~~b~~', '~~b~~', '\\~\\~b\\~\\~'],
  ['`b`', '`b`', '\\`b\\`'],
  ['<u>b</u>', '<u>b</u>', '\\<u>b\\</u>'],
  ['[a](b.md)', '[a](b.md)', '\\[a](b.md)'],
])('one undo after typing %j keeps the text as typed', (text, changed, literal) => {
  const {editor, type, ...zen} = undoTyped(text);
  expect(zen.changed).toBe(changed);
  expect(editor.value).toBe(literal);
  expect(shown(editor)).toBe(text === '[] ' ? '[]' : text);
  expect(editor.lines[0].block.type).toBe('paragraph');

  editor.redo();
  expect(editor.value).toBe(changed);
  editor.undo();
  // Typing goes on after it, and nothing changes it again.
  type(' x y');
  expect(editor.value).toBe(`${literal} x y`);
  // Two steps for the typing and the change, and nothing before them.
  for (let count = 0; count < 3; count++) editor.undo();
  expect(editor.value).toBe('');
  editor.redo();
  expect(editor.value).toBe(literal);
});

test('a change inside a list, a quote or a table keeps the rest of the line', () => {
  const list = undoTyped('1. ', {source: '- one\n- two', at: '- one\n- '.length});
  expect(list.changed).toBe('- one\n1. two');
  expect(list.editor.value).toBe('- one\n- 1\\. two');

  const quote = undoTyped('- ', {source: '> '});
  expect(quote.changed).toBe('> - ');
  expect(quote.editor.value).toBe('> \\- ');

  const row = '| a | b |\n| --- | --- |\n| c | d |';
  const table = undoTyped('*b*', {source: row, at: 3});
  expect(table.changed).toBe(row.replace('a', 'a*b*'));
  expect(table.editor.value).toBe(row.replace('a', 'a\\*b\\*'));
  table.editor.undo();
  expect(table.editor.value).toBe(row);
});

test('text before and after the change stays, and later typing is undone first', () => {
  const zen = createStill('say b*', 'say '.length);
  zen.type('*');
  zen.editor.undo();
  expect(zen.editor.value).toBe('say \\*b\\*');
  zen.type('x');
  expect(zen.editor.value).toBe('say \\*xb\\*');
  zen.editor.undo();
  zen.editor.undo();
  expect(zen.editor.value).toBe('say b*');

  const later = createStill('');
  later.type('- one');
  for (const value of ['- ', '\\- ', '']) {
    later.editor.undo();
    expect(later.editor.value).toBe(value);
  }

  const maths = createStill('');
  maths.type('2*3*4');
  maths.editor.undo();
  expect(maths.editor.value).toBe('2*3*');
  // The caret is still past the mark.
  maths.type('5');
  expect(maths.editor.value).toBe('2*3*5');
});

test('typing after a list number is still renumbered as part of the change', () => {
  const zen = createStill('Text\n\n\n\n1. one', 6);
  zen.type('1. ');
  const changed = zen.editor.value;
  zen.editor.undo();
  expect(zen.editor.value).toBe('Text\n\n1\\. \n\n1. one');
  zen.editor.redo();
  expect(zen.editor.value).toBe(changed);
});

test('plain typing stays one undo step', () => {
  const gap = undoTyped('ab', {source: 'Top\n\nEnd', at: 4});
  expect(gap.changed).toBe('Top\n\nab\n\nEnd');
  expect(gap.editor.value).toBe('Top\n\nEnd');
  for (const text of ['a - b', 'a_b_c', '***open', '#tag', '5 * 3']) {
    const {editor} = undoTyped(text);
    expect(editor.value).toBe('');
  }
});

test('a note replaced from another view right after an edit is not changed further', () => {
  const {editor} = createZen('- a\n\n  p\n- b\n\nq', 16);
  editor.replaceRange(0, 9, '');
  editor.applyValue('x\n\nq');
  editor.settle();
  expect(editor.value).toBe('x\n\nq');
});
