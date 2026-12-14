import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const mixed = [
  '# Selection',
  '',
  'Intro paragraph.',
  '',
  '## Heading two',
  '',
  'Paragraph under heading.',
  '',
  '---',
  '',
  '```math',
  'x^2',
  '```',
  '',
  '<details>',
  '<summary>Closed section</summary>',
  '',
  'Hidden body',
  '',
  '</details>',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  'Final paragraph.',
].join('\n');

function lineIndex(editor, text) {
  const index = editor.lines.findLastIndex((line) => line.text === text);
  expect(index, `line ${JSON.stringify(text)}`).toBeGreaterThan(-1);
  return index;
}

function place(editor, text, edge = 'end') {
  const index = lineIndex(editor, text);
  const window = editor.element.ownerDocument.defaultView;
  const visible =
    edge === 'end' ? window.VylkZenInline.visibleLength(editor.lines[index].element) : 0;
  editor.setSelection(editor.sourceForVisible(index, visible));
  return {index, offset: editor.selection().start};
}

function focusLine(editor) {
  const selection = editor.selection();
  const offset = selection.direction === 'backward' ? selection.start : selection.end;
  const location = editor.visibleLocation(offset);
  return {
    ...location,
    line: editor.lines[location.line],
    type: editor.lines[location.line].block.type,
  };
}

function anchorOffset(editor) {
  const selection = editor.selection();
  return selection.direction === 'backward' ? selection.end : selection.start;
}

function selectAcross(editor, fromText, toText) {
  const window = editor.element.ownerDocument.defaultView;
  const from = lineIndex(editor, fromText);
  const to = lineIndex(editor, toText);
  const start = editor.sourceForVisible(
    from,
    window.VylkZenInline.visibleLength(editor.lines[from].element),
  );
  const end = editor.sourceForVisible(
    to,
    window.VylkZenInline.visibleLength(editor.lines[to].element),
  );
  editor.setSelection(start, end);
  return {start, end};
}

test('Shift+ArrowDown crosses spacing in one press and keeps the anchor', () => {
  const {editor, key} = createZen(mixed);
  const start = place(editor, 'Intro paragraph.', 'end');
  key('ArrowDown', {shiftKey: true});
  expect(editor.selection()).toEqual({
    start: start.offset,
    end: editor.sourceForVisible(4, 0),
    direction: 'forward',
  });
  const line = focusLine(editor);
  expect(line.type).toBe('heading');
  expect(line.line.text).toBe('## Heading two');
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).line.text).toBe('Paragraph under heading.');
  expect(anchorOffset(editor)).toBe(start.offset);
});

test('Shift+ArrowLeft crosses a blank to the previous line end', () => {
  const {editor, key} = createZen(mixed);
  place(editor, '## Heading two', 'start');
  key('ArrowLeft', {shiftKey: true});
  const line = focusLine(editor);
  expect(line.line.text).toBe('Intro paragraph.');
  const window = editor.element.ownerDocument.defaultView;
  expect(line.visible).toBe(window.VylkZenInline.visibleLength(line.line.element));
});

test('Shift+ArrowDown crosses a divider and marks it in the range', () => {
  const {editor, element, key} = createZen('One\n\n---\n\nTwo');
  place(editor, 'One', 'end');
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).line.text).toBe('Two');
  expect(element.querySelector('.zen-block-divider').classList.contains('is-range-selected')).toBe(
    true,
  );
  editor.setSelection(0);
  expect(element.querySelector('.zen-block-divider').classList.contains('is-range-selected')).toBe(
    false,
  );
});

test('a closed section body is never a stop', () => {
  const {editor, key} = createZen(mixed);
  place(editor, '<summary>Closed section</summary>', 'end');
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).type).toBe('table');
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).line.text).toBe('| 1 | 2 |');
  expect(editor.element.querySelectorAll('.zen-table-cell.is-table-selected')).toHaveLength(2);
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).line.text).toBe('Final paragraph.');
});

test('reversing past the anchor keeps the anchor', () => {
  const {editor, key} = createZen(mixed);
  const start = place(editor, 'Intro paragraph.', 'end');
  key('ArrowDown', {shiftKey: true});
  key('ArrowUp', {shiftKey: true});
  key('ArrowUp', {shiftKey: true});
  const selection = editor.selection();
  expect(selection.direction).toBe('backward');
  expect(selection.end).toBe(start.offset);
  expect(focusLine(editor).line.text).toBe('# Selection');
});

