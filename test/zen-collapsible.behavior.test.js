import {expect, test} from 'vitest';
import {afterKeys, checkEdits, createMarked, createZen, readMarked} from './zen-fixture.js';

const section =
  '<details open>\n<summary>My section</summary>\n\nBody line one\n\nBody line two\n</details>';

const summaryLine = (element) => element.querySelector('.zen-block-details-summary');

test('a section renders a title, a toggle and its body without its tags', () => {
  const {editor, element} = createZen(section);
  expect(editor.value).toBe(section);
  const toggle = element.querySelector('[data-zen-details-toggle]');
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.getAttribute('aria-label')).toBe('Collapse section');
  expect(summaryLine(element).textContent).toBe('My section');
  expect(element.textContent).not.toContain('<details>');
  expect(element.textContent).not.toContain('<summary>');
  expect(element.textContent).toContain('Body line one');
  expect(element.querySelectorAll('[data-zen-line].zen-block-details-open')).toHaveLength(1);
  expect(element.querySelectorAll('[data-zen-line].zen-block-details-close')).toHaveLength(1);
});

test('the slash menu inserts an open section and the caret edits its title', () => {
  const {editor, element, key, type, press} = createZen('', 0, 0);
  type('/collapsible');
  key('Enter');
  expect(editor.value).toBe('<details open>\n<summary></summary>\n\n</details>');
  expect(summaryLine(element).getAttribute('data-empty')).toBe('true');
  type('Title');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\n</details>');
  press('insertParagraph');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\n</details>');
  expect(editor.selection().start).toBe('<details open>\n<summary>Title</summary>\n'.length);
  type('Body');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\nBody\n\n</details>');
});
test('clicking the triangle writes and removes the open attribute', () => {
  const {editor, element, window} = createZen(section);
  let toggle = element.querySelector('[data-zen-details-toggle]');
  toggle.click();
  expect(editor.value.startsWith('<details>')).toBe(true);
  expect(editor.value).toContain('</details>');
  toggle = element.querySelector('[data-zen-details-toggle]');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.getAttribute('aria-label')).toBe('Expand section');
  expect(
    element.querySelector('.zen-block-paragraph').classList.contains('zen-details-hidden'),
  ).toBe(true);

  toggle.click();
  expect(editor.value).toBe(section);
  expect(
    element.querySelector('.zen-block-paragraph').classList.contains('zen-details-hidden'),
  ).toBe(false);

  window.document.querySelector('[data-zen-details-toggle]').click();
  expect(editor.value.startsWith('<details>')).toBe(true);
  editor.undo();
  expect(editor.value).toBe(section);
});

test('Backspace at the title start unwraps the section', () => {
  const {editor, press} = createZen(section, '<details open>\n<summary>'.length);
  press('deleteContentBackward');
  expect(editor.value).toBe('My section\n\nBody line one\n\nBody line two');
  expect(editor.selection().start).toBe(0);

  const empty = createZen('<details open>\n<summary>T</summary>\n\n</details>', 24);
  empty.press('deleteContentBackward');
  expect(empty.editor.value).toBe('T');
});

test('Delete at the title end moves the first body text into the title', () => {
  const compact = '<details open>\n<summary>My section</summary>\nBody line one\n</details>';
  const at = '<details open>\n<summary>My section'.length;
  const {editor, press} = createZen(compact, at);
  press('deleteContentForward');
  expect(editor.value).toBe(
    '<details open>\n<summary>My sectionBody line one</summary>\n\n</details>',
  );
  expect(editor.selection().start).toBe(at);

  const list = createZen(
    '<details open>\n<summary>Title</summary>\n- item\n</details>',
    '<details open>\n<summary>Title'.length,
  );
  list.press('deleteContentForward');
  expect(list.editor.value).toBe('<details open>\n<summary>Titleitem</summary>\n\n</details>');

  const blank = createZen(
    '<details open>\n<summary>Title</summary>\n\nBody\n</details>',
    '<details open>\n<summary>Title'.length,
  );
  blank.press('deleteContentForward');
  expect(blank.editor.value).toBe('<details open>\n<summary>TitleBody</summary>\n\n</details>');
});

test('Backspace at the first body line merges it into the title', () => {
  for (const gap of ['\n', '\n\n']) {
    const start = `<details open>\n<summary>Title</summary>${gap}`;
    const {editor, press} = createZen(`${start}Body\n</details>`, start.length);
    press('deleteContentBackward');
    expect(editor.value).toBe('<details open>\n<summary>TitleBody</summary>\n\n</details>');
    expect(editor.selection().start).toBe('<details open>\n<summary>Title'.length);
  }
});

