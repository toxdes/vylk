// Interactive preview behaviour against the real server: editing blocks, dragging them,
// and the source caret surviving preview updates.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, startServer, syncSettled, toasts} from './app-session.js';
import {pointerEvent} from './frontend-test-context.js';
import {click, press, until} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

// Real Markdown rendering: the app falls back from its worker to the main thread in jsdom.
const openApp = (options = {}) =>
  open(server, {
    preferences: {startView: 'split', interactivePreview: true},
    realMarked: true,
    ...options,
  });

const phone = (query) => /max-width: 640px|hover: none|pointer: coarse/.test(query);

// jsdom has no layout, so a drag needs boxes to aim at.
const box = (top, height = 48) => ({
  left: 100,
  top,
  right: 400,
  bottom: top + height,
  width: 300,
  height,
  x: 100,
  y: top,
  toJSON() {
    return this;
  },
});

function mockRows(preview, cards, top = 60) {
  preview.getBoundingClientRect = () => ({
    ...box(top),
    right: 420,
    bottom: top + 400,
    width: 340,
    height: 400,
    x: 80,
  });
  cards.forEach((card, index) => {
    const row = box(top + 20 + index * 60);
    card.getBoundingClientRect = () => row;
    if (card.parentElement?.tagName === 'LI') card.parentElement.getBoundingClientRect = () => row;
  });
}

const pointer = (app, type, init = {}) => pointerEvent(app.window, type, init);

// Types like a person: the text lands at the caret, which moves with it.
function typeText(element, text) {
  element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end');
  element.dispatchEvent(
    new element.ownerDocument.defaultView.InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }),
  );
}

test('dragging a block handle reorders the source and leaves no drag ghost', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(document, '- Alpha\n- Bravo\n- Charlie\n- Delta');
  const preview = document.querySelector('#preview');
  await until(() =>
    expect(preview.querySelectorAll('.interactive-preview-list-card')).toHaveLength(4),
  );
  const cards = [...preview.querySelectorAll('.interactive-preview-list-card')];
  mockRows(preview, cards);

  // Pressing the text itself keeps the native selection instead of starting a drag.
  const body = cards[0].querySelector('.preview-list-item-body');
  const selection = document.getSelection();
  const range = document.createRange();
  range.selectNodeContents(body);
  selection.removeAllRanges();
  selection.addRange(range);
  body.dispatchEvent(pointer(session.app, 'pointerdown', {clientX: 120, clientY: 100}));
  document.dispatchEvent(pointer(session.app, 'pointermove', {clientX: 150, clientY: 110}));
  document.dispatchEvent(pointer(session.app, 'pointerup', {clientX: 150, clientY: 110}));
  expect(document.querySelector('.preview-drag-ghost')).toBeNull();
  expect(selection.toString()).toBe('Alpha');

  const handle = cards[0].querySelector('.preview-drag-handle');
  handle.dispatchEvent(
    pointer(session.app, 'pointerdown', {pointerId: 4, clientX: 120, clientY: 90}),
  );
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {pointerId: 4, buttons: 1, clientX: 126, clientY: 90}),
  );
  await until(() => expect(document.querySelector('.preview-drag-ghost')).not.toBeNull());
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {pointerId: 4, buttons: 1, clientX: 200, clientY: 279}),
  );
  await until(() => expect(preview.querySelector('li[data-preview-drop]')).not.toBeNull());
  document.dispatchEvent(
    pointer(session.app, 'pointerup', {pointerId: 4, clientX: 200, clientY: 279}),
  );

  await until(() => expect(source.value).toBe('- Bravo\n- Charlie\n- Alpha\n- Delta'));
  expect(document.querySelector('.preview-drag-ghost')).toBeNull();
  await until(() =>
    expect(
      [...preview.querySelectorAll('.preview-list-item-body')].map((node) => node.textContent),
    ).toEqual(['Bravo', 'Charlie', 'Alpha', 'Delta']),
  );
});

