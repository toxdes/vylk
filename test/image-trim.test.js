import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/editor/image-trim.js';

const {trim} = globalThis.VylkImageTrim;
const text = (value) => [...new TextEncoder().encode(value)];
const be16 = (n) => [n >> 8, n & 255];
const le32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const be32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const segment = (marker, body) => [0xff, marker, ...be16(body.length + 2), ...body];

const exif = segment(0xe1, [...text('Exif\0\0MM\0*'), ...be32(8), ...text('GPS 51.5N')]);
const xmp = segment(0xe1, text('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'));
const icc = segment(0xe2, text('ICC_PROFILE\0\x01\x01colour'));
const mpf = segment(0xe2, text('MPF\0offsets'));
const sos = segment(0xda, [1, 1, 0, 0, 63, 0]);
// Entropy data with a stuffed 0xFF and a restart marker, which do not end the scan.
const scan = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56];

function jpeg(...middle) {
  return Uint8Array.from([
    0xff,
    0xd8,
    ...middle.flat(),
    ...segment(0xdb, [0, ...Array(64).fill(1)]),
    ...sos,
    ...scan,
    ...segment(0xc4, [0, ...Array(16).fill(0)]),
    ...sos,
    ...scan,
    0xff,
    0xd9,
  ]);
}
const after = (image, ...tail) => Uint8Array.from([...image, ...tail]);
const preview = [...jpeg(segment(0xe1, text('Exif\0\0preview'))), ...Array(40).fill(0)];

describe('image trimming', () => {
  test('a JPEG keeps all its metadata and loses what comes after the image', () => {
    const primary = jpeg(exif, xmp, icc);
    expect([...trim(after(primary, ...preview), 'image/jpeg')]).toEqual([...primary]);
  });

  test('fill bytes before the end marker do not hide it', () => {
    const image = [...jpeg(exif)];
    image.splice(-2, 0, 0xff);
    expect([...trim(after(image, ...preview), 'image/jpeg')]).toEqual(image);
  });

  test('the MPF index goes with the images it lists', () => {
    expect([...trim(after(jpeg(exif, mpf, icc), ...preview), 'image/jpeg')]).toEqual([
      ...jpeg(exif, icc),
    ]);
  });

  test('a JPEG with an HDR gain map, or nothing after it, stays whole', () => {
    const gainMap = jpeg(segment(0xe1, text('http://ns.adobe.com/xap/1.0/\0hdrgm:Version')));
    expect(trim(after(jpeg(exif, mpf), ...gainMap), 'image/jpeg')).toBeNull();
    const apple = jpeg(segment(0xe1, text('urn:com:apple:photo:2020:aux:hdrgainmap')));
    expect(trim(after(jpeg(mpf), ...apple), 'image/jpeg')).toBeNull();
    expect(trim(jpeg(exif, mpf), 'image/jpeg')).toBeNull();
  });

  test('a PNG keeps every chunk and loses bytes after its end', () => {
    const chunk = (type, body) => [...be32(body.length), ...text(type), ...body, 0, 0, 0, 0];
    const image = Uint8Array.from([
      0x89,
      ...text('PNG\r\n\x1a\n'),
      ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
      ...chunk('eXIf', text('MM\0*GPS')),
      ...chunk('IDAT', [1, 2, 3]),
      ...chunk('IEND', []),
    ]);
    expect([...trim(after(image, 0, 0, 0), 'image/png')]).toEqual([...image]);
    expect(trim(image, 'image/png')).toBeNull();
  });

  test('a WebP keeps every chunk and loses bytes after its RIFF data', () => {
    const body = [...text('WEBP'), ...text('VP8L'), ...le32(3), 0x2f, 1, 2, 0];
    const image = Uint8Array.from([...text('RIFF'), ...le32(body.length), ...body]);
    expect([...trim(after(image, 9, 9), 'image/webp')]).toEqual([...image]);
    expect(trim(image, 'image/webp')).toBeNull();
  });

  test('unreadable files and other types are left alone', () => {
    const whole = after(jpeg(exif), ...preview);
    expect(trim(whole.subarray(0, jpeg(exif).length - 6), 'image/jpeg')).toBeNull();
    expect(trim(Uint8Array.from(text('not an image')), 'image/png')).toBeNull();
    expect(trim(whole, 'image/gif')).toBeNull();
  });
});