test('Enter on the trailing empty body line leaves the section', () => {
  const at = '<details open>\n<summary>Title</summary>\n\nBody\n\n'.length;
  const {editor, press} = createZen(
    '<details open>\n<summary>Title</summary>\n\nBody\n\n</details>',
    at,
  );
  press('insertParagraph');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\nBody\n\n</details>\n\n');
  expect(editor.selection().start).toBe(editor.value.length);
});

test('paste converts +++ fences and leaves code fences alone', () => {
  const {editor, paste} = createZen('', 0, 0);
  paste('+++ One\n\nBody\n\n+++');
  expect(editor.value).toBe('<details open>\n<summary>One</summary>\n\nBody\n\n</details>');

  editor.setValue('', 0, 0);
  paste('```\n+++ kept\n+++\n```');
  expect(editor.value).toBe('```\n+++ kept\n+++\n```');

  editor.setValue('Intro', 5, 5);
  paste('+++ Pasted\n\nBody\n+++');
  expect(editor.value).toBe(
    'Intro\n\n<details open>\n<summary>Pasted</summary>\n\nBody\n</details>',
  );

  editor.setValue('Intro\n', 6, 6);
  paste('+++ Next\n\nBody\n+++');
  expect(editor.value).toBe('Intro\n\n<details open>\n<summary>Next</summary>\n\nBody\n</details>');

  editor.setValue('Hello world', 5, 5);
  paste('+++ Mid\n\nBody\n+++');
  expect(editor.value).toBe(
    'Hello\n\n<details open>\n<summary>Mid</summary>\n\nBody\n</details>\n\n world',
  );
});

test('round-trips hand-written variants and changes only the edited line', () => {
  const variants = [
    '<details>\n<summary>Closed</summary>\n\nBody\n</details>',
    '<details  open >\n  <summary>Spaced</summary>\nBody\n</details>',
    '<details><summary>Combined</summary>\n\nBody\n</details>',
    '<DETAILS OPEN>\n<SUMMARY>Case</SUMMARY>\n\nBody\n</DETAILS>',
    '<details open>\n<summary>**Bold** title</summary>\n\n> quote\n\n- [ ] task\n</details>',
    '<details open>\n<summary>Outer</summary>\n\n<details>\n<summary>Inner</summary>\n\nx\n</details>\n</details>',
    '<details>\n<summary>Sum</summary>\nBody without blank line\n</details>',
  ];
  for (const source of variants) {
    const {editor} = createZen(source);
    expect(editor.value).toBe(source);
  }

  const {editor, type, window} = createZen(
    '<details open>\n<summary>Title</summary>\n\nBody\n</details>',
  );
  const line = editor.lines[1].element;
  window.getSelection().setBaseAndExtent(line.lastChild, 5, line.lastChild, 5);
  type('!');
  expect(editor.value).toBe('<details open>\n<summary>Title!</summary>\n\nBody\n</details>');
});

test('a caret inside a closed section lands on its title', () => {
  const source = '<details>\n<summary>Closed</summary>\n\nBody\n</details>';
  const inBody = source.indexOf('Body') + 2;
  const {editor, window} = createZen(source, inBody, inBody);
  expect(window.getSelection().toString()).toBe('');
  expect(editor.selection().start).toBe('<details>\n<summary>Closed'.length);
});

test('incremental rendering matches a fresh render around sections', () => {
  const pieces = [
    '<details open>',
    '<details>',
    '<summary>S</summary>',
    '</details>',
    '',
    'text',
    '- item',
    '> quote',
    '```',
    '**b**',
  ];
  checkEdits(pieces, {seed: 11, rounds: 40, steps: 8});
});

// Thousands of renders, which a busy computer takes longer over.
const SLOW = 40000;

test(
  'incremental rendering matches a fresh render where sections, tables and callouts meet',
  () => {
    const pieces = [
      '\n',
      'text\n',
      '<details open>\n',
      '<details>\n<summary>S</summary>\n',
      '<details><summary>T</summary>\n',
      '</details>\n',
      '</details>\n| c | d |\n',
      '| a | b |\n| - | - |\n',
      '- |\n',
      '> [!NOTE]\n',
      '> q\n',
      '- i\n  - j\n',
    ];
    checkEdits(pieces, {seed: 22, rounds: 70, steps: 8, span: 30, lines: true});
  },
  SLOW,
);

