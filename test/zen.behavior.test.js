// Zen writing-surface behaviour, ported from the browser specs.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, startServer} from './app-session.js';
import {chooseView, click, get, until} from './user.js';
import {createZen} from './zen-fixture.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

// jsdom does not turn key presses into beforeinput events, as a browser does.
const typeInto = (element, text) => {
  const window = element.ownerDocument.defaultView;
  for (const character of text) {
    const event = new window.Event('beforeinput', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'inputType', {value: 'insertText'});
    Object.defineProperty(event, 'data', {value: character});
    element.dispatchEvent(event);
  }
};

const newline = (element) => {
  const window = element.ownerDocument.defaultView;
  const event = new window.Event('beforeinput', {bubbles: true, cancelable: true});
  Object.defineProperty(event, 'inputType', {value: 'insertParagraph'});
  element.dispatchEvent(event);
};

const caret = (window, node, offset) =>
  window.getSelection().setBaseAndExtent(node, offset, node, offset);

async function openZen(document) {
  await chooseView(document, 'Rich');
  await click(get(document, 'button', 'Zen'));
  const zen = document.querySelector('#zen-source-editor');
  await until(() => expect(document.activeElement).toBe(zen));
  return zen;
}

const viewControl = (document, name) => get(document, 'button', name);

const lineElements = (zen) => [...zen.querySelectorAll('[data-zen-line]')];

