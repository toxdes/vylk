import {expect, test} from 'bun:test';

await import('./preview-drag-layout.js');

const layout = globalThis.VylkPreviewDragLayout;

// jsdom measures every box as zero; the preview and its scroll range are explicit.
function preview({top = 0, bottom = 600, scrollTop = 0, scrollHeight = 2000} = {}) {
  const element = {scrollTop};
  Object.defineProperty(element, 'scrollHeight', {value: scrollHeight, configurable: true});
  Object.defineProperty(element, 'clientHeight', {value: bottom - top, configurable: true});
  element.getBoundingClientRect = () => ({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
  });
  return element;
}

function entry(start, end, rect, scope = 'main') {
  return {
    start,
    end,
    scope,
    card: {isConnected: true, getBoundingClientRect: () => rect},
    element: {isConnected: true},
  };
}

const block = (top, left = 300, right = 420) => ({
  top,
  bottom: top + 40,
  left,
  right,
  width: right - left,
  height: 40,
  x: left,
  y: top,
});

const source = entry(0, 5, block(0));

test('preview auto-scroll rests in the middle and pushes toward either edge', () => {
  const element = preview({scrollTop: 500});
  expect(layout.autoScrollDelta(element, 300)).toBe(0);
  expect(layout.autoScrollDelta(element, 36)).toBeLessThan(0);
  expect(layout.autoScrollDelta(element, 564)).toBeGreaterThan(0);
});

test('preview auto-scroll speed grows with elapsed time and caps at one frame', () => {
  const element = preview({scrollTop: 500});
  const slow = layout.autoScrollDelta(element, 0, 10);
  const faster = layout.autoScrollDelta(element, 0, 20);
  expect(faster).toBeCloseTo(slow * 2);
  expect(layout.autoScrollDelta(element, 0, 1000)).toBe(-24);
});

test('preview auto-scroll stops at the top or bottom of the scroll range', () => {
  expect(layout.autoScrollDelta(preview({scrollTop: 0}), 0)).toBe(0);
  expect(layout.autoScrollDelta(preview({scrollTop: 1400}), 600)).toBe(0);
});

test('preview drop target prefers the nearest block vertically', () => {
  const aligned = entry(10, 20, block(100, 700, 800));
  const below = entry(30, 40, block(200, 300, 500));
  const target = layout.target(preview(), [source, aligned, below], 400, 120, 0, 'main');
  expect(target.start).toBe(10);
  expect(target.element).toBe(aligned.element);
});

test('preview drop target uses horizontal distance to break a vertical tie', () => {
  const far = entry(10, 20, block(100, 700, 800));
  const near = entry(30, 40, block(100, 300, 420));
  const target = layout.target(preview(), [source, far, near], 400, 120, 0, 'main');
  expect(target.start).toBe(30);
});

test('preview drop target flips to the side of the block midline', () => {
  const before = layout.target(preview(), [source, entry(10, 20, block(100))], 400, 110, 0, 'main');
  const after = layout.target(preview(), [source, entry(10, 20, block(100))], 400, 130, 0, 'main');
  expect(before.placement).toBe('before');
  expect(after.placement).toBe('after');
});

test('preview drop target skips blocks that overlap the dragged source', () => {
  const dragged = entry(10, 20, block(0));
  const overlapping = entry(15, 25, block(100));
  const later = entry(30, 40, block(200));
  const target = layout.target(preview(), [dragged, overlapping, later], 400, 110, 10, 'main');
  expect(target.start).toBe(30);
});

test('preview drop target is empty outside the preview', () => {
  expect(layout.target(preview(), [source, entry(10, 20, block(100))], -1, 120, 0, 'main')).toBe(
    null,
  );
  expect(layout.target(preview(), [source, entry(10, 20, block(100))], 400, 601, 0, 'main')).toBe(
    null,
  );
});
