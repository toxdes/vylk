import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/thumbhash.js';
import '../internal/web/static/js/editor/image-trim.js';
import '../internal/web/static/js/editor/image-compress.js';

// A canvas that writes the types in `writes` (anything else comes out as PNG, as browsers
// do), at a hundredth of a byte a pixel; `alpha` makes every pixel half transparent.
function fakeWindow({writes = ['image/webp', 'image/jpeg', 'image/png'], alpha = false} = {}) {
  class OffscreenCanvas {
    constructor(width, height) {
      Object.assign(this, {width, height});
    }
    getContext() {
      return {
        drawImage() {},
        fillRect() {},
        getImageData: (x, y, w, h) => ({
          data: new Uint8ClampedArray(w * h * 4).map((_, i) => (alpha && i % 4 === 3 ? 128 : 255)),
        }),
      };
    }
    async convertToBlob({type}) {
      const written = writes.includes(type) ? type : 'image/png';
      return new Blob(['x'.repeat(Math.round((this.width * this.height) / 100))], {
        type: written,
      });
    }
  }
  const createImageBitmap = async () => ({width: 3200, height: 2400, close() {}});
  return {OffscreenCanvas, File, createImageBitmap};
}

const photo = (type = 'image/jpeg', name = 'photo.jpg') =>
  new File(['x'.repeat(100_000)], name, {type});
const prepare = (window, file, options) =>
  globalThis.VylkImageCompress.create({window}).prepare(file, options);

describe('image compression', () => {
  test('compressing writes WebP at 1600 px', async () => {
    for (const [type, name] of [
      ['image/jpeg', 'photo.jpg'],
      ['image/png', 'photo.png'],
    ]) {
      const result = await prepare(fakeWindow(), photo(type, name), {compress: true});
      expect(result).toMatchObject({
        name: 'photo.webp',
        mime: 'image/webp',
        width: 1600,
        height: 1200,
        compressed: true,
      });
      expect(result.blob.size).toBe(19_200);
    }
  });

  test('a browser that cannot write WebP writes JPEG, or keeps a transparent original', async () => {
    const noWebP = {writes: ['image/jpeg', 'image/png']};
    const opaque = await prepare(fakeWindow(noWebP), photo(), {compress: true});
    expect(opaque).toMatchObject({name: 'photo.jpg', mime: 'image/jpeg', compressed: true});
    const clear = await prepare(fakeWindow({...noWebP, alpha: true}), photo('image/png', 'a.png'), {
      compress: true,
    });
    expect(clear).toMatchObject({name: 'a.png', mime: 'image/png', compressed: false});
    expect(clear.blob.size).toBe(100_000);
  });

  test('an original keeps its type and size when compression is off or would not help', async () => {
    const off = await prepare(fakeWindow(), photo(), {compress: false});
    expect(off).toMatchObject({name: 'photo.jpg', mime: 'image/jpeg', compressed: false});
    const small = new File(['x'.repeat(1_000)], 'small.jpg', {type: 'image/jpeg'});
    const kept = await prepare(fakeWindow(), small, {compress: true});
    expect(kept).toMatchObject({mime: 'image/jpeg', compressed: false});
    expect(kept.blob.size).toBe(1_000);
  });
});
