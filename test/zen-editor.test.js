import {expect, test} from 'vitest';
import {createZen, checkEdits} from './zen-fixture.js';

test('block prefixes become block elements without visible syntax', () => {
  const {editor, element, type} = createZen();
  type('# Title');
  expect(editor.value).toBe('# Title');
  expect(element.querySelector('h1')?.textContent).toBe('Title');
  expect(element.textContent).not.toContain('#');

  editor.setValue('Title', 0, 0);
  type('# ');
  expect(editor.value).toBe('# Title');
});

test('typed inline syntax renders without revealing its source', () => {
  const {element, editor, type, press} = createZen();
  type('**bold** and [link](https://example.com)');
  expect(element.querySelector('strong').textContent).toBe('bold');
  expect(element.querySelector('a').textContent).toBe('link');
  expect(element.textContent).toBe('bold and link');

  // Editing a visible label character keeps the hidden destination intact.
  const after = editor.value.indexOf('link') + 3;
  editor.setSelection(after, after);
  press('deleteContentBackward');
  expect(editor.value).toBe('**bold** and [lik](https://example.com)');
});

test('inline syntax is never a visible character or a caret stop', () => {
  const {editor, element, window} = createZen('plain **bold** [link](https://example.com) end');
  expect(element.textContent).toBe('plain bold link end');
  const line = editor.lines[0].element;
  const inline = window.VylkZenInline;
  for (let index = 0; index <= inline.visibleLength(line); index++)
    expect(inline.visibleFromSource(line, inline.sourceFromVisible(line, index))).toBe(index);
});

test('typing at a link start stays outside it; typing inside its label edits it', () => {
  const source = 'see [label](https://example.com) end';
  const start = createZen(source, 5, 5);
  start.type('X');
  expect(start.editor.value).toBe('see X[label](https://example.com) end');
  const inside = createZen(source, 7, 7);
  inside.type('Y');
  expect(inside.editor.value).toBe('see [laYbel](https://example.com) end');
});

test('typing after a link stays outside it', () => {
  const source = 'see [label](https://example.com) end';
  const {editor, element, type, window} = createZen(source, 0, 0);
  const following = [...element.firstElementChild.firstElementChild.childNodes].find(
    (node) => node.nodeType === 3 && node.data.startsWith(' end'),
  );
  window.getSelection().setBaseAndExtent(following, 0, following, 0);
  type('X');
  expect(editor.value).toBe('see [label](https://example.com)X end');
});

test('Backspace and Delete at a link label edge keep the link syntax intact', () => {
  const source = 'see [label](https://example.com)';
  const back = createZen(source, 10, 10);
  back.press('deleteContentBackward');
  expect(back.editor.value).toBe('see [labe](https://example.com)');
  const forward = createZen(source, 9, 9);
  forward.press('deleteContentForward');
  expect(forward.editor.value).toBe('see [labe](https://example.com)');
});

test('consecutive blocks share one container and indentation nests a list', () => {
  const {editor, element} = createZen('- one\n  - two\n    - three\n- four');
  expect(element.querySelectorAll(':scope > .zen-page > ul')).toHaveLength(1);
  expect(element.querySelectorAll('ul ul ul li')).toHaveLength(1);
  editor.setValue('> a\n> b\n\n```\nx\n```');
  expect(element.querySelectorAll('blockquote')).toHaveLength(1);
  expect(element.querySelectorAll('pre')).toHaveLength(1);
  editor.setValue('- one\n1. two\n- [ ] three');
  expect(element.querySelectorAll(':scope > .zen-page > ul, :scope > .zen-page > ol')).toHaveLength(
    3,
  );
  // Bullets and to-dos share a list; a deeper item of either family nests.
  editor.setValue('- one\n- [ ] two\n  - [x] three\n  1. four');
  expect(element.querySelectorAll(':scope > .zen-page > ul > li')).toHaveLength(2);
  const nested = element.querySelectorAll(':scope > .zen-page > ul > li:last-child > :is(ul, ol)');
  expect([...nested].map((list) => list.textContent)).toEqual(['three', 'four']);
});

