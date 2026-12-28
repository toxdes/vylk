import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const mixed = [
  '# Composition',
  '',
  'Intro paragraph.',
  '',
  '## Heading two',
  '',
  'Para under heading.',
  '',
  '### Heading three',
  '',
  '- bullet one',
  '',
  '1. ordered one',
  '',
  '- [ ] todo one',
  '',
  '> quote line',
  '',
  '```js',
  'const x = 1;',
  '```',
  '',
  '---',
  '',
  '> [!NOTE]',
  '> Callout body',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '```math',
  'x^2',
  '```',
  '',
  '<details>',
  '<summary>Closed</summary>',
  '',
  'Hidden body',
  '</details>',
  '',
  'Last paragraph.',
].join('\n');

function caret(editor) {
  const location = editor.visibleLocation(editor.selection().start);
  const line = editor.lines[location.line];
  return {
    line: location.line,
    visible: location.visible,
    text: line.text,
    type: line.block.type,
  };
}

function place(editor, text, edge = 'end') {
  const index = editor.lines.findLastIndex((line) => line.text === text);
  expect(index, `line ${JSON.stringify(text)}`).toBeGreaterThan(-1);
  const total =
    edge === 'end' ? windowFor(editor).VylkZenInline.visibleLength(editor.lines[index].element) : 0;
  editor.setSelection(editor.sourceForVisible(index, total));
  return index;
}

function windowFor(editor) {
  return editor.element.ownerDocument.defaultView;
}

test('blank lines are stamped with the gap their neighbours name', () => {
  const {element} = createZen(mixed);
  const blanks = [...element.children[0].children].filter((child) =>
    child.classList.contains('zen-block-blank'),
  );
  const gaps = blanks.map((blank) => blank.dataset.zenGap);
  expect(gaps).not.toContain(undefined);
  expect(new Set(gaps)).toEqual(new Set(['heading', 'block', 'none']));
  const closedGaps = [
    ...createZen('<details>\n<summary>S</summary>\n\nBody\n\n</details>').element.children[0]
      .children,
  ]
    .filter((child) => child.classList.contains('zen-block-blank'))
    .map((blank) => blank.dataset.zenGap);
  expect(closedGaps).toEqual(['none', 'none']);

  // Blanks past the first are empty lines; a run of three or more closes with the gap.
  const runGaps = (source) =>
    [...createZen(source).element.children[0].children]
      .filter((child) => child.classList.contains('zen-block-blank'))
      .map((blank) => blank.dataset.zenGap);
  expect(runGaps('One\n\n\nTwo')).toEqual(['block', 'line']);
  expect(runGaps('One\n\n\n\n\nTwo')).toEqual(['block', 'line', 'line', 'block']);
  expect(runGaps('# H\n\n\n\nTwo')).toEqual(['none', 'line', 'none']);
  expect(runGaps('\n\n\nTwo')).toEqual(['first', 'line', 'line']);
  const first = createZen('\nTwo');
  expect(first.element.querySelector('.zen-block-blank').dataset.zenGap).toBe('first');
});

test('ArrowDown moves block to block in one press and never stops on a blank', () => {
  const {editor, key} = createZen(mixed);
  const down = [
    ['# Composition', 'Intro paragraph.'],
    ['Intro paragraph.', '## Heading two'],
    ['## Heading two', 'Para under heading.'],
    ['Para under heading.', '### Heading three'],
    ['### Heading three', '- bullet one'],
    ['- bullet one', '1. ordered one'],
    ['1. ordered one', '- [ ] todo one'],
    ['- [ ] todo one', '> quote line'],
    ['> quote line', 'const x = 1;'],
  ];
  for (const [from, to] of down) {
    place(editor, from);
    key('ArrowDown');
    const result = caret(editor);
    expect(result.text, `${from} → ${to}`).toBe(to);
    expect(result.type).not.toBe('blank');
  }
});

test('the goal column lands on the same character in the next block', () => {
  const {editor, element, window, key} = createZen('abcdef\n\n## Target');
  const heading = element.querySelector('h2');
  heading.getBoundingClientRect = () => ({
    top: 100,
    bottom: 140,
    left: 0,
    right: 400,
    width: 400,
    height: 40,
  });
  const text = heading.firstChild;
  window.document.caretRangeFromPoint = () => ({startContainer: text, startOffset: 3});
  editor.setSelection(6);
  key('ArrowDown');
  expect(caret(editor).text).toBe('## Target');
  expect(caret(editor).visible).toBe(3);
});