test('tapping preview content on a phone selects a block and keeps the source hidden', async () => {
  const session = await openApp({media: phone});
  const {document} = session;
  await newNote(document, '# Overview\n\n- Parent\n  - Nested child\n  - Another child\n- Sibling');
  await click(() => document.querySelector('.view-control[data-panel="preview"]'));
  const editorPanel = document.querySelector('#editor-panel');
  await until(() => expect(editorPanel.classList.contains('panel-hidden')).toBe(true));

  const body = (text) =>
    [...document.querySelectorAll('#preview .preview-list-item-body')].find(
      (element) => element.textContent === text,
    );
  const nestedBody = body('Nested child');
  const nestedCard = nestedBody.closest('li').querySelector(':scope > .interactive-preview-card');
  await click(nestedBody);
  await until(() => expect(nestedCard.classList.contains('is-selected')).toBe(true));
  // The nearest card is selected, not its parent item.
  expect(document.querySelectorAll('#preview .interactive-preview-card.is-selected')).toHaveLength(
    1,
  );
  expect(editorPanel.classList.contains('panel-hidden')).toBe(true);

  await click(() => nestedCard.querySelector('.preview-edit-button'));
  await until(() => expect(editorPanel.classList.contains('panel-hidden')).toBe(false));
  const source = document.querySelector('#note-content');
  expect(document.activeElement).toBe(source);
  expect(source.selectionStart).toBe(source.value.indexOf('Nested child'));
  expect(document.querySelector('#preview-panel').classList.contains('panel-hidden')).toBe(true);
});

test('typing in a paragraph keeps the source caret while the preview updates', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(
    document,
    '# Stable heading\n\nFirst paragraph.\n\nSecond paragraph.',
  );
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelectorAll('p')).toHaveLength(2));

  const caret = source.value.indexOf('First paragraph.') + 'First paragraph.'.length;
  source.focus();
  source.setSelectionRange(caret, caret);
  typeText(source, ' Updated');

  await until(() => expect(source.value).toContain('First paragraph. Updated'));
  await until(() => expect(preview.textContent).toContain('First paragraph. Updated'));
  expect(document.activeElement).toBe(source);
  expect(source.selectionStart).toBe(caret + ' Updated'.length);
  expect(source.selectionEnd).toBe(source.selectionStart);
  expect([...preview.querySelectorAll('p')].map((node) => node.textContent)).toEqual([
    'First paragraph. Updated',
    'Second paragraph.',
  ]);

  // The next keystroke still lands at the caret, so the update never moved it.
  typeText(source, '!');
  expect(source.value).toContain('First paragraph. Updated!');
  await until(() => expect(preview.textContent).toContain('First paragraph. Updated!'));
});

test('a task checkbox stays enabled after its list item is edited', async () => {
  const session = await openApp();
  const {document} = session;
  const items = Array.from({length: 20}, (_, index) => `- [ ] Task ${index + 1}`);
  const source = await newNote(document, items.join('\n'));
  const preview = document.querySelector('#preview');
  const rows = () => [...preview.querySelectorAll(':scope > ul > li')];
  const checkboxes = () => [...preview.querySelectorAll(':scope > ul > li input[type="checkbox"]')];
  await until(() => expect(checkboxes()).toHaveLength(20));
  expect(checkboxes()[9].disabled).toBe(false);

  const caret = source.value.indexOf('- [ ] Task 10') + '- [ ] Task 10'.length;
  source.focus();
  source.setSelectionRange(caret, caret);
  typeText(source, ' updated');

  await until(() => expect(rows()[9].textContent).toContain('Task 10 updated'));
  expect(checkboxes()).toHaveLength(20);
  expect(checkboxes()[9].disabled).toBe(false);
  expect(checkboxes()[9].getAttribute('aria-label')).toBe('Mark task complete');
  await syncSettled(session.app);
  expect(toasts(document)).toBe('');
});

async function typeIntoList(source, preview) {
  const caret = source.value.indexOf('- Item 10') + '- Item 10'.length;
  source.focus();
  source.setSelectionRange(caret, caret);
  typeText(source, ' updated');
  await until(() =>
    expect(preview.querySelectorAll(':scope > ul > li')[9].textContent).toBe('Item 10 updated'),
  );
  return caret + ' updated'.length;
}

test('typing in a list item updates that item', async () => {
  const session = await openApp({
    preferences: {startView: 'split', interactivePreview: false},
  });
  const {document} = session;
  const source = await newNote(
    document,
    Array.from({length: 20}, (_, index) => `- Item ${index + 1}`).join('\n'),
  );
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelectorAll(':scope > ul > li')).toHaveLength(20));

  const caret = await typeIntoList(source, preview);
  expect([...preview.querySelectorAll(':scope > ul > li')].map((item) => item.textContent)).toEqual(
    Array.from({length: 20}, (_, index) => (index === 9 ? 'Item 10 updated' : `Item ${index + 1}`)),
  );
  expect(document.activeElement).toBe(source);
  expect(source.selectionStart).toBe(caret);
});

