import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';
import {createMenu} from './menu.js';

await import('./icon.js');
await import('../core/back-button.js');

function setup() {
  const dom = new JSDOM('<div id="dialog"></div><button id="outside">Outside</button>');
  const {document} = dom.window;
  const ran = [];
  const make = (name) =>
    createMenu({
      document,
      label: `More actions for ${name}`,
      items: [
        {label: 'Edit', run: () => ran.push(`edit ${name}`)},
        {label: 'Delete', danger: true, run: () => ran.push(`delete ${name}`)},
      ],
    });
  const first = make('a');
  const second = make('b');
  const dialog = document.querySelector('#dialog');
  dialog.append(first, second);
  const dialogKeys = [];
  dialog.addEventListener('keydown', (event) => dialogKeys.push(event.key));
  return {document, dom, first, second, ran, dialogKeys};
}

const parts = (anchor) => ({
  trigger: anchor.querySelector('.menu-trigger'),
  list: anchor.querySelector('[role="menu"]'),
  items: [...anchor.querySelectorAll('[role="menuitem"]')],
});

test('opens on the first action, runs a choice, and closes', () => {
  const {document, first, ran} = setup();
  const {trigger, list, items} = parts(first);
  trigger.click();
  expect([list.hidden, trigger.getAttribute('aria-expanded')]).toEqual([false, 'true']);
  expect(document.activeElement).toBe(items[0]);
  items[1].click();
  expect(ran).toEqual(['delete a']);
  expect([list.hidden, trigger.getAttribute('aria-expanded')]).toEqual([true, 'false']);
});

test('arrow keys move between actions; Escape closes only the menu', () => {
  const {document, dom, first, dialogKeys} = setup();
  const {trigger, list, items} = parts(first);
  trigger.click();
  const key = (name) =>
    document.activeElement.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', {key: name, bubbles: true, cancelable: true}),
    );
  key('ArrowDown');
  expect(document.activeElement).toBe(items[1]);
  key('ArrowDown');
  expect(document.activeElement).toBe(items[0]);
  key('Escape');
  expect(list.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
  // The surrounding dialog never sees the Escape, so it stays open.
  expect(dialogKeys).toEqual(['ArrowDown', 'ArrowDown']);
});

test('one menu at a time, and a click elsewhere closes it', () => {
  const {document, dom, first, second} = setup();
  parts(first).trigger.click();
  parts(second).trigger.click();
  expect([parts(first).list.hidden, parts(second).list.hidden]).toEqual([true, false]);
  document
    .querySelector('#outside')
    .dispatchEvent(new dom.window.MouseEvent('pointerdown', {bubbles: true}));
  expect(parts(second).list.hidden).toBe(true);
});

test('disabled items stay visible but cannot be chosen or focused', () => {
  const {document} = new JSDOM('').window;
  const ran = [];
  const anchor = createMenu({
    document,
    label: 'More actions',
    items: [
      {label: 'Use this provider', disabled: true, run: () => ran.push('use')},
      {label: 'Edit', run: () => ran.push('edit')},
    ],
  });
  document.body.append(anchor);
  const {trigger, items} = parts(anchor);
  trigger.click();
  expect(items[0].disabled).toBe(true);
  expect(document.activeElement).toBe(items[1]);
  items[0].click();
  expect(ran).toEqual([]);
});
