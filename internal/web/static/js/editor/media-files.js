(function (root) {
  'use strict';

  // Reads what a note needs to show a video or audio file before any of it loads: its length,
  // a video's size and one frame, and the shape of a sound.
  const WAIT_MS = 15_000;
  const POSTER_SIDE = 640;
  const HASH_SIDE = 100;
  // Decoding takes about 20 MB of memory a minute, so a longer sound shows no waveform.
  const DECODE_SECONDS = 20 * 60;
  const DECODE_BYTES = 100 * 1024 * 1024;
  const PEAKS = 64;

  function create({window, random = Math.random}) {
    const {document} = window;

    // Resolves on `name`; rejects when the file fails or nothing happens for a while.
    function once(media, name) {
      return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => done(reject, new Error(`no ${name}`)), WAIT_MS);
        const done = (settle, value) => {
          window.clearTimeout(timer);
          media.removeEventListener(name, arrived);
          media.removeEventListener('error', failed);
          settle(value);
        };
        const arrived = () => done(resolve);
        const failed = () => done(reject, media.error || new Error('cannot play this file'));
        media.addEventListener(name, arrived);
        media.addEventListener('error', failed);
      });
    }

    // Opens `source` in an element that is never shown, runs `work`, and lets the file go.
    async function using(kind, source, work) {
      const media = document.createElement(kind);
      media.muted = true;
      media.playsInline = true;
      media.preload = kind === 'video' ? 'auto' : 'metadata';
      try {
        const ready = once(media, 'loadedmetadata');
        media.src = source;
        await ready;
        return await work(media);
      } finally {
        media.removeAttribute('src');
        media.load();
      }
    }

    // A recording made in a browser states no length until it is read to its end.
    async function length(media) {
      if (media.duration === Infinity) {
        const moved = once(media, 'timeupdate');
        media.currentTime = 1e7;
        await moved;
      }
      const seconds = Number.isFinite(media.duration) ? media.duration : media.currentTime;
      return Math.round(seconds * 100) / 100;
    }

    async function draw(video, at, side) {
      const seeked = once(video, 'seeked');
      video.currentTime = at;
      await seeked;
      const {videoWidth, videoHeight} = video;
      const scale = Math.min(1, side / Math.max(videoWidth, videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(videoWidth * scale));
      canvas.height = Math.max(1, Math.round(videoHeight * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas;
    }

    // The frame to show is picked here and kept, so the blurred preview and the thumbnail
    // made later show the same one. The first moments are often black.
    function readVideo(source) {
      return using('video', source, async (video) => {
        if (!video.videoWidth) throw new Error('no picture');
        const duration = await length(video);
        const frame = Math.round(duration * (0.1 + 0.8 * random()) * 100) / 100;
        const canvas = await draw(video, frame, HASH_SIDE);
        const {width, height} = canvas;
        const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        const hash = root.VylkThumbHash.encode(width, height, pixels);
        return {
          w: video.videoWidth,
          h: video.videoHeight,
          duration,
          frame,
          thumbhash: root.VylkThumbHash.toBase64(hash),
        };
      });
    }

    // Loudness over PEAKS equal parts, each a base-36 digit against the loudest.
    function shape(buffer) {
      const channels = Array.from({length: buffer.numberOfChannels}, (_, index) =>
        buffer.getChannelData(index),
      );
      const levels = Array.from({length: PEAKS}, (_, part) => {
        const from = Math.floor((part * buffer.length) / PEAKS);
        const to = Math.max(from + 1, Math.floor(((part + 1) * buffer.length) / PEAKS));
        let sum = 0;
        for (const samples of channels)
          for (let index = from; index < to; index++) sum += (samples[index] || 0) ** 2;
        return Math.sqrt(sum / ((to - from) * channels.length));
      });
      const loudest = Math.max(...levels);
      if (!loudest) return '';
      return levels.map((level) => Math.round((level / loudest) * 35).toString(36)).join('');
    }

    async function readAudio(source, file) {
      const duration = await using('audio', source, length);
      let peaks = '';
      if (duration <= DECODE_SECONDS && file.size <= DECODE_BYTES) {
        try {
          const context = new window.OfflineAudioContext(1, 1, 8000);
          peaks = shape(await context.decodeAudioData(await file.arrayBuffer()));
        } catch (_) {}
      }
      return {duration, ...(peaks ? {peaks} : {})};
    }

    const kindOf = (file) =>
      root.VylkAssetResponsePolicy.kindOf(
        root.VylkAssetResponsePolicy.mediaType(file.name, file.type),
      );
    const accepts = (file) => ['video', 'audio'].includes(kindOf(file));

    // Like the image pipeline's prepare. `media` holds the metadata to keep; it is missing
    // when this browser cannot play the file, which is then added as a link.
    async function prepare(file) {
      const mime = root.VylkAssetResponsePolicy.mediaType(file.name, file.type);
      const base = {blob: file, name: file.name || 'file', mime, image: false};
      const source = window.URL.createObjectURL(file);
      try {
        const read = kindOf(file) === 'video' ? readVideo : readAudio;
        return {...base, media: await read(source, file)};
      } catch (_) {
        return base;
      } finally {
        window.URL.revokeObjectURL(source);
      }
    }

    // A JPEG of the video's chosen frame, or null. `source` is a URL that answers ranges, so
    // only the parts around the frame are read.
    async function thumbnail(source, {frame} = {}) {
      try {
        const canvas = await using('video', source, (video) =>
          draw(video, frame || 0, POSTER_SIDE),
        );
        const jpeg = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.75));
        return jpeg?.type === 'image/jpeg' ? jpeg : null;
      } catch (_) {
        return null;
      }
    }

    return {accepts, prepare, thumbnail};
  }

  root.VylkMediaFiles = Object.freeze({create, PEAKS});
})(typeof window !== 'undefined' ? window : globalThis);
