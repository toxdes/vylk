import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/editor/image-crop.js';

const {fitAspect, isWhole, move, pixels, resize} = globalThis.VylkImageCrop;

describe('image crop', () => {
  test('a ratio takes the largest centred area of that shape', () => {
    expect(fitAspect(null, 400, 300)).toEqual({x: 0, y: 0, w: 400, h: 300});
    expect(fitAspect(1, 400, 300)).toEqual({x: 50, y: 0, w: 300, h: 300});
    expect(fitAspect(16 / 9, 300, 400)).toEqual({x: 0, y: 115.625, w: 300, h: 168.75});
  });

  test('moving stops at the edges', () => {
    const rect = {x: 10, y: 10, w: 100, h: 50};
    expect(move(rect, 500, -500, 400, 300)).toEqual({x: 300, y: 0, w: 100, h: 50});
    expect(move(rect, -20, 30, 400, 300)).toEqual({x: 0, y: 40, w: 100, h: 50});
  });

  test('dragging a corner keeps the opposite one and stays inside the image', () => {
    const rect = {x: 100, y: 100, w: 100, h: 100};
    expect(resize(rect, 'se', 250, 180, null, 400, 300)).toEqual({x: 100, y: 100, w: 150, h: 80});
    expect(resize(rect, 'nw', -50, 20, null, 400, 300)).toEqual({x: 0, y: 20, w: 200, h: 180});
    expect(resize(rect, 'ne', 900, -900, null, 400, 300)).toEqual({x: 100, y: 0, w: 300, h: 200});
    // Past the anchor it stops at the smallest size instead of flipping.
    expect(resize(rect, 'sw', 500, 50, null, 400, 300)).toEqual({x: 184, y: 100, w: 16, h: 16});
  });

  test('a ratio holds while dragging, even against an edge', () => {
    const rect = {x: 100, y: 100, w: 100, h: 100};
    expect(resize(rect, 'se', 300, 150, 1, 400, 300)).toEqual({x: 100, y: 100, w: 50, h: 50});
    expect(resize(rect, 'se', 400, 300, 2, 400, 300)).toEqual({x: 100, y: 100, w: 300, h: 150});
    expect(resize(rect, 'se', 400, 300, 0.5, 400, 300)).toEqual({x: 100, y: 100, w: 100, h: 200});
  });

  test('dragging an edge moves only that side', () => {
    const rect = {x: 100, y: 100, w: 100, h: 100};
    expect(resize(rect, 'e', 260, 999, null, 400, 300)).toEqual({x: 100, y: 100, w: 160, h: 100});
    expect(resize(rect, 'w', -40, 0, null, 400, 300)).toEqual({x: 0, y: 100, w: 200, h: 100});
    expect(resize(rect, 'n', 0, 60, null, 400, 300)).toEqual({x: 100, y: 60, w: 100, h: 140});
    expect(resize(rect, 's', 0, 900, null, 400, 300)).toEqual({x: 100, y: 100, w: 100, h: 200});
  });

  test('with a ratio, an edge grows the other side around its centre until it meets the image', () => {
    const rect = {x: 100, y: 100, w: 100, h: 100};
    expect(resize(rect, 'e', 240, 0, 1, 400, 300)).toEqual({x: 100, y: 80, w: 140, h: 140});
    // Centred 100 from the top, the height can only reach 200, so the width stops there too.
    const high = {x: 100, y: 50, w: 100, h: 100};
    expect(resize(high, 'e', 400, 0, 1, 400, 300)).toEqual({x: 100, y: 0, w: 200, h: 200});
    expect(resize(rect, 's', 0, 160, 2, 400, 300)).toEqual({x: 90, y: 100, w: 120, h: 60});
    expect(resize(rect, 'n', 0, 0, 4, 400, 300)).toEqual({x: 0, y: 125, w: 300, h: 75});
  });

  test('pixels round inside the image; the whole image means no crop', () => {
    expect(pixels({x: 0.4, y: 0.6, w: 399.7, h: 299.4}, 400, 300)).toEqual({
      x: 0,
      y: 1,
      w: 400,
      h: 299,
    });
    expect(isWhole({x: 0.3, y: 0.2, w: 399.8, h: 299.6}, 400, 300)).toBe(true);
    expect(isWhole({x: 0, y: 0, w: 398, h: 300}, 400, 300)).toBe(false);
  });
});