test('a line after a list item or quote continues it', () => {
  const {editor, element, type, press} = createZen('- first', 7, 7);
  press('insertLineBreak');
  type('second');
  expect(editor.value).toBe('- first\n  second');
  expect(element.querySelectorAll('li')).toHaveLength(1);
  expect(element.querySelector('li').textContent).toBe('firstsecond');

  editor.setValue('> quoted\nlazy');
  expect(element.querySelector('blockquote').textContent).toBe('quotedlazy');
});

test('Backspace deletes a visible character and demotes a block at its start', () => {
  const {editor, element, press} = createZen('**bold** after', 8, 8);
  press('deleteContentBackward');
  expect(editor.value).toBe('**bol** after');
  editor.setValue('# hello', 2, 2);
  press('deleteContentBackward');
  expect(editor.value).toBe('hello');
  expect(element.querySelector('h1')).toBeNull();
});

test('Backspace on an empty list item drops the marker and keeps an empty paragraph', () => {
  for (const item of ['- ', '1. ', '- [ ] ']) {
    const {editor, element, press, key} = createZen(item, item.length, item.length);
    press('deleteContentBackward');
    expect(editor.value).toBe('');
    expect(element.querySelector('li')).toBeNull();
    // No raw marker may become visible text at the caret.
    expect(element.textContent.replaceAll('\u200b', '')).toBe('');
    expect(element.querySelector('.zen-editor-line').classList).toContain('zen-block-blank');
    key('z', {ctrlKey: true});
    expect(editor.value).toBe(item);
    expect(element.querySelector('li')).not.toBeNull();
  }
});

test('Backspace on an empty item leaves the list as Enter does, and a second press rejoins it', () => {
  for (const [source, afterOne, afterTwo] of [
    // The paragraph is kept apart from the list so typed text is not a lazy
    // continuation of the item above.
    ['- one\n- ', '- one\n\n', '- one'],
    ['1. one\n2. ', '1. one\n\n', '1. one'],
    ['- [ ] one\n- [ ] ', '- [ ] one\n\n', '- [ ] one'],
    // A nested empty item outdents first.
    ['- a\n  - ', '- a\n- ', '- a\n\n'],
  ]) {
    const {editor, press} = createZen(source, source.length, source.length);
    press('deleteContentBackward');
    expect(editor.value).toBe(afterOne);
    expect(editor.selection().start).toBe(afterOne.length);
    press('deleteContentBackward');
    expect(editor.value).toBe(afterTwo);
  }
  const middle = createZen('- one\n- \n- two', 8, 8);
  middle.press('deleteContentBackward');
  middle.press('deleteContentBackward');
  expect(middle.editor.value).toBe('- one\n- two');
  expect(middle.editor.selection().start).toBe(5);
  // An item with a second line rejoins at that line's end.
  for (const [source, joined] of [
    ['- one\n  more\n\n', '- one\n  more'],
    ['- one\n  more\n\npara', '- one\n  morepara'],
  ]) {
    const {editor, press} = createZen(source, 14, 14);
    press('deleteContentBackward');
    expect(editor.value).toBe(joined);
    expect(editor.selection().start).toBe(12);
  }
});

test('the caret on an empty line lives in a text node with the line box', () => {
  for (const [source, offset] of [
    ['', 0],
    ['one\n\nthree', 4],
    ['- one\n- ', 8],
    ['# ', 2],
    ['> ', 2],
    ['```\nx\n\n```', 6],
  ]) {
    const {editor, window} = createZen(source, offset, offset);
    const selection = window.getSelection();
    expect(selection.focusNode.nodeType, `${JSON.stringify(source)} @${offset}`).toBe(3);
    expect(selection.focusNode.parentElement.hasAttribute('data-zen-caret')).toBe(true);
    expect(editor.selection()).toEqual({start: offset, end: offset, direction: 'forward'});
  }
});

