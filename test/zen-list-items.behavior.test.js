import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const list = 'Intro\n\n- [ ] one\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter';

const entryFor = (editor, text) =>
  editor.blockEntries().find((entry) => editor.value.startsWith(text, entry.start));

function drop({editor, window}, from, to, placement) {
  const moving = entryFor(editor, from);
  const target = entryFor(editor, to);
  return window.VylkInteractive.moveMarkdownUnit(
    editor.value,
    editor.blockEntries(),
    moving.start,
    moving.scope,
    target.start,
    target.scope,
    placement,
  )?.source;
}

test('a list offers each item, with its nested items, as its own drag entry', () => {
  const {editor} = createZen(list);
  const items = editor.blockEntries().filter((entry) => entry.kind === 'list-item');
  expect(items.map((entry) => editor.value.slice(entry.start, entry.end).trim())).toEqual([
    '- [ ] one',
    '- [ ] two\n  - [ ] nested',
    '- [ ] nested',
    '- [x] three',
  ]);
  const two = entryFor(editor, '- [ ] two');
  expect(two.label).toBe('to-do');
  expect(two.dragElements).toHaveLength(1);
  expect(two.afterElement.textContent).toBe('nested');
});

test('a dropped item joins the list it lands in and leaves its own list whole', () => {
  const zen = createZen(list);
  expect(drop(zen, '- [x] three', '- [ ] one', 'before')).toBe(
    'Intro\n\n- [x] three\n- [ ] one\n- [ ] two\n  - [ ] nested\n\nAfter',
  );
  expect(drop(zen, '  - [ ] nested', '- [ ] one', 'before')).toBe(
    'Intro\n\n- [ ] nested\n- [ ] one\n- [ ] two\n- [x] three\n\nAfter',
  );
  expect(drop(zen, '- [ ] one', 'After', 'after')).toBe(
    'Intro\n\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter\n\n- [ ] one',
  );
});

test('block actions on an item move, copy and delete that item only', () => {
  const caret = list.indexOf('one');
  const moved = createZen(list, caret);
  expect(moved.editor.moveBlock(1)).toBe(true);
  expect(moved.editor.value).toBe(
    'Intro\n\n- [ ] two\n  - [ ] nested\n- [ ] one\n- [x] three\n\nAfter',
  );
  expect(moved.editor.selection().start).toBe(moved.editor.value.indexOf('one'));
  moved.editor.undo();
  expect(moved.editor.value).toBe(list);

  const copied = createZen(list, caret);
  expect(copied.editor.duplicateBlock()).toBe(true);
  expect(copied.editor.value).toBe(
    'Intro\n\n- [ ] one\n- [ ] one\n- [ ] two\n  - [ ] nested\n- [x] three\n\nAfter',
  );

  const deleted = createZen(list, list.indexOf('two'));
  expect(deleted.editor.deleteBlock()).toBe(true);
  expect(deleted.editor.value).toBe('Intro\n\n- [ ] one\n- [x] three\n\nAfter');
});

test('the first item has nothing above it, and a one-item list moves as a block', () => {
  const first = createZen(list, list.indexOf('one'));
  expect(first.editor.moveBlock(-1)).toBe(false);
  expect(first.editor.value).toBe(list);

  const single = 'Intro\n\n- [ ] only';
  const alone = createZen(single, single.indexOf('only'));
  expect(alone.editor.moveBlock(-1)).toBe(true);
  expect(alone.editor.value).toBe('- [ ] only\n\nIntro');
});
