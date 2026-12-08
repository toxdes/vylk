import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('../core/motion.js');
await import('./formatting-toolbar.js');

function setup() {
  const dom = new JSDOM(`
    <div class="fmt-bar">
      <button data-fmt="bold">Bold</button>
      <button data-fmt="heading" aria-expanded="false">H</button>
      <button data-fmt="table" aria-expanded="false">Table</button>
    </div>
  `);
  const writes = [];
  const notifications = [];
  globalThis.VylkFormattingToolbar.create({
    document: dom.window.document,
    window: dom.window,
    formatting: {
      format: (_value, _start, _end, type) => ({value: `${type} text`, cursor: 4}),
      table: (_value, _start, _end, rows, columns) => ({
        value: `${columns}x${rows} table`,
        cursor: 2,
      }),
    },
    isLocked: () => false,
    readSource: () => ({value: 'text', start: 0, end: 4}),
    writeSource: (value, cursor) => writes.push({value, cursor}),
    onFormatted: (options) => notifications.push(options),
  });
  return {document: dom.window.document, window: dom.window, notifications, writes};
}

describe('formatting toolbar', () => {
  test('applies inline formatting and requests an immediate preview', () => {
    const context = setup();
    context.document.querySelector('[data-fmt="bold"]').click();
    expect(context.writes).toEqual([{value: 'bold text', cursor: 4}]);
    expect(context.notifications).toEqual([{immediate: true}]);
  });

  test('inserts the selected table size and closes the picker', () => {
    const context = setup();
    const trigger = context.document.querySelector('[data-fmt="table"]');
    trigger.click();
    const cell = context.document.querySelector('[data-rows="2"][data-columns="3"]');
    cell.click();
    expect(context.writes).toEqual([{value: '3x2 table', cursor: 2}]);
    expect(context.notifications).toEqual([{immediate: false}]);
    expect(context.document.querySelector('#table-picker').classList.contains('hidden')).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  test('opens five heading choices and applies the selected level', () => {
    const context = setup();
    const trigger = context.document.querySelector('[data-fmt="heading"]');
    trigger.click();
    const picker = context.document.querySelector('#heading-picker');
    expect(picker.classList.contains('hidden')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(picker.querySelectorAll('[data-heading]').length).toBe(5);
    picker.querySelector('[data-heading="h5"]').click();
    expect(context.writes).toEqual([{value: 'h5 text', cursor: 4}]);
    expect(context.notifications).toEqual([{immediate: true}]);
    expect(picker.classList.contains('hidden')).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});

test('picker placement accounts for equal root scrollbar gutters', () => {
  const context = setup();
  const trigger = context.document.querySelector('[data-fmt="heading"]');
  const picker = context.document.querySelector('#heading-picker');
  context.document.body.getBoundingClientRect = () => ({left: 10});
  Object.defineProperty(picker, 'offsetWidth', {value: 100});
  context.window.innerWidth = 390;
  picker.style.padding = '8px';
  trigger.getBoundingClientRect = () => ({left: 380, bottom: 40});
  trigger.click();
  expect(picker.style.left).toBe('262px');
});

function placePicker(
  context,
  format,
  {rect, width = 100, height = 80, padding = 8, innerWidth = 1024, innerHeight = 768},
) {
  const trigger = context.document.querySelector(`[data-fmt="${format}"]`);
  const popup = context.document.querySelector(
    format === 'heading' ? '#heading-picker' : '#table-picker',
  );
  context.window.innerWidth = innerWidth;
  context.window.innerHeight = innerHeight;
  popup.style.padding = `${padding}px`;
  Object.defineProperty(popup, 'offsetWidth', {value: width, configurable: true});
  Object.defineProperty(popup, 'offsetHeight', {value: height, configurable: true});
  trigger.getBoundingClientRect = () => rect;
  trigger.click();
  return popup;
}

test('a picker opens under its button with the gutter gap', () => {
  const popup = placePicker(setup(), 'table', {
    rect: {left: 100, top: 100, right: 140, bottom: 120, width: 40, height: 20},
  });
  expect(popup.style.left).toBe('100px');
  expect(popup.style.top).toBe('128px');
});

test('a picker near the bottom edge is pulled up inside the viewport', () => {
  const popup = placePicker(setup(), 'heading', {
    rect: {left: 100, top: 700, right: 140, bottom: 740, width: 40, height: 20},
  });
  expect(popup.style.top).toBe('680px');
});

test('a picker near either side keeps the gutter inside the viewport', () => {
  const left = placePicker(setup(), 'heading', {
    rect: {left: 2, top: 100, right: 42, bottom: 120, width: 40, height: 20},
  });
  expect(left.style.left).toBe('8px');
  const right = placePicker(setup(), 'heading', {
    rect: {left: 1010, top: 100, right: 1050, bottom: 120, width: 40, height: 20},
  });
  expect(right.style.left).toBe('916px');
});