test('typing on an empty line replaces its caret anchor', () => {
  const {editor, element, type} = createZen('- one\n- ', 8, 8);
  type('x');
  expect(editor.value).toBe('- one\n- x');
  expect(element.querySelectorAll('[data-zen-caret]')).toHaveLength(0);
  expect(element.querySelectorAll('li')).toHaveLength(2);
});

test('Enter separates paragraphs with one blank line and Shift+Enter does not', () => {
  const end = createZen('alpha', 5, 5);
  end.press('insertParagraph');
  end.type('beta');
  expect(end.editor.value).toBe('alpha\n\nbeta');

  const middle = createZen('alpha beta', 5, 5);
  middle.press('insertParagraph');
  middle.type('X');
  expect(middle.editor.value).toBe('alpha\n\nX beta');

  const soft = createZen('alpha', 5, 5);
  soft.press('insertLineBreak');
  soft.type('beta');
  expect(soft.editor.value).toBe('alpha\nbeta');
});

test('Enter continues a list, and on an empty item leaves it', () => {
  const {editor, element, press, type} = createZen('- one', 5, 5);
  press('insertParagraph');
  expect(editor.value).toBe('- one\n- ');
  expect(element.querySelectorAll('li')).toHaveLength(2);
  press('insertParagraph');
  type('after');
  expect(element.querySelectorAll('li')).toHaveLength(1);
  expect(element.querySelector('li').textContent).toBe('one');
  expect(element.querySelector(':scope > .zen-page > p:last-child').textContent).toBe('after');
});

test('leaving a callout keeps the paragraph outside its quote', () => {
  const {editor, press, type} = createZen('> [!NOTE]\n> one', 15, 15);
  press('insertParagraph');
  press('insertParagraph');
  expect(editor.value).toBe('> [!NOTE]\n> one\n\n');
  type('out');
  expect(editor.value).toBe('> [!NOTE]\n> one\n\nout');
  expect(editor.lines.map((line) => line.block.type)).toEqual([
    'callout',
    'quote',
    'blank',
    'paragraph',
  ]);
});

test('Backspace at the first section body line merges it into the title', () => {
  const source = '<details open>\n<summary>title</summary>\n\nbody\n</details>';
  const at = source.indexOf('body');
  const {editor, press} = createZen(source, at, at);
  press('deleteContentBackward');
  expect(editor.value).toBe('<details open>\n<summary>titlebody</summary>\n\n</details>');
  expect(editor.selection().start).toBe('<details open>\n<summary>title'.length);
});

test('Tab nests list items and never leaves the editor by itself', () => {
  const {editor, key} = createZen('- one\n- two', 11, 11);
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toBe('- one\n  - two');
  key('Tab', {shiftKey: true});
  expect(editor.value).toBe('- one\n- two');
  // One press too many stays in the item, in a section too.
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
  const section = '<details open>\n<summary>t</summary>\n\n- one\n</details>';
  editor.setValue(section, section.indexOf('one'), section.indexOf('one'));
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
  expect(editor.selection().start).toBe(section.indexOf('one'));
  editor.setValue('```math\nx\n```', 9, 9);
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
  editor.setValue('text', 4, 4);
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toBe('text');
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
});

test('Escape keeps the caret in the text, and Tab right after it leaves the editor', () => {
  const zen = createZen('- one\n- two', 11, 11);
  const {editor, element, key, type, window} = zen;
  let left = 0;
  window.document.addEventListener('zenleave', () => left++);
  const focused = () => window.document.activeElement === element;
  key('Escape');
  type('!');
  expect(editor.value).toBe('- one\n- two!');
  key('Escape');
  key('ArrowLeft');
  key('Tab');
  expect(editor.value).toBe('- one\n  - two!');
  key('Escape');
  element.dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  key('Tab', {shiftKey: true});
  expect(editor.value).toBe('- one\n- two!');
  expect([left, focused()]).toEqual([0, true]);

  key('Escape');
  key('Shift', {shiftKey: true});
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
  expect([left, focused()]).toEqual([1, false]);
  expect(editor.value).toBe('- one\n- two!');

  // Also from a cell, where Tab goes to the next one.
  const table = '| a | b |\n| --- | --- |';
  editor.focus();
  editor.setValue(table, 2, 2);
  key('Escape');
  key('Tab');
  expect([left, focused()]).toEqual([2, false]);
});