test(
  'incremental rendering matches a fresh render in a note of several pages',
  () => {
    const pieces = [
      'text\n',
      '\n',
      '\n\n',
      '# h\n',
      '- item\n',
      '> quote\n',
      '```\n',
      'a\n'.repeat(90),
    ];
    checkEdits(pieces, {seed: 7, rounds: 4, steps: 12, span: 400, lines: true, length: 90});
  },
  SLOW,
);

test.each([
  ['a list item that becomes text', '- |\n- i\n  - j\n', 3, 9, '| a | b |\n| - | - |\n'],
  [
    'rows added above a row',
    '<details open>\n| a | b |\n| - | - |\ntext\n',
    15,
    17,
    '| a | b |\n| - | - |\n',
  ],
  ['a block before a run of blank lines', 'a\n\n\n\n\nb', 0, 1, '# a'],
  ['a block after a run of blank lines', '- a\n\n\n\n\n- b', 7, 10, '# b'],
])('an edit renders as a fresh render: %s', (_, source, start, end, text) => {
  const {editor, html} = createZen(source);
  editor.replaceRange(start, end, text);
  expect(html()).toBe(createZen(editor.value).html());
});

test('a section without a closer still merges its first body line into the title', () => {
  const backspace = createZen(
    '<details open>\n<summary>Title</summary>\nBody',
    '<details open>\n<summary>Title</summary>\n'.length,
  );
  backspace.press('deleteContentBackward');
  expect(backspace.editor.value).toBe('<details open>\n<summary>TitleBody</summary>');

  const between = createZen(
    '<details open>\n<summary>Title</summary>\nBody',
    '<details open>\n<summary>Title'.length,
  );
  between.press('deleteContentForward');
  expect(between.editor.value).toBe('<details open>\n<summary>TitleBody</summary>');
});

test('a section without a closer runs to the end of the note for toggling and unwrapping', () => {
  const value = '<details open>\n<summary>T</summary>\n\nbody';
  const toggled = createZen(value);
  const summary = toggled.editor.lines.find((entry) => entry.block.type === 'details-summary');
  toggled.editor.toggleDetails(summary);
  expect(toggled.editor.value).toBe('<details>\n<summary>T</summary>\n\nbody');

  const unwrapped = createZen(value, '<details open>\n<summary>'.length);
  unwrapped.press('deleteContentBackward');
  expect(unwrapped.editor.value).toBe('T\n\nbody');
});

test('leaving or moving a section without a closer writes the closer', () => {
  const tail = '<details open>\n<summary>T</summary>\n\nbody\n\n';
  const leaving = createZen(tail, tail.length);
  leaving.press('insertParagraph');
  expect(leaving.editor.value).toBe(`${tail}</details>\n\n`);

  const value = 'para\n\n<details open>\n<summary>T</summary>\n\nbody';
  const moved = createZen(value, value.indexOf('T<'));
  expect(moved.editor.moveBlock(-1)).toBe(true);
  expect(moved.editor.value).toBe(
    '<details open>\n<summary>T</summary>\n\nbody\n</details>\n\npara',
  );
  moved.editor.undo();
  expect(moved.editor.value).toBe(value);

  const trailing = createZen(`${value}\n`, value.indexOf('T<'));
  trailing.editor.moveBlock(-1);
  expect(trailing.editor.value).toBe(
    '<details open>\n<summary>T</summary>\n\nbody\n</details>\n\npara',
  );
});

test('sections, tables and formulas still work after a line is added or removed above them', () => {
  const section = '<details open>\n<summary>T</summary>\n\nBody\n</details>';
  const table = '| a | b |\n| --- | --- |\n| c | d |';
  const math = '```math\nx^2\n```';
  const {editor, element, key, press} = createZen(
    `One two\n\n${section}\n\n${table}\n\n${math}\n\nEnd`,
    3,
  );
  const toggle = () => element.querySelector('[data-zen-details-toggle]');
  press('insertParagraph');
  toggle().click();
  expect(editor.value).toContain('<details>\n<summary>T</summary>');
  element.querySelector('[data-zen-math-preview]').click();
  expect(editor.selection().start).toBe(editor.value.indexOf('x^2'));
  editor.setSelection(editor.value.indexOf(' two'));
  press('deleteContentBackward');
  toggle().click();
  expect(editor.value).toContain('One two\n\n<details open>\n<summary>T</summary>');
  editor.setSelection(editor.value.indexOf(' |\n\n```'));
  key('Tab');
  expect(editor.value).toContain('| c | d |\n|  |  |');
});

const inItem = (body, after = '\n- c') =>
  `- a\n\n  <details open>\n  <summary>s</summary>\n\n${body}\n\n  </details>${after}`;

