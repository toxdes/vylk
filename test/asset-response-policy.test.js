import {readFileSync} from 'node:fs';
import {describe, expect, test} from 'vitest';

await import('../internal/web/static/js/core/asset-response-policy.js');

const {kindOf, mediaType, opensInline, parseRange, responseHeaders} =
  globalThis.VylkAssetResponsePolicy;
// The same table pins the server's copy of this policy (internal/asset/policy_test.go).
const fixture = JSON.parse(
  readFileSync(new URL('../internal/asset/testdata/response-policy.json', import.meta.url)),
);

const ranges = JSON.parse(
  readFileSync(new URL('../internal/asset/testdata/ranges.json', import.meta.url)),
);

describe('ranges', () => {
  test.each(ranges)('$why', ({header, size, range}) => {
    const want = Array.isArray(range) ? {start: range[0], end: range[1]} : range;
    expect(parseRange(header, size)).toEqual(want);
  });
});

test('a note shows images, videos and audio in place and links the rest', () => {
  expect(
    ['image/png', 'video/mp4', 'audio/mpeg; x=1', 'application/pdf', 'video/x-matroska', ''].map(
      (type) => [kindOf(type), opensInline(type)],
    ),
  ).toEqual([
    ['image', true],
    ['video', true],
    ['audio', true],
    ['file', true],
    ['file', false],
    ['file', false],
  ]);
});

test('a media file gets one type whatever its system calls it', () => {
  for (const [name, type, want] of [
    ['a.wav', 'audio/vnd.wave', 'audio/wav'],
    ['a.ogg', 'application/ogg', 'audio/ogg'],
    ['a.M4V', 'video/x-m4v', 'video/mp4'],
    ['a.mp3', '', 'audio/mpeg'],
    ['a.webm', 'audio/webm', 'audio/webm'],
    ['a.mkv', 'video/x-matroska', 'video/x-matroska'],
    ['a.mp4', 'text/html', 'text/html'],
    ['notes', '', ''],
  ])
    expect(mediaType(name, type), name).toBe(want);
});

describe('asset response headers', () => {
  test.each(fixture.cases)('$why', ({mime, name, download, headers}) => {
    expect(responseHeaders({mime, name, download})).toEqual({...fixture.common, ...headers});
  });
});