test('a marker typed in a list item is not doubled, and after two spaces it nests the item', () => {
  for (const [first, typed, expected] of [
    ['- one', '- two', '- one\n- two'],
    ['- one', '  - two', '- one\n  - two'],
    ['- one', '    - two', '- one\n  - two'],
    ['- one', ' - two', '- one\n- two'],
    ['- one', '  1. two', '- one\n  1. two'],
    ['1. one', '   1. two', '1. one\n   1. two'],
    ['- [ ] one', '  - two', '- [ ] one\n  - two'],
    ['> - one', '  - two', '> - one\n>   - two'],
  ]) {
    const {editor, press, type} = createZen(first, first.length);
    press('insertParagraph');
    type(typed);
    expect([typed, editor.value]).toEqual([typed, expected]);
  }
  // Spaces typed at another place do not count.
  const {editor, key, press, type} = createZen('- one', 5);
  press('insertParagraph');
  type('  ');
  key('ArrowLeft');
  type('- two');
  expect(editor.value).toBe('- one\n- two');
});

test('typed rules, checklists and fences transform on the trigger keystroke', () => {
  const {editor, element, type} = createZen();
  type('---');
  expect(element.querySelector('hr')).not.toBeNull();
  editor.setValue('');
  type('[] ');
  expect(editor.value).toBe('- [ ] ');
  editor.setValue('');
  type('```');
  expect(editor.value).toBe('```\n\n```');
  expect(element.querySelectorAll('pre')).toHaveLength(1);
  editor.setValue('```\n--\n```', 6, 6);
  type('-');
  expect(editor.value).toBe('```\n---\n```');
  editor.setValue('');
  type('***both***');
  expect(element.querySelector('hr')).toBeNull();
});

test('a code block is left by a third Enter at its end and unwrapped by Backspace', () => {
  const {editor, press, type} = createZen('```\ncode\n```', 8, 8);
  for (let count = 0; count < 3; count++) press('insertParagraph');
  type('after');
  expect(editor.value).toBe('```\ncode\n```\n\nafter');
  editor.setValue('```\ncode\n```', 4, 4);
  press('deleteContentBackward');
  expect(editor.value).toBe('code');
});

test('checkboxes toggle their item', () => {
  const {editor, element, window} = createZen('- [ ] task');
  element
    .querySelector('.zen-todo-checkbox')
    .dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  expect(editor.value).toBe('- [x] task');
});

test('undo and redo step through edits, and a block transform is its own step', () => {
  const {editor, type, press, key} = createZen();
  type('abc');
  press('insertParagraph');
  type('def');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('abc\n\n');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('abc');
  key('y', {ctrlKey: true});
  expect(editor.value).toBe('abc\n\n');

  editor.setValue('');
  type('# Title');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('# ');

  // Moving the caret ends the typing group, so the next keystroke undoes alone.
  editor.setValue('');
  type('hello');
  key('ArrowLeft');
  type('!');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('hello');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('');
});

test('an external value resets history instead of corrupting undo', () => {
  const {editor, type, key} = createZen('Hello', 5, 5);
  type('!');
  editor.applyValue('**Hello!**', 9, 9);
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('**Hello!**');
});