test('typing in an interactive list item updates that item', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(
    document,
    Array.from({length: 20}, (_, index) => `- Item ${index + 1}`).join('\n'),
  );
  const preview = document.querySelector('#preview');
  await until(() =>
    expect(preview.querySelectorAll('.interactive-preview-list-card')).toHaveLength(20),
  );

  const caret = await typeIntoList(source, preview);
  expect(
    [...preview.querySelectorAll('.preview-list-item-body')].map((item) => item.textContent),
  ).toEqual(
    Array.from({length: 20}, (_, index) => (index === 9 ? 'Item 10 updated' : `Item ${index + 1}`)),
  );
  expect(document.activeElement).toBe(source);
  expect(source.selectionStart).toBe(caret);
});

test('the caret highlight stays on the block while typed Markdown renders', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(
    document,
    '# Stable heading\n\nFirst paragraph.\n\nSecond paragraph.',
  );
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelectorAll('p')).toHaveLength(2));

  const caret = source.value.indexOf('First paragraph.');
  source.focus();
  source.setSelectionRange(caret, caret);
  press(source, 'ArrowLeft');
  const card = () =>
    [...preview.querySelectorAll('.interactive-preview-card')].find((element) =>
      element.textContent.includes('First paragraph.'),
    );
  const highlighted = () => Boolean(card()?.classList.contains('highlight'));
  await until(() => expect(highlighted()).toBe(true));

  // Record every frame from the edit until the new Markdown has rendered.
  const samples = [];
  let running = true;
  const sample = () => {
    samples.push({updated: preview.textContent.includes('Updated'), highlighted: highlighted()});
    if (running) session.app.window.requestAnimationFrame(sample);
  };
  session.app.window.requestAnimationFrame(sample);
  typeText(source, ' Updated');
  await until(() => {
    expect(preview.textContent).toContain('Updated');
    expect(highlighted()).toBe(true);
  });
  running = false;

  expect(samples.some((entry) => !entry.updated)).toBe(true);
  expect(samples.filter((entry) => !entry.updated).every((entry) => entry.highlighted)).toBe(true);
});

test('toggling a task updates its item and keeps the checkbox usable', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(
    document,
    Array.from({length: 50}, (_, index) =>
      index === 12 ? '- [ ] Toggle without jumping' : `- Item ${index + 1}`,
    ).join('\n'),
  );
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelectorAll(':scope > ul > li')).toHaveLength(50));
  await click(() => preview.querySelector('input[type="checkbox"]'));

  await until(() => expect(source.value).toContain('- [x] Toggle without jumping'));
  const checkbox = preview.querySelector('input[type="checkbox"]');
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(false);
  expect(checkbox.getAttribute('aria-label')).toBe('Mark task incomplete');
  expect(preview.querySelectorAll(':scope > ul > li')).toHaveLength(50);
  await syncSettled(session.app);
  expect(toasts(document)).toBe('');
});

test('a dragged heading keeps its rendered preview and drops before a list item', async () => {
  const session = await openApp();
  const {document} = session;
  const content = '# Compact heading\n\nA short paragraph.\n\n1. [ ] First task\n2. Second item';
  const source = await newNote(document, content);
  const preview = document.querySelector('#preview');
  await until(() =>
    expect(preview.querySelectorAll('.interactive-preview-list-card')).toHaveLength(2),
  );
  await until(() =>
    expect(preview.querySelectorAll('.interactive-preview-block-card')).toHaveLength(2),
  );
  const headingCard = preview.querySelector('.interactive-preview-block-card');
  const listCards = [...preview.querySelectorAll('.interactive-preview-list-card')];
  mockRows(preview, [headingCard, ...listCards]);
  const start = (sheet) => ({x: 250, y: sheet.top + 24});

  // Escape returns a drag without touching the source.
  const orderedStart = start(box(140));
  listCards[0]
    .querySelector('.preview-drag-handle')
    .dispatchEvent(
      pointer(session.app, 'pointerdown', {pointerId: 5, ...orderedStart, isPrimary: true}),
    );
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {
      pointerId: 5,
      buttons: 1,
      clientX: orderedStart.x + 12,
      clientY: orderedStart.y,
    }),
  );
  await until(() => expect(document.querySelector('.preview-drag-ghost')).not.toBeNull());
  expect(document.querySelector('.preview-drag-ghost .preview-list-marker').textContent).toBe('1.');
  expect(document.querySelector('.preview-drag-ghost input[type="checkbox"]')).not.toBeNull();
  press(document.body, 'Escape');
  document.dispatchEvent(
    pointer(session.app, 'pointerup', {pointerId: 5, clientX: 262, clientY: orderedStart.y}),
  );
  expect(document.querySelector('.preview-drag-ghost')).toBeNull();
  expect(source.value).toBe(content);

  // Cross-type drop: a heading lands between the paragraph and the ordered list.
  const headingStart = start(box(80));
  headingCard
    .querySelector('.preview-drag-handle')
    .dispatchEvent(
      pointer(session.app, 'pointerdown', {pointerId: 6, ...headingStart, isPrimary: true}),
    );
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {
      pointerId: 6,
      buttons: 1,
      clientX: headingStart.x + 12,
      clientY: headingStart.y,
    }),
  );
  await until(() => expect(document.querySelector('.preview-drag-ghost')).not.toBeNull());
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {pointerId: 6, buttons: 1, clientX: 250, clientY: 142}),
  );
  await until(() => expect(document.querySelector('.preview-drag-ghost h1')).not.toBeNull());
  expect(document.querySelector('.preview-drag-ghost h1').textContent).toBe('Compact heading');
  await until(() => expect(document.querySelector('#preview [data-preview-drop]')).not.toBeNull());
  document.dispatchEvent(
    pointer(session.app, 'pointerup', {pointerId: 6, clientX: 250, clientY: 142}),
  );

  await until(() => {
    expect(source.value.indexOf('A short paragraph.')).toBeLessThan(
      source.value.indexOf('# Compact heading'),
    );
    expect(source.value.indexOf('# Compact heading')).toBeLessThan(
      source.value.indexOf('1. [ ] First task'),
    );
  });
  await until(() =>
    expect(preview.querySelector('ol .preview-list-marker')?.textContent).toBe('1.'),
  );
});

