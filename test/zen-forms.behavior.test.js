import {readFileSync} from 'node:fs';
import {expect, test} from 'vitest';
import {createMarked, createZen, readMarked} from './zen-fixture.js';

// Markdown that Rich edits in another form than it is written in. `¦` is the caret.

const {VylkZenForms: forms} = createZen().editor.element.ownerDocument.defaultView;
const rich = (note) => forms.toRich(note)?.text ?? null;

test('a note opens in Rich with one form of each block', () => {
  for (const [note, text] of [
    ['a\n===\nb', '# a\nb'],
    ['> a\n> ---\n> b', '> ## a\n> b'],
    ['- a\n  ---\n- b', '- \n  ## a\n- b'],
    ['a\n\n    b\n\n      c\n\nd', 'a\n\n```\nb\n\n  c\n```\n\nd'],
    ['> a\n>\n>     b', '> a\n>\n> ```\n> b\n> ```'],
    ['a\n\n    ```\n    b', 'a\n\n````\n```\nb\n````'],
    ['- # a\n- > b\n  > c', '- \n  # a\n- \n  > b\n  > c'],
    ['- | a | b |\n  | --- | --- |\n- c', '- \n  | a | b |\n  | --- | --- |\n- c'],
    ['1. ```\n   a\n   ```', '1. \n   ```\n   a\n   ```'],
    ['a\n$$x^2$$\nb', 'a\n```math\nx^2\n```\nb'],
    ['> $$\n>   x\n>\n> y\n> $$', '> ```math\n>   x\n>\n> y\n> ```'],
    ['- $$ x\n  y $$\n- b', '- \n  ```math\n  x\n  y\n  ```\n- b'],
    ['- # a\n- $$x$$ b', '- \n  # a\n- $$x$$ b'],
    ['- # a\n- $$ $$', '- \n  # a\n- $$ $$'],
    ['- # a\n- $$b\n- c$$', '- \n  # a\n- $$b\n- c$$'],
    ['- - a\n  - b', '- \n  - a\n  - b'],
    ['a\n- # b\nc', 'a\n\n- \n  # b\n\nc'],
    ['[a][i] **[b][]** ![c][I]\n\n[i]: /u "t"\n[b]: /v', '[a](/u "t") **[b](/v)** ![c](/u "t")'],
    ['- [a]\n\n[a]: /u\n\nb', '- [a](/u)\n\nb'],
  ])
    expect(rich(note), note).toBe(text);
});

test('a note stays as written where Rich edits it so, or no other form reads the same', () => {
  for (const note of [
    'a\n\n- b\n  - c\n\n> d\n\n```\n    e\n```',
    'a\n-',
    'a\nb\n===',
    'a #\n===',
    '---\na: b\n---\n\nc',
    'a\n    b',
    '- [ ] > a',
    '$$\nx',
    '$$x$$ y',
    '$$ $$',
    '```\n$$x$$\n```',
    '`[a][i]`\n\n[i]: /u',
    '[i]: /u',
    'a[^1]\n\n[^1]: b',
    '[i]: /u\n    [i]',
  ])
    expect(rich(note), note).toBeNull();
  // One block that stays leaves the others their form, and the definition it names.
  expect(rich('a\nb\n===\n\nc\n===')).toBe('a\nb\n===\n\n# c');
  expect(rich('a\n===\n\n[i]: /u')).toBe('# a\n\n[i]: /u');
  expect(rich('[a][i] b[^1]\n\n[i]: /u\n[^1]: c')).toBe('[a](/u) b[^1]\n\n[^1]: c');
  // One that no link used, or that another of its name comes before, stays too.
  expect(rich('[a][I  j]\n\n[i j]: /u\n[k]: /v')).toBe('[a](/u)\n\n[k]: /v');
  expect(rich('[a][i]\n\n[i]: /u\n[i]: /v\n[i]: /u')).toBe('[a](/u)\n\n[i]: /v');
  expect(rich('[a][i]\n\n[b\nc][i]\n\n[i]: /u')).toBe('[a](/u)\n\n[b\nc][i]\n\n[i]: /u');
});

test('a place in the note is found in Rich and back', () => {
  const both = (marked) => {
    const offset = marked.indexOf('¦');
    const {text, source, inRich, inNote} = forms.toRich(marked.replace('¦', ''));
    const put = (value, at) => `${value.slice(0, at)}¦${value.slice(at)}`;
    return [put(text, inRich(offset)), put(source, inNote(inRich(offset)))];
  };
  expect(both('a¦b\n===\nc')).toEqual(['# a¦b\nc', 'a¦b\n===\nc']);
  expect(both('$$ a¦b $$\nc')).toEqual(['```math\na¦b\n```\nc', '$$ a¦b $$\nc']);
  expect(both('ab\n==¦=\nc')).toEqual(['# ab¦\nc', 'ab¦\n===\nc']);
  expect(both('ab\n===\nc¦')).toEqual(['# ab\nc¦', 'ab\n===\nc¦']);
  expect(both('- > a¦b')).toEqual(['- \n  > a¦b', '- > a¦b']);
  expect(both('a\n\n    b¦')).toEqual(['a\n\n```\nb¦\n```', 'a\n\n    b¦']);
  const link = '\n\n[i]: /user';
  expect(both(`[a¦][i] b${link}`)).toEqual(['[a¦](/user) b', `[a¦][i] b${link}`]);
  expect(both(`[a][¦i] b${link}`)).toEqual(['[a](/user)¦ b', `[a][i]¦ b${link}`]);
  expect(both(`[a][i] ¦b${link}`)).toEqual(['[a](/user) ¦b', `[a][i] ¦b${link}`]);
  expect(both(`[a][i] [b][i] ¦c${link}`)).toEqual([
    '[a](/user) [b](/user) ¦c',
    `[a][i] [b][i] ¦c${link}`,
  ]);
  const {text, inNote} = forms.toRich(`[a][i] b${link}`);
  expect(inNote(text.indexOf('user'))).toBe('[a]'.length);
});

