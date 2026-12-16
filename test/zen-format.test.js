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

test('a space typed in a pending mark never shows its syntax', () => {
  for (const [kind, result] of [
    ['strong', '**ab cd** '],
    ['em', '*ab cd* '],
    ['del', '~~ab cd~~ '],
  ]) {
    const {editor, element, type} = createZen();
    editor.togglePendingFormat(kind);
    for (const character of 'ab cd ') {
      type(character);
      expect(element.textContent, `${kind} after ${JSON.stringify(editor.value)}`).toBe(
        'ab cd '.slice(0, element.textContent.length),
      );
    }
    expect(editor.value).toBe(result);
  }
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

test('typing between pretyped delimiters stays in the mark until the caret moves', () => {
  for (const [marker, content, kind] of [
    ['**', 'two words', 'strong'],
    ['*', 'italic', 'em'],
    ['~~', 'strike', 's'],
    ['`', '[x](/url)', 'code'],
  ]) {
    const source = 'Say ' + marker.repeat(2);
    const inside = source.length - marker.length;
    const {editor, element, type, key} = createZen(source, inside, inside);
    type(content);
    expect(element.textContent).toBe('Say ' + content);
    expect(element.querySelector(kind).textContent).toBe(content);

    // Moving the caret ends the mark before this keystroke.
    key('ArrowRight');
    type('!');
    expect(editor.value).toBe('Say ' + marker + content + marker + '!');
  }
});

test('editing inside a rendered code span keeps its source syntax', () => {
  const source = '# Heading\n> A quote with **bold**, *italic*, ~~removed~~, and `code`';
  const {editor, element, type, key} = createZen(source, 0, 0);
  expect(element.querySelector('h1').textContent).toBe('Heading');
  expect(element.querySelector('blockquote').textContent).toContain('A quote with');
  expect(element.querySelector('strong').textContent).toBe('bold');
  expect(element.querySelector('em').textContent).toBe('italic');
  expect(element.querySelector('s').textContent).toBe('removed');
  expect(element.querySelector('code').textContent).toBe('code');

  const beforeE = editor.value.indexOf('code') + 3;
  editor.setSelection(beforeE, beforeE);
  type('!');
  expect(element.querySelector('code').textContent).toBe('cod!e');
  key('z', {ctrlKey: true});
  expect(element.querySelector('code').textContent).toBe('code');

  // A caret at the line's visible end inserts after the hidden closing marker.
  key('ArrowRight');
  editor.setSelection(editor.value.length, editor.value.length);
  type('!');
  expect(element.querySelector('code').textContent).toBe('code');
  expect(editor.value).toBe(`${source}!`);
});

test('moving the caret ends a pending mark', () => {
  const {editor, type, key} = createZen('**bold** x', 4, 6);
  type('ld');
  key('ArrowRight');
  type('!');
  expect(editor.value).toBe('**bold**! x');
});

test('an arrow key ends a pending mark even where the caret cannot move', () => {
  const {editor, type, key} = createZen('Say ', 4, 4);
  editor.togglePendingFormat('strong');
  key('ArrowRight');
  type('hi');
  expect(editor.value).toBe('Say hi');
});

test('pasted Markdown takes the forms Rich renders, as Preview does', () => {
  const {editor, element, paste} = createZen('');
  paste(
    'Title\n=====\n\nSub\n---\n\n    const x = 1;\n\nSee <https://a.example> and https://b.example/x.',
  );
  expect(editor.value).toBe(
    '# Title\n\n## Sub\n\n```\nconst x = 1;\n```\n\nSee <https://a.example> and https://b.example/x.',
  );
  expect(element.querySelector('h1')?.textContent).toBe('Title');
  expect(
    [...element.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]),
  ).toEqual([
    ['https://a.example', 'https://a.example'],
    ['https://b.example/x', 'https://b.example/x'],
  ]);
  expect(element.textContent).not.toContain('<https');
});
