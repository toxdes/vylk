import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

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

test('Ctrl+Shift+6 inserts an open section and the caret edits its title', () => {
  const {editor, element, key, type, press} = createZen('', 0, 0);
  expect(key('6', {code: 'Digit6', ctrlKey: true, shiftKey: true}).defaultPrevented).toBe(true);
  expect(editor.value).toBe('<details open>\n<summary></summary>\n\n</details>');
  expect(summaryLine(element).getAttribute('data-empty')).toBe('true');
  type('Title');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\n</details>');
  press('insertParagraph');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\n</details>');
  expect(editor.selection().start).toBe('<details open>\n<summary>Title</summary>\n'.length);
  type('Body');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\nBody\n</details>');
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
  expect(editor.selection().start).toBe('My section'.length);

  const empty = createZen('<details open>\n<summary>T</summary>\n\n</details>', 24);
  empty.press('deleteContentBackward');
  expect(empty.editor.value).toBe('T');
});

test('Delete at the title end merges a paragraph body line', () => {
  const compact = '<details open>\n<summary>My section</summary>\nBody line one\n</details>';
  const at = '<details open>\n<summary>My section'.length;
  const {editor, press} = createZen(compact, at);
  press('deleteContentForward');
  expect(editor.value).toBe(
    '<details open>\n<summary>My sectionBody line one</summary>\n\n</details>',
  );
  expect(editor.selection().start).toBe('<details open>\n<summary>My sectionBody line one'.length);

  const list = createZen(
    '<details open>\n<summary>Title</summary>\n- item\n</details>',
    '<details open>\n<summary>Title'.length,
  );
  list.press('deleteContentForward');
  expect(list.editor.value).toBe('<details open>\n<summary>Title</summary>\n- item\n</details>');

  const blank = createZen(
    '<details open>\n<summary>Title</summary>\n\nBody\n</details>',
    '<details open>\n<summary>Title'.length,
  );
  blank.press('deleteContentForward');
  expect(blank.editor.value).toBe('<details open>\n<summary>Title</summary>\nBody\n</details>');
});

test('Backspace at the first body line merges it into the title', () => {
  const at = '<details open>\n<summary>Title</summary>\n'.length;
  const {editor, press} = createZen(
    '<details open>\n<summary>Title</summary>\nBody\n</details>',
    at,
  );
  press('deleteContentBackward');
  expect(editor.value).toBe('<details open>\n<summary>TitleBody</summary>\n\n</details>');
});

test('Enter on the trailing empty body line leaves the section', () => {
  const at = '<details open>\n<summary>Title</summary>\n\nBody\n\n'.length;
  const {editor, press} = createZen(
    '<details open>\n<summary>Title</summary>\n\nBody\n\n</details>',
    at,
  );
  press('insertParagraph');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\nBody\n</details>\n');
});

test('Backspace after the closer pulls a paragraph into the section', () => {
  const source = '<details open>\n<summary>Title</summary>\n\nBody\n</details>\nAfter';
  const at = source.indexOf('After');
  const {editor, press} = createZen(source, at);
  press('deleteContentBackward');
  expect(editor.value).toBe('<details open>\n<summary>Title</summary>\n\nBodyAfter\n</details>');
  expect(editor.selection().start).toBe(
    '<details open>\n<summary>Title</summary>\n\nBodyAfter'.length,
  );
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
  let seed = 11;
  const random = (limit) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
  const live = createZen();
  for (let round = 0; round < 40; round++) {
    live.editor.setValue(
      Array.from(
        {length: 2 + random(6)},
        () => pieces[random(pieces.length)] + pieces[random(pieces.length)],
      ).join('\n'),
    );
    for (let step = 0; step < 8; step++) {
      const length = live.editor.value.length;
      const start = random(length + 1);
      live.editor.replaceRange(
        start,
        Math.min(length, start + random(3)),
        pieces[random(pieces.length)],
      );
      const expected = live.window.document.createElement('div');
      new live.window.VylkZenEditor(expected).setValue(live.editor.value);
      expect(live.html()).toBe(live.html(expected));
    }
  }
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
  const tail = '<details open>\n<summary>T</summary>\n\nbody\n';
  const leaving = createZen(tail, tail.length);
  leaving.press('insertParagraph');
  expect(leaving.editor.value).toBe(`${tail}</details>\n`);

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
