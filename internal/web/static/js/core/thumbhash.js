(function (root) {
  'use strict';

  // ThumbHash (Evan Wallace's published algorithm, MIT): about 25 bytes that decode to a
  // blurred preview with the image's colours and aspect ratio.
  const {PI, abs, cos, max, min, round} = Math;

  function encode(w, h, rgba) {
    if (w > 100 || h > 100) throw new Error(`${w}x${h} does not fit in 100x100`);
    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    let avgA = 0;
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      const alpha = rgba[j + 3] / 255;
      avgR += (alpha / 255) * rgba[j];
      avgG += (alpha / 255) * rgba[j + 1];
      avgB += (alpha / 255) * rgba[j + 2];
      avgA += alpha;
    }
    if (avgA) {
      avgR /= avgA;
      avgG /= avgA;
      avgB /= avgA;
    }
    const hasAlpha = avgA < w * h;
    const limit = hasAlpha ? 5 : 7;
    const lx = max(1, round((limit * w) / max(w, h)));
    const ly = max(1, round((limit * h) / max(w, h)));
    const l = [];
    const p = [];
    const q = [];
    const a = [];
    // Composite onto the average colour, then split into luminance and two chroma planes.
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      const alpha = rgba[j + 3] / 255;
      const r = avgR * (1 - alpha) + (alpha / 255) * rgba[j];
      const g = avgG * (1 - alpha) + (alpha / 255) * rgba[j + 1];
      const b = avgB * (1 - alpha) + (alpha / 255) * rgba[j + 2];
      l[i] = (r + g + b) / 3;
      p[i] = (r + g) / 2 - b;
      q[i] = r - g;
      a[i] = alpha;
    }
    const channel = (values, nx, ny) => {
      let dc = 0;
      let scale = 0;
      const ac = [];
      const fx = [];
      for (let cy = 0; cy < ny; cy++) {
        for (let cx = 0; cx * ny < nx * (ny - cy); cx++) {
          let f = 0;
          for (let x = 0; x < w; x++) fx[x] = cos((PI / w) * cx * (x + 0.5));
          for (let y = 0; y < h; y++) {
            const fy = cos((PI / h) * cy * (y + 0.5));
            for (let x = 0; x < w; x++) f += values[x + y * w] * fx[x] * fy;
          }
          f /= w * h;
          if (cx || cy) {
            ac.push(f);
            scale = max(scale, abs(f));
          } else dc = f;
        }
      }
      if (scale) for (let i = 0; i < ac.length; i++) ac[i] = 0.5 + (0.5 / scale) * ac[i];
      return [dc, ac, scale];
    };
    const [lDC, lAC, lScale] = channel(l, max(3, lx), max(3, ly));
    const [pDC, pAC, pScale] = channel(p, 3, 3);
    const [qDC, qAC, qScale] = channel(q, 3, 3);
    const [aDC, aAC, aScale] = hasAlpha ? channel(a, 5, 5) : [];
    const landscape = w > h;
    const header24 =
      round(63 * lDC) |
      (round(31.5 + 31.5 * pDC) << 6) |
      (round(31.5 + 31.5 * qDC) << 12) |
      (round(31 * lScale) << 18) |
      ((hasAlpha ? 1 : 0) << 23);
    const header16 =
      (landscape ? ly : lx) |
      (round(63 * pScale) << 3) |
      (round(63 * qScale) << 9) |
      ((landscape ? 1 : 0) << 15);
    const hash = [
      header24 & 255,
      (header24 >> 8) & 255,
      header24 >> 16,
      header16 & 255,
      header16 >> 8,
    ];
    if (hasAlpha) hash.push(round(15 * aDC) | (round(15 * aScale) << 4));
    const start = hash.length;
    let index = 0;
    for (const ac of hasAlpha ? [lAC, pAC, qAC, aAC] : [lAC, pAC, qAC])
      for (const f of ac) {
        const at = start + (index >> 1);
        hash[at] = (hash[at] || 0) | (round(15 * f) << ((index++ & 1) << 2));
      }
    return new Uint8Array(hash);
  }

  function aspectRatio(hash) {
    const hasAlpha = hash[2] & 0x80;
    const landscape = hash[4] & 0x80;
    const lx = landscape ? (hasAlpha ? 5 : 7) : hash[3] & 7;
    const ly = landscape ? hash[3] & 7 : hasAlpha ? 5 : 7;
    return lx / ly;
  }

  function decode(hash) {
    const header24 = hash[0] | (hash[1] << 8) | (hash[2] << 16);
    const header16 = hash[3] | (hash[4] << 8);
    const lDC = (header24 & 63) / 63;
    const pDC = ((header24 >> 6) & 63) / 31.5 - 1;
    const qDC = ((header24 >> 12) & 63) / 31.5 - 1;
    const lScale = ((header24 >> 18) & 31) / 31;
    const hasAlpha = header24 >> 23;
    const pScale = ((header16 >> 3) & 63) / 63;
    const qScale = ((header16 >> 9) & 63) / 63;
    const landscape = header16 >> 15;
    const lx = max(3, landscape ? (hasAlpha ? 5 : 7) : header16 & 7);
    const ly = max(3, landscape ? header16 & 7 : hasAlpha ? 5 : 7);
    const aDC = hasAlpha ? (hash[5] & 15) / 15 : 1;
    const aScale = (hash[5] >> 4) / 15;
    const start = hasAlpha ? 6 : 5;
    let index = 0;
    // Saturation is boosted 1.25x to make up for quantisation.
    const channel = (nx, ny, scale) => {
      const ac = [];
      for (let cy = 0; cy < ny; cy++)
        for (let cx = cy ? 0 : 1; cx * ny < nx * (ny - cy); cx++)
          ac.push((((hash[start + (index >> 1)] >> ((index++ & 1) << 2)) & 15) / 7.5 - 1) * scale);
      return ac;
    };
    const lAC = channel(lx, ly, lScale);
    const pAC = channel(3, 3, pScale * 1.25);
    const qAC = channel(3, 3, qScale * 1.25);
    const aAC = hasAlpha && channel(5, 5, aScale);
    const ratio = aspectRatio(hash);
    const w = round(ratio > 1 ? 32 : 32 * ratio);
    const h = round(ratio > 1 ? 32 / ratio : 32);
    const rgba = new Uint8Array(w * h * 4);
    const cosines = (size, terms) =>
      Array.from({length: size}, (_, at) =>
        Array.from({length: terms}, (_, c) => cos((PI / size) * (at + 0.5) * c)),
      );
    const columns = cosines(w, max(lx, hasAlpha ? 5 : 3));
    const lines = cosines(h, max(ly, hasAlpha ? 5 : 3));
    for (let y = 0, i = 0; y < h; y++) {
      const fy = lines[y];
      for (let x = 0; x < w; x++, i += 4) {
        const fx = columns[x];
        let l = lDC;
        let p = pDC;
        let q = qDC;
        let a = aDC;
        for (let cy = 0, j = 0; cy < ly; cy++)
          for (let cx = cy ? 0 : 1, fy2 = fy[cy] * 2; cx * ly < lx * (ly - cy); cx++, j++)
            l += lAC[j] * fx[cx] * fy2;
        for (let cy = 0, j = 0; cy < 3; cy++)
          for (let cx = cy ? 0 : 1, fy2 = fy[cy] * 2; cx < 3 - cy; cx++, j++) {
            const f = fx[cx] * fy2;
            p += pAC[j] * f;
            q += qAC[j] * f;
          }
        if (hasAlpha)
          for (let cy = 0, j = 0; cy < 5; cy++)
            for (let cx = cy ? 0 : 1, fy2 = fy[cy] * 2; cx < 5 - cy; cx++, j++)
              a += aAC[j] * fx[cx] * fy2;
        const b = l - (2 / 3) * p;
        const r = (3 * l - b + q) / 2;
        const g = r - q;
        rgba[i] = max(0, 255 * min(1, r));
        rgba[i + 1] = max(0, 255 * min(1, g));
        rgba[i + 2] = max(0, 255 * min(1, b));
        rgba[i + 3] = max(0, 255 * min(1, a));
      }
    }
    return {w, h, rgba};
  }

  const crcTable = Array.from({length: 256}, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });

  function crc32(bytes) {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // An uncompressed PNG. A preview is at most 32x32, so one stored deflate block holds it.
  function png(w, h, rgba) {
    const line = w * 4;
    const size = h * (line + 1);
    const out = new Uint8Array(size + 68);
    const view = new DataView(out.buffer);
    let at = 0;
    const put = (...bytes) => {
      out.set(bytes, at);
      at += bytes.length;
    };
    const putChunk = (type, length, write) => {
      view.setUint32(at, length);
      const start = at + 4;
      at = start;
      put(...type);
      write();
      view.setUint32(at, crc32(out.subarray(start, at)));
      at += 4;
    };
    put(137, 80, 78, 71, 13, 10, 26, 10);
    putChunk([73, 72, 68, 82], 13, () => {
      view.setUint32(at, w);
      view.setUint32(at + 4, h);
      at += 8;
      put(8, 6, 0, 0, 0);
    });
    putChunk([73, 68, 65, 84], size + 11, () => {
      put(0x78, 0x01, 1, size & 255, size >> 8, ~size & 255, (~size >> 8) & 255);
      const start = at;
      for (let y = 0; y < h; y++) {
        out.set(rgba.subarray(y * line, (y + 1) * line), at + 1);
        at += line + 1;
      }
      let s1 = 1;
      let s2 = 0;
      for (const byte of out.subarray(start, at)) {
        s1 = (s1 + byte) % 65521;
        s2 = (s2 + s1) % 65521;
      }
      view.setUint32(at, ((s2 << 16) | s1) >>> 0);
      at += 4;
    });
    putChunk([73, 69, 78, 68], 0, () => {});
    return out;
  }

  function toBase64(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function fromBase64(text) {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  }

  // A PNG data URL of the blurred preview. CSP allows data: images.
  function toDataURL(hash) {
    const {w, h, rgba} = decode(hash);
    return `data:image/png;base64,${toBase64(png(w, h, rgba))}`;
  }

  // Whether any part of the picture is see-through.
  const hasAlpha = (text) => Boolean(fromBase64(text)[2] & 0x80);

  root.VylkThumbHash = Object.freeze({
    encode,
    fromBase64,
    hasAlpha,
    toBase64,
    toDataURL,
  });
})(typeof window !== 'undefined' ? window : globalThis);