test('native and IME edits become one source edit that keeps the syntax', () => {
  const {editor, element, window, key} = createZen('teh', 3, 3);
  editor.rememberNativeEdit(editor.selection(), 'insertReplacementText');
  element.querySelector('[data-zen-line]').firstChild.data = 'the';
  editor.onNativeInput();
  expect(editor.value).toBe('the');

  editor.setValue('**bold**', 2, 6);
  editor.onCompositionStart();
  element.querySelector('[data-zen-line]').textContent = 'better';
  editor.finishComposition();
  expect(editor.value).toBe('**better**');

  editor.setValue('Alpha\nBeta\nGamma', 1, 8);
  editor.onCompositionStart();
  element.replaceChildren();
  for (const text of ['A語ta', 'Gamma']) {
    const line = window.document.createElement('div');
    line.setAttribute('data-zen-line', '');
    line.textContent = text;
    element.append(line);
  }
  editor.finishComposition();
  expect(editor.value).toBe('A語ta\nGamma');

  // Composing over a line boundary is one undo step back to the whole text.
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('Alpha\nBeta\nGamma');
  key('z', {ctrlKey: true, shiftKey: true});
  expect(editor.value).toBe('A語ta\nGamma');
});

test('the slash menu opens after whitespace and converts the line in place', () => {
  const {editor, element, type, key} = createZen();
  type('and/or');
  expect(editor.slash.isOpen()).toBe(false);
  editor.setValue('hello ', 6, 6);
  type('/head');
  expect(editor.slash.isOpen()).toBe(true);
  key('Enter');
  expect(editor.value).toBe('# hello');
  expect(element.querySelector('h1').textContent).toBe('hello');
  expect(editor.slash.isOpen()).toBe(false);
  editor.setValue('', 0, 0);
  // Letters inside a name find nothing, so Enter is only Enter.
  type('/ead');
  key('Enter');
  expect(editor.value).toBe('/ead');
});

test('the slash menu stays closed in code and keeps the text of unsupported rows', () => {
  const {editor, window, type, key} = createZen('```\n\n```', 4, 4);
  type('/');
  expect(editor.slash.isOpen()).toBe(false);
  editor.setValue('/date', 5, 5);
  editor.slash.sync();
  expect(window.document.querySelector('.zen-suggest-row.is-disabled')).not.toBeNull();
  key('Enter');
  expect(editor.value).toBe('/date');
  editor.setValue('new', 3, 3);
  expect(editor.slash.isOpen()).toBe(false);
});

test('editing a line leaves the other lines and their containers in place', () => {
  const {editor, element, type} = createZen('- one\n- two\n- three', 11, 11);
  const list = element.querySelector('ul');
  const items = [...element.querySelectorAll('li')];
  type('s');
  expect(editor.value).toBe('- one\n- twos\n- three');
  expect(element.querySelector('ul')).toBe(list);
  expect([...element.querySelectorAll('li')]).toEqual(items);
});

// A browser drops typing at a caret inside the non-editable box, which is
// where native Home puts it; a key moves that caret to the text start first.
test('a key moves a caret out of a to-do box to the text start', () => {
  const {editor, element, window, key, type} = createZen('- [ ] task', 10, 10);
  const box = element.querySelector('.zen-todo-hit');
  window.getSelection().collapse(box, 0);
  key('a');
  const selection = window.getSelection();
  expect(box.contains(selection.focusNode)).toBe(false);
  expect(selection.focusNode.childNodes[selection.focusOffset - 1]).toBe(box);
  type('a');
  expect(editor.value).toBe('- [ ] atask');
});

test('Backspace at a to-do start makes it text, then joins it to the item above', () => {
  const source = '- [ ] task\n- [ ] new';
  const start = source.indexOf('new');
  const {editor, press} = createZen(source, start, start);
  press('deleteContentBackward');
  expect(editor.value).toBe('- [ ] task\n\nnew');
  press('deleteContentBackward');
  expect(editor.value).toBe('- [ ] tasknew');
  expect(editor.selection().start).toBe('- [ ] task'.length);
});

