import {beforeAll, expect, test} from 'bun:test';

beforeAll(async () => {
  await import('./tags.js');
});

const tags = () => globalThis.VylkTags;

test('splits a saved list, dropping blanks and collapsing spaces', () => {
  expect(tags().split(' work , ,  deep   focus,')).toEqual(['work', 'deep focus']);
  expect(tags().split(undefined)).toEqual([]);
});

test('adds names once, ignoring case, in the spelling a tag already has', () => {
  expect(tags().add(['Work'], 'work, Ideas, ideas,  , blog', ['ideas', 'Blog'])).toEqual({
    tags: ['Work', 'ideas', 'Blog'],
    duplicates: ['Work', 'ideas'],
  });
});

test('rejects empty names and names with commas', () => {
  expect(tags().parseName('  deep   work ')).toEqual({name: 'deep work'});
  expect(tags().parseName('   ').error).toBeTruthy();
  expect(tags().parseName('a,b').error).toBeTruthy();
});

test('renames, merges without repeats, and removes a tag in a saved list', () => {
  expect(tags().replace('a, b, c', 'b', 'x')).toBe('a,x,c');
  expect(tags().replace('a, b, c', 'b', 'C')).toBe('a,C');
  expect(tags().replace('a,b', 'a', null)).toBe('b');
  expect(tags().replace('ab, b', 'a', null)).toBe('ab,b');
});
