(function (root) {
  'use strict';

  // Images kept at original quality keep their pixels and all their metadata. What comes
  // after the image is dropped: padding, embedded preview copies and motion-photo videos,
  // which can double a camera file and never show in a browser. An HDR gain map changes how
  // the photo looks, so a JPEG that has one stays whole. Returns null to keep the file as is.

  const GAIN_MAP = /hdrgm|hdrgainmap|urn:iso:std:iso:ts:21496/;
  const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
  const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes);

  function concat(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  // The primary image runs to its end marker. The MPF segment indexes the images after it,
  // so it goes with them.
  function trimJPEG(bytes) {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let mpf = null;
    let at = 2;
    for (;;) {
      if (at + 2 > bytes.length || bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) {
        at++;
        continue;
      }
      if (marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      if (at + 4 > bytes.length) return null;
      const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
      if (end > bytes.length) return null;
      if (marker === 0xe2 && ascii(bytes, at + 4, 4) === 'MPF\0') mpf = [at, end];
      at = end;
      if (marker !== 0xda) continue;
      // Entropy-coded data runs to the next marker other than stuffing and restarts.
      for (at = bytes.indexOf(0xff, at); at >= 0; at = bytes.indexOf(0xff, at + 1)) {
        const next = bytes[at + 1];
        if (next !== 0 && next !== 0xff && (next < 0xd0 || next > 0xd7)) break;
      }
      if (at < 0) return null;
    }
    const end = at + 2;
    if (end >= bytes.length || GAIN_MAP.test(latin1(bytes.subarray(end)))) return null;
    if (!mpf) return bytes.slice(0, end);
    return concat([bytes.subarray(0, mpf[0]), bytes.subarray(mpf[1], end)]);
  }

  function trimPNG(bytes) {
    if (ascii(bytes, 1, 3) !== 'PNG') return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 8;
    for (;;) {
      if (at + 12 > bytes.length) return null;
      const type = ascii(bytes, at + 4, 4);
      at += 12 + view.getUint32(at);
      if (at > bytes.length) return null;
      if (type === 'IEND') break;
    }
    return at < bytes.length ? bytes.slice(0, at) : null;
  }

  function trimWebP(bytes) {
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
    const end = 8 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
    return end < bytes.length ? bytes.slice(0, end) : null;
  }

  const TRIMMERS = {'image/jpeg': trimJPEG, 'image/png': trimPNG, 'image/webp': trimWebP};

  function trim(bytes, type) {
    try {
      return TRIMMERS[type]?.(bytes) || null;
    } catch (_) {
      return null;
    }
  }

  root.VylkImageTrim = Object.freeze({trim});
})(typeof window !== 'undefined' ? window : globalThis);
