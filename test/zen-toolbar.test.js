import {expect, test, vi} from 'vitest';
import {createZen} from './zen-fixture.js';
import {click, fill, get, until} from './user.js';

const withToolbar = (value = '', start = 0, end = start) =>
  createZen(value, start, end, {toolbar: true});

const toolbarElement = (window) => window.document.querySelector('#zen-selection-toolbar');
const LINK = 'Link to a note, file or web address';
const popup = (window) => window.document.querySelector('#zen-link-popup');

async function shown(window) {
  const element = toolbarElement(window);
  await until(() => expect(element.hidden).toBe(false));
  return element;
}

function submitLink(window, url) {
  const input = window.document.querySelector('#zen-link-url');
  input.value = url;
  input
    .closest('form')
    .dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
}

// jsdom measures every box as zero; the layout inputs are explicit here.
function placeToolbar(
  window,
  {rect, boundary = 0, gap = 6, width = 200, height = 40, padding = 8},
) {
  const element = window.document.createElement('div');
  element.style.paddingLeft = `${padding}px`;
  Object.defineProperty(element, 'offsetWidth', {value: width, configurable: true});
  Object.defineProperty(element, 'offsetHeight', {value: height, configurable: true});
  window.document.body.append(element);
  window.VylkZenToolbar.placeNearSelection(window, element, rect, boundary, gap);
  return element.style;
}

// The browser puts the caret in the link before the click arrives, some frames after the
// last edit.
async function clickLink(window) {
  await new Promise((resolve) => window.setTimeout(resolve, 50));
  const link = window.document.querySelector('.zen-md-link');
  window.getSelection().collapse(link.firstChild, 1);
  link.dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true}));
}

test('the toolbar offers AI for a selection, and only where AI is available', async () => {
  const labels = (bar) => [...bar.querySelectorAll('button:not([hidden])')].map(({title}) => title);
  const without = labels(await shown(withToolbar('Hello world', 0, 5).window));
  expect(without).toHaveLength(13);
  expect(without).not.toContain('Use AI');

  const useAI = vi.fn();
  const {window, key} = createZen('Hello world', 0, 5, {toolbar: true, useAI});
  const bar = await shown(window);
  expect(labels(bar)).toEqual(['Use AI', ...without]);
  key('F10', {altKey: true});
  expect(window.document.activeElement).toBe(get(bar, 'button', 'Use AI'));
  await click(window.document.activeElement);
  expect(useAI).toHaveBeenCalledOnce();
  expect(bar.hidden).toBe(true);
});

