import {expect, test} from 'vitest';
import {checkEdits, createZen} from './zen-fixture.js';

const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const note = `![cat](/assets/${id})`;
const visible = (element) => element.textContent.replace(/\u200b/g, '');

test('an image shows in a non-editable frame and its alt text is the editable caption', () => {
  const {element} = createZen(`Intro\n${note}`);
  const frame = element.querySelector('.zen-image');
  expect(frame.getAttribute('contenteditable')).toBe('false');
  expect(frame.querySelector('img').getAttribute('src')).toBe(`/assets/${id}`);
  expect(frame.querySelector('img').alt).toBe('cat');
  expect(frame.textContent).toBe('');
  expect(element.querySelector('.zen-md-image-alt').textContent).toBe('cat');
  expect(visible(element)).toBe('Introcat');
});

test('typing in the caption edits the alt text and keeps the link', () => {
  const {editor, type, press} = createZen(note, '![ca'.length);
  type('s');
  expect(editor.value).toBe(`![cas t](/assets/${id})`.replace(' ', ''));
  press('deleteContentBackward');
  press('deleteContentBackward');
  expect(editor.value).toBe(`![ct](/assets/${id})`);
});

test('typing after the caption, like after a link, writes after the image', () => {
  const {editor, type} = createZen(note, '![cat'.length);
  type(' and more');
  expect(editor.value).toBe(`${note} and more`);
});

test('an image without alt text stays editable as source', () => {
  const {element} = createZen(`![](/assets/${id})`);
  expect(element.querySelector('.zen-image')).toBeNull();
  expect(visible(element)).toBe(`![](/assets/${id})`);
});

test('only http, https and relative sources render', () => {
  const {element} = createZen('![x](javascript:alert(1))\n![y](mailto:a@b.c)');
  expect(element.querySelector('.zen-image')).toBeNull();
});

test('incremental edits around images render like a fresh document', () => {
  checkEdits([note, '![a](https://example.com/a.png)', 'text ', '**b**', '![', '](x)', '\n'], {
    seed: 7,
    rounds: 12,
    steps: 10,
  });
});

const selected = (element) => element.querySelector('.zen-image.is-node-selected');

test('a clicked image is selected, Backspace removes its line, and undo brings it back', () => {
  const source = `Intro\n\n${note}\n\nOutro`;
  const {editor, element, window, press, key} = createZen(source);
  const frame = element.querySelector('.zen-image');
  frame.querySelector('img').dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  expect(selected(element)).toBe(frame);
  press('deleteContentBackward');
  expect(editor.value).toBe('Intro\n\nOutro');
  expect(selected(element)).toBeNull();
  key('z', {ctrlKey: true});
  expect(editor.value).toBe(source);
});

test('Backspace after an image selects it first, then removes only the image', () => {
  for (const [line, left] of [
    [`See ${note} here`, 'See  here'],
    [`See ${note}`, 'See '],
    [`${note} here`, ' here'],
  ]) {
    const source = `Intro\n\n${line}`;
    const {editor, element, press} = createZen(source, source.indexOf('cat'));
    press('deleteContentBackward');
    expect(editor.value).toBe(source);
    expect(selected(element)).not.toBeNull();
    press('deleteContentBackward');
    expect(editor.value).toBe(`Intro\n\n${left}`);
  }
});

test('Backspace below an image line, or Delete above it, selects the image first', () => {
  const source = `Intro\n\n${note}\n\nOutro`;
  const below = createZen(source, source.length - 'Outro'.length);
  below.press('deleteContentBackward');
  expect(selected(below.element)).not.toBeNull();
  below.press('deleteContentBackward');
  expect(below.editor.value).toBe('Intro\n\nOutro');

  const above = createZen(source, 'Intro'.length);
  above.press('deleteContentForward');
  expect(selected(above.element)).not.toBeNull();
  expect(above.editor.value).toBe(source);
});

test('typing on a selected image starts a paragraph after it', () => {
  const {editor, element, window, type} = createZen(`${note}\n\nOutro`);
  element
    .querySelector('.zen-image')
    .dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  type('Hi');
  expect(editor.value).toBe(`${note}\n\nHi\n\nOutro`);
  expect(selected(element)).toBeNull();

  // Enter on a selected image opens one empty paragraph after it.
  const enter = createZen(note);
  enter.element
    .querySelector('.zen-image')
    .dispatchEvent(new enter.window.MouseEvent('click', {bubbles: true}));
  enter.press('insertParagraph');
  enter.type('x');
  expect(enter.editor.value).toBe(`${note}\n\nx`);
});

test('arrow keys stop on an image before and after its caption', () => {
  const source = `Intro\n\n${note}\n\nOutro`;
  const {editor, element, key} = createZen(source, 'In'.length);
  key('ArrowDown');
  expect(selected(element)).not.toBeNull();
  key('ArrowDown');
  expect(selected(element)).toBeNull();
  expect(editor.selection().start).toBe(source.indexOf('cat'));
  key('ArrowUp');
  expect(selected(element)).not.toBeNull();
  key('ArrowUp');
  expect(selected(element)).toBeNull();
  expect(editor.visibleLocation(editor.selection().start).line).toBe(0);

  // An image after text on its line is no stop of its own.
  const inline = `Intro\n\nSee ${note}`;
  const after = createZen(inline, inline.indexOf('cat'));
  after.key('ArrowUp');
  expect(selected(after.element)).toBeNull();
});

test('an edit that reaches an image keeps it whole or removes it whole', () => {
  const source = 'a ![cat](https://a.test/i.png)\n\nmore';
  const at = (text) => source.indexOf(text);
  const edit = (start, end, change) => {
    const zen = createZen(source, start, end);
    change(zen);
    return zen.editor.value;
  };
  expect(edit(0, at(']'), ({press}) => press('deleteContentBackward'))).toBe('\n\nmore');
  expect(edit(at('cat'), at(']'), ({type}) => type('dog'))).toBe(source.replace('cat', 'dog'));
  // Enter in a caption starts a paragraph below the image.
  for (const caret of [at('at]'), at(']')])
    expect(
      edit(caret, caret, ({press, type}) => {
        press('insertParagraph');
        type('x');
      }),
    ).toBe(source.replace('\n\n', '\n\nx\n\n'));
  // Text typed after the picture is not part of its caption.
  const end = at(')') + 1;
  expect(edit(end, end, ({type}) => type('x'))).toBe(source.replace(')', ')x'));
});

test('formatting text around an image keeps the image', () => {
  const source = 'a ![cat](https://a.test/i.png) b';
  const {editor} = createZen(source, 0, source.length);
  editor.applyFormat('strong');
  expect(editor.value).toBe(`**${source}**`);
});
