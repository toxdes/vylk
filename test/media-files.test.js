import {afterEach, beforeEach, expect, test, vi} from 'vitest';

await import('../internal/web/static/js/core/asset-response-policy.js');
await import('../internal/web/static/js/core/thumbhash.js');
await import('../internal/web/static/js/editor/media-files.js');

// Media elements that load, seek and draw at once; `file` describes what they find.
function pipeline(file) {
  const seeks = [];
  const sources = [];
  const drawn = [];
  class Media extends EventTarget {
    constructor(kind) {
      super();
      this.kind = kind;
      this.duration = file.duration;
      this.videoWidth = file.width || 0;
      this.videoHeight = file.height || 0;
    }
    set src(value) {
      sources.push(value);
      queueMicrotask(() => this.dispatchEvent(new Event(file.broken ? 'error' : 'loadedmetadata')));
    }
    set currentTime(value) {
      seeks.push(value);
      this.at = Math.min(value, file.length ?? file.duration);
      queueMicrotask(() => {
        this.dispatchEvent(new Event('timeupdate'));
        this.dispatchEvent(new Event('seeked'));
      });
    }
    get currentTime() {
      return this.at || 0;
    }
    removeAttribute() {}
    load() {}
  }
  const canvas = () => ({
    getContext: () => ({
      drawImage: (_, x, y, width, height) => drawn.push([width, height]),
      getImageData: (x, y, w, h) => ({data: new Uint8ClampedArray(w * h * 4).fill(255)}),
    }),
    toBlob: (done, type) => done(new Blob(['jpeg'], {type})),
  });
  const decodeAudioData = vi.fn(async () => ({
    numberOfChannels: 1,
    length: file.samples?.length,
    getChannelData: () => file.samples,
  }));
  const window = {
    document: {createElement: (name) => (name === 'canvas' ? canvas() : new Media(name))},
    setTimeout,
    clearTimeout,
    URL: {createObjectURL: () => 'blob:file', revokeObjectURL: vi.fn()},
    OfflineAudioContext: class {
      decodeAudioData = decodeAudioData;
    },
  };
  const media = globalThis.VylkMediaFiles.create({window});
  return {...media, decodeAudioData, drawn, seeks, sources, window};
}

beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0.5));
afterEach(() => vi.restoreAllMocks());

const file = (name, type) => new File(['bytes'], name, {type});

test('a video keeps its size, length and the frame its previews show', async () => {
  const {prepare, seeks, window} = pipeline({duration: 40.008, width: 1920, height: 1080});
  const clip = file('clip.webm', 'video/webm');
  expect(await prepare(clip)).toEqual({
    blob: clip,
    name: 'clip.webm',
    mime: 'video/webm',
    image: false,
    media: {w: 1920, h: 1080, duration: 40.01, frame: 20.01, thumbhash: expect.any(String)},
  });
  expect(seeks).toEqual([20.01]);
  expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:file');
});

test('the frame is picked at random, away from both ends', async () => {
  for (const [value, frame] of [
    [0, 10],
    [0.999, 89.92],
  ]) {
    vi.spyOn(Math, 'random').mockReturnValue(value);
    const {prepare} = pipeline({duration: 100, width: 10, height: 10});
    expect((await prepare(file('a.mp4', 'video/mp4'))).media.frame).toBe(frame);
  }
});

test('the thumbnail draws the chosen frame, at most 640 pixels a side', async () => {
  const {thumbnail, seeks, sources, drawn} = pipeline({duration: 40, width: 1920, height: 1080});
  expect((await thumbnail('/assets/x', {frame: 12.5})).type).toBe('image/jpeg');
  expect({seeks, sources, drawn}).toEqual({
    seeks: [12.5],
    sources: ['/assets/x'],
    drawn: [[640, 360]],
  });
  expect(await pipeline({broken: true}).thumbnail('/assets/x')).toBeNull();
});

test('audio keeps its length and the shape of its sound', async () => {
  const samples = Float32Array.from({length: 640}, (_, i) => (i < 320 ? 0.5 : i < 480 ? 0.25 : 0));
  const {prepare} = pipeline({duration: 30, samples});
  const {media} = await prepare(file('talk.wav', 'audio/vnd.wave'));
  expect(media).toEqual({
    duration: 30,
    peaks: 'z'.repeat(32) + 'i'.repeat(16) + '0'.repeat(16),
  });
});

test('a long sound is not decoded, and silence or a failed decode leaves no shape', async () => {
  const long = pipeline({duration: 20 * 60 + 1, samples: new Float32Array(64)});
  expect((await long.prepare(file('a.mp3', 'audio/mpeg'))).media).toEqual({duration: 1201});
  expect(long.decodeAudioData).not.toHaveBeenCalled();
  const silent = pipeline({duration: 5, samples: new Float32Array(64)});
  expect((await silent.prepare(file('a.mp3', 'audio/mpeg'))).media).toEqual({duration: 5});
  const failing = pipeline({duration: 5});
  failing.decodeAudioData.mockRejectedValue(new Error('no'));
  expect((await failing.prepare(file('a.mp3', 'audio/mpeg'))).media).toEqual({duration: 5});
});

test('a browser recording that states no length is read to its end', async () => {
  const {prepare} = pipeline({duration: Infinity, length: 7.25, samples: new Float32Array(64)});
  expect((await prepare(file('memo.weba', 'audio/webm'))).media).toEqual({duration: 7.25});
});

test('a file this browser cannot play becomes an ordinary file', async () => {
  const {accepts, prepare} = pipeline({broken: true});
  expect(accepts(file('a.mov', 'video/quicktime'))).toBe(true);
  expect((await prepare(file('a.mov', 'video/quicktime'))).media).toBeUndefined();
  const sound = pipeline({duration: 5, width: 0});
  expect((await sound.prepare(file('a.mp4', 'video/mp4'))).media).toBeUndefined();
  expect(accepts(file('a.mkv', 'video/x-matroska'))).toBe(false);
  expect(accepts(file('a.png', 'image/png'))).toBe(false);
});