// After any sequence of edits the document renders exactly as a fresh load
// of the same Markdown.
test('incremental rendering matches a fresh render', () => {
  const pieces = [
    '- ',
    '  - ',
    '1. ',
    '- [ ] ',
    '> ',
    '> - ',
    '> 1. ',
    '>   - ',
    '```',
    '# ',
    '---',
    'text',
    '**b**',
    '*i*',
    '\n',
    '\n\n',
    '',
    'x',
    ' ',
    '`c`',
    '<u>u</u>',
    '\\- ',
  ];
  checkEdits(pieces, {seed: 7, rounds: 60, steps: 10, span: 4});
}, 30_000);

test('block syntax inside a fence stays code, including a quote marker', () => {
  const value = [
    'Before',
    '',
    '```',
    '> [!NOTE]',
    '| a | b |',
    '<details>',
    '$$x$$',
    '- item',
    '```',
    '',
    'After',
  ].join('\n');
  const {editor, element} = createZen(value);
  expect(editor.value).toBe(value);
  expect(editor.lines.map((line) => line.block.type)).toEqual([
    'paragraph',
    'blank',
    'code',
    'code',
    'code',
    'code',
    'code',
    'code',
    'code',
    'blank',
    'paragraph',
  ]);
  expect(element.querySelectorAll('table, details, blockquote, .zen-math')).toHaveLength(0);
  expect(element.querySelector('.zen-code-group').textContent).toContain('> [!NOTE]');
  expect(element.textContent).toContain('After');
  expect(element.querySelectorAll('.zen-code-line')).toHaveLength(7);
});

test('Rich and Preview agree on which rows beside a list item or quote are a table', () => {
  const rows = '| a | b |\n| --- | --- |\n| 1 | 2 |';
  const indented = rows.replace(/^/gm, '  ');
  const cases = [
    [`- item\n${rows}`, 0],
    [`1. item\n${rows}`, 0],
    [`- [ ] item\n${rows}`, 0],
    [`> quote\n${rows}`, 0],
    [`- item\nmore\n${rows}`, 0],
    [`- item\n${indented}`, 1],
    [`1. item\n${indented}`, 0],
    [`- item\n\n${rows}`, 1],
    [`> quote\n\n${rows}`, 1],
    [`text\n${rows}`, 1],
  ];
  for (const [value, tables] of cases) {
    const {editor, element, window} = createZen(value);
    expect(editor.value).toBe(value);
    expect(element.querySelectorAll('table'), value).toHaveLength(tables);
    const preview = window.marked.parse(value, {gfm: true});
    expect(preview.split('<table').length - 1, value).toBe(tables);
  }
});

test('a table turns to text and back as the line above it joins or leaves a list', () => {
  const rows = '| a | b |\n| --- | --- |\n| 1 | 2 |';
  const {editor, element} = createZen(`item\n${rows}`);
  expect(element.querySelectorAll('table')).toHaveLength(1);
  editor.replaceRange(0, 0, '- ');
  expect(element.querySelectorAll('table')).toHaveLength(0);
  expect(element.textContent).toContain('| a | b |');
  editor.undo();
  expect(element.querySelectorAll('table')).toHaveLength(1);
});

test('Tab steps from a section title into its body and Shift+Tab steps back', () => {
  const source = '> [!NOTE]\n> callout\n\n<details>\n<summary>title</summary>\n\nbody\n</details>';
  const title = source.indexOf('</summary>');
  const {editor, key} = createZen(source, title, title);
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toContain('<details open>');
  const body = editor.value.indexOf('body');
  expect(editor.selection().start).toBe(body);
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(true);
  expect(editor.selection().start).toBe(editor.value.indexOf('</summary>'));

  const empty = '<details open>\n<summary>new</summary>\n</details>';
  editor.setValue(empty, empty.indexOf('</summary>'), empty.indexOf('</summary>'));
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toBe('<details open>\n<summary>new</summary>\n\n</details>');
  expect(editor.selection().start).toBe(editor.value.indexOf('</summary>') + 11);
});

