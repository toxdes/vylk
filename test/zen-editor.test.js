import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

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

test('consecutive blocks share one container and indentation nests a list', () => {
  const {editor, element} = createZen('- one\n  - two\n    - three\n- four');
  expect(element.querySelectorAll(':scope > ul')).toHaveLength(1);
  expect(element.querySelectorAll('ul ul ul li')).toHaveLength(1);
  editor.setValue('> a\n> b\n\n```\nx\n```');
  expect(element.querySelectorAll('blockquote')).toHaveLength(1);
  expect(element.querySelectorAll('pre')).toHaveLength(1);
  editor.setValue('- one\n1. two\n- [ ] three');
  expect(element.querySelectorAll(':scope > ul, :scope > ol')).toHaveLength(3);
});

test('quoted list items share one list inside the quote', () => {
  const {editor, element, type} = createZen('> - a\n> - b\n> after', 11, 11);
  expect(element.querySelectorAll('blockquote > ul > li')).toHaveLength(2);
  expect(element.querySelector('blockquote > p').textContent).toBe('after');
  type('!');
  expect(editor.value).toBe('> - a\n> - b!\n> after');
  expect(element.querySelectorAll('blockquote > ul > li')).toHaveLength(2);
  editor.setValue('> - [ ] task');
  element.querySelector('.zen-todo-checkbox').click();
  expect(editor.value).toBe('> - [x] task');
});

test('a line after a list item or quote continues it', () => {
  const {editor, element, type, press} = createZen('- first', 7, 7);
  press('insertLineBreak');
  type('second');
  expect(editor.value).toBe('- first\nsecond');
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

test('Backspace on an empty list item keeps its marker as text, undoably', () => {
  const {element, press, key} = createZen('- ', 2, 2);
  press('deleteContentBackward');
  expect(element.querySelector('li')).toBeNull();
  expect(element.textContent).toBe('- ');
  key('z', {ctrlKey: true});
  expect(element.querySelector('li')).not.toBeNull();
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
  expect(element.querySelector(':scope > p:last-child').textContent).toBe('after');
});

test('Tab nests list items, and elsewhere Shift+Tab leaves the editor', () => {
  const {editor, key} = createZen('- one\n- two', 11, 11);
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toBe('- one\n  - two');
  key('Tab', {shiftKey: true});
  expect(editor.value).toBe('- one\n- two');
  editor.setValue('text', 4, 4);
  expect(key('Tab').defaultPrevented).toBe(true);
  expect(editor.value).toBe('text\t');
  expect(key('Tab', {shiftKey: true}).defaultPrevented).toBe(false);
});

test('block shortcuts convert the current line', () => {
  const {editor, key} = createZen('text', 2, 2);
  key('1', {code: 'Digit1', ctrlKey: true, altKey: true});
  expect(editor.value).toBe('# text');
  key('8', {code: 'Digit8', ctrlKey: true, shiftKey: true});
  expect(editor.value).toBe('- text');
});

test('a heading styles as soon as its separating space is typed', () => {
  const {element, type} = createZen();
  type('##');
  expect(element.querySelector('h2')).toBeNull();
  expect(element.textContent).toBe('##');
  type(' ');
  expect(element.querySelector('h2')).not.toBeNull();
  type('Heading');
  expect(element.querySelector('h2').textContent).toBe('Heading');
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

test('a code block is left by Enter on its last empty line and unwrapped by Backspace', () => {
  const {editor, press, type} = createZen('```\ncode\n\n```', 9, 9);
  press('insertParagraph');
  type('after');
  expect(editor.value).toBe('```\ncode\n```\nafter');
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

test('replacing everything starts a new document', () => {
  const {editor, type, press} = createZen('# Title\n- item', 0, 14);
  type('x');
  expect(editor.value).toBe('x');
  editor.setValue('# Title\n- item', 0, 14);
  press('deleteContentBackward');
  expect(editor.value).toBe('');
});

test('undo and redo step through edits, and a block transform is its own step', () => {
  const {editor, type, press, key} = createZen();
  type('abc');
  press('insertParagraph');
  type('def');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('abc\n');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('abc');
  key('y', {ctrlKey: true});
  expect(editor.value).toBe('abc\n');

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
  type('/ead');
  key('Enter');
  expect(editor.value).toBe('# ');
});

test('the slash menu stays closed in code and keeps the text of unsupported rows', () => {
  const {editor, window, type, key} = createZen('```\n\n```', 4, 4);
  type('/');
  expect(editor.slash.isOpen()).toBe(false);
  editor.setValue('/table', 6, 6);
  editor.slash.sync();
  expect(window.document.querySelector('.zen-slash-row.is-disabled')).not.toBeNull();
  key('Enter');
  expect(editor.value).toBe('/table');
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
  let seed = 7;
  const random = (limit) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
  const live = createZen();
  for (let round = 0; round < 60; round++) {
    live.editor.setValue(
      Array.from(
        {length: 2 + random(6)},
        () => pieces[random(pieces.length)] + pieces[random(pieces.length)],
      ).join('\n'),
    );
    for (let step = 0; step < 10; step++) {
      const length = live.editor.value.length;
      const start = random(length + 1);
      live.editor.replaceRange(
        start,
        Math.min(length, start + random(4)),
        pieces[random(pieces.length)],
      );
      const expected = live.window.document.createElement('div');
      new live.window.VylkZenEditor(expected).setValue(live.editor.value);
      expect(live.html()).toBe(live.html(expected));
    }
  }
});

test('slash queries rank exact and prefix matches first', () => {
  const {editor, window, type} = createZen();
  const rows = (query) => {
    editor.setValue('', 0, 0);
    type(`/${query}`);
    return [...window.document.querySelectorAll('.zen-slash-row .zen-slash-label')].map(
      (label) => label.textContent,
    );
  };
  expect(rows('')).toHaveLength(17);
  expect(rows('h')).toEqual(['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Divider']);
  expect(rows('heading 2')).toEqual(['Heading 2', 'Heading 1', 'Heading 3', 'Heading 4']);
  expect(rows('check')).toEqual(['Checklist']);
  expect(rows('quote')).toEqual(['Blockquote', 'LaTeX math block']);
  expect(rows('table')).toEqual(['Table', 'Collapsible section', 'Page']);
  expect(rows('list')).toEqual(['Bulleted list', 'Numbered list', 'Checklist']);
  expect(rows('block')).toEqual(['Blockquote', 'Code block', 'LaTeX math block']);
  expect(rows('ead')).toEqual(['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4']);
  expect(rows('xyz')).toEqual([]);
});
