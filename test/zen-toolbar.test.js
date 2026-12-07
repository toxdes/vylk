import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const withToolbar = (value = '', start = 0, end = start) =>
  createZen(value, start, end, {toolbar: true});

function submitLink(window, url) {
  const input = window.document.querySelector('#zen-link-url');
  input.value = url;
  input
    .closest('form')
    .dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
}

test('the toolbar offers formatting and blocks, and no AI action', () => {
  const {window} = withToolbar();
  const labels = [...window.document.querySelectorAll('#zen-selection-toolbar button')].map(
    (button) => button.getAttribute('aria-label') || button.textContent.trim(),
  );
  expect(labels).toHaveLength(13);
  expect(labels.join(' ')).not.toMatch(/\bAI\b/i);
});

test('bold toggles a selection on and off, one undo step each', () => {
  const {editor, toolbar} = withToolbar('Hello world', 0, 5);
  toolbar.format('bold');
  expect(editor.value).toBe('**Hello** world');
  editor.setSelection(2, 7);
  toolbar.format('bold');
  expect(editor.value).toBe('Hello world');
  editor.undo();
  expect(editor.value).toBe('**Hello** world');
});

test('each mark wraps a selection, and wrappers unwrap on a second use', () => {
  const {editor, toolbar} = withToolbar();
  for (const [type, expected] of [
    ['italic', '*Docs*'],
    ['strike', '~~Docs~~'],
    ['underline', '<u>Docs</u>'],
    ['code', '`Docs`'],
  ]) {
    editor.setValue('Docs', 0, 4);
    toolbar.format(type);
    expect(editor.value).toBe(expected);
  }
  editor.setSelection(1, 5);
  toolbar.format('code');
  expect(editor.value).toBe('Docs');
});

test('a mark toggled at the caret applies to typed text', () => {
  const {editor, toolbar, type} = withToolbar();
  toolbar.format('bold');
  type('word');
  toolbar.format('bold');
  type('!');
  expect(editor.value).toBe('**word**!');
});

test('a new link wraps plain text or whole format tokens', () => {
  const {editor, toolbar, window} = withToolbar('Docs', 0, 4);
  toolbar.format('link');
  submitLink(window, '/docs');
  expect(editor.value).toBe('[Docs](/docs)');
  editor.setValue('**Docs**', 2, 6);
  toolbar.format('link');
  submitLink(window, '/docs');
  expect(editor.value).toBe('[**Docs**](/docs)');
});

test('block buttons convert the selected lines', () => {
  const {editor, toolbar} = withToolbar('item', 0, 0);
  toolbar.format('bullet');
  expect(editor.value).toBe('- item');
  toolbar.format('paragraph');
  expect(editor.value).toBe('item');
  editor.setValue('first\nsecond', 0, 12);
  toolbar.format('codeblock');
  expect(editor.value).toBe('```\nfirst\nsecond\n```');
});

test('hide and destroy remove the toolbar', () => {
  const {toolbar, window} = withToolbar();
  toolbar.hide();
  expect(window.document.querySelector('#zen-selection-toolbar').hidden).toBe(true);
  toolbar.destroy();
  expect(window.document.querySelector('#zen-selection-toolbar')).toBeNull();
});
