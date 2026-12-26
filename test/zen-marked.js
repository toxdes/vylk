import {expect} from 'vitest';
import {createZen} from './zen-fixture.js';

// `|` marks the caret in a note's source, and two of them a selection. A pipe of
// the note itself is written `¦`.
export const pipes = (text) => text.replaceAll('¦', '|');

export function open(marked) {
  const start = marked.indexOf('|');
  const end = marked.lastIndexOf('|');
  return createZen(pipes(marked.replaceAll('|', '')), start, end > start ? end - 1 : start);
}

export function shown({editor}) {
  const {start, end} = editor.selection();
  const {value} = editor;
  const middle = start === end ? '' : `${value.slice(start, end)}|`;
  return `${value.slice(0, start)}|${middle}${value.slice(end)}`;
}

export function after(before, ...actions) {
  const zen = open(before);
  for (const action of actions) action(zen);
  return zen;
}

export function becomes(before, actions, expected) {
  const zen = after(before, ...[actions].flat());
  expect(shown(zen), before).toBe(pipes(expected));
  return zen;
}

// One press, which one undo takes back whole.
export function press(action, before, expected) {
  const zen = becomes(before, action, expected);
  const source = pipes(before.replaceAll('|', ''));
  if (zen.editor.value === source) return zen;
  zen.editor.undo();
  expect(shown(zen), `undo of ${before}`).toBe(pipes(before));
  zen.editor.redo();
  expect(shown(zen), `redo of ${before}`).toBe(pipes(expected));
  return zen;
}
