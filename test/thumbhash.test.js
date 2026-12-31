import {inflateSync} from 'node:zlib';
import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/thumbhash.js';

const {encode, toDataURL} = globalThis.VylkThumbHash;

function image(w, h, pixel) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(pixel(x, y), (y * w + x) * 4);
  return rgba;
}

function bitwiseCRC(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// The picture a browser shows for a hash: a PNG with valid checksums and unfiltered rows.
function shown(hash) {
  const [type, data] = toDataURL(hash).split(',');
  expect(type).toBe('data:image/png;base64');
  const bytes = new Uint8Array(Buffer.from(data, 'base64'));
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  const chunks = {};
  for (let offset = 8; offset < bytes.length;) {
    const length = view.getUint32(offset);
    const typed = bytes.subarray(offset + 4, offset + 8 + length);
    chunks[String.fromCharCode(...typed.subarray(0, 4))] = typed.subarray(4);
    expect(view.getUint32(offset + 8 + length)).toBe(bitwiseCRC(typed));
    offset += 12 + length;
  }
  expect(Object.keys(chunks)).toEqual(['IHDR', 'IDAT', 'IEND']);
  const [w, h] = [view.getUint32(16), view.getUint32(20)];
  const raw = inflateSync(chunks.IDAT);
  expect(raw.length).toBe(h * (w * 4 + 1));
  return {w, h, pixel: (x, y = 0) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4).subarray(0, 4)]};
}

describe('thumbhash', () => {
  test('a solid colour shows as that colour', () => {
    const hash = encode(
      20,
      20,
      image(20, 20, () => [200, 40, 30, 255]),
    );
    expect(hash.length).toBeLessThanOrEqual(25);
    const {w, h, pixel} = shown(hash);
    for (const [r, g, b, a] of [pixel(0), pixel(w - 1, h - 1)]) {
      expect(Math.abs(r - 200)).toBeLessThan(12);
      expect(Math.abs(g - 40)).toBeLessThan(12);
      expect(Math.abs(b - 30)).toBeLessThan(12);
      expect(a).toBe(255);
    }
  });

  test('keeps the orientation and a left-to-right gradient', () => {
    const wide = shown(
      encode(
        100,
        50,
        image(100, 50, (x) => [x * 2.5, x * 2.5, x * 2.5, 255]),
      ),
    );
    expect(wide.w / wide.h).toBeGreaterThan(1.5);
    expect(wide.pixel(wide.w - 1)[0]).toBeGreaterThan(wide.pixel(0)[0] + 100);
    const tall = shown(
      encode(
        40,
        100,
        image(40, 100, () => [10, 200, 10, 255]),
      ),
    );
    expect(tall.w / tall.h).toBeLessThan(0.7);
  });

  test('transparent pixels keep their alpha', () => {
    const {w, pixel} = shown(
      encode(
        10,
        10,
        image(10, 10, (x) => [0, 0, 255, x < 5 ? 0 : 255]),
      ),
    );
    expect(pixel(0)[3]).toBeLessThan(100);
    expect(pixel(w - 1)[3]).toBeGreaterThan(155);
  });
});
