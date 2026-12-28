import {expect, test} from 'vitest';
import {afterKeys, createMarked, createZen, pressKeys} from './zen-fixture.js';

// One rule per key, in every block. `¦` is the caret.

test('a block stays when its only text is deleted or replaced', () => {
  expect(afterKeys('- m¦', 'Backspace')).toBe('- ¦');
  expect(afterKeys('- [x] ¦m', 'Delete')).toBe('- [x] ¦');
  expect(afterKeys('> [!NOTE]\n> m¦', 'Backspace')).toBe('> [!NOTE]\n> ¦');
  expect(afterKeys('---\n\n¦m', 'Delete')).toBe('---\n\n¦');
  expect(afterKeys('# ¦Title¦', 'New')).toBe('# New¦');
  expect(createMarked('# ¦Title¦').copy().text).toBe('Title');
});

test('Select all takes the note with its blocks and dividers', () => {
  const zen = createZen('---\n\n# Title');
  pressKeys(zen, ['Ctrl+a']);
  expect(zen.copy().text).toBe('---\n\n# Title');
  pressKeys(zen, ['Backspace']);
  expect(zen.editor.value).toBe('');
});

test('an item that changes level takes the marker of the list it joins', () => {
  expect(afterKeys('1. a\n   - b\n   - ¦\n2. c', 'Enter')).toBe('1. a\n   - b\n2. ¦\n3. c');
  expect(afterKeys('- a\n  1. x\n- b¦', 'Tab')).toBe('- a\n  1. x\n  2. b¦');
  expect(afterKeys('- a\n  1. x\n     - y\n- b¦', 'Tab')).toBe('- a\n  1. x\n     - y\n  2. b¦');
  expect(afterKeys('1. a\n   - ¦b\n     - c', 'Backspace')).toBe('1. a\n2. ¦b\n   - c');
  expect(afterKeys('* a\n  - b¦\n  - c', 'Shift+Tab')).toBe('* a\n* b¦\n  - c');
  // An empty item becomes a task among tasks. A box with text beside it is never lost.
  expect(afterKeys('- [x] a\n  - n\n  - ¦', 'Enter')).toBe('- [x] a\n  - n\n- [ ] ¦');
  expect(afterKeys('1. a\n   - [x] b¦', 'Shift+Tab')).toBe('1. a\n- [x] b¦');
  expect(afterKeys('> 1. a\n>    - b¦', 'Shift+Tab')).toBe('> 1. a\n> 2. b¦');
});

test('Enter in an item keeps the items under it where they are', () => {
  expect(afterKeys('- a¦\n  - b\n- c', 'Enter')).toBe('- a\n  - ¦\n  - b\n- c');
  expect(afterKeys('- a¦a\n  1. b', 'Enter')).toBe('- a\n  1. ¦a\n  2. b');
  expect(afterKeys('- [x] a¦\n  - [x] b', 'Enter')).toBe('- [x] a\n  - [ ] ¦\n  - [x] b');
  expect(afterKeys('> 1. a¦\n>    - b', 'Enter')).toBe('> 1. a\n>    - ¦\n>    - b');
  expect(afterKeys('- ¦a\n  - b', 'Enter')).toBe('- \n- ¦a\n  - b');
  expect(afterKeys('- a\n  more¦\n  - b', 'Enter')).toBe('- a\n  more\n  - ¦\n  - b');
  expect(afterKeys('- a¦\n\n  b', 'Enter')).toBe('- a\n  - ¦\n\n  b');
  expect(afterKeys('- a¦\n\n- b', 'Enter')).toBe('- a\n- ¦\n\n- b');
  expect(afterKeys('> - a¦\n>\n> - b', 'Enter')).toBe('> - a\n> - ¦\n>\n> - b');
});
