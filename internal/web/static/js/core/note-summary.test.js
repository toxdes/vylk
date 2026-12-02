import {beforeAll, expect, test} from 'bun:test';

beforeAll(async () => {
  await import('./note-summary.js');
});

test('an excerpt is the first body line holding a term, as plain text', () => {
  const {excerpt} = globalThis.VylkNoteSummary;
  expect(excerpt('# Plan\n\n- **Buy** oat milk\n- oat bars', ['oat'])).toBe('Buy oat milk');
  // A long line starts shortly before the match.
  const long = `${'word '.repeat(30)}compost here`;
  expect(excerpt(long, ['compost'])).toMatch(/^….{0,40}compost here$/);
  expect(excerpt('nothing relevant', ['oat'])).toBe('');
});
