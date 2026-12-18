import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('../core/motion.js');
await import('./modal.js');

function setup() {
  const dom = new JSDOM(`
    <button id="opener">Open</button>
    <div id="modal" class="hidden" aria-hidden="true">
      <div role="dialog" tabindex="-1">
        <button id="first" class="modal-close">Close</button>
        <button id="last">Continue</button>
      </div>
    </div>
    <div id="child-modal" class="hidden" aria-hidden="true">
      <div role="dialog" tabindex="-1">
        <button id="child-close" class="modal-close">Close child</button>
      </div>
    </div>
  `);
  dom.window.matchMedia = () => ({matches: true});
  const escaped = [];
  const controller = globalThis.VylkModal.create({
    document: dom.window.document,
    onEscape: (modal) => escaped.push(modal.id),
    window: dom.window,
  });
  return {controller, document: dom.window.document, escaped, window: dom.window};
}

describe('modal controller', () => {
  test('reopening a closing modal cancels cleanup and preserves the original opener', () => {
    const context = setup();
    context.window.matchMedia = () => ({matches: false});
    const timers = new Map();
    let next = 0;
    context.window.setTimeout = (callback) => {
      timers.set(++next, callback);
      return next;
    };
    context.window.clearTimeout = (id) => timers.delete(id);
    const opener = context.document.querySelector('#opener');
    const modal = context.document.querySelector('#modal');
    opener.focus();
    context.controller.open(modal);
    context.controller.close(modal);
    const staleClose = timers.get(1);
    context.controller.open(modal);
    expect(timers.size).toBe(0);
    staleClose();
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(context.document.activeElement.id).toBe('first');
    context.controller.close(modal);
    timers.get(2)();
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(context.document.activeElement).toBe(opener);
    expect(timers.size).toBe(0);
    context.window.close();
  });

  test('moves focus into the modal and restores its opener', () => {
    const context = setup();
    const opener = context.document.querySelector('#opener');
    const modal = context.document.querySelector('#modal');
    opener.focus();

    context.controller.open(modal);
    expect(context.document.activeElement.id).toBe('first');
    expect(modal.getAttribute('aria-hidden')).toBe('false');

    context.controller.close(modal);
    expect(context.document.activeElement).toBe(opener);
    expect(modal.getAttribute('aria-hidden')).toBe('true');
  });

  test('traps Tab navigation and delegates Escape handling', () => {
    const context = setup();
    const modal = context.document.querySelector('#modal');
    context.controller.open(modal);
    context.document.querySelector('#last').focus();
    context.document
      .querySelector('#last')
      .dispatchEvent(
        new context.window.KeyboardEvent('keydown', {bubbles: true, cancelable: true, key: 'Tab'}),
      );
    expect(context.document.activeElement.id).toBe('first');

    modal.dispatchEvent(
      new context.window.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'Escape',
      }),
    );
    expect(context.escaped).toEqual(['modal']);
  });

  test('stacks a later modal above an earlier one, whatever their page order', () => {
    const context = setup();
    const below = context.document.querySelector('#child-modal');
    const above = context.document.querySelector('#modal');
    context.controller.open(below);
    context.controller.open(above);
    const depth = (modal) => Number(modal.style.getPropertyValue('--modal-depth'));
    expect(depth(above)).toBeGreaterThan(depth(below));
    // Only the first modal dims the page.
    expect(below.classList.contains('is-stacked')).toBe(false);
    expect(above.classList.contains('is-stacked')).toBe(true);
    context.window.close();
  });

  test('keeps only the top modal available while a child dialog is open', () => {
    const context = setup();
    const parent = context.document.querySelector('#modal');
    const child = context.document.querySelector('#child-modal');
    const opener = context.document.querySelector('#last');
    context.controller.open(parent);
    opener.focus();

    context.controller.open(child);
    expect(parent.getAttribute('aria-hidden')).toBe('true');
    expect(parent.hasAttribute('inert')).toBe(true);
    expect(child.getAttribute('aria-hidden')).toBe('false');
    expect(child.hasAttribute('inert')).toBe(false);

    context.controller.close(child);
    expect(parent.getAttribute('aria-hidden')).toBe('false');
    expect(parent.hasAttribute('inert')).toBe(false);
    expect(context.document.activeElement).toBe(opener);
  });
});
