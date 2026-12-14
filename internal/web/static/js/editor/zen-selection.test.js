import {expect, test} from 'bun:test';
await import('./zen-selection.js');

test('selection scrolling ramps gently and stays capped outside either edge', () => {
  const {velocity} = globalThis.VylkZenSelection;
  expect(velocity(300, 100, 500)).toBe(0);
  expect(velocity(482, 100, 500)).toBe(60);
  expect(velocity(118, 100, 500)).toBe(-60);
  expect(velocity(500, 100, 500)).toBe(240);
  expect(velocity(9000, 100, 500)).toBe(240);
  expect(velocity(-9000, 100, 500)).toBe(-240);
  expect(velocity(0, 0, 0)).toBe(0);
});

test('selection scrolling ramps across a horizontal edge the same way', () => {
  const {horizontalVelocity} = globalThis.VylkZenSelection;
  expect(horizontalVelocity(400, 100, 700)).toBe(0);
  expect(horizontalVelocity(682, 100, 700)).toBe(60);
  expect(horizontalVelocity(118, 100, 700)).toBe(-60);
  expect(horizontalVelocity(700, 100, 700)).toBe(240);
  expect(horizontalVelocity(9000, 100, 700)).toBe(240);
  expect(horizontalVelocity(0, 0, 0)).toBe(0);
});

// jsdom has no layout or pointer input, so the pane and its frames are explicit.
function selectionHarness({scrollHeight = 2000, clientHeight = 400, wide = null} = {}) {
  const frames = new Map();
  const listeners = new Map();
  let nextFrame = 1;
  const rect = {top: 100, bottom: 500, left: 0, right: 800, width: 800, height: 400};
  const element = {
    scrollTop: 0,
    addEventListener(type, handler) {
      listeners.set(`element:${type}`, handler);
    },
    getBoundingClientRect: () => rect,
    contains: () => true,
  };
  Object.defineProperty(element, 'scrollHeight', {value: scrollHeight, configurable: true});
  Object.defineProperty(element, 'clientHeight', {value: clientHeight, configurable: true});
  const editor = {
    element,
    active: true,
    composing: false,
    selecting: false,
    length: 500,
    offsets: {prefix: () => 0},
    pointOffset: () => 0,
    setSelection() {},
    cancelTypingAnchor() {},
    focus() {},
    selection: () => ({start: 0, end: 0, direction: 'forward'}),
  };
  const document = {
    hidden: false,
    createRange: () => null,
    dispatchEvent() {},
    addEventListener() {},
    caretPositionFromPoint: () => ({offsetNode: element, offset: 0}),
    elementFromPoint: () => wide || element,
  };
  const window = {
    AbortController,
    Event,
    requestAnimationFrame(callback) {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    addEventListener(type, handler) {
      listeners.set(`window:${type}`, handler);
    },
  };
  globalThis.VylkZenSelection.create({editor, document, window});
  let clock = 0;
  const event = (fields) => ({preventDefault() {}, ...fields});
  return {
    element,
    frames,
    start(clientX, clientY) {
      listeners.get('element:mousedown')?.(event({button: 0, detail: 1, clientX, clientY}));
    },
    move(clientX, clientY) {
      listeners.get('window:mousemove')?.(event({buttons: 1, clientX, clientY}));
    },
    release() {
      listeners.get('window:mouseup')?.(event({}));
    },
    runFrames(maximum = 30, interval = 32) {
      for (let count = 0; count < maximum && frames.size; count++) {
        const [id, callback] = frames.entries().next().value;
        frames.delete(id);
        callback(clock);
        clock += interval;
      }
    },
  };
}

test('selection scrolling creeps toward the edge and never outruns its cap', () => {
  const context = selectionHarness();
  context.start(400, 300);
  context.move(400, 9000);
  const deltas = [];
  for (let frame = 0; frame < 5; frame++) {
    const before = context.element.scrollTop;
    context.runFrames(1);
    deltas.push(context.element.scrollTop - before);
  }
  expect(deltas[0]).toBe(0);
  expect(deltas.slice(1).every((delta) => delta > 0)).toBe(true);
  // 240 CSS pixels per second is the most a 32ms frame may move.
  expect(Math.max(...deltas)).toBeLessThanOrEqual(7.68);
});

test('selection scrolling stays still in the middle of the pane', () => {
  const context = selectionHarness();
  context.start(400, 300);
  context.move(400, 304);
  context.runFrames();
  expect(context.element.scrollTop).toBe(0);
});

test('selection scrolling stops at either end of the scroll range', () => {
  const down = selectionHarness();
  down.start(400, 300);
  down.move(400, 9000);
  down.runFrames(1000);
  expect(down.element.scrollTop).toBe(1600);

  const up = selectionHarness();
  up.element.scrollTop = 800;
  up.start(400, 300);
  up.move(400, -9000);
  up.runFrames(1000);
  expect(up.element.scrollTop).toBe(0);
});

test('selection scrolling stops as soon as the pointer is released', () => {
  const context = selectionHarness();
  context.start(400, 300);
  context.move(400, 9000);
  context.runFrames(3);
  const released = context.element.scrollTop;
  context.release();
  context.runFrames();
  expect(context.element.scrollTop).toBe(released);
});

test('a drag scrolls a wide box sideways instead of leaving it clipped', () => {
  const box = {
    scrollWidth: 600,
    clientWidth: 200,
    scrollLeft: 0,
    getBoundingClientRect: () => ({
      top: 100,
      bottom: 500,
      left: 100,
      right: 300,
      width: 200,
      height: 400,
    }),
  };
  const context = selectionHarness({wide: box});
  context.start(150, 300);
  context.move(295, 300);
  context.runFrames(2);
  expect(box.scrollLeft).toBeGreaterThan(0);
  expect(box.scrollLeft).toBeLessThanOrEqual(7.68);
  context.release();
  const stopped = box.scrollLeft;
  context.runFrames();
  expect(box.scrollLeft).toBe(stopped);
});
