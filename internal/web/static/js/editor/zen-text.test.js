import {expect, test} from 'bun:test';

// A script on the page, and a module here.
globalThis.VylkMerge = (await import('./merge.js')).default;
await import('./zen-text.js');

const {moves} = globalThis.VylkZenText;

test('a place keeps its words when text changes around it', () => {
  const text = 'Draft\n\nKeep these words.\n\nLast line';
  const next = `New ${text.replace('Last', 'The last')} updated`;
  const moved = moves(text, next);
  for (const words of ['Draft', 'these', 'Keep these words.']) {
    const start = text.indexOf(words);
    const range = moved.range({start, end: start + words.length});
    expect(next.slice(range.start, range.end)).toBe(words);
  }
  expect(moved.range({start: 0, end: text.length})).toBeNull();
  expect(moved.caret(0)).toBe(0);
  expect(next.slice(moved.caret(text.indexOf('these')))).toStartWith('these');
});

test('a place within changed words is after them, and a changed range is gone', () => {
  const moved = moves('one two three', 'one TWICE three');
  expect(moved.range({start: 4, end: 7})).toBeNull();
  expect(moved.range({start: 0, end: 3})).toEqual({start: 0, end: 3});
  expect(moved.caret(5)).toBe(9);
  expect(moved.caret(8)).toBe(10);
});

test('any two edits leave every other place on its own text', () => {
  let seed = 5;
  const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  const word = () => ['a', 'bb', 'c d', '', '\n', '- e'][random(6)];
  let kept = 0;
  for (let round = 0; round < 2000; round++) {
    const text = Array.from({length: 3 + random(30)}, word).join(random(2) ? '\n' : ' ');
    let next = text;
    for (let edit = 0; edit < 1 + random(3); edit++) {
      const at = random(next.length + 1);
      next = next.slice(0, at) + word() + next.slice(at + random(6));
    }
    const moved = moves(text, next);
    let last = 0;
    for (let offset = 0; offset <= text.length; offset++) {
      const caret = moved.caret(offset);
      expect(caret).toBeGreaterThanOrEqual(last);
      expect(caret).toBeLessThanOrEqual(next.length);
      last = caret;
    }
    const start = random(text.length + 1);
    const end = start + random(text.length - start + 1);
    const range = moved.range({start, end});
    if (!range) continue;
    kept++;
    expect(next.slice(range.start, range.end)).toBe(text.slice(start, end));
  }
  expect(kept).toBeGreaterThan(500);
});

// Lines are compared while that is quick; past it, all from the first to the last change is one.
test('changes in a long text are told apart when they are near each other', () => {
  const lines = Array.from({length: 150000}, (_, line) => `row ${line}`);
  const text = lines.join('\n');
  const next = lines.with(75, 'FIRST').with(900, 'LAST').join('\n');
  for (const words of ['row 500', 'row 75000']) {
    const start = text.indexOf(words);
    const range = moves(text, next).range({start, end: start + words.length});
    expect(next.slice(range.start, range.end)).toBe(words);
  }
  const far = moves(text, lines.with(1, 'FIRST').with(149998, 'LAST').join('\n'));
  expect(far.range({start: 5000, end: 5010})).toBeNull();
  expect(far.range({start: 0, end: 5})).toEqual({start: 0, end: 5});
});

test('where an edit ended says which of two equal texts it changed', () => {
  const link = '[a](/x)\n\n';
  const [first, second] = [
    {start: 0, end: 7},
    {start: link.length, end: link.length + 7},
  ];
  const deletedFirst = moves(link + link, link, 0);
  expect(deletedFirst.exact).toBe(true);
  expect([deletedFirst.range(first), deletedFirst.range(second)]).toEqual([null, first]);
  const deletedSecond = moves(link + link, link, link.length);
  expect([deletedSecond.range(first), deletedSecond.range(second)]).toEqual([first, null]);
  const added = moves(link, link + link, link.length);
  expect(added.range(first)).toEqual(second);
  // The rest changed too, so this place says nothing.
  expect(moves('one two', 'ONE TWO', 3).exact).toBe(false);
});