test('a slash command runs on a tap, not when a swipe starts on it', () => {
  const {editor, window, type} = createZen('');
  type('/head');
  const row = () => window.document.querySelector('.zen-suggest-row.is-selected');
  const pointer = (target, kind, y) =>
    target.dispatchEvent(
      new window.MouseEvent(kind, {bubbles: true, cancelable: true, clientX: 10, clientY: y}),
    );
  pointer(row(), 'pointerdown', 100);
  pointer(row(), 'click', 60);
  expect(editor.value).toBe('/head');
  expect(editor.slash.isOpen()).toBe(true);
  pointer(row(), 'pointerdown', 100);
  pointer(row(), 'click', 102);
  expect(editor.value).toBe('# ');
});

test('the slash menu lists items A to Z, marks unbuilt ones Soon and starts on one that inserts', () => {
  const {window, type} = createZen('');
  type('/');
  const rows = [...window.document.querySelectorAll('.zen-suggest-row')];
  const labels = rows.map((row) => row.querySelector('.zen-suggest-label').textContent);
  expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  for (const row of rows)
    expect(row.querySelector('.zen-slash-soon')?.textContent ?? null).toBe(
      row.classList.contains('is-disabled') ? 'Soon' : null,
    );
  expect(rows.some((row) => row.classList.contains('is-disabled'))).toBe(true);
  const selected = window.document.querySelector('.zen-suggest-row.is-selected');
  expect(selected.classList.contains('is-disabled')).toBe(false);
  expect(rows.indexOf(selected)).toBe(
    rows.findIndex((row) => !row.classList.contains('is-disabled')),
  );
  expect(window.document.querySelector('.zen-slash-shortcut, .kbd')).toBeNull();
});

test('an action item removes the query and asks the app to act', () => {
  const {editor, window, type, key} = createZen('Intro ', 6);
  const actions = [];
  window.document.addEventListener('zen-slash-action', (event) =>
    actions.push(event.detail.action),
  );
  type('/attach');
  const selected = window.document.querySelector('.zen-suggest-row.is-selected');
  expect(selected.querySelector('.zen-suggest-label').textContent).toBe('Attach files…');
  expect(selected.classList.contains('is-disabled')).toBe(false);
  expect(key('Enter').defaultPrevented).toBe(true);
  expect(actions).toEqual(['attach-files']);
  expect(editor.value).toBe('Intro ');
  expect(editor.slash.isOpen()).toBe(false);
});

test('every visible character maps to its own source, across marks, escapes and cells', () => {
  const {editor, window} = createZen(
    'a \\*b\\* **c** [d](https://e.test) `f` g\n\n| a\\|b | **cd** |  |\n| --- | --- | --- |\n| e | f | g |',
  );
  const inline = window.VylkZenInline;
  for (const {element, state} of editor.lines) {
    for (let index = 0; index < state.visible; index++) {
      const {start, end} = inline.charRange(element, index);
      expect(state.source.slice(start, end).replace(/^\\/, '')).toBe(state.text[index]);
      expect(inline.visibleFromSource(element, start)).toBe(index);
    }
    expect(inline.charRange(element, state.visible)).toBeNull();
  }
  // Inside an escape the caret is still before its character.
  const [text, , row] = editor.lines;
  expect(inline.visibleFromSource(text.element, 3)).toBe(2);
  // Where two cells meet, the caret belongs to the earlier one.
  const joint = inline.sourceFromVisible(row.element, 3);
  expect(row.state.source.slice(0, joint)).toBe('| a\\|b');
});

test('a point beside the blocks of a page is the start of the block after it', () => {
  const {editor, element} = createZen(`${'x\n'.repeat(80)}end`);
  const [first, second] = element.children;
  expect(editor.pointOffset(first, 2)).toBe(4);
  expect(editor.pointOffset(first, first.childNodes.length)).toBe(editor.pointOffset(second, 0));
  expect(editor.pointOffset(second, 0)).toBe(2 * first.childNodes.length);
  expect(editor.pointOffset(second, second.childNodes.length)).toBe(editor.length);
  expect(editor.pointOffset(element, 1)).toBe(2 * first.childNodes.length);
});