test('a dropped block never shows its previous position while the render is pending', async () => {
  const session = await openApp();
  const {document} = session;
  const source = await newNote(document, 'Alpha\n\nBravo\n\nCharlie\n\nDelta');
  const preview = document.querySelector('#preview');
  await until(() =>
    expect(preview.querySelectorAll('.interactive-preview-block-card')).toHaveLength(4),
  );
  const cards = [...preview.querySelectorAll('.interactive-preview-block-card')];
  mockRows(preview, cards);
  // The visible block order: hidden source and aria-hidden stand-ins do not count.
  const order = () =>
    [...preview.querySelectorAll('p')]
      .filter(
        (paragraph) =>
          !paragraph.closest('[aria-hidden="true"]') &&
          !paragraph.closest('[style*="display: none"]'),
      )
      .map((paragraph) => paragraph.textContent.trim()[0])
      .join('');
  expect(order()).toBe('ABCD');

  // Hold the next preview render so the drop's pending DOM is what a person would see.
  let heldWorker;
  session.app.window.Worker = function () {
    heldWorker = {
      handlers: new Map(),
      addEventListener(type, handler) {
        this.handlers.set(type, handler);
      },
      postMessage() {},
      terminate() {},
    };
    return heldWorker;
  };
  const handle = cards[0].querySelector('.preview-drag-handle');
  handle.dispatchEvent(
    pointer(session.app, 'pointerdown', {pointerId: 7, clientX: 250, clientY: 104}),
  );
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {pointerId: 7, buttons: 1, clientX: 262, clientY: 104}),
  );
  await until(() => expect(document.querySelector('.preview-drag-ghost')).not.toBeNull());
  document.dispatchEvent(
    pointer(session.app, 'pointermove', {pointerId: 7, buttons: 1, clientX: 250, clientY: 248}),
  );
  await until(() =>
    expect(
      document.querySelector('#preview .interactive-preview-card[data-preview-drop]'),
    ).not.toBeNull(),
  );
  expect(order()).toBe('BCD');
  document.dispatchEvent(
    pointer(session.app, 'pointerup', {pointerId: 7, clientX: 250, clientY: 248}),
  );

  // Before the render lands the dropped block is a hidden stand-in in its new slot, so the old
  // order never paints again.
  expect(source.value).toBe('Bravo\n\nCharlie\n\nAlpha\n\nDelta');
  expect(order()).toBe('BCD');
  // What paints includes the stand-in: the dropped block already shows in its new slot.
  const painted = [...preview.querySelectorAll('p')]
    .filter((paragraph) => !paragraph.closest('[style*="display: none"]'))
    .map((paragraph) => paragraph.textContent.trim()[0])
    .join('');
  expect(painted).toBe('BCAD');
  expect(document.querySelector('.preview-drag-ghost')).toBeNull();

  // Fail the held worker so the fallback render finishes, then check the settled preview.
  heldWorker.handlers.get('error')();
  await until(() => expect(order()).toBe('BCAD'));
  expect(
    preview.querySelectorAll(':scope [aria-hidden="true"].interactive-preview-card'),
  ).toHaveLength(0);
});
