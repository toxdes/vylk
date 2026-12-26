// The card that opens where the pointer rests.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {JSDOM} from 'jsdom';
import '../internal/web/static/js/ui/hover-card.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const {window} = new JSDOM(
    '<main tabindex="-1"><a href="/one"><i>o</i><b>ne</b></a> <a href="/two">two</a> <p>text</p></main>',
    {pretendToBeVisual: true},
  );
  const {document} = window;
  Object.assign(window, {setTimeout, clearTimeout});
  const [one, two] = document.querySelectorAll('a');
  const draw = vi.fn((target) => {
    const content = document.createElement('div');
    content.innerHTML = `<button>${target.textContent}</button>`;
    return content;
  });
  const place = vi.fn();
  const card = globalThis.VylkHoverCard.create({
    document,
    window,
    label: 'Preview',
    find: (target) => target.closest?.('main a') || null,
    draw,
    place,
  });
  let x = 0;
  const pointer = (target, options = {}) =>
    target.dispatchEvent(
      Object.assign(new window.Event(options.type || 'pointermove', {bubbles: true}), {
        clientX: options.x ?? ++x,
        clientY: 5,
        buttons: options.buttons || 0,
        pointerType: options.pointerType || 'mouse',
      }),
    );
  const key = (name, target = document.body) => {
    const event = new window.KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  };
  const panel = document.querySelector('.hover-card');
  const shown = () => (panel.hidden ? null : panel.textContent);
  const wait = (time) => vi.advanceTimersByTimeAsync(time);
  const text = document.querySelector('p');
  return {document, window, one, two, text, draw, place, card, pointer, key, panel, shown, wait};
}

test('it opens where the pointer rests, not where it passes', async () => {
  const {one, two, text, draw, pointer, shown, wait} = setup();
  pointer(one);
  await wait(200);
  pointer(text);
  await wait(1000);
  expect(draw).not.toHaveBeenCalled();
  pointer(two);
  await wait(200);
  // Moving within the target does not start the wait again.
  pointer(two);
  await wait(200);
  expect(shown()).toBe('two');
});

test('the pointer can cross other targets on its way into the card', async () => {
  const {one, two, text, pointer, panel, shown, wait} = setup();
  pointer(one);
  await wait(400);
  pointer(two);
  await wait(100);
  pointer(panel.querySelector('button'));
  await wait(1000);
  expect(shown()).toBe('one');
  pointer(text);
  await wait(100);
  expect(shown()).toBe('one');
  await wait(200);
  expect(shown()).toBeNull();
});

test('resting on another target shows that one instead', async () => {
  const {one, two, pointer, shown, wait} = setup();
  pointer(one);
  await wait(400);
  pointer(two);
  await wait(250);
  expect(shown()).toBe('two');
});

test('it stays away from a touch, a drag and a resting pointer', async () => {
  const {document, one, draw, pointer, key, shown, wait} = setup();
  pointer(one, {pointerType: 'touch'});
  await wait(1000);
  pointer(document.body);
  pointer(one, {buttons: 1});
  await wait(1000);
  expect(draw).not.toHaveBeenCalled();
  pointer(document.body, {x: 50});
  // The text moved under the pointer, as it does while a person types.
  pointer(one, {x: 50});
  await wait(1000);
  expect(draw).not.toHaveBeenCalled();
  pointer(one, {x: 51});
  await wait(400);
  expect(shown()).toBe('one');
  key('a');
  expect(shown()).toBeNull();
  await wait(1000);
  expect(shown()).toBeNull();
});

test('a press, a scroll and Escape close it, and it stays closed until the pointer leaves', async () => {
  const {document, window, one, text, pointer, key, panel, shown, wait} = setup();
  const open = async () => {
    pointer(text);
    pointer(one);
    await wait(400);
    expect(shown()).toBe('one');
  };
  await open();
  pointer(panel.querySelector('button'), {type: 'pointerdown'});
  expect(shown()).toBe('one');
  pointer(one, {type: 'pointerdown'});
  expect(shown()).toBeNull();
  pointer(one.querySelector('b'));
  await wait(1000);
  expect(shown()).toBeNull();

  await open();
  document.querySelector('main').dispatchEvent(new window.Event('scroll'));
  expect(shown()).toBeNull();

  await open();
  // Escape is used up: it does not also leave Zen or close a panel.
  const outer = vi.fn();
  document.addEventListener('keydown', outer);
  expect(key('Escape').defaultPrevented).toBe(true);
  expect(outer).not.toHaveBeenCalled();
  expect(shown()).toBeNull();
  expect(key('Escape').defaultPrevented).toBe(false);
});

test('an answer that comes after the pointer has left shows nothing', async () => {
  const {one, text, draw, pointer, shown, wait} = setup();
  let answer;
  draw.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  pointer(one);
  await wait(400);
  pointer(text);
  answer(one.cloneNode(true));
  await wait(0);
  expect(shown()).toBeNull();
});

test('the keyboard can open it, use it and return', async () => {
  const {document, one, card, key, panel, shown, wait} = setup();
  await card.openAndFocus(one);
  const button = panel.querySelector('button');
  expect(document.activeElement).toBe(button);
  key('Enter', button);
  expect(shown()).toBe('one');
  key('Escape', button);
  expect(document.activeElement).toBe(one);
  expect(shown()).toBeNull();

  // The page may have drawn the target again meanwhile.
  await card.openAndFocus(one);
  one.replaceWith(one.cloneNode(true));
  key('Escape', panel.querySelector('button'));
  expect(document.activeElement).toBe(document.querySelector('main'));

  await card.openAndFocus(document.querySelector('a'));
  document.querySelector('main').focus();
  await wait(300);
  expect(shown()).toBeNull();
});

test('a pinned card stays, moves with its owner, and gives way to another target only while pointed at', async () => {
  const {document, window, one, two, text, place, card, pointer, key, shown, wait} = setup();
  card.pin(null);
  const first = {top: 1};
  card.pin(one, first);
  await wait(0);
  expect(shown()).toBe('one');
  expect(place.mock.lastCall[1]).toBe(first);
  // Typing, a press, a scroll and the pointer leaving are its owner's business.
  expect(key('a').defaultPrevented).toBe(false);
  expect(key('Escape').defaultPrevented).toBe(false);
  pointer(one, {type: 'pointerdown'});
  document.querySelector('main').dispatchEvent(new window.Event('scroll'));
  pointer(one);
  pointer(text);
  await wait(1000);
  expect(shown()).toBe('one');
  const second = {top: 2};
  card.pin(one, second);
  expect(place.mock.lastCall[1]).toBe(second);

  pointer(two);
  await wait(400);
  expect(shown()).toBe('two');
  pointer(text);
  await wait(400);
  expect(shown()).toBe('one');
  expect(place.mock.lastCall[1]).toBe(second);
  card.pin(null);
  expect(shown()).toBeNull();

  // Letting go of nothing leaves a card the pointer opened.
  pointer(two);
  await wait(400);
  card.pin(null);
  expect(shown()).toBe('two');
});
