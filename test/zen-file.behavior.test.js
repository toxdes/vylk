// A link shown by its file's name is one object in the Rich editor: the caret can't enter it.
import {readFileSync} from 'node:fs';
import {expect, test, vi} from 'vitest';
import {createZen} from './zen-fixture.js';

vi.setConfig({testTimeout: 30000});
const view = readFileSync(
  new URL('../internal/web/static/js/editor/asset-view.js', import.meta.url),
  'utf8',
);
const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const file = `[q4.pdf](/assets/${id})`;

function fileZen(source, start = 0, end = start) {
  const zen = createZen();
  zen.window.eval(view);
  zen.editor.setValue(source, start, end);
  zen.shown = () => [...zen.element.querySelectorAll('.zen-file .asset-file-name')];
  zen.selected = () => zen.element.querySelector('.zen-file.is-node-selected') !== null;
  zen.at = () => zen.editor.selection().start;
  return zen;
}

test('a file shows by its name in a frame that holds no editable text', () => {
  const words = `[Q4 numbers](/assets/${id})`;
  const {element, shown} = fileZen(
    `${file}\n\n${words}\n\nSee ${file} and ${words}\n\n- ${file}\n\n| a |\n| - |\n| ${file} |`,
  );
  // Alone on its line even other words show the file; within text they are an ordinary link.
  expect(shown().map((name) => name.dataset.text)).toEqual([
    'q4.pdf',
    'Q4 numbers',
    'q4.pdf',
    'q4.pdf',
    'q4.pdf',
  ]);
  const frames = [...element.querySelectorAll('.zen-file')];
  expect(frames.map((frame) => frame.contentEditable)).toEqual(Array(5).fill('false'));
  expect(frames.map((frame) => frame.textContent)).toEqual(Array(5).fill(''));
  expect(frames.map((frame) => frame.matches('.is-chip'))).toEqual([
    false,
    false,
    true,
    true,
    true,
  ]);
  const plain = element.querySelector('a.is-words');
  expect(plain.textContent).toBe('Q4 numbers');
  expect(plain.closest('[contenteditable="false"]')).toBeNull();
});

test('a file on a later line of a list item stays within its text', () => {
  const {element} = fileZen(`- a\n\n  ${file}`);
  expect(element.querySelector('.zen-file').matches('.is-chip')).toBe(true);
});

test('a new name shows without changing the note, and the words of the writer stay', () => {
  const zen = createZen();
  zen.window.eval(view);
  let meta = {name: 'q4.pdf'};
  let tell;
  zen.window.VylkAssets = {formatBytes: () => ''};
  zen.window.VylkAssetView.connect(
    {info: () => ({meta, state: 'ready'}), subscribe: (listener) => (tell = listener)},
    zen.window.document,
  );
  const source = `See ${file}, [Read q4.pdf](/assets/${id}) and [Q4 numbers](/assets/${id})`;
  zen.editor.setValue(source);
  meta = zen.window.VylkAssetLinks.renamed(meta, 'Annual.pdf');
  tell([id]);
  const [link, own] = zen.element.querySelectorAll('.zen-file a');
  expect(link.firstChild.dataset.text).toBe('Annual.pdf');
  expect(link.getAttribute('aria-label')).toBe('Annual.pdf');
  expect(own.firstChild.dataset.text).toBe('Read q4.pdf');
  expect(zen.element.querySelector('a.is-words').textContent).toBe('Q4 numbers');
  expect(zen.editor.value).toBe(source);
});

test('arrow keys stop on a file within text and on both sides of it', () => {
  const source = `ab ${file} cd`;
  const [before, after] = [3, 3 + file.length];
  const {key, at, selected} = fileZen(source, before);
  const steps = (name) => [0, 1].map(() => (key(name), [at(), selected()]));
  expect(steps('ArrowRight')).toEqual([
    [after, true],
    [after, false],
  ]);
  expect(steps('ArrowLeft')).toEqual([
    [after, true],
    [before, false],
  ]);
  key('ArrowRight', {ctrlKey: true});
  expect([at(), selected()]).toEqual([after, false]);
});

test('Shift with an arrow key takes a whole file', () => {
  for (const source of [`ab ${file} cd`, `| a |\n| - |\n| b ${file} |`]) {
    const start = source.indexOf('[');
    const {editor, key} = fileZen(source, start);
    key('ArrowRight', {shiftKey: true});
    expect(editor.selection()).toMatchObject({start, end: start + file.length});
    key('ArrowLeft', {shiftKey: true});
    expect(editor.selection()).toMatchObject({start, end: start});
  }
});