test('the toolbar marks the quote and the list that the selection is in', async () => {
  const pressed = async (source, text = source) => {
    const start = source.indexOf(text);
    const {window} = withToolbar(source, start, start + text.length);
    const bar = await shown(window);
    return [...bar.querySelectorAll('[aria-pressed="true"]')].map((button) => button.title);
  };
  expect(await pressed('text')).toEqual([]);
  expect(await pressed('> text', 'text')).toEqual(['Quote']);
  expect(await pressed('> - text', 'text')).toEqual(['Quote', 'Bulleted list']);
  expect(await pressed('1. text', 'text')).toEqual(['Numbered list']);
  expect(await pressed('- [ ] text', 'text')).toEqual(['Checklist']);
  expect(await pressed('- a\n- b', 'a\n- b')).toEqual(['Bulleted list']);
  expect(await pressed('- a\n\nb', 'a\n\nb')).toEqual([]);
  // In a callout the button makes a quote.
  expect(await pressed('> [!TIP]\n> text', 'text')).toEqual([]);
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

test('a new link takes only the selected text out of formatted text', () => {
  const linked = (marked) => {
    const [before, text, after] = marked.split('¦');
    const open = () =>
      withToolbar(before + text + after, before.length, before.length + text.length);
    const {editor, toolbar, type, window} = open();
    toolbar.format('link');
    submitLink(window, '/d');
    type('!');
    const pasted = open();
    pasted.editor.pasteLink(pasted.editor.selection(), 'https://a.test');
    pasted.type('!');
    expect(pasted.editor.value).toBe(editor.value.replace('/d', 'https://a.test'));
    return editor.value;
  };
  expect(linked('**bold ¦old¦ text** x')).toBe('**bold [old](/d)! text** x');
  expect(linked('a **b *c ¦d¦ e* f**')).toBe('a **b *c [d](/d)! e* f**');
  expect(linked('a ¦b **bo¦ld** x')).toBe('a [b **bo**](/d)!**ld** x');
  expect(linked('a **bo¦ld** x¦ y')).toBe('a **bo**[**ld** x](/d)! y');
  // Between the link and other text, a mark would show.
  expect(linked('x**¦bold¦ old**')).toBe('x[**bold**](/d)! **old**');
  expect(linked('**20 ¦min¦**.')).toBe('**20** [**min**](/d)!.');
});

test('block buttons convert the selected lines', () => {
  const {editor, toolbar} = withToolbar('item', 0, 0);
  toolbar.format('bullet');
  expect(editor.value).toBe('- item');
  toolbar.format('bullet');
  expect(editor.value).toBe('item');
  editor.setValue('first\nsecond', 0, 12);
  toolbar.format('codeblock');
  expect(editor.value).toBe('```\nfirst\nsecond\n```');
});

// Opens the Text style list and returns it.
async function textStyles(window) {
  await click(get(await shown(window), 'button', 'Text style'));
  return get(window.document, 'menu', 'Text style');
}

const selectedText = (editor) => {
  const {start, end} = editor.selection();
  return editor.visibleTextBetween(start, end);
};

const ticked = (menu) =>
  [...menu.querySelectorAll('[aria-checked="true"]')].map((item) => item.textContent);

test('the text style list shows the current style and changes it, keeping the selection', async () => {
  const {editor, window, key} = withToolbar('one **two** three', 6, 9);
  let menu = await textStyles(window);
  expect([...menu.querySelectorAll('button')].map((item) => item.textContent)).toEqual([
    'Text',
    'Heading 1',
    'Heading 2',
    'Heading 3',
  ]);
  expect(ticked(menu)).toEqual(['Text']);
  await click(get(menu, 'menuitemradio', 'Heading 2'));
  expect(editor.value).toBe('## one **two** three');
  expect(selectedText(editor)).toBe('two');
  expect(window.document.activeElement).toBe(editor.element);

  // The ticked row changes nothing; Text turns the heading back.
  menu = await textStyles(window);
  expect(ticked(menu)).toEqual(['Heading 2']);
  await click(get(menu, 'menuitemradio', 'Heading 2'));
  expect(editor.value).toBe('## one **two** three');
  menu = await textStyles(window);
  await click(get(menu, 'menuitemradio', 'Text'));
  expect(editor.value).toBe('one **two** three');
  expect(selectedText(editor)).toBe('two');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('## one **two** three');
});

test('a text style applies to every selected paragraph and to no empty line', async () => {
  const {editor, window} = withToolbar('one\n\n# two', 1, 9);
  let menu = await textStyles(window);
  expect(ticked(menu)).toEqual([]);
  await click(get(menu, 'menuitemradio', 'Heading 1'));
  expect(editor.value).toBe('# one\n\n# two');
  expect(editor.selection()).toMatchObject({start: 3, end: 11});
  menu = await textStyles(window);
  expect(ticked(menu)).toEqual(['Heading 1']);
});

test('Escape closes the text style list and leaves the toolbar on the selection', async () => {
  const {editor, window, key} = withToolbar('one', 0, 3);
  const menu = await textStyles(window);
  window.document.dispatchEvent(new window.Event('selectionchange'));
  await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
  expect(toolbarElement(window).hidden).toBe(false);
  menu
    .querySelector('button')
    .dispatchEvent(
      new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}),
    );
  expect(menu.hidden).toBe(true);
  expect(editor.selection()).toMatchObject({start: 0, end: 3});
  expect((await shown(window)).hidden).toBe(false);
  key('Escape');
  expect(toolbarElement(window).hidden).toBe(true);
});

test('block buttons are off where they cannot apply', async () => {
  const {editor, window} = withToolbar('```\ncode\n```\n\ntext', 4, 8);
  expect(get(await shown(window), 'button', 'Text style').disabled).toBe(true);
  expect(get(toolbarElement(window), 'button', 'Quote').disabled).toBe(true);
  editor.setSelection(14, 18);
  await until(() =>
    expect(get(toolbarElement(window), 'button', 'Text style').disabled).toBe(false),
  );
});