test('Zen edits stay undoable across formatting and view switches', async () => {
  const session = await open(server);
  const {document} = session;
  const source = await newNote(document, 'Hello\nUnchanged');
  const zen = await openZen(document);

  const first = lineElements(zen)[0];
  caret(document.defaultView, first.firstChild, 'Hello'.length);
  typeInto(zen, '!');
  expect(zen.textContent).toBe('Hello!Unchanged');

  document.defaultView.getSelection().setBaseAndExtent(first.firstChild, 0, first.firstChild, 6);
  zen.dispatchEvent(
    new document.defaultView.KeyboardEvent('keydown', {
      key: 'b',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(zen.querySelector('strong').textContent).toBe('Hello!');

  await chooseView(document, 'Preview');
  await chooseView(document, 'Rich');
  await click(viewControl(document, 'Exit Zen mode'));
  expect(source.value).toBe('**Hello!**\nUnchanged');

  const again = await openZen(document);
  again.dispatchEvent(
    new document.defaultView.KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(lineElements(again)[0].textContent).toBe('Hello!');
  again.dispatchEvent(
    new document.defaultView.KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(lineElements(again)[0].textContent).toBe('Hello');
});

test('Zen restores a backward selection after Preview', async () => {
  const session = await open(server);
  const {document} = session;
  const paragraphs = Array.from(
    {length: 120},
    (_, index) =>
      `A deliberately long paragraph ${index} keeps the writing surface scrollable without changing its shape.`,
  );
  await newNote(document, paragraphs.join('\n\n'));
  const zen = await openZen(document);

  const line = lineElements(zen)[80];
  const {getSelection} = document.defaultView;
  getSelection().setBaseAndExtent(line.firstChild, 16, line.firstChild, 2);
  await chooseView(document, 'Preview');
  // A click in the preview moves the document selection there.
  getSelection().collapse(document.querySelector('#preview'), 0);
  await chooseView(document, 'Rich');
  await until(() => expect(document.activeElement).toBe(zen));
  const selection = getSelection();
  const anchorLine = selection.anchorNode.parentElement.closest('[data-zen-line]');
  expect([
    lineElements(zen).indexOf(anchorLine),
    lineElements(zen).indexOf(line),
    selection.anchorOffset,
    selection.focusOffset,
  ]).toEqual([80, 80, 16, 2]);
});

test('a caret inside a link URL enters Zen after the link', async () => {
  const session = await open(server);
  const {document} = session;
  const source = await newNote(document, '[Docs](/docs) tail');
  source.focus();
  source.setSelectionRange(9, 9);

  const zen = await openZen(document);
  typeInto(zen, '!');
  await click(viewControl(document, 'Exit Zen mode'));
  await chooseView(document, 'Markdown');
  expect(source.value).toBe('[Docs](/docs)! tail');
});

test('Zen exposes which writing view is active and returns focus on exit', async () => {
  const session = await open(server, {preferences: {zenWordCount: true}});
  const {document} = session;
  await newNote(document, 'A page');
  await openZen(document);

  const wordCount = document.querySelector('#zen-word-count');
  expect(wordCount.textContent).toMatch(/^\d+ words$/);
  expect(wordCount.hidden).toBe(false);

  const controls = document.querySelector('.zen-controls');
  const pressed = () =>
    [...controls.querySelectorAll('.view-switch [aria-pressed="true"]')].map(
      (option) => option.ariaLabel,
    );
  expect(pressed()).toEqual(['Rich']);

  await chooseView(document, 'Preview');
  expect(pressed()).toEqual(['Preview']);

  await click(viewControl(document, 'Exit Zen mode'));
  await until(() =>
    expect(document.querySelector('#editor').classList.contains('zen-mode')).toBe(false),
  );
  // Leaving Zen keeps the view it wrapped.
  expect(document.activeElement).toBe(document.querySelector('#preview'));
});

test('Zen preview parses Markdown in a worker, not on the main thread', async () => {
  const workerMessages = [];
  const workerHandlers = new Map();
  class PreviewWorker {
    constructor() {
      this.messages = workerMessages;
    }
    addEventListener(type, handler) {
      workerHandlers.set(type, handler);
    }
    postMessage(message) {
      workerMessages.push(message);
      queueMicrotask(() =>
        workerHandlers.get('message')?.({
          data: {
            id: message.id,
            html: '<p>Rendered away from the typing thread</p>',
            incrementalSafe: false,
          },
        }),
      );
    }
    terminate() {}
  }

  let parses = 0;
  const session = await open(server, {
    setupWindow: (window) => {
      window.Worker = PreviewWorker;
    },
  });
  const {document} = session;
  const marked = session.app.window.marked;
  session.app.window.marked = {
    ...marked,
    parse: (...args) => {
      parses++;
      return marked.parse(...args);
    },
  };
  await newNote(document, 'A page');
  const zen = await openZen(document);
  newline(zen);
  newline(zen);
  typeInto(zen, 'Rendered away from the typing thread');

  await chooseView(document, 'Preview');
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.textContent).toBe('Rendered away from the typing thread'));
  expect(preview.hasAttribute('aria-busy')).toBe(false);
  expect(parses).toBe(0);
  expect(workerMessages.at(-1).source).toContain('Rendered away from the typing thread');
});

test('Backspace before a link deletes a visible character and Enter splits it', () => {
  const {editor, press, key} = createZen('x[Docs](/docs)y');
  editor.setSelection(2);
  press('deleteContentBackward');
  expect(editor.value).toBe('[Docs](/docs)y');
  key('z', {ctrlKey: true});
  editor.setSelection(4);
  press('insertParagraph');
  expect(editor.value).toBe('x[Do](/docs)\n\n[cs](/docs)y');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('x[Docs](/docs)y');
});

test('undo restores a backward selection after bolding part of a link', () => {
  const {editor, window, toolbar, key} = createZen('[Docs](/docs)', 0, 0, {toolbar: true});
  editor.setSelection(2, 4, 'backward');
  toolbar.format('bold');
  expect(editor.value).toBe('[D**oc**s](/docs)');
  key('z', {ctrlKey: true});
  expect(editor.selection()).toMatchObject({start: 2, end: 4, direction: 'backward'});
  key('z', {ctrlKey: true, shiftKey: true});
  expect(window.getSelection().toString()).toBe('oc');
});

test('incomplete links stay literal until label and destination exist', () => {
  for (const source of ['[]()', '[Docs]()', '[](/docs)', '[ ](/docs)', '[Docs](/docs']) {
    const {editor, element} = createZen(source);
    expect(element.querySelector('a')).toBeNull();
    expect(element.textContent).toBe(source);
    expect(editor.value).toBe(source);
  }
});

test('pending bold can be toggled inside a link label', () => {
  const {editor, toolbar, type} = createZen('[Docs](/docs)', 0, 0, {toolbar: true});
  editor.setSelection(3);
  toolbar.format('bold');
  type('X');
  toolbar.format('bold');
  type('Y');
  expect(editor.value).toBe('[Do**X**Ycs](/docs)');
});

test('pending bold survives a leading space', () => {
  const {editor, toolbar, type} = createZen('', 0, 0, {toolbar: true});
  toolbar.format('bold');
  type(' hello');
  expect(editor.value).toBe(' **hello**');
});

test('pending bold includes punctuation typed first', () => {
  const first = createZen('', 0, 0, {toolbar: true});
  first.toolbar.format('bold');
  first.type('Hi!');
  expect(first.element.querySelector('strong').textContent).toBe('Hi!');

  const second = createZen('', 0, 0, {toolbar: true});
  second.toolbar.format('bold');
  second.type('!hello');
  expect(second.element.querySelector('strong').textContent).toBe('!hello');
});

test('pending bold keeps literal asterisks as text', () => {
  const {editor, element, toolbar, type} = createZen('', 0, 0, {toolbar: true});
  toolbar.format('bold');
  type('a*b');
  expect(element.querySelector('strong').textContent).toBe('a*b');

  editor.setValue('');
  editor.setSelection(0);
  toolbar.format('bold');
  type('*a');
  expect(element.querySelector('strong').textContent).toBe('*a');
});

test('a typed link renders, and nearby edits keep their offsets', () => {
  const {editor, element, type, press} = createZen('Before ', 7, 7);
  type('[label](https://example.com)');
  expect(element.querySelector('a').textContent).toBe('label');
  // A link is closed at its end, so text typed there follows it.
  type(' after');
  expect(editor.value).toBe('Before [label](https://example.com) after');

  editor.setSelection(10);
  type('X');
  expect(editor.value).toBe('Before [laXbel](https://example.com) after');
  press('deleteContentBackward');
  expect(editor.value).toBe('Before [label](https://example.com) after');

  // A destination typed at the caret completes the link in place.
  const completing = createZen();
  completing.type('[lol]()');
  completing.editor.setSelection(completing.editor.value.indexOf(')'));
  completing.type('s');
  expect(completing.element.querySelector('a').textContent).toBe('lol');
  completing.type(' after');
  expect(completing.editor.value).toBe('[lol](s) after');
  expect(completing.element.textContent).toBe('lol after');
});

test('inline markers hide once complete and the mark stays editable and undoable', () => {
  for (const marker of ['**', '*', '~~', '`']) {
    const {editor, element, type, press, key} = createZen();
    type(marker + 'Hello');
    expect(element.textContent).toBe(marker + 'Hello');
    type(marker);
    expect(element.textContent).toBe('Hello');
    expect(editor.value).toBe(marker + 'Hello' + marker);

    type(' world');
    expect(editor.value).toBe(marker + 'Hello' + marker + ' world');
    expect(element.textContent).toBe('Hello world');

    editor.setSelection(marker.length + 2);
    type('X');
    expect(element.textContent).toBe('HeXllo world');
    key('z', {ctrlKey: true});
    expect(editor.value).toBe(marker + 'Hello' + marker + ' world');

    editor.setSelection(0, marker.length * 2 + 5);
    press('deleteContentBackward');
    expect(editor.value).toBe(' world');
    key('z', {ctrlKey: true});
    expect(element.textContent).toBe('Hello world');
  }
});

test('list markers are skipped by caret moves over the visible text', () => {
  const {editor, element, window, type} = createZen('- Item');
  const line = element.querySelector('[data-zen-line]');
  window.getSelection().setBaseAndExtent(line.firstChild, 2, line.firstChild, 2);
  type('X');
  expect(editor.value).toBe('- ItXem');

  editor.setValue('- Item');
  const fresh = element.querySelector('[data-zen-line]');
  window.getSelection().setBaseAndExtent(fresh.firstChild, 0, fresh.firstChild, 0);
  type('Y');
  expect(editor.value).toBe('- YItem');
});

test('IME input under pending bold inherits the mark', () => {
  const {editor, element, toolbar, key} = createZen('a', 1, 1, {toolbar: true});
  toolbar.format('bold');
  editor.onCompositionStart();
  element.querySelector('[data-zen-line]').textContent = 'a語';
  editor.finishComposition();
  expect(editor.value).toBe('a**語**');
  key('z', {ctrlKey: true});
  expect(editor.value).toBe('a');

  const empty = createZen('', 0, 0, {toolbar: true});
  empty.toolbar.format('bold');
  empty.editor.onCompositionStart();
  empty.element.querySelector('[data-zen-line]').textContent = '語';
  empty.editor.finishComposition();
  expect(empty.editor.value).toBe('**語**');
});

test('partial formatting preserves surrounding styles and link labels', () => {
  const source = '***foo bar baz***\n\n**[linked words](/notes)**';
  const {editor, element, window, toolbar, key} = createZen(source, 0, 0, {toolbar: true});
  const line = element.querySelector('[data-zen-line]');
  const walker = window.document.createTreeWalker(line, 4);
  let node;
  while ((node = walker.nextNode())) {
    if (node.data === 'foo bar baz') {
      window.getSelection().setBaseAndExtent(node, 7, node, 4);
      break;
    }
  }
  toolbar.format('bold');
  expect(line.textContent).toBe('foo bar baz');
  expect([...line.querySelectorAll('strong')].map((mark) => mark.textContent)).toEqual([
    'foo',
    'baz',
  ]);
  expect(line.querySelector('em').textContent).toBe('foo bar baz');
  expect(editor.selection().direction).toBe('backward');

  toolbar.format('italic');
  expect([...line.querySelectorAll('em')].map((mark) => mark.textContent)).toEqual(['foo', 'baz']);
  key('z', {ctrlKey: true});
  key('z', {ctrlKey: true});
  expect(editor.value).toBe(source);

  const linkNode = element.querySelector('a').firstChild;
  window.getSelection().setBaseAndExtent(linkNode, 7, linkNode, 12);
  toolbar.format('bold');
  const link = element.querySelector('a');
  expect(link.getAttribute('href')).toBe('/notes');
  expect(link.textContent).toBe('linked words');
  expect([...link.querySelectorAll('strong')].map((mark) => mark.textContent)).toEqual(['linked']);
  key('z', {ctrlKey: true});
  expect(editor.value).toBe(source);

  // A code span in the selection keeps its source and takes the format too.
  const literal = 'before ```` **literal** ```` after';
  editor.setValue(literal);
  editor.setSelection(0, literal.length);
  toolbar.format('bold');
  expect(element.querySelector('code').textContent).toBe(' **literal** ');
  expect(editor.value).toContain('```` **literal** ````');
  expect([...element.querySelectorAll('strong')].map((mark) => mark.textContent)).toEqual([
    'before  **literal**  after',
  ]);
  key('z', {ctrlKey: true});
  expect(editor.value).toBe(literal);

  // Text that Markdown cannot represent is refused with a warning.
  editor.setValue('a!b');
  editor.setSelection(1, 2);
  toolbar.format('bold');
  expect(window.document.querySelector('#toast-region .toast').textContent).toBe(
    'Markdown cannot represent this formatting exactly. Select complete words or spans.',
  );
  expect(editor.value).toBe('a!b');
});

test('editing a large note keeps untouched line elements', () => {
  const lines = [
    '[link](https://example.com)',
    ...Array.from({length: 5000}, (_, index) => `Paragraph ${index}`),
  ];
  const {editor, element, window} = createZen(lines.join('\n\n'), 0, 0, {coarse: true});
  const untouched = element.querySelectorAll('[data-zen-line]')[4000];
  editor.setSelection(3);
  for (let index = 0; index < 30; index++) editor.replaceSelection('x');
  expect(editor.value.startsWith(`[li${'x'.repeat(30)}nk](`)).toBe(true);
  expect(element.querySelectorAll('[data-zen-line]')[4000]).toBe(untouched);
  expect(element.querySelectorAll('[data-zen-line]')).toHaveLength(10001);
  editor.setSelection(editor.length);
  for (let i = 0; i < 5; i++) {
    editor.replaceSelection('y');
    window.document.dispatchEvent(new window.Event('selectionchange'));
    expect(window.document.querySelector('[data-zen-block-drag]').dataset.unitFirst).toBe('10000');
  }
});

test('the docked block button opens the actions for the caret block', async () => {
  const session = await open(server);
  const {document} = session;
  await newNote(document, 'One\n\nTwo\n\nThree');
  await chooseView(document, 'Rich');
  const zen = document.querySelector('#zen-source-editor');
  const paragraph = [...zen.querySelectorAll('[data-zen-line]')].find(
    (line) => line.textContent === 'Two',
  );
  document.defaultView
    .getSelection()
    .setBaseAndExtent(paragraph.firstChild, 1, paragraph.firstChild, 1);
  document.dispatchEvent(new document.defaultView.Event('selectionchange'));
  await click(document.querySelector('[data-rich-block-menu]'));
  const menu = await until(() => {
    const node = document.querySelector('.zen-menu');
    expect(node.hidden).toBe(false);
    return node;
  });
  expect(
    [...menu.querySelectorAll('.zen-menu-item')].map((item) => item.textContent.trim()),
  ).toEqual(['Move up', 'Move down', 'Duplicate', 'Delete']);
});

// A Rich note with the caret in the line that reads `text`, and the bar's button for a label.
async function richAt(content) {
  const session = await open(server);
  const {document} = session;
  const source = await newNote(document, content);
  await chooseView(document, 'Rich');
  const bar = document.querySelector('.edit-actions');
  return {
    document,
    button: (name) => bar.querySelector(`[aria-label="${name}"]:not([hidden])`),
    caretIn: async (text) => {
      const lines = [
        ...document.querySelectorAll('#zen-source-editor :is(td, th, [data-zen-line])'),
      ];
      const {firstChild} = lines.find((line) => line.textContent.trim() === text);
      document.defaultView.getSelection().collapse(firstChild, 1);
      document.dispatchEvent(new document.defaultView.Event('selectionchange'));
    },
    choose: (name) => click(get(document.querySelector('.zen-menu'), 'menuitem', name)),
    markdown: async () => {
      await chooseView(document, 'Markdown');
      return source.value;
    },
  };
}

test('the docked bar has a table button that adds beside the cell with the caret', async () => {
  const note = await richAt('Text\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
  await note.caretIn('Text');
  await until(() => expect(note.button('Block actions')).not.toBeNull());
  await note.caretIn('1');
  await until(() => expect(note.button('Table actions')).not.toBeNull());
  await click(note.button('Table actions'));
  await note.choose('Add row');
  await note.caretIn('1');
  await click(note.button('Table actions'));
  await note.choose('Add column');
  expect(await note.markdown()).toBe(
    'Text\n\n| A |  | B |\n| --- | --- | --- |\n| 1 |  | 2 |\n|  |  |  |\n| 3 |  | 4 |',
  );
});

test('the docked bar moves a list item a level in and out', async () => {
  const note = await richAt('Text\n\n- One\n- Two');
  await note.caretIn('Two');
  await until(() => expect(note.button('Indent')?.disabled).toBe(false));
  expect(note.button('Outdent').disabled).toBe(true);
  await click(note.button('Indent'));
  await until(() => expect(note.button('Outdent').disabled).toBe(false));
  expect(note.button('Indent').disabled).toBe(true);
  await click(note.button('Outdent'));
  await until(() => expect(note.button('Indent').disabled).toBe(false));
  await click(note.button('Indent'));
  await note.caretIn('Text');
  await until(() => expect(note.button('Indent')).toBeNull());
  expect(await note.markdown()).toBe('Text\n\n- One\n  - Two');
});

test('the view menu names the current view and switches views and Zen', async () => {
  const {document} = await open(server);
  await newNote(document, 'One');
  await chooseView(document, 'Rich');
  const trigger = document.querySelector('[data-view-menu]');
  const options = () => [...document.querySelectorAll('.zen-menu:not([hidden]) .zen-menu-item')];
  const label = (option) => option.textContent.trim();
  const choose = async (name) => {
    await click(trigger);
    await click(options().find((option) => label(option) === name));
  };
  await click(trigger);
  expect(options().map(label)).toEqual(['Rich', 'Markdown', 'Preview', 'Zen']);
  expect(
    options()
      .filter((option) => option.ariaChecked === 'true')
      .map(label),
  ).toEqual(['Rich']);
  await click(trigger);
  expect(options()).toEqual([]);
  await choose('Preview');
  await until(() => expect(trigger.ariaLabel).toBe('View: Preview'));
  await choose('Zen');
  await until(() =>
    expect(document.querySelector('#editor').classList.contains('zen-mode')).toBe(true),
  );
});

test('by touch the block handle also belongs to the table with the caret', () => {
  const table = 'One\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';
  const {editor, window} = createZen(table, 0, 0, {coarse: true});
  editor.setSelection(table.indexOf('1'));
  window.document.dispatchEvent(new window.Event('selectionchange'));
  const handle = window.document.querySelector('[data-zen-block-drag]');
  expect(handle.dataset.unitLabel).toBe('table');
  handle.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
  const items = [...window.document.querySelectorAll('.zen-menu-item')];
  expect(items.map((item) => item.textContent)).toContain('Duplicate');
});

test('Undo and Redo in the docked bar follow Rich, Markdown and Preview', async () => {
  const session = await open(server);
  const {document} = session;
  const window = document.defaultView;
  await newNote(document, 'One');
  await chooseView(document, 'Rich');
  const group = document.querySelector('.edit-actions');
  const [undo, redo] = ['undo', 'redo'].map((name) =>
    group.querySelector(`[data-history=${name}]`),
  );
  const zen = document.querySelector('#zen-source-editor');
  const line = () => zen.querySelector('[data-zen-line]').textContent;
  const enabled = (...expected) =>
    until(() => expect([!undo.disabled, !redo.disabled]).toEqual(expected));
  await enabled(false, false);
  typeInto(zen, 'x');
  await enabled(true, false);
  const typed = line();
  await click(undo);
  expect(line()).toBe('One');
  await enabled(false, true);
  await click(redo);
  expect(line()).toBe(typed);
  await enabled(true, false);
  // The press leaves the focus, and with it the keyboard, in the note.
  const press = new window.Event('pointerdown', {bubbles: true, cancelable: true});
  undo.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);

  await chooseView(document, 'Markdown');
  document.queryCommandEnabled = (command) => command === 'undo';
  document.execCommand = vi.fn();
  document.querySelector('#note-content').focus();
  await enabled(true, false);
  await click(undo);
  expect(document.execCommand).toHaveBeenCalledWith('undo');
  document.querySelector('#note-content').blur();
  document.dispatchEvent(new window.Event('selectionchange'));
  await enabled(false, false);

  await chooseView(document, 'Preview');
  await until(() => expect(group.hidden).toBe(true));
});

test('a selection is marked on the editor while it lasts', () => {
  const {editor, element, window} = createZen('One\n\nTwo', 0, 0);
  const marked = (start, end) => {
    editor.setSelection(start, end);
    window.document.dispatchEvent(new window.Event('selectionchange'));
    return element.hasAttribute('data-zen-range');
  };
  expect([marked(0, 0), marked(0, 7), marked(2, 2)]).toEqual([false, true, false]);
});
