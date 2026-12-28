import {expect, test} from 'vitest';
import {checkEdits, createZen} from './zen-fixture.js';

const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const selected = (element) => element.querySelector('.zen-image.is-node-selected');
const note = `![cat](/assets/${id})`;
// A picture counts as one hidden character of its line.
const visible = (element) => element.textContent.replace(/[\u200b\ufffc]/g, '');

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
  expect(editor.value).toBe(`![cast](/assets/${id})`);
  press('deleteContentBackward');
  press('deleteContentBackward');
  expect(editor.value).toBe(`![ct](/assets/${id})`);
});

test('typing at the end of a caption goes on with it, and text after the image stays apart', () => {
  const {editor, type} = createZen(note, '![cat'.length);
  type(' [and] more');
  expect(editor.value).toBe(`![cat \\[and\\] more](/assets/${id})`);
  expect(visible(editor.element)).toBe('cat [and] more');

  const line = `${note} here`;
  const after = createZen(line, note.length);
  after.element.ownerDocument
    .getSelection()
    .collapse(after.element.querySelector('.zen-md-image-alt').nextSibling, 0);
  after.type('x');
  expect(after.editor.value).toBe(`${note}x here`);
});

test('typing at the start of a caption goes into it', () => {
  for (const [source, caret] of [
    [`Intro\n\n${note}`, 9],
    [`See ${note}`, 6],
  ]) {
    const {editor, type} = createZen(source, caret);
    type('A ');
    expect(editor.value).toBe(source.replace('cat', 'A cat'));
  }
  // The caret of a picture that is no longer selected is there too.
  const {editor, key, type} = createZen(`Intro\n\n${note}`, 5);
  key('ArrowDown');
  key('Escape');
  type('A ');
  expect(editor.value).toBe(`Intro\n\n${note.replace('cat', 'A cat')}`);
});

test('an image without a caption, or named after its file, shows nothing below it', () => {
  for (const text of ['', 'image.png', 'Screenshot 2026-12-26 at 10.00.webp', 'talk.ogg']) {
    const {element} = createZen(`![${text}](/assets/${id})`);
    expect(element.querySelector('.zen-image img').alt).toBe(text);
    expect(element.querySelector('.zen-md-image-alt')).toBeNull();
    expect(visible(element)).toBe('');
  }
  const {element} = createZen(`![Release v1.25](/assets/${id})`);
  expect(visible(element)).toBe('Release v1.25');
});

test('a picture from elsewhere has a name to show when it does not load', () => {
  const alt = (text) =>
    createZen(`![${text}](https://nowhere.test/a.png)`).element.querySelector('img').alt;
  expect(alt('')).toBe('Image');
  expect(alt('A cat')).toBe('A cat');
});

test('removing the whole caption leaves the picture', () => {
  const source = `${note}\n\nOutro`;
  const from = source.indexOf('cat');
  const cleared = `![](/assets/${id})`;
  for (const [end, left] of [
    [from + 3, `${cleared}\n\nOutro`],
    [source.length - 'tro'.length, `${cleared}tro`],
  ]) {
    const zen = createZen(source, from, end);
    zen.press('deleteContentBackward');
    expect(zen.editor.value).toBe(left);
  }
  const zen = createZen(source, from + 3);
  for (let count = 0; count < 3; count++) zen.press('deleteContentBackward');
  expect(zen.editor.value).toBe(`${cleared}\n\nOutro`);
  // The caret has no caption left to be in, so the picture is selected.
  expect(selected(zen.element)).not.toBeNull();
});

test('a caption set in a table keeps its pipe in the cell', () => {
  const {editor, element} = createZen(`| ${note} | b |\n| --- | --- |`);
  editor.captionImage(element.querySelector('.zen-image'), 'One | two');
  expect(editor.value).toBe(`| ![One \\| two](/assets/${id}) | b |\n| --- | --- |`);
});

const bare = `![image.png](/assets/${id})`;