test('what is typed on an empty line of a section in an item stays in it', () => {
  expect(afterKeys(inItem('¦'), 'x')).toBe(inItem('  x¦'));
  expect(afterKeys(inItem('  p\n¦\n  q'), 'x')).toBe(inItem('  p\n\n  x¦\n\n  q'));
  expect(afterKeys(inItem('¦'), '- ', 'x')).toBe(inItem('  - x¦'));
});

test('the items of a section in an item are not nested in that item', () => {
  expect(afterKeys(inItem('  - x¦'), 'Shift+Tab')).toBe(inItem('  - x¦'));
  expect(afterKeys(inItem('  - ¦x'), 'Backspace')).toBe(inItem('  ¦x'));
  expect(afterKeys(inItem('  - x\n  - ¦\n  - z'), 'Enter')).toBe(inItem('  - x\n\n  ¦\n\n  - z'));
  expect(afterKeys(inItem('  - x', '\n  - y¦'), 'Tab')).toBe(inItem('  - x', '\n  - y¦'));
  expect(afterKeys(inItem('  * x', '\n- y¦'), 'Tab')).toBe(inItem('  * x', '\n  - y¦'));
});

test('a section in an item keeps its place when its title or a selection goes', () => {
  expect(afterKeys(inItem('  x').replace('>s', '>¦s'), 'Backspace')).toBe(
    '- a\n\n  ¦s\n\n  x\n- c',
  );
  expect(afterKeys(inItem('  x¦x', '\n\n  y¦y'), 'Backspace')).toBe(inItem('  x¦y', ''));
  expect(
    afterKeys(
      '- a¦\n  - b\n\n    <details open>\n    <summary>s</summary>\n\n    ¦x\n\n    y\n\n    </details>',
      'x',
    ),
  ).toBe('- ax¦\n\n  x\n\n  y');
});

test('blocks move in a section in an item, and out of it at its edge', () => {
  const move = (note, direction) => {
    const zen = createMarked(note);
    zen.editor.moveBlock(direction);
    return readMarked(zen);
  };
  expect(move(inItem('  - x\n  - y¦'), -1)).toBe(inItem('  - y¦\n  - x'));
  expect(move(inItem('  p\n\n  q¦'), -1)).toBe(inItem('  q¦\n\n  p'));
  expect(move(inItem('  p\n\n  q¦'), 1)).toBe(inItem('  p', '\n\n  q¦\n- c'));
});

test('everything drags in a note with a section in an item', () => {
  const {editor, window} = createZen(inItem('  p\n\n  q', '\n- c\n\nd'));
  const entries = editor.blockEntries();
  const at = (text) => entries.find((entry) => editor.value.startsWith(text, entry.start));
  const drop = (text, target) =>
    window.VylkInteractive.moveMarkdownUnit(
      editor.value,
      entries,
      at(text).start,
      at(text).scope,
      at(target).start,
      at(target).scope,
      'before',
    ).source;
  expect(drop('d', '- a')).toBe(`d\n\n${inItem('  p\n\n  q')}`);
  expect(drop('  q', '  p')).toBe(inItem('  q\n\n  p', '\n- c\n\nd'));
});

test('code in a section stays code when a selection from it goes past the section', () => {
  const code = '```\nx¦y\n```';
  expect(
    afterKeys(
      `<details open>\n<summary>s</summary>\n\n${code}\n\n</details>\n\np¦q\n\nr`,
      'Delete',
    ),
  ).toBe('<details open>\n<summary>s</summary>\n\n```\nx¦\n```\n\nq\n\n</details>\n\nr');
});

test('a list in a section does not keep its layout in a quote', () => {
  const {editor, html} = createZen('<details open>\n<summary>s</summary>\n\n- a\n\n</details>');
  const at = editor.value.indexOf('- a');
  editor.replaceRange(at, at, '> ');
  expect(html()).toBe(createZen(editor.value).html());
});

test('a section moved above a block without a blank line gets one', () => {
  const zen = createMarked('<details open>\n<summary>s¦</summary>\n\nx\n\n</details>\n\np\n# h');
  zen.editor.moveBlock(1);
  expect(readMarked(zen)).toBe(
    'p\n\n<details open>\n<summary>s¦</summary>\n\nx\n\n</details>\n\n# h',
  );
});

test('Enter over a selection without text to delete still breaks the line', () => {
  const above = '<details open>\n<summary>s</summary>\n\nx\n\n</details>\n[l](https://a.b)';
  expect(afterKeys(`${above}¦\n---¦`, 'Enter')).toBe(`${above}\n\n¦\n---`);
});