test('the selection toolbar formats, undoes, and edits or removes a link', async () => {
  const {editor, window, key} = withToolbar('Hello world', 0, 5);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Bold'));
  expect(editor.value).toBe('**Hello** world');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('Hello world');

  editor.setSelection(0, 5);
  const current = await shown(window);
  expect(get(current, 'button', 'Link').disabled).toBe(false);
  await click(get(current, 'button', 'Link'));
  expect(popup(window).hidden).toBe(false);
  fill(get(window.document, 'combobox', LINK), 'https://example.com/a(b)');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Hello](https://example.com/a\\(b\\)) world');
  expect(window.document.querySelector('.zen-md-link').textContent).toBe('Hello');
  expect(window.document.querySelector('#editor').textContent).toBe('Hello world');

  await clickLink(window);
  await click(get(await shown(window), 'button', 'Edit link'));
  expect(get(window.document, 'combobox', LINK).value).toBe('https://example.com/a(b)');
  fill(get(window.document, 'combobox', LINK), '/updated');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Hello](/updated) world');

  await clickLink(window);
  await click(get(await shown(window), 'button', 'Edit link'));
  fill(get(window.document, 'combobox', LINK), '');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('Hello world');
});

test('the link button is highlighted for a selection inside one link', async () => {
  const link = async (source, text) => {
    const start = source.indexOf(text);
    const {window} = withToolbar(source, start, start + text.length);
    const button = (await shown(window)).querySelector('[data-zen-format="link"]');
    return [button.title, button.classList.contains('is-active')];
  };
  const edit = ['Edit link', true];
  expect(await link('[text](/a) b', 'text')).toEqual(edit);
  expect(await link('[text](/a) b', 'ex')).toEqual(edit);
  expect(await link('**[text](/a)** b', 'text')).toEqual(edit);
  expect(await link('**[text](/a)** b', '**[text](/a)**')).toEqual(edit);
  expect(await link('[**text**](/a) b', 'text')).toEqual(edit);
  expect(await link('| [text](/a) | b |\n| --- | --- |\n| c | d |', 'text')).toEqual(edit);
  expect(await link('[text](/a) b', 'b')).toEqual(['Link', false]);
  const across = 'Select text on one line, outside other links';
  expect(await link('[text](/a) b', '[text](/a) b')).toEqual([across, false]);
  expect(await link('[a](/a)[b](/b)', '[a](/a)[b](/b)')).toEqual([across, false]);
});

test('the link button edits a bold link and keeps it bold', async () => {
  const {editor, window} = withToolbar('**[text](/a)** b', 3, 7);
  await click(get(await shown(window), 'button', 'Edit link'));
  expect(get(window.document, 'combobox', LINK).value).toBe('/a');
  fill(get(window.document, 'combobox', LINK), '/c');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('**[text](/c)** b');
});

test('the link editor takes multi-word text and keeps it on save', async () => {
  const {editor, window} = withToolbar('[Hello](https://example.com) world');
  await clickLink(window);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Edit link'));
  const text = get(window.document, 'textbox', 'Link text');
  expect(text.value).toBe('Hello');
  fill(text, 'Multi word text');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Multi word text](https://example.com) world');
  expect(window.document.querySelector('.zen-md-link').textContent).toBe('Multi word text');
});

test('a new link takes its text from the link editor', async () => {
  const {editor, window} = withToolbar('Docs', 0, 4);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Link'));
  const text = get(window.document, 'textbox', 'Link text');
  expect(text.value).toBe('Docs');
  fill(text, 'Two words');
  fill(get(window.document, 'combobox', LINK), '/docs');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Two words](/docs)');
});

