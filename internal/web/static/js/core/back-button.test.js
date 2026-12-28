import {beforeAll, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

beforeAll(async () => {
  await import('./back-button.js');
  await import('./motion.js');
  await import('../ui/modal.js');
});

// A phone's Back button closes the watcher made last.
function phone() {
  const {window} = new JSDOM('<div id="a" class="hidden"></div><div id="b" class="hidden"></div>');
  window.matchMedia = () => ({matches: true});
  const watchers = [];
  window.CloseWatcher = class extends window.EventTarget {
    constructor() {
      super();
      watchers.push(this);
    }
    destroy() {
      if (watchers.includes(this)) watchers.splice(watchers.indexOf(this), 1);
    }
  };
  const back = () => {
    const watcher = watchers.pop();
    watcher?.dispatchEvent(new window.Event('close'));
    return Boolean(watcher);
  };
  return {back, document: window.document, window};
}

test('Back closes the dialogs over the page one at a time, then leaves the page', () => {
  const {back, document, window} = phone();
  const controller = globalThis.VylkModal.create({
    document,
    window,
    onEscape: (modal) => controller.close(modal),
  });
  const [a, b] = ['a', 'b'].map((id) => document.getElementById(id));
  const shown = () => [a, b].filter((modal) => !modal.classList.contains('hidden'));
  controller.open(a);
  controller.open(b);
  expect(back()).toBe(true);
  expect(shown()).toEqual([a]);
  expect(back()).toBe(true);
  expect(shown()).toEqual([]);
  expect(back()).toBe(false);
  // Closed by its own button, a dialog leaves nothing for Back to close.
  controller.open(a);
  controller.close(a);
  expect(back()).toBe(false);
});

test('Back leaves a dialog with a place in the page history to that history', () => {
  const {back, document, window} = phone();
  const routed = (modal) => modal.id === 'a';
  const controller = globalThis.VylkModal.create({document, onEscape() {}, routed, window});
  controller.open(document.getElementById('a'));
  expect(back()).toBe(false);
});

test('Back is asked again while a dialog stays open', () => {
  const {back, document, window} = phone();
  let asked = 0;
  const controller = globalThis.VylkModal.create({document, onEscape: () => asked++, window});
  controller.open(document.getElementById('a'));
  back();
  expect(back()).toBe(true);
  expect(asked).toBe(2);
});

test('a browser without CloseWatcher goes on as before', () => {
  const {window} = new JSDOM('');
  expect(() => globalThis.VylkBackButton.watch(window, window.document.body)()).not.toThrow();
});