test('a caret that reaches an image without a caption selects it, from every side', () => {
  const source = `Intro\n\n${bare}\n\nOutro`;
  const at = (zen) => zen.editor.visibleLocation(zen.editor.selection().start).line;
  for (const [caret, step, back, lines] of [
    ['Intro'.length, 'ArrowRight', 'ArrowLeft', [4, 0]],
    ['Intro'.length, 'ArrowDown', 'ArrowUp', [4, 0]],
    [source.length - 5, 'ArrowLeft', 'ArrowRight', [0, 4]],
    [source.length - 5, 'ArrowUp', 'ArrowDown', [0, 4]],
  ]) {
    const zen = createZen(source, caret);
    zen.key(step);
    expect(selected(zen.element), step).not.toBeNull();
    zen.key(step);
    expect(selected(zen.element), step).toBeNull();
    expect(at(zen), step).toBe(lines[0]);
    zen.key(back);
    expect(selected(zen.element), back).not.toBeNull();
    zen.key(back);
    expect(at(zen), back).toBe(lines[1]);
  }
});

test('text beside an image without a caption is typed and deleted on its own side', () => {
  const source = `See ${bare} here`;
  const edit = (caret, change) => {
    const zen = createZen(source, caret);
    change(zen);
    return zen.editor.value;
  };
  const end = 4 + bare.length;
  expect(edit(4, ({type}) => type('x'))).toBe(`See x${bare} here`);
  expect(edit(end, ({type}) => type('x'))).toBe(`See ${bare}x here`);
  expect(edit(4, ({press}) => press('deleteContentBackward'))).toBe(`See${bare} here`);
  expect(edit(end, ({press}) => press('deleteContentForward'))).toBe(`See ${bare}here`);
  // A word next to the picture goes without it.
  const word = createZen(`${bare}cat`, bare.length + 3);
  word.press('deleteWordBackward');
  expect(word.editor.value).toBe(bare);
  for (const [caret, key] of [
    [4, 'deleteContentForward'],
    [end, 'deleteContentBackward'],
  ]) {
    const zen = createZen(source, caret);
    zen.press(key);
    expect(zen.editor.value).toBe(source);
    expect(selected(zen.element)).not.toBeNull();
    zen.press(key);
    expect(zen.editor.value).toBe('See  here');
  }
});

test('a selection that covers an image without a caption copies, replaces and formats it', () => {
  const source = `Intro\n\n${bare}`;
  const zen = createZen(source, 0, source.length);
  expect(zen.copy().text).toBe(source);
  zen.press('deleteContentBackward');
  expect(zen.editor.value).toBe('');
  const part = createZen(`See ${bare} here`, 0, 4 + bare.length);
  expect(part.copy().text).toBe(`See ${bare}`);
  part.editor.applyFormat('strong');
  expect(part.editor.value).toBe(`**See ${bare}** here`);
});

test('a caret the browser puts at an image goes to the text after it, or selects the image', () => {
  const place = (source, point) => {
    const zen = createZen(source, source.length);
    const {document} = zen.window;
    zen.key('Shift');
    document.getSelection().collapse(...point(zen.element.querySelector('.zen-image')));
    document.dispatchEvent(new zen.window.Event('selectionchange'));
    return zen;
  };
  const between = (frame) => [frame.parentNode, [...frame.parentNode.childNodes].indexOf(frame)];
  const inside = (frame) => [frame.nextElementSibling.firstChild, 0];
  const framed = (frame) => [frame, 1];
  for (const point of [between, inside, framed]) {
    const alone = place(`${bare}\n\nOutro`, point);
    expect(selected(alone.element)).not.toBeNull();
    alone.type('Hi');
    expect(alone.editor.value).toBe(`${bare}\n\nHi\n\nOutro`);
    const followed = place(`${bare} here`, point);
    expect(selected(followed.element)).toBeNull();
    followed.type('x');
    expect(followed.editor.value).toBe(`${bare}x here`);
  }
});

test('a note that opens with an image selects it once a person acts', () => {
  const zen = createZen(`${bare}\n\nOutro`);
  zen.window.document.dispatchEvent(new zen.window.Event('selectionchange'));
  expect(selected(zen.element)).toBeNull();
  zen.type('Hi');
  expect(zen.editor.value).toBe(`${bare}\n\nHi\n\nOutro`);
});