test('entering and leaving a table keeps the column and skips the blank line', () => {
  const {editor, element, key} = createZen(mixed);
  const header = element.querySelector('.zen-table-header');
  const cells = header.querySelectorAll('.zen-table-cell');
  cells[0].getBoundingClientRect = () => ({
    top: 0,
    bottom: 20,
    left: 0,
    right: 60,
    width: 60,
    height: 20,
  });
  cells[1].getBoundingClientRect = () => ({
    top: 0,
    bottom: 20,
    left: 60,
    right: 140,
    width: 80,
    height: 20,
  });
  place(editor, '> Callout body');
  key('ArrowDown');
  expect(editor.currentCell()?.column).toBe(1);
  expect(caret(editor).text).toBe('| A | B |');

  const range = editor.tableRange(headerLine(editor));
  const last = range.rows.at(-1);
  editor.cellCaret(last, 1, Number.MAX_SAFE_INTEGER);
  key('ArrowRight');
  expect(caret(editor).text).toBe('x^2');
  expect(caret(editor).visible).toBe(0);
  editor.cellCaret(range.header, 0, 0);
  key('ArrowLeft');
  expect(caret(editor).text).toBe('> Callout body');
  expect(caret(editor).visible).toBe(
    windowFor(editor).VylkZenInline.visibleLength(editor.lines[caret(editor).line].element),
  );
});

function headerLine(editor) {
  return editor.lines.find((line) => line.block.table?.row === 'header').index;
}

test('Tab indents code and does nothing in a formula', () => {
  const code = createZen('```\nab\n```', 4);
  expect(code.key('Tab').defaultPrevented).toBe(true);
  expect(code.editor.value).toBe('```\n  ab\n```');
  code.key('Tab', {shiftKey: true});
  expect(code.editor.value).toBe('```\nab\n```');

  const math = createZen('```math\nx\n```', 9);
  expect(math.key('Tab').defaultPrevented).toBe(true);
  expect(math.editor.value).toBe('```math\nx\n```');
});

test.each([
  ['Callout', '> [!NOTE]\n> Body'],
  ['Divider', '---'],
  ['Section', '<details>\n<summary>S</summary>\n\nBody\n</details>'],
])('Delete selects the %s, then removes it undoably', (label, block) => {
  const source = 'Before\n\n' + block + '\n\nAfter';
  const {editor, element, press} = createZen(source, 'Before'.length);
  press('deleteContentForward');
  expect(editor.value).toBe(source);
  expect(editor.nodeSelection?.label).toBe(label);
  expect(element.querySelector('.is-node-selected')).not.toBeNull();
  expect(element.ownerDocument.querySelector('[aria-live]')?.textContent).toBe(label + ' selected');
  press('deleteContentForward');
  expect(editor.value).toBe('Before\n\nAfter');
  editor.undo();
  expect(editor.value).toBe(source);
});

test.each([
  ['Divider', '---'],
  ['Table', '| a |\n| --- |\n| b |'],
  ['Callout', '> [!NOTE]\n> Body'],
  ['Code block', '```\nx\n```'],
  ['Formula', '```math\nx\n```'],
  ['Section', '<details>\n<summary>S</summary>\n\nBody\n</details>'],
])('typing or pasting with a %s selected starts a paragraph below it', (label, block) => {
  const source = `Before\n\n${block}\n\nAfter`;
  for (const [write, text] of [
    [({type}) => type('new'), 'new'],
    [({paste}) => paste('new'), 'new'],
    [({press}) => press('insertParagraph'), ''],
  ]) {
    const zen = createZen(source, 'Before'.length);
    zen.press('deleteContentForward');
    expect(zen.editor.nodeSelection?.label).toBe(label);
    write(zen);
    expect(zen.editor.value).toBe(`Before\n\n${block}\n\n${text}\n\nAfter`);
    expect(zen.editor.nodeSelection).toBeFalsy();
    expect(zen.element.querySelector('.is-node-selected')).toBeNull();
    while (zen.editor.history.length) zen.editor.undo();
    expect(zen.editor.value).toBe(source);
  }
});