test('Ctrl+Shift+ArrowDown reaches the next block end', () => {
  const {editor, key} = createZen(mixed);
  const window = editor.element.ownerDocument.defaultView;
  place(editor, 'Intro paragraph.', 'end');
  editor.setSelection(editor.sourceForVisible(2, 6));
  key('ArrowDown', {shiftKey: true, ctrlKey: true});
  const line = focusLine(editor);
  expect(line.line.text).toBe('## Heading two');
  expect(line.visible).toBe(window.VylkZenInline.visibleLength(line.line.element));
});

test('Ctrl+Shift+End stops at the last visible character', () => {
  const {editor, key} = createZen(mixed);
  const window = editor.element.ownerDocument.defaultView;
  place(editor, 'Intro paragraph.', 'end');
  key('End', {shiftKey: true, ctrlKey: true});
  const line = focusLine(editor);
  expect(line.line.text).toBe('Final paragraph.');
  expect(line.visible).toBe(window.VylkZenInline.visibleLength(line.line.element));
});

test('typing over a cross-block selection leaves one blank line', () => {
  const {editor, type} = createZen(mixed);
  selectAcross(editor, 'Intro paragraph.', '## Heading two');
  type('X');
  expect(editor.value).toContain('Intro paragraph.X\n\nParagraph under heading.');
  expect(editor.value).not.toContain('## Heading two');
});

test('copy over a cross-block selection carries Markdown with one blank line', () => {
  const {editor, window} = createZen(mixed);
  selectAcross(editor, 'Intro paragraph.', '## Heading two');
  const event = new window.Event('copy', {bubbles: true, cancelable: true});
  const store = new Map();
  Object.defineProperty(event, 'clipboardData', {
    value: {setData: (type, value) => store.set(type, value)},
  });
  editor.element.dispatchEvent(event);
  expect(store.get('text/plain')).toContain('\n\n## Heading two');
});

test('a copy that covers a table carries the whole GFM table', () => {
  const {editor, window} = createZen(mixed);
  const header = lineIndex(editor, '| A | B |');
  const final = lineIndex(editor, 'Final paragraph.');
  editor.setSelection(editor.sourceForVisible(header, 0), editor.sourceForVisible(final, 0));
  const event = new window.Event('copy', {bubbles: true, cancelable: true});
  const store = new Map();
  Object.defineProperty(event, 'clipboardData', {
    value: {setData: (type, value) => store.set(type, value)},
  });
  editor.element.dispatchEvent(event);
  const text = store.get('text/plain');
  expect(text.startsWith('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe(true);
  expect(text).not.toContain('<details>');
});

test('Shift+ArrowDown from above a table lands in a real table cell', () => {
  const {editor, key} = createZen(mixed);
  const header = editor.lines.find(
    (line) => line.block.type === 'table' && line.block.table.row === 'header',
  );
  [...header.element.querySelectorAll('.zen-table-cell')].forEach((cell, index) => {
    cell.getBoundingClientRect = () => ({
      top: 0,
      bottom: 20,
      left: index * 100,
      right: (index + 1) * 100,
      width: 100,
      height: 20,
    });
  });
  place(editor, '<summary>Closed section</summary>', 'end');
  editor.selectionGoalX = 150;
  const window = editor.element.ownerDocument.defaultView;
  expect(window.VylkZenNavigation.columnAtX(editor, header.index, 150)).toBe(1);
  key('ArrowDown', {shiftKey: true});
  expect(focusLine(editor).type).toBe('table');
  expect(editor.currentCell()?.column).toBe(1);
});

test('Shift+Left/Right stays native inside a multi-line math source', () => {
  const {editor, key} = createZen('Before\n\n```math\nx\ny\n```\n\nAfter');
  const first = lineIndex(editor, 'x');
  editor.setSelection(editor.sourceForVisible(first, 1));
  const before = editor.selection();
  key('ArrowRight', {shiftKey: true});
  expect(editor.selection()).toEqual(before);
  const second = lineIndex(editor, 'y');
  editor.setSelection(editor.sourceForVisible(second, 0));
  const start = editor.selection();
  key('ArrowLeft', {shiftKey: true});
  expect(editor.selection()).toEqual(start);
  key('ArrowDown', {shiftKey: true});
  expect(editor.selection().start).toBe(start.start);
  expect(focusLine(editor).line.text).toBe('After');
});