test('only http, https and relative sources render', () => {
  const {element} = createZen('![x](javascript:alert(1))\n![y](mailto:a@b.c)');
  expect(element.querySelector('.zen-image')).toBeNull();
});

test('incremental edits around images render like a fresh document', () => {
  checkEdits(
    [note, bare, '![a](https://example.com/a.png)', 'text ', '**b**', '![', '](x)', '\n'],
    {
      seed: 7,
      rounds: 12,
      steps: 10,
    },
  );
});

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
  const box = (top, bottom) => ({top, bottom, height: bottom - top, left: 0, right: 100});
  for (const [before, above] of [
    ['Intro\n\n', 5],
    ['Intro\n', 5],
    ['Intro ', 6],
    ['- Intro\n  ', 7],
    ['> Intro\n> ', 7],
  ]) {
    const source = `${before}${note} more\n\nOutro`;
    const {editor, element, key} = createZen(source, 2);
    const press = (name, caret) => {
      editor.caretRect = () => caret;
      const frame = element.querySelector('.zen-image');
      frame.getBoundingClientRect = () => box(20, 120);
      frame.closest('.zen-editor-line').getBoundingClientRect = () => box(0, 165);
      key(name);
      return selected(element) !== null;
    };
    expect(press('ArrowDown', box(0, 16))).toBe(true);
    expect(press('ArrowDown', box(124, 140))).toBe(false);
    expect(editor.selection().start).toBe(source.indexOf('cat'));
    // From the second row of a caption the browser moves the caret.
    expect(press('ArrowUp', box(146, 162))).toBe(false);
    expect(editor.selection().start).toBe(source.indexOf('cat'));
    expect(press('ArrowUp', box(124, 140))).toBe(true);
    expect(press('ArrowUp', box(124, 140))).toBe(false);
    expect(editor.selection().start).toBe(above);
  }
});

test('Up and Down stop on every image of a line', () => {
  const {editor, element, key} = createZen(`See ${bare}${bare} here`, 2);
  const steps = (name, caret) =>
    [0, 1].map(() => {
      editor.caretRect = () => caret;
      const frames = [...element.querySelectorAll('.zen-image')];
      // Images that have not loaded yet take no room.
      for (const frame of frames) frame.getBoundingClientRect = () => ({top: 30, bottom: 30});
      key(name);
      return frames.indexOf(selected(element));
    });
  const above = {top: 0, bottom: 20, height: 20};
  expect(steps('ArrowUp', above)).toEqual([-1, -1]);
  expect(steps('ArrowDown', above)).toEqual([0, 1]);
  key('ArrowDown');
  expect(steps('ArrowUp', {top: 40, bottom: 60, height: 20})).toEqual([1, 0]);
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
});

test('formatting text around an image keeps the image', () => {
  const source = 'a ![cat](https://a.test/i.png) b';
  const {editor} = createZen(source, 0, source.length);
  editor.applyFormat('strong');
  expect(editor.value).toBe(`**${source}**`);
});

test('a double or triple click on a caption selects all of it and never the picture', () => {
  const source = '![My first caption](/assets/' + id + ')\n\nOutro';
  for (const [event, detail] of [
    ['dblclick', 2],
    ['click', 3],
  ]) {
    const zen = createZen(source);
    zen.element
      .querySelector('.zen-md-image-alt')
      .dispatchEvent(new zen.window.MouseEvent(event, {bubbles: true, cancelable: true, detail}));
    expect(zen.window.getSelection().toString()).toBe('My first caption');
    zen.type('New');
    expect(zen.editor.value).toBe(`![New](/assets/${id})\n\nOutro`);
  }
});

test('a picture inside the selection is outlined, and its caption alone leaves it plain', () => {
  const source = `Intro\n\n${note}\n\nOutro`;
  const {editor, element, window} = createZen(source);
  const outlined = (start, end) => {
    editor.setSelection(start, end);
    window.document.dispatchEvent(new window.Event('selectionchange'));
    return element.querySelectorAll('.zen-image.is-range-selected').length;
  };
  expect(outlined(0, source.length)).toBe(1);
  expect(outlined(source.indexOf('cat'), source.indexOf('cat') + 3)).toBe(0);
  expect(outlined(0, 5)).toBe(0);
});
