import {inflateSync} from 'node:zlib';
import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/thumbhash.js';

const {aspectRatio, decode, encode, png, toDataURL} = globalThis.VylkThumbHash;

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

describe('thumbhash', () => {
  test('a solid colour decodes back to that colour', () => {
    const hash = encode(
      20,
      20,
      image(20, 20, () => [200, 40, 30, 255]),
    );
    expect(hash.length).toBeLessThanOrEqual(25);
    const {rgba} = decode(hash);
    const [r, g, b, a] = rgba.subarray(0, 4);
    expect(Math.abs(r - 200)).toBeLessThan(12);
    expect(Math.abs(g - 40)).toBeLessThan(12);
    expect(Math.abs(b - 30)).toBeLessThan(12);
    expect(a).toBe(255);
  });

  test('keeps the orientation and a left-to-right gradient', () => {
    const wide = encode(
      100,
      50,
      image(100, 50, (x) => [x * 2.5, x * 2.5, x * 2.5, 255]),
    );
    expect(aspectRatio(wide)).toBeGreaterThan(1.5);
    const {w, rgba} = decode(wide);
    expect(rgba[(w - 1) * 4]).toBeGreaterThan(rgba[0] + 100);
    const tall = encode(
      40,
      100,
      image(40, 100, () => [10, 200, 10, 255]),
    );
    expect(aspectRatio(tall)).toBeLessThan(0.7);
  });

  test('transparent pixels keep their alpha', () => {
    const hash = encode(
      10,
      10,
      image(10, 10, (x) => [0, 0, 255, x < 5 ? 0 : 255]),
    );
    const {w, rgba} = decode(hash);
    expect(rgba[3]).toBeLessThan(100);
    expect(rgba[(w - 1) * 4 + 3]).toBeGreaterThan(155);
  });

  test('writes a valid PNG with correct checksums', () => {
    const rgba = image(3, 2, (x, y) => [x * 80, y * 120, 7, 255]);
    const bytes = Uint8Array.from(png(3, 2, rgba));
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer);
    let offset = 8;
    const chunks = {};
    while (offset < bytes.length) {
      const length = view.getUint32(offset);
      const typed = bytes.subarray(offset + 4, offset + 8 + length);
      chunks[String.fromCharCode(...typed.subarray(0, 4))] = typed.subarray(4);
      expect(view.getUint32(offset + 8 + length)).toBe(bitwiseCRC(typed));
      offset += 12 + length;
    }
    expect(Object.keys(chunks)).toEqual(['IHDR', 'IDAT', 'IEND']);
    const raw = inflateSync(chunks.IDAT);
    expect([...raw]).toEqual([0, ...rgba.subarray(0, 12), 0, ...rgba.subarray(12)]);
    expect(
      toDataURL(
        encode(
          4,
          4,
          image(4, 4, () => [1, 2, 3, 255]),
        ),
      ),
    ).toMatch(/^data:image\/png;base64,/);
  });
});
