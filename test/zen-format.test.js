import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

test('marks render as semantic elements, and code spans stay literal', () => {
  const {element, editor} = createZen('**b** *i* ~~s~~ `c` <u>u</u>');
  for (const selector of ['strong', 'em', 's', 'code', 'u'])
    expect(element.querySelector(selector)).not.toBeNull();
  editor.setValue('`code **stars**`');
  expect(element.querySelector('code').textContent).toBe('code **stars**');
  expect(element.querySelector('strong')).toBeNull();
  editor.setValue('abc **bold*');
  expect(element.querySelector('em')).toBeNull();
});

test('inline code and underline shortcuts toggle their wrappers', () => {
  const {editor, key} = createZen('`Docs`', 1, 5);
  key('e', {ctrlKey: true});
  expect(editor.value).toBe('Docs');
  editor.setValue('a`b', 0, 3);
  key('`', {ctrlKey: true});
  expect(editor.value).toBe('``a`b``');
  editor.setValue('<u>Docs</u>', 3, 7);
  key('u', {ctrlKey: true});
  expect(editor.value).toBe('Docs');
  editor.setValue('abc', 0, 3);
  key('U', {ctrlKey: true, shiftKey: true});
  expect(editor.value).toBe('abc');
});

test('a mark toggled at the caret applies to the text typed next', () => {
  const {editor, element, type} = createZen();
  editor.togglePendingFormat('strong');
  type('two words');
  editor.togglePendingFormat('strong');
  type('!');
  expect(editor.value).toBe('**two words**!');

  editor.setValue('');
  editor.togglePendingFormat('strong');
  editor.togglePendingFormat('em');
  type('ab');
  editor.togglePendingFormat('strong');
  type('c');
  const em = element.querySelector('em');
  expect(em.textContent).toBe('abc');
  expect(em.querySelector('strong').textContent).toBe('ab');
});

test('whitespace never opens a mark', () => {
  const {editor, type} = createZen('a', 1, 1);
  editor.togglePendingFormat('strong');
  type(' b');
  expect(editor.value).toBe('a **b**');
});

test('text typed over a selection keeps its marks', () => {
  const {editor, type} = createZen('a **bold** x', 4, 8);
  type('yz');
  expect(editor.value).toBe('a **yz** x');
  editor.setValue('`Docs` x', 1, 5);
  type('yz');
  expect(editor.value).toBe('`yz` x');
});

test('joining formatted lines merges matching wrappers', () => {
  const {editor, press} = createZen('**a**\n**b**', 6, 6);
  press('deleteContentBackward');
  expect(editor.value).toBe('**ab**');
});

test('a URL pasted over text links whole format tokens, but never code', () => {
  const {editor, paste} = createZen('a **bold** x', 4, 8);
  paste('https://example.com');
  expect(editor.value).toBe('a [**bold**](https://example.com) x');
  editor.setValue('`Docs` x', 1, 5);
  paste('https://example.com');
  expect(editor.value).toBe('`https://example.com` x');
});

test('clicking a link selects its label', () => {
  const {editor, element, window} = createZen('[one](/a) [two](/b)');
  element.querySelectorAll('a')[1].dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  expect(window.getSelection().toString()).toBe('two');
  expect(editor.linkAt(editor.selection().start)).not.toBeNull();
});

test('formatting several lines wraps each line', () => {
  const {editor} = createZen('Hello\nworld', 0, 11);
  const change = editor.inlineFormatChange(0, 11, 'strong');
  editor.replaceRange(change.start, change.end, change.inserted);
  expect(editor.value).toBe('**Hello**\n**world**');
  expect(editor.length).toBe(editor.value.length);
});

test('typing that completes a mark around the caret continues inside it', () => {
  const {editor, element, type} = createZen('Say **one __**', 11, 11);
  type('two');
  expect(editor.value).toBe('Say **one _two_**');
  expect(element.querySelector('strong em').textContent).toBe('two');
  editor.setValue('**bold** x', 8, 8);
  type('y');
  expect(editor.value).toBe('**bold**y x');
});

test('moving the caret ends a pending mark', () => {
  const {editor, type, key} = createZen('**bold** x', 4, 6);
  type('ld');
  key('ArrowRight');
  type('!');
  expect(editor.value).toBe('**bold**! x');
});
