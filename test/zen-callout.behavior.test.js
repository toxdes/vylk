import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const note = '> [!NOTE]\n> Body line one\n>\n> Body line two';
const bodyStart = '> [!NOTE]\n> '.length;

const picker = (element) => element.querySelector('[data-zen-callout-picker]');
const calloutGroup = (element) => element.querySelector('blockquote.zen-callout');

test('a callout renders a type picker and body without its marker', () => {
  const {editor, element} = createZen(note);
  expect(editor.value).toBe(note);
  const group = calloutGroup(element);
  expect(group).not.toBeNull();
  expect(group.dataset.callout).toBe('note');
  expect(picker(element).textContent).toBe('Note');
  expect(picker(element).getAttribute('aria-haspopup')).toBe('menu');
  expect(picker(element).getAttribute('aria-expanded')).toBe('false');
  expect(picker(element).getAttribute('aria-label')).toBe('Callout type: Note');
  expect(picker(element).querySelector('use').getAttribute('href')).toBe('#icon-info-circle');
  expect(element.textContent).not.toContain('[!NOTE]');
  expect(element.textContent).toContain('Body line one');
  expect(element.textContent).toContain('Body line two');
  expect(element.querySelectorAll('[data-zen-line].zen-block-callout')).toHaveLength(1);
});

test('a plain quote and a marker without a body stay ordinary text', () => {
  const {editor, element} = createZen('> plain quote');
  expect(editor.value).toBe('> plain quote');
  expect(calloutGroup(element)).toBeNull();
  expect(element.textContent).toContain('plain quote');

  const marker = createZen('> [!NOTE]');
  expect(marker.editor.value).toBe('> [!NOTE]');
  expect(calloutGroup(marker.element)).toBeNull();
  expect(marker.element.textContent).toContain('[!NOTE]');

  const both = createZen('> [!NOTE]\n> Body\n\n> plain quote');
  expect(both.element.querySelectorAll('blockquote')).toHaveLength(2);
  expect(both.element.querySelectorAll('blockquote.zen-callout')).toHaveLength(1);
  expect(both.element.querySelectorAll('blockquote:not(.zen-callout)')).toHaveLength(1);
});

test('the slash menu inserts a callout and types into its body', () => {
  const {editor, type, key} = createZen('', 0, 0);
  type('/callout');
  expect(editor.slash.isOpen()).toBe(true);
  key('Enter');
  expect(editor.value).toBe('> [!NOTE]\n> ');
  expect(editor.selection().start).toBe(editor.value.length);
  type('Hello');
  expect(editor.value).toBe('> [!NOTE]\n> Hello');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('> [!NOTE]\n> ');
});

test('the type picker lists the five kinds and rewrites only the marker', () => {
  const {editor, element, window} = createZen(note);
  picker(element).click();
  const menu = window.document.querySelector('.zen-menu[aria-label="Callout type"]');
  expect(menu.hidden).toBe(false);
  expect(picker(element).getAttribute('aria-expanded')).toBe('true');
  expect(
    [...menu.querySelectorAll('.zen-menu-item')].map((option) => option.textContent.trim()),
  ).toEqual(['Note', 'Tip', 'Important', 'Warning', 'Caution']);
  expect(menu.querySelector('[aria-checked="true"]').textContent.trim()).toBe('Note');
  expect(window.document.activeElement).toBe(menu.querySelector('[aria-checked="true"]'));

  menu.querySelector('[data-menu-action="TIP"]').click();
  expect(editor.value).toBe('> [!TIP]\n> Body line one\n>\n> Body line two');
  expect(menu.hidden).toBe(true);
  expect(picker(element).textContent).toBe('Tip');
  expect(picker(element).getAttribute('aria-expanded')).toBe('false');
  expect(calloutGroup(element).dataset.callout).toBe('tip');
  expect(picker(element).querySelector('use').getAttribute('href')).toBe('#icon-sparkles');

  editor.undo();
  expect(editor.value).toBe(note);
  expect(picker(element).textContent).toBe('Note');
});

test('Enter continues the body and leaves from an empty trailing line', () => {
  const insert = createZen(note, note.length);
  insert.press('insertParagraph');
  expect(insert.editor.value).toBe(`${note}\n> `);
  expect(insert.editor.selection().start).toBe(`${note}\n> `.length);

  const exit = createZen('> [!NOTE]\n> Body\n> \nAfter', '> [!NOTE]\n> Body\n> '.length);
  exit.press('insertParagraph');
  expect(exit.editor.value).toBe('> [!NOTE]\n> Body\n\n\n\nAfter');
  expect(exit.editor.selection().start).toBe('> [!NOTE]\n> Body\n\n'.length);
});