test('Alt+Shift+Arrow moves the block one step and keeps the caret', () => {
  const {editor, key} = createZen('One\n\nTwo\n\nThree');
  place(editor, 'Two');
  key('ArrowDown', {altKey: true, shiftKey: true});
  expect(editor.value).toBe('One\n\nThree\n\nTwo');
  expect(caret(editor).text).toBe('Two');
  editor.undo();
  expect(editor.value).toBe('One\n\nTwo\n\nThree');
  key('ArrowUp', {altKey: true, shiftKey: true});
  expect(editor.value).toBe('Two\n\nOne\n\nThree');
  expect(caret(editor).text).toBe('Two'); // Alt+Shift+Left/Right is word selection on macOS, not a move.
  expect(key('ArrowLeft', {altKey: true, shiftKey: true}).defaultPrevented).toBe(false);
  expect(editor.value).toBe('Two\n\nOne\n\nThree');
});

test('Alt+Shift+Arrow moves everything selected and keeps it selected', () => {
  const section = (body) => `<details open>\n<summary>T</summary>\n\n${body}</details>`;
  const cases = [
    ['One\n\nT|wo\n\nThr|ee\n\nFour', 'ArrowDown', 'One\n\nFour\n\nT|wo\n\nThr|ee'],
    ['One\n\nT|wo\n\nThr|ee\n\nFour', 'ArrowUp', 'T|wo\n\nThr|ee\n\nOne\n\nFour'],
    ['1. a\n2. |b\n3. c|\n4. d', 'ArrowDown', '1. a\n2. d\n3. |b\n4. c|'],
    // Nested items go with the item that holds them.
    ['- a\n- b\n  - |k\n- d|\n- e', 'ArrowUp', '- b\n  - |k\n- d|\n- a\n- e'],
    ['- b\n  - |k\n  - l|\n  - m', 'ArrowDown', '- b\n  - m\n  - |k\n  - l|'],
    // A list selected whole moves as a block.
    ['x\n\n- |a\n- b|\n\ny', 'ArrowDown', 'x\n\ny\n\n- |a\n- b|'],
    // Blocks move within their section, and step out of it at its edge.
    [`p\n\n${section('a\n\n|b|\n\nc\n\n')}`, 'ArrowUp', `p\n\n${section('|b|\n\na\n\nc\n\n')}`],
    [`p\n\n${section('|b|\n\na\n\n')}`, 'ArrowUp', `p\n\n|b|\n\n${section('a\n\n')}`],
    [`${section('a\n\n|b|\n\n')}\n\np`, 'ArrowDown', `${section('a\n\n')}\n\n|b|\n\np`],
  ];
  for (const [before, arrow, after] of cases) {
    const [start, end] = [before.indexOf('|'), before.lastIndexOf('|') - 1];
    const {editor, key} = createZen(before.replaceAll('|', ''), start, end);
    key(arrow, {altKey: true, shiftKey: true});
    const moved = editor.selection();
    const {value} = editor;
    const shown = [value.slice(0, moved.start), value.slice(moved.start, moved.end)];
    expect([...shown, value.slice(moved.end)].join('|'), before).toBe(after);
    editor.undo();
    expect(editor.value, `undo of ${before}`).toBe(before.replaceAll('|', ''));
  }
});

test('the block menu moves, duplicates and deletes from the keyboard', () => {
  const {editor, window, key} = createZen('One\n\nTwo\n\nThree');
  place(editor, 'Two');
  key('F10', {altKey: true});
  const menu = window.document.querySelector('.zen-menu');
  expect(menu.getAttribute('aria-label')).toBe('Block actions');
  const items = [...menu.querySelectorAll('.zen-menu-item')];
  expect(items.map((item) => item.textContent)).toEqual([
    'Move up',
    'Move down',
    'Duplicate',
    'Delete',
  ]);
  expect(window.document.activeElement).toBe(items[0]);
  items[2].click();
  expect(editor.value).toBe('One\n\nTwo\n\nTwo\n\nThree');
  expect(caret(editor).text).toBe('Two');
  editor.undo();
  expect(editor.value).toBe('One\n\nTwo\n\nThree');

  key('F10', {altKey: true});
  window.document.querySelectorAll('.zen-menu-item')[3].click();
  expect(editor.value).toBe('One\n\nThree');
  editor.undo();
  expect(editor.value).toBe('One\n\nTwo\n\nThree');
});

