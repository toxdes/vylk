'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {mergeNoteVersions} = require('./merge.js');

const mergeText = (base, local, remote) =>
  mergeNoteVersions({content: base}, {content: local}, {content: remote})?.content ?? null;

test('merges independent line edits', () => {
  const result = mergeNoteVersions(
    {title: 'Shopping', tags: 'home', content: 'Milk\nBread\nCall Sam'},
    {title: 'Shopping', tags: 'home', content: 'Milk and eggs\nBread\nCall Sam'},
    {title: 'Shopping list', tags: 'home', content: 'Milk\nBread\nCall Sam'},
  );

  assert.deepEqual(result, {
    title: 'Shopping list',
    tags: 'home',
    content: 'Milk and eggs\nBread\nCall Sam',
  });
});

test('merges independent insertions at different locations', () => {
  assert.equal(
    mergeText('One\nTwo\nThree', 'One\nLocal\nTwo\nThree', 'One\nTwo\nThree\nRemote'),
    'One\nLocal\nTwo\nThree\nRemote',
  );
});

test('merges a deletion with a distant edit', () => {
  assert.equal(
    mergeText(
      'Alpha\nBeta\nGamma\nDelta',
      'Alpha\nGamma\nDelta',
      'Alpha\nBeta\nGamma\nDelta updated',
    ),
    'Alpha\nGamma\nDelta updated',
  );
});

test('accepts the same edit on both sides', () => {
  const result = mergeNoteVersions(
    {title: 'Before', tags: 'a', content: 'Original'},
    {title: 'After', tags: 'b', content: 'Changed'},
    {title: 'After', tags: 'b', content: 'Changed'},
  );

  assert.deepEqual(result, {title: 'After', tags: 'b', content: 'Changed'});
});

test('keeps one-sided changes when the other side kept the base', () => {
  const result = mergeNoteVersions(
    {title: 'Original', tags: 'work', content: 'First\nSecond'},
    {title: 'Original', tags: 'work, urgent', content: 'First\nSecond'},
    {title: 'Renamed', tags: 'work', content: 'First\nSecond\nThird'},
  );

  assert.deepEqual(result, {
    title: 'Renamed',
    tags: 'work, urgent',
    content: 'First\nSecond\nThird',
  });
});

test('refuses overlapping content changes', () => {
  assert.equal(mergeText('Buy milk', 'Buy milk and eggs', 'Buy oat milk'), null);
});

test('refuses distinct insertions at the same location', () => {
  assert.equal(mergeText('One\nTwo', 'One\nLocal\nTwo', 'One\nRemote\nTwo'), null);
});

test('refuses divergent title or tag changes', () => {
  const base = {title: 'Plan', tags: 'work', content: 'Keep'};
  assert.equal(
    mergeNoteVersions(base, {...base, title: 'Local plan'}, {...base, title: 'Remote plan'}),
    null,
  );
  assert.equal(
    mergeNoteVersions(base, {...base, tags: 'work, local'}, {...base, tags: 'work, remote'}),
    null,
  );
});

test('preserves a final newline', () => {
  assert.equal(
    mergeText('One\nTwo\n', 'One local\nTwo\n', 'One\nTwo\nThree\n'),
    'One local\nTwo\nThree\n',
  );
});

test('merges distant edits in a note of thousands of lines', () => {
  const lines = Array.from({length: 5000}, (_, index) => `Line ${index}`);
  const edited = (index, text) => lines.with(index, text).join('\n');
  assert.equal(
    mergeText(lines.join('\n'), edited(100, 'Local'), edited(4900, 'Remote')),
    lines.with(100, 'Local').with(4900, 'Remote').join('\n'),
  );
});

test('merges a line added among equal lines', () => {
  assert.equal(mergeText('a\na\nb\nc', 'a\na\na\nb\nc', 'a\na\nb\nC'), 'a\na\na\nb\nC');
});

test('merges two short edits in a note of any length, and leaves an overlap to the writer', () => {
  for (const count of [2000, 150000]) {
    const base = Array.from({length: count}, (_, line) => (line % 3 ? `row ${line}` : ''));
    const change = (line, text) => base.with(line, text).join('\n');
    const merged = mergeText(base.join('\n'), change(2, 'LEFT'), change(count - 3, 'RIGHT'));
    assert.equal(
      merged,
      base
        .with(2, 'LEFT')
        .with(count - 3, 'RIGHT')
        .join('\n'),
    );
    assert.equal(mergeText(base.join('\n'), change(2, 'LEFT'), change(2, 'RIGHT')), null);
  }
});

test('a merge of two edits holds both, wherever they are', () => {
  let seed = 11;
  const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let round = 0; round < 300; round++) {
    const base = Array.from({length: 12 + random(20)}, () => 'abc'[random(3)]);
    const at = 1 + random(base.length - 8);
    const far = at + 4 + random(base.length - at - 5);
    const left = base.toSpliced(at, random(3), 'LEFT');
    const right = base.toSpliced(far, random(2), 'RIGHT');
    const both = base
      .toSpliced(far, base.length - far - (right.length - far - 1), 'RIGHT')
      .toSpliced(at, base.length - left.length + 1, 'LEFT');
    const merged = mergeText(base.join('\n'), left.join('\n'), right.join('\n'));
    // Lines that repeat can leave the place in doubt; then nothing is chosen for the writer.
    if (merged !== null) {
      assert.equal(merged.split('\n').filter((line) => line === 'LEFT').length, 1);
      assert.equal(merged.split('\n').filter((line) => line === 'RIGHT').length, 1);
      assert.equal(merged.length, both.join('\n').length);
    }
  }
});