test('Link at a caret takes the word there, or adds a link of its own', async () => {
  const link = async (source, caret, text, url) => {
    const {editor, window, toolbar} = withToolbar(source, caret);
    toolbar.format('link');
    if (popup(window).hidden) return null;
    const field = get(window.document, 'textbox', 'Link text');
    const word = field.value;
    if (text !== null) fill(field, text);
    fill(get(window.document, 'combobox', LINK), url);
    await click(get(window.document, 'button', 'Apply link'));
    return [word, editor.value];
  };
  expect(await link('see the docs now', 9, null, '/d')).toEqual(['docs', 'see the [docs](/d) now']);
  expect(await link('**bold** x', 4, null, '/d')).toEqual(['bold', '[**bold**](/d) x']);
  expect(await link('a  b', 2, 'c', '/d')).toEqual(['', 'a [c](/d) b']);
  // Without a text the link shows its address.
  expect(await link('', 0, null, 'https://a.test')).toEqual([
    '',
    '[https://a.test](https://a.test)',
  ]);
  // It goes where typed text would, so beside bold text it is bold.
  expect(await link('**a.** x', 6, 'c', '/d')).toEqual(['', '**a.[c](/d)** x']);
  expect(await link('```\ncode\n```', 6, null, '/d')).toBeNull();
  expect(await link('a `code` b', 5, null, '/d')).toBeNull();
});

test('closing the link editor puts the caret back where it was', async () => {
  const {editor, window, toolbar} = withToolbar('see docs', 6);
  toolbar.format('link');
  popup(window).dispatchEvent(
    new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}),
  );
  expect(popup(window).hidden).toBe(true);
  expect(editor.selection()).toMatchObject({start: 6, end: 6});
});

test('editing only a link URL keeps its formatted label', async () => {
  const {editor, window} = withToolbar('[D**oc**s](/docs) world');
  await clickLink(window);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Edit link'));
  expect(get(window.document, 'textbox', 'Link text').value).toBe('Docs');
  fill(get(window.document, 'combobox', LINK), '/new');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[D**oc**s](/new) world');
});

test('the link editor refuses empty text and unlinks to the typed text', async () => {
  const {editor, window} = withToolbar('[Hello](https://example.com) world');
  await clickLink(window);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Edit link'));
  const text = get(window.document, 'textbox', 'Link text');
  fill(text, '   ');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('[Hello](https://example.com) world');
  expect(window.document.querySelector('#zen-link-error').hidden).toBe(false);

  fill(text, 'Two words');
  fill(get(window.document, 'combobox', LINK), '');
  await click(get(window.document, 'button', 'Apply link'));
  expect(editor.value).toBe('Two words world');
});

test('the keyboard toolbar announces mixed styles and restores a backward selection', async () => {
  const {editor, element, window, key} = withToolbar('**bold** plain');
  editor.setSelection(2, 13, 'backward');
  const bar = await shown(window);
  expect(get(bar, 'button', 'Bold').getAttribute('aria-pressed')).toBe('mixed');

  key('F10', {altKey: true});
  expect(window.document.activeElement.closest('#zen-selection-toolbar')).not.toBeNull();
  key('Escape');
  expect(window.document.activeElement).toBe(element);
  expect(editor.selection()).toMatchObject({start: 2, end: 13, direction: 'backward'});
});

test('the touch toolbar bolds part of a link label and opens its URL editor', async () => {
  const {editor, window} = withToolbar('[Docs](/docs)');
  editor.setSelection(2, 4, 'backward');
  const bar = await shown(window);
  await click(get(bar, 'button', 'Bold'));
  expect(editor.value).toBe('[D**oc**s](/docs)');
  expect(window.document.querySelector('.zen-md-link strong').textContent).toBe('oc');

  await click(get(await shown(window), 'button', 'Edit link'));
  expect(window.document.activeElement).toBe(window.document.querySelector('#zen-link-url'));
  window.document
    .querySelector('#editor')
    .dispatchEvent(new window.MouseEvent('pointerdown', {bubbles: true}));
  expect(popup(window).hidden).toBe(true);
  expect(editor.value).toBe('[D**oc**s](/docs)');
});

test('clicking away cancels a URL draft without changing the link', async () => {
  const {editor, window} = withToolbar('[Hello](https://example.com) world');
  await clickLink(window);
  const bar = await shown(window);
  await click(get(bar, 'button', 'Edit link'));
  const input = get(window.document, 'combobox', LINK);
  expect(input.value).toBe('https://example.com');
  fill(input, '/discard-me');
  window.document
    .querySelector('#editor')
    .dispatchEvent(new window.MouseEvent('pointerdown', {bubbles: true}));
  expect(popup(window).hidden).toBe(true);
  expect(editor.value).toBe('[Hello](https://example.com) world');
});