test('the block menu of a list item indents and outdents it', () => {
  const {editor, window, key} = createZen('- One\n- Two');
  const items = () => {
    key('F10', {altKey: true});
    return [...window.document.querySelectorAll('.zen-menu-item')];
  };
  const named = (name) => items().find((item) => item.textContent === name);
  place(editor, '- One');
  const off = (name) =>
    named(name).disabled || named(name).getAttribute('aria-disabled') === 'true';
  expect([off('Indent'), off('Outdent')]).toEqual([true, true]);
  place(editor, '- Two');
  named('Indent').click();
  expect(editor.value).toBe('- One\n  - Two');
  expect(caret(editor)).toMatchObject({line: 1, visible: 3});
  named('Outdent').click();
  expect(editor.value).toBe('- One\n- Two');
});

test('a dragged block moves to the drop line in one undo step', async () => {
  const {editor, element, window} = createZen('One\n\nTwo\n\nThree');
  const boxes = [...element.children[0].children];
  const rect = (top) => ({
    top,
    bottom: top + 26,
    left: 40,
    right: 500,
    width: 460,
    height: 26,
  });
  boxes.forEach((box, index) => {
    box.getBoundingClientRect = () => rect(index * 40);
  });
  const entries = () => editor.blockEntries();
  window.VylkPreviewDragController.create({
    applySource(source, transaction) {
      const change = window.VylkZenDocument.changedRange(editor.value, source);
      editor.replaceRange(change.start, change.end, change.inserted);
      editor.setSelection(transaction.caret);
    },
    document: window.document,
    dropAttribute: 'zenDrop',
    entryFromHandle: (handle) =>
      entries().find((entry) => entry.start === Number(handle.dataset.unitStart)) || null,
    getEntries: entries,
    getSource: () => editor.value,
    ghost: false,
    handleRoot: window.document.body,
    handleSelector: '.zen-block-drag',
    interactive: window.VylkInteractive,
    isActive: () => true,
    isCurrent: () => true,
    layout: window.VylkPreviewDragLayout,
    placeholder: false,
    preview: element,
    setLocked: () => {},
    surface: element,
    window,
  });
  const handle = window.document.querySelector('.zen-block-drag');
  const pointer = (pointerType, type, x, y) => {
    const event = new window.Event(type, {bubbles: true, cancelable: true});
    Object.defineProperties(event, {
      pointerId: {value: 1},
      pointerType: {value: pointerType},
      button: {value: 0},
      isPrimary: {value: true},
      clientX: {value: x},
      clientY: {value: y},
    });
    return event;
  };
  // A finger drags from the handle at once, like a mouse.
  for (const type of ['mouse', 'touch']) {
    handle.dataset.unitStart = String(entries()[1].start);
    handle.dispatchEvent(pointer(type, 'pointerdown', 20, 50));
    window.document.dispatchEvent(pointer(type, 'pointermove', 20, 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    window.document.dispatchEvent(pointer(type, 'pointerup', 20, 5));
    expect(editor.value, type).toBe('Two\n\nOne\n\nThree');
    editor.undo();
    expect(editor.value).toBe('One\n\nTwo\n\nThree');
  }
});

test('the block handle follows the pointer over text and hides while typing', async () => {
  const {editor, element, window, type} = createZen('One\n\nTwo');
  const rect = (top, height, left = 60) => ({
    top,
    bottom: top + height,
    left,
    right: 400,
    width: 400 - left,
    height,
  });
  const lines = [...element.querySelectorAll('[data-zen-line]')];
  lines.forEach((line, index) => (line.getBoundingClientRect = () => rect(index * 20, 20)));
  element.getBoundingClientRect = () => rect(0, 600, 0);
  element.style.lineHeight = '20px';
  const gutter = window.document.querySelector('.zen-block-gutter');
  const handle = gutter.firstElementChild;
  const move = async (target, clientX, clientY, buttons = 0) => {
    const event = new window.Event('pointermove', {bubbles: true});
    Object.assign(event, {clientX, clientY, buttons});
    target.dispatchEvent(event);
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    return gutter.classList.contains('is-visible') && Number(handle.dataset.unitFirst);
  };
  expect(await move(lines[0], 100, 10, 1)).toBe(false);
  expect(await move(lines[0], 100, 10)).toBe(0);
  // The line between two blocks belongs to the nearest one, and the margin to its block.
  expect(await move(lines[1], 100, 38)).toBe(2);
  expect(await move(element, 5, 50)).toBe(2);
  editor.setSelection(editor.length);
  type('!');
  expect(gutter.classList.contains('is-visible')).toBe(false);
  expect(await move(element, 5, 50)).toBe(false);
  expect(await move(lines[2], 100, 50)).toBe(2);
  // Far below the last block there is nothing to grab.
  expect(await move(element, 100, 500)).toBe(false);
});

test('clicking below the last block starts a paragraph there', () => {
  const source = 'Before\n\n| a | b |\n| --- | --- |\n| c | d |';
  const {editor, element, window, type} = createZen(source);
  const rows = element.querySelectorAll('.zen-table-row');
  const last = rows[rows.length - 1];
  last.getBoundingClientRect = () => ({
    top: 0,
    bottom: 40,
    left: 0,
    right: 200,
    width: 200,
    height: 40,
  });
  element.dispatchEvent(new window.MouseEvent('click', {bubbles: true, clientY: 80}));
  // Nothing is saved until something is typed there.
  expect(editor.value).toBe(source);
  type('After');
  expect(editor.value).toBe(`${source}\n\nAfter`);
  editor.undo();
  expect(editor.value).toBe(source);
});

test('clicking the empty space of an empty note writes on its first line', () => {
  const {editor, element, window, type} = createZen('');
  element.querySelector('[data-zen-line]').getBoundingClientRect = () => ({
    top: 0,
    bottom: 20,
    left: 0,
    right: 200,
    width: 200,
    height: 20,
  });
  element.dispatchEvent(new window.MouseEvent('click', {bubbles: true, clientY: 80}));
  type('First');
  expect(editor.value).toBe('First');
});

test('typing in a gap keeps one blank line on each side', () => {
  const {editor, type} = createZen('First\n\nSecond');
  const blank = editor.lines.findIndex((line) => line.block.type === 'blank');
  editor.setSelection(editor.offsets.prefix(blank));
  type('X');
  expect(editor.value).toBe('First\n\nX\n\nSecond');
  expect(editor.selection().start).toBe('First\n\nX'.length);
  editor.undo();
  expect(editor.value).toBe('First\n\nSecond');
});

test('Ctrl+Home and Ctrl+End go to the first and last visible block', () => {
  const value = 'One\n\nTwo\n';
  const {editor, key, type} = createZen(value, 0, 0);
  key('End', {ctrlKey: true});
  expect(editor.selection().start).toBe(value.indexOf('Two') + 'Two'.length);
  type('!');
  expect(editor.value).toBe('One\n\nTwo!\n');
  key('End', {ctrlKey: true});
  key('Home', {ctrlKey: true});
  expect(editor.selection().start).toBe(0);
});

test('an empty line holding the caret is spaced as the paragraph it becomes', () => {
  const gaps = (element) =>
    [...element.querySelectorAll('.zen-block-blank:not(.is-active)')].map(
      (line) => line.dataset.zenCaretGap ?? line.dataset.zenGap,
    );
  const {editor, element, press} = createZen('A\n\nB', 1);
  press('insertParagraph');
  expect(editor.value).toBe('A\n\n\n\nB');
  expect(gaps(element)).toEqual(['block', 'block']);
  editor.setSelection(0);
  editor.updateActiveLine();
  // Left behind, the empty paragraph stays one line between two gaps.
  expect(gaps(element)).toEqual(['block', 'line', 'block']);

  const heading = createZen('A\n\n\n\n## H', 3);
  heading.editor.updateActiveLine();
  expect(gaps(heading.element).at(-1)).toBe('heading');

  const section = '<details>\n<summary>S</summary>\n\nBody\n\n\n\n</details>';
  const inside = createZen(section, section.indexOf('</details>') - 2);
  inside.editor.updateActiveLine();
  expect(gaps(inside.element).at(-1)).toBe('none');
});