function openNote(marked) {
  const window = createZen().editor.element.ownerDocument.defaultView;
  const {document} = window;
  document.body.insertAdjacentHTML(
    'beforeend',
    '<textarea id="note-content"></textarea><div id="zen-source-editor"></div>',
  );
  const adapter = new URL('../internal/web/static/js/editor/source-adapter.js', import.meta.url);
  window.eval(readFileSync(adapter, 'utf8'));
  const source = window.VylkEditorSource.create({
    document,
    onInput() {},
    onLengthChange() {},
    window,
  });
  const offset = marked.indexOf('¦');
  source.setValue(marked.replace('¦', ''), offset);
  source.activateZen();
  return {source, zen: source.zenEditor()};
}

const put = ({source}) => {
  const {start} = source.selection();
  return `${source.value().slice(0, start)}¦${source.value().slice(start)}`;
};

test('a note keeps its form until its first edit in Rich, and again when that is undone', () => {
  const note = 'a¦b\n===\n\n- > c';
  const {source, zen} = openNote(note);
  expect(readMarked({editor: zen})).toBe('# a¦b\n\n- \n  > c');
  expect(source.value()).toBe('ab\n===\n\n- > c');
  expect(source.editedText()).toBe('# ab\n\n- \n  > c');

  source.deactivateZen();
  expect(put({source})).toBe(note);
  source.activateZen();
  source.resumeZenWriting();
  expect(readMarked({editor: zen})).toBe('# a¦b\n\n- \n  > c');

  const {Event} = zen.element.ownerDocument.defaultView;
  const typed = new Event('beforeinput', {bubbles: true, cancelable: true});
  zen.element.dispatchEvent(Object.assign(typed, {inputType: 'insertText', data: 'x'}));
  expect(source.value()).toBe('# axb\n\n- \n  > c');
  zen.undo();
  expect(source.value()).toBe('ab\n===\n\n- > c');
  zen.redo();
  source.deactivateZen();
  expect(put({source})).toBe('# ax¦b\n\n- \n  > c');
});

test('a note edited in Source opens in Rich in the forms it has then', () => {
  const {source, zen} = openNote('¦a');
  source.deactivateZen();
  source.textarea.value = 'a\n===';
  source.textarea.setSelectionRange(1, 1);
  source.activateZen();
  expect(readMarked({editor: zen})).toBe('# a¦');
  expect(source.value()).toBe('a\n===');
  source.setValue('b', 1);
  expect(source.value()).toBe('b');
});

test('pasted Markdown takes the forms Rich edits, but not in code', () => {
  const pasted = (marked, text) => {
    const zen = createMarked(marked);
    zen.paste(text);
    const after = readMarked(zen);
    zen.editor.undo();
    expect(readMarked(zen), 'undone').toBe(marked);
    return after;
  };
  expect(pasted('¦', '- # a')).toBe('- \n  # a¦');
  expect(pasted('a¦', '- # b\n- c')).toBe('a\n\n- \n  # b\n- c¦');
  expect(pasted('```\na¦\n```', '    b\n    c')).toBe('```\na    b\n    c¦\n```');
  // A list with other blocks in it goes on from the items around it.
  expect(pasted('- a\n- ¦', '- # b\n- c')).toBe('- a\n- \n  # b\n- c¦');
  expect(pasted('- a¦\n- z', '- # b\n- c')).toBe('- a\n- \n  # b\n- c¦\n- z');
  expect(pasted('- a\n- ¦', '  - b\n  - c')).toBe('- a\n- b\n- c¦');
  expect(pasted('1. ¦\n2. z', '1. > b\n2. c')).toBe('1. \n   > b\n2. c¦\n3. z');
});

test('a block pasted in front of text goes above it, and over text in its place', () => {
  const pasted = (marked, text) => {
    const zen = createMarked(marked);
    zen.paste(text);
    return readMarked(zen);
  };
  expect(pasted('- ¦a', '# b')).toBe('# b¦\n\n- a');
  expect(pasted('- x\n- ¦a\n  - y', '> b\n> c')).toBe('- x\n\n> b\n> c¦\n\n- a\n  - y');
  expect(pasted('# ¦a', '- b\n- c')).toBe('- b\n- c¦\n\n# a');
  expect(pasted('- ¦a', '- # b\n- c')).toBe('- \n  # b\n- c¦\n- a');
  expect(pasted('¦a', '> b\n> c')).toBe('> b\n> c¦\n\na');
  expect(pasted('- ¦a¦', '# b')).toBe('# b¦');
  expect(pasted('- ¦a¦\n- z', '1. b')).toBe('1. b¦\n- z');
});