test('Enter on an empty callout removes it', () => {
  const empty = createZen('> [!NOTE]\n> ', bodyStart);
  empty.press('insertParagraph');
  expect(empty.editor.value).toBe('');
  expect(empty.editor.selection().start).toBe(0);
});

test('Shift+Enter is a soft break inside the callout body', () => {
  const {editor, press, type} = createZen('> [!NOTE]\n> Body', bodyStart + 4);
  press('insertLineBreak');
  type('lazy');
  expect(editor.value).toBe('> [!NOTE]\n> Body\nlazy');
  const {element} = createZen(editor.value);
  expect(calloutGroup(element)).not.toBeNull();
  expect(calloutGroup(element).textContent).toContain('Bodylazy');
});

test('Backspace at the first body line unwraps the callout', () => {
  const {editor, press} = createZen('> [!NOTE]\n> Body\n> Next', bodyStart);
  press('deleteContentBackward');
  expect(editor.value).toBe('Body\nNext');
  expect(editor.selection().start).toBe(0);

  const empty = createZen('> [!NOTE]\n> ', bodyStart);
  empty.press('deleteContentBackward');
  expect(empty.editor.value).toBe('');

  const list = createZen('> [!NOTE]\n> - item\n> - two', bodyStart);
  list.press('deleteContentBackward');
  expect(list.editor.value).toBe('- item\n- two');
});

test('typing an alert marker becomes a callout once a body line exists', () => {
  const {editor, element, type, press} = createZen('', 0, 0);
  type('> [!NOTE]');
  expect(editor.value).toBe('> [!NOTE]');
  expect(calloutGroup(element)).toBeNull();
  expect(element.textContent).toContain('[!NOTE]');
  press('insertParagraph');
  expect(editor.value).toBe('> [!NOTE]\n> ');
  expect(calloutGroup(element)).not.toBeNull();
  type('Body');
  expect(editor.value).toBe('> [!NOTE]\n> Body');
});

test('a code fence inside a callout stays in one callout box', () => {
  const source = '> [!NOTE]\n> Body\n>\n> ```\n> code\n> ```\n>\n> After';
  const {editor, element} = createZen(source);
  expect(editor.value).toBe(source);
  const groups = element.querySelectorAll('blockquote.zen-callout');
  expect(groups).toHaveLength(1);
  const pre = groups[0].querySelector('pre.zen-code-group');
  expect(pre).not.toBeNull();
  expect(pre.textContent).toContain('code');
  expect(pre.textContent).not.toContain('>');
  expect(element.querySelectorAll(':scope > pre')).toHaveLength(0);
  expect(groups[0].textContent).toContain('After');
});

test('hand-written callout variants round-trip byte for byte', () => {
  const variants = [
    '> [!NOTE]\n> Body',
    '> [!tip]\n> Body',
    '  > [!WARNING]\n  > Body',
    '>[!CAUTION]\n> Body',
    '> [!IMPORTANT]\n>\n> Body',
    '> [!NOTE]\n> - [ ] task\n> - item',
    '> [!NOTE]\n> Body\nlazy',
    '<!-- callout icon=Heart color=#4cb782 -->\n> [!NOTE]\n> Body',
    '> [!NOTE]\n> * item\n>\n> Second',
  ];
  for (const source of variants) {
    const {editor} = createZen(source);
    expect(editor.value).toBe(source);
  }
});

test('incremental rendering matches a fresh render around callouts', () => {
  const pieces = [
    '> [!NOTE]',
    '> [!TIP]',
    '>',
    '> text',
    '> - item',
    '> - [ ] task',
    '<!-- callout icon=Heart -->',
    '',
    'text',
    '- item',
    '> quote',
    '**b**',
  ];
  let seed = 13;
  const random = (limit) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
  const live = createZen();
  for (let round = 0; round < 24; round++) {
    live.editor.setValue(
      Array.from(
        {length: 3 + random(6)},
        () => pieces[random(pieces.length)] + (random(2) ? '\n' : ''),
      ).join('\n'),
    );
    for (let step = 0; step < 6; step++) {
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