test('hide and destroy remove the toolbar', () => {
  const {toolbar, window} = withToolbar();
  toolbar.hide();
  expect(window.document.querySelector('#zen-selection-toolbar').hidden).toBe(true);
  toolbar.destroy();
  expect(window.document.querySelector('#zen-selection-toolbar')).toBeNull();
});

test('the toolbar sits above the selection with its gap', () => {
  const {window} = createZen('');
  const style = placeToolbar(window, {
    rect: {left: 300, top: 400, right: 500, bottom: 420, width: 200, height: 20},
  });
  expect(style.left).toBe('300px');
  expect(style.top).toBe('354px');
});

test('the toolbar flips below the selection when room above runs out', () => {
  const {window} = createZen('');
  const style = placeToolbar(window, {
    rect: {left: 300, top: 20, right: 500, bottom: 40, width: 200, height: 20},
  });
  expect(style.top).toBe('46px');
});

test('the toolbar flips below a selection that sits under the top boundary', () => {
  const {window} = createZen('');
  const style = placeToolbar(window, {
    boundary: 200,
    rect: {left: 300, top: 180, right: 500, bottom: 200, width: 200, height: 20},
  });
  expect(style.top).toBe('206px');
});

test('the toolbar stays inside the visual viewport with its gutter', () => {
  const {window} = createZen('');
  const left = placeToolbar(window, {
    rect: {left: -100, top: 400, right: -80, bottom: 420, width: 20, height: 20},
  });
  expect(left.left).toBe('8px');
  const right = placeToolbar(window, {
    rect: {left: 1000, top: 400, right: 1020, bottom: 420, width: 20, height: 20},
  });
  expect(right.left).toBe('816px');
});

test('the toolbar honours visual viewport offsets from zoom and the keyboard', () => {
  const {window} = createZen('');
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: {offsetLeft: 100, offsetTop: 50, width: 300, height: 200},
  });
  const style = placeToolbar(window, {
    rect: {left: 0, top: 300, right: 20, bottom: 320, width: 20, height: 20},
  });
  expect(style.left).toBe('108px');
  expect(style.top).toBe('202px');
});

test('on a touch screen the toolbar docks above the keyboard, clear of the selection', async () => {
  const {editor, window} = createZen('Hello world', 0, 0, {toolbar: true, coarse: true});
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: {offsetLeft: 0, offsetTop: 20, width: 400, height: 300},
  });
  editor.setSelection(0, 5);
  window.document.dispatchEvent(new window.Event('selectionchange'));
  const docked = await shown(window);
  expect(docked.classList).toContain('is-docked');
  expect(docked.style.bottom).toBe(`${window.innerHeight - 320}px`);
  expect([docked.style.top, docked.style.left]).toEqual(['', '']);

  const mouse = withToolbar('Hello world', 0, 5);
  mouse.window.document.dispatchEvent(new mouse.window.Event('selectionchange'));
  const floating = await shown(mouse.window);
  expect(floating.classList).not.toContain('is-docked');
  expect(floating.style.bottom).toBe('');
});

test('a typed domain or address links, and typing goes on after the link', () => {
  for (const [typed, href] of [
    ['example.com/docs', 'https://example.com/docs'],
    ['me@example.com', 'mailto:me@example.com'],
  ]) {
    const {editor, toolbar, type, window} = withToolbar('Read docs today', 5, 9);
    toolbar.format('link');
    submitLink(window, typed);
    expect(editor.value).toBe(`Read [docs](${href}) today`);
    expect(popup(window).hidden).toBe(true);
    type(' now');
    expect(editor.value).toBe(`Read [docs](${href}) now today`);
  }
});

test('formatting is off for a selection of code only', async () => {
  const buttons = async (value, start, end) => {
    const bar = await shown(withToolbar(value, start, end).window);
    return ['Bold', 'Inline code', 'Link'].map((name) => get(bar, 'button', name).disabled);
  };
  expect(await buttons('```\nlet x\n```', 4, 9)).toEqual([true, true, true]);
  expect(await buttons('```\nlet x\n```\n\ntext', 4, 19)).toEqual([false, false, true]);
});