test('Backspace and Delete select a file, then remove it whole', () => {
  for (const [source, rest] of [
    [`ab ${file} cd`, 'ab  cd'],
    [`Intro\n\n${file}\n\nOutro`, 'Intro\n\nOutro'],
    [`- ${file}`, '- '],
  ]) {
    const start = source.indexOf('[');
    for (const [press, caret] of [
      ['deleteContentBackward', start + file.length],
      ['deleteContentForward', start],
      ['deleteWordBackward', start + file.length],
    ]) {
      const {editor, selected, ...zen} = fileZen(source, caret);
      // Any key selects a row the caret is on.
      zen.key('Shift');
      if (!selected()) {
        zen.press(press);
        expect(editor.value).toBe(source);
        expect(selected()).toBe(true);
      }
      zen.press(press);
      expect(editor.value).toBe(rest);
    }
  }
});

test('deleting a word beside a file leaves the file', () => {
  const inText = fileZen(`${file}word`, file.length + 4);
  inText.press('deleteWordBackward');
  expect(inText.editor.value).toBe(file);
  const source = `| a |\n| - |\n| ${file}word |`;
  const inCell = fileZen(source, source.indexOf('word') + 4);
  inCell.press('deleteWordBackward');
  expect(inCell.editor.value).toContain(`| ${file} |`);
});

test('text goes on beside a file within text, and below a file on its own line', () => {
  const after = (source) => source.indexOf(')') + 1;
  for (const [source, caret, expected] of [
    [`ab ${file}`, after, `ab ${file}xy`],
    [`ab ${file} cd`, (text) => text.indexOf('['), `ab xy${file} cd`],
    [`- ${file}`, after, `- ${file}xy`],
    [`Intro\n\n${file}\n\nOutro`, after, `Intro\n\n${file}\n\nxy\n\nOutro`],
  ]) {
    const {editor, type} = fileZen(source, caret(source));
    type('xy');
    expect(editor.value).toBe(expected);
  }
  // Also while the file within text is selected.
  const {editor, element, type, paste} = fileZen(`ab ${file} cd`);
  editor.selectImage(element.querySelector('.zen-file'));
  type('x');
  editor.selectImage(element.querySelector('.zen-file'));
  paste('y');
  expect(editor.value).toBe(`ab ${file}yx cd`);
});

test('the browser may put the caret at either end of the place after a file', () => {
  const {element, window, at, selected} = fileZen(`ab ${file} cd`);
  const place = element.querySelector('.zen-file-place').firstChild;
  for (const offset of [0, 1]) {
    window.getSelection().collapse(place, offset);
    expect([at(), selected()]).toEqual([3 + file.length, false]);
  }
});

test('a click on a file selects it and asks for its menu', () => {
  const {editor, element, window, selected} = fileZen(`ab ${file} cd`);
  const asked = [];
  element.addEventListener('zen-file-click', ({detail}) => asked.push(detail));
  const click = (target) =>
    target.dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true}));
  click(element.querySelector('.zen-file a'));
  expect(selected()).toBe(true);
  expect(asked).toMatchObject([{start: 3, end: 3 + file.length, open: false}]);
  // Its text is not the link's to edit.
  expect(editor.linkAt(5)).toBeNull();
  expect(editor.canLinkSelection(0, editor.length)).toBe(false);

  // Other words within text take the caret, like any link.
  editor.setValue(`ab [numbers](/assets/${id}) cd`);
  click(element.querySelector('a.is-words'));
  expect(asked).toHaveLength(1);
  expect(editor.linkAt(6)).toMatchObject({start: 3});
});

test('a file copies as its link', () => {
  const source = `ab ${file} cd`;
  const {copy} = fileZen(source, 3, 3 + file.length);
  expect(copy().text).toBe(file);
});

test.each([
  ['within text', `a ${file} b`],
  ['on its own line', `a\n\n${file}\n\nb`],
  ['in a list', `- ${file}\n- a ${file}${file}`],
])('edits near a file %s keep the page and its Markdown the same', (_, source) => {
  // Within its Markdown every place acts alike, so the ends of each part are enough.
  const carets = [...source, ''].flatMap((next, at) =>
    /[\n[\] ()]/.test((source[at - 1] || '\n') + next) ? [at] : [],
  );
  for (const caret of carets) {
    const zen = fileZen(source, caret);
    for (const edit of [
      () => zen.type('a'),
      () => zen.press('insertParagraph'),
      () => zen.press('deleteContentBackward'),
      () => zen.press('deleteContentForward'),
    ]) {
      edit();
      const fresh = fileZen(zen.editor.value);
      zen.editor.clearNodeSelection();
      expect(zen.html()).toBe(fresh.html());
    }
  }
});
