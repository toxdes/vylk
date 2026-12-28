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
