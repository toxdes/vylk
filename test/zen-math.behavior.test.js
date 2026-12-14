import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const source = '```math\nE = mc^2\n```';

const group = (element) => element.querySelector('.zen-math');
const preview = (element) => element.querySelector('[data-zen-math-preview]');
const mathml = (element) => element.querySelector('.zen-math-preview math');

test('a math fence renders a preview and editable source without its fences', () => {
  const {editor, element} = createZen(source);
  expect(editor.value).toBe(source);
  const box = group(element);
  expect(box).not.toBeNull();
  expect(box.querySelectorAll('[data-zen-line]')).toHaveLength(3);
  expect(element.textContent).not.toContain('```');
  expect(preview(element).getAttribute('contenteditable')).toBe('false');
  expect(preview(element).getAttribute('aria-busy')).toBeNull();
  expect(preview(element).dataset.state).toBe('ready');
  expect(mathml(element)).not.toBeNull();
  expect(mathml(element).getAttribute('display')).toBe('block');
  expect(mathml(element).textContent).toContain('E');
  expect(element.querySelector('.zen-block-math').textContent).toBe('E = mc^2');
  expect(element.querySelector('.zen-block-math-open')).not.toBeNull();
  expect(element.querySelector('.zen-block-math-close')).not.toBeNull();
});

test('a latex fence stays an ordinary code block', () => {
  const {editor, element} = createZen('```latex\nE = mc^2\n```');
  expect(editor.value).toBe('```latex\nE = mc^2\n```');
  expect(group(element)).toBeNull();
  expect(element.querySelector('pre.zen-code-group')).not.toBeNull();
  expect(element.querySelector('[data-zen-math-preview]')).toBeNull();
});

test('multi-line formulas join their source lines and keep every byte', () => {
  const note = '```math\n\\frac{a}{b}\na + b\n```';
  const {editor, element} = createZen(note);
  expect(editor.value).toBe(note);
  expect(element.querySelectorAll('.zen-block-math')).toHaveLength(2);
  expect(mathml(element).querySelector('mfrac')).not.toBeNull();
  expect(preview(element).dataset.mathSource).toBe('\\frac{a}{b}\na + b');
});

test('editing one source character changes only that line and repaints the preview', () => {
  const {editor, element, type} = createZen(source, '```math\nE = m'.length);
  type('X');
  expect(editor.value).toBe('```math\nE = mXc^2\n```');
  expect(element.querySelector('.zen-block-math').textContent).toBe('E = mXc^2');
  expect(preview(element).dataset.mathSource).toBe('E = mXc^2');
  expect(mathml(element).textContent).toContain('X');
});

test('invalid LaTeX shows a readable error and clears when fixed', () => {
  const broken = '```math\n\\frac{\n```';
  const {editor, element} = createZen(broken);
  expect(editor.value).toBe(broken);
  const box = group(element);
  expect(box.querySelector('.zen-math-error').textContent).toContain("expected '}'");
  expect(box.querySelector('math')).toBeNull();
  expect(element.querySelector('.zen-block-math').textContent).toBe('\\frac{');

  const fixed = createZen('```math\n\\frac{a}{b}\n```');
  expect(fixed.element.querySelector('.zen-math-error')).toBeNull();
  expect(fixed.element.querySelector('math mfrac')).not.toBeNull();
});

test('the slash menu inserts a math block and undo restores the query', () => {
  const inserted = createZen('', 0, 0);
  inserted.type('/latex');
  expect(inserted.editor.slash.isOpen()).toBe(true);
  inserted.key('Enter');
  expect(inserted.editor.value).toBe('```math\n\n```');
  expect(inserted.editor.selection().start).toBe('```math\n'.length);
  expect(inserted.element.querySelector('.zen-math')).not.toBeNull();
  inserted.key('z', {ctrlKey: true});
  expect(inserted.editor.value).toBe('/latex');

  const typed = createZen('', 0, 0);
  typed.type('/latex');
  typed.key('Enter');
  typed.type('E = mc^2');
  expect(typed.editor.value).toBe('```math\nE = mc^2\n```');
  expect(typed.element.querySelector('math')).not.toBeNull();
});

test('typing $$ stays literal until Enter starts the block', () => {
  const {editor, type, press, key} = createZen('', 0, 0);
  type('$$');
  expect(editor.value).toBe('$$');
  press('insertParagraph');
  expect(editor.value).toBe('```math\n\n```');
  expect(editor.selection().start).toBe('```math\n'.length);
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('$$');
});

