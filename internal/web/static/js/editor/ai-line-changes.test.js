import {expect, test} from 'bun:test';
import {lineChanges, widenChanges} from './ai-line-changes.js';
import {wordChanges} from './ai-word-diff.js';

// Hunks for `edits`, as [before, after] in the order of the text.
function hunksIn(text, edits) {
  let from = 0;
  return edits.map(([before, after], index) => {
    const start = text.indexOf(before, from);
    from = start + before.length;
    return {id: String(index), start, end: from, before, after};
  });
}

function applied(text, changes) {
  const lines = text.split('\n');
  for (const {from, to, added} of changes.toReversed()) lines.splice(from, to - from, ...added);
  return lines.join('\n');
}

test('a change takes only the lines that differ', () => {
  const text = 'a\nb\nc';
  const changes = (edits) => lineChanges(text, hunksIn(text, edits));
  expect(changes([['b', 'B']])).toEqual([{ids: ['0'], from: 1, to: 2, added: ['B']}]);
  expect(changes([['c', 'c\nd']])).toEqual([{ids: ['0'], from: 3, to: 3, added: ['d']}]);
  expect(changes([['a\n', '']])).toEqual([{ids: ['0'], from: 0, to: 1, added: []}]);
  expect(changes([['b\n', 'x\nb\n']])).toEqual([{ids: ['0'], from: 1, to: 1, added: ['x']}]);
});

test('changes in one line are one, and neighbours stay apart', () => {
  const text = 'one two three\nfour\nfive';
  const hunks = hunksIn(text, [
    ['one', '1'],
    ['three', '3'],
    ['four', '4'],
  ]);
  const changes = lineChanges(text, hunks);
  expect(changes).toEqual([
    {ids: ['0', '1'], from: 0, to: 1, added: ['1 two 3']},
    {ids: ['2'], from: 1, to: 2, added: ['4']},
  ]);
  expect(applied(text, changes)).toBe('1 two 3\n4\nfive');
});

test('a change in a block takes in the whole block, once', () => {
  const text = 'intro\n$$\na\nb\n$$\nend';
  const block = (line) => (line >= 1 && line <= 4 ? [1, 4] : null);
  const widened = (edits) =>
    widenChanges(lineChanges(text, hunksIn(text, edits)), text.split('\n'), block);
  expect(widened([['a', 'A']])).toEqual([
    {ids: ['0'], from: 1, to: 5, added: ['$$', 'A', 'b', '$$']},
  ]);
  const both = widened([
    ['a', 'A\nA2'],
    ['b', 'B'],
  ]);
  expect(both).toEqual([{ids: ['0', '1'], from: 1, to: 5, added: ['$$', 'A', 'A2', 'B', '$$']}]);
  expect(widened([['end', 'END']])[0]).toMatchObject({from: 5, to: 6});
  expect(widened([['intro', 'intro\nmore']])[0]).toMatchObject({from: 1, to: 1, added: ['more']});
});

test('words that differ are paired, and whole', () => {
  const pairs = (before, after) =>
    wordChanges(before, after, {cells: 262144, marks: 2048}).map((change) => [
      before.slice(...change.before),
      after.slice(...change.after),
    ]);
  expect(pairs('start erlier today', 'start earlier today')).toEqual([['erlier', 'earlier']]);
  expect(pairs('I will go', 'so I will go')).toEqual([['', 'so ']]);
  expect(pairs('two old words here', 'two new terms here')).toEqual([['old words', 'new terms']]);
  expect(pairs('a book', 'a books')).toEqual([['book', 'books']]);
  expect(pairs('same', 'same')).toEqual([]);
});

test('the changes of any two lines turn one into the other', () => {
  const words = ['a', 'ab', 'abc', ' ', '  ', '.', 'é', '🙂', 'b'];
  let seed = 7;
  const next = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => Array.from({length: next(9)}, () => words[next(words.length)]).join('');
  for (let round = 0; round < 4000; round++) {
    const [before, after] = [line(), line()];
    let [result, cursor] = ['', 0];
    for (const change of wordChanges(before, after, {cells: 262144, marks: 2048})) {
      result += before.slice(cursor, change.before[0]) + after.slice(...change.after);
      [, cursor] = change.before;
    }
    expect(result + before.slice(cursor)).toBe(after);
  }
});