test('typing a whole $$ formula converts it, and undo keeps the typed text', () => {
  const {editor, type, key} = createZen('', 0, 0);
  type('$$E = mc^2$$');
  expect(editor.value).toBe('```math\nE = mc^2\n```');
  expect(editor.selection().start).toBe('```math\n'.length);
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('$$E = mc^2$$');
});

test('pasting a one-line $$ formula makes the fence', () => {
  const {editor, element, paste} = createZen('', 0, 0);
  paste('$$E = mc^2$$');
  expect(editor.value).toBe('```math\nE = mc^2\n```');
  expect(element.querySelector('math')).not.toBeNull();
});

test('Enter and Shift+Enter add formula lines without leaving the block', () => {
  const note = '```math\nE = mc^2\n```';
  const at = '```math\nE = mc^2'.length;
  const entered = createZen(note, at);
  entered.press('insertParagraph');
  expect(entered.editor.value).toBe('```math\nE = mc^2\n\n```');
  entered.type('a + b');
  expect(entered.editor.value).toBe('```math\nE = mc^2\na + b\n```');
  expect(entered.element.querySelectorAll('.zen-block-math')).toHaveLength(2);
  expect(entered.element.querySelectorAll('math')).toHaveLength(1);

  const soft = createZen(note, at);
  soft.press('insertLineBreak');
  soft.type('x');
  expect(soft.editor.value).toBe('```math\nE = mc^2\nx\n```');
});

test('Enter on an empty trailing line leaves the block', () => {
  const note = '```math\nE = mc^2\n\n```';
  const {editor, press, element} = createZen(note, '```math\nE = mc^2\n'.length);
  press('insertParagraph');
  expect(editor.value).toBe('```math\nE = mc^2\n```\n');
  expect(editor.selection().start).toBe('```math\nE = mc^2\n```\n'.length);
  expect(element.querySelector('math')).not.toBeNull();
});

test('Backspace at the start of the first source line unwraps the block', () => {
  const {editor, press, element} = createZen('```math\nE = mc^2\n```', '```math\n'.length);
  press('deleteContentBackward');
  expect(editor.value).toBe('E = mc^2');
  expect(editor.selection().start).toBe(0);
  expect(element.querySelector('.zen-math')).toBeNull();
  expect(element.querySelector('math')).toBeNull();

  const empty = createZen('```math\n\n```', '```math\n'.length);
  empty.press('deleteContentBackward');
  expect(empty.editor.value).toBe('');
});

test('Delete never joins the closer and Backspace selects the formula node', () => {
  const note = '```math\nE = mc^2\n```\nAfter';
  const bodyEnd = '```math\nE = mc^2'.length;
  const del = createZen(note, bodyEnd);
  del.press('deleteContentForward');
  expect(del.editor.value).toBe(note);

  const after = createZen(note, '```math\nE = mc^2\n```\n'.length);
  after.press('deleteContentBackward');
  expect(after.editor.value).toBe(note);
  expect(after.element.querySelector('.is-node-selected')).not.toBeNull();
  // The second press removes the whole formula, leaving one empty line.
  after.press('deleteContentBackward');
  expect(after.editor.value).toBe('\nAfter');
  after.editor.undo();
  expect(after.editor.value).toBe(note);
  expect(after.editor.selection().start).toBe('```math\nE = mc^2\n```\n'.length);
});

test('arrows leave and enter the block at its edges', () => {
  const note = 'Intro\n```math\nE = mc^2\n```\nAfter';
  const bodyStart = note.indexOf('E = mc^2');
  const bodyEnd = bodyStart + 'E = mc^2'.length;

  const up = createZen(note, bodyStart);
  up.key('ArrowUp');
  expect(up.editor.selection().start).toBe('Intro'.length);

  const down = createZen(note, bodyEnd);
  down.key('ArrowDown');
  expect(down.editor.selection().start).toBe(note.indexOf('After'));

  const intoDown = createZen(note, 'Intro'.length);
  intoDown.key('ArrowDown');
  expect(intoDown.editor.selection().start).toBe(bodyStart);

  const intoUp = createZen(note, note.indexOf('After'));
  intoUp.key('ArrowUp');
  expect(intoUp.editor.selection().start).toBe(bodyEnd);
});

test('incremental rendering matches a fresh render around math', () => {
  const pieces = [
    '```math',
    '```',
    'E = mc^2',
    '\\frac{a}{b}',
    'text',
    '',
    '# Head',
    '> quote',
    '```latex',
    'x',
  ];
  let seed = 29;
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
