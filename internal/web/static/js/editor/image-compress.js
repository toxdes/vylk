(function (root) {
  'use strict';

  // Types that open inline under the asset response policy. Anything else is a file link.
  const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
  const LONGEST_SIDE = 1600;
  const QUALITY = 0.75;
  const THUMB_SIDE = 100;
  const THUMB_PREVIEW = 256;

  function create({window}) {
    function canvas(width, height) {
      if (typeof window.OffscreenCanvas === 'function')
        return new window.OffscreenCanvas(width, height);
      const element = window.document.createElement('canvas');
      element.width = width;
      element.height = height;
      return element;
    }

    function encode(surface, type, quality) {
      if (surface.convertToBlob) return surface.convertToBlob({type, quality});
      return new Promise((resolve) => surface.toBlob(resolve, type, quality));
    }

    function fit(width, height, side) {
      const scale = Math.min(1, side / Math.max(width, height));
      return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    }

    function draw(bitmap, width, height) {
      const surface = canvas(width, height);
      const context = surface.getContext('2d', {willReadFrequently: width <= THUMB_SIDE});
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      return {surface, context};
    }

    function thumbHash(bitmap) {
      const [width, height] = fit(bitmap.width, bitmap.height, THUMB_SIDE);
      const {context} = draw(bitmap, width, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      return {hash: root.VylkThumbHash.encode(width, height, pixels), opaque: !hasAlpha(pixels)};
    }

    function hasAlpha(pixels) {
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) return true;
      return false;
    }

    function renamed(name, type) {
      const extension = type === 'image/webp' ? 'webp' : 'jpg';
      const base = String(name || 'image').replace(/\.[^./\\]*$/, '');
      return `${base}.${extension}`;
    }

    // Returns the bytes to store and the metadata for asset.create. compress is the Files
    // default: one high-quality draw to 1600 px, WebP at 0.75, kept only when smaller. A
    // browser that cannot write WebP (Safari) writes JPEG, or keeps a transparent original.
    // GIFs keep their animation.
    // An original keeps its pixels and metadata, without the bytes after the image.
    async function trimmed(file, type) {
      const kept = root.VylkImageTrim.trim(new Uint8Array(await file.arrayBuffer()), type);
      return kept ? new window.File([kept], file.name || 'image', {type}) : file;
    }

    async function compressed(surface, opaque) {
      const webp = await encode(surface, 'image/webp', QUALITY);
      if (webp?.type === 'image/webp') return webp;
      if (!opaque) return null;
      const jpeg = await encode(surface, 'image/jpeg', QUALITY);
      return jpeg?.type === 'image/jpeg' ? jpeg : null;
    }

    async function prepare(file, {compress = true} = {}) {
      const type = String(file.type || '').toLowerCase();
      const base = {
        blob: file,
        name: file.name || 'file',
        mime: type || 'application/octet-stream',
      };
      if (!IMAGE_TYPES.has(type)) return {...base, image: false};
      let bitmap;
      try {
        bitmap = await window.createImageBitmap(file);
      } catch (_) {
        // The browser cannot decode it, so it cannot show it inline either.
        return {...base, image: false};
      }
      try {
        const {hash, opaque} = thumbHash(bitmap);
        const result = {
          ...base,
          blob: await trimmed(file, type),
          image: true,
          width: bitmap.width,
          height: bitmap.height,
          thumbhash: root.VylkThumbHash.toBase64(hash),
          compressed: false,
        };
        if (!compress || type === 'image/gif') return result;
        const [width, height] = fit(bitmap.width, bitmap.height, LONGEST_SIDE);
        const smaller = await compressed(draw(bitmap, width, height).surface, opaque);
        if (!smaller || smaller.size >= result.blob.size) return result;
        return {
          ...result,
          blob: smaller,
          mime: smaller.type,
          name: renamed(file.name, smaller.type),
          width,
          height,
          compressed: true,
        };
      } finally {
        bitmap.close?.();
      }
    }

    // Draws `bitmap` turned clockwise by `turns` quarter turns, keeping `crop` (in the turned
    // image's pixels), scaled by `scale`.
    function drawTurned(bitmap, {turns = 0, crop = null, scale = 1} = {}) {
      const quarter = ((turns % 4) + 4) % 4;
      const sideways = quarter % 2 === 1;
      const width = sideways ? bitmap.height : bitmap.width;
      const height = sideways ? bitmap.width : bitmap.height;
      const area = crop || {x: 0, y: 0, w: width, h: height};
      const surface = canvas(
        Math.max(1, Math.round(area.w * scale)),
        Math.max(1, Math.round(area.h * scale)),
      );
      const context = surface.getContext('2d');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.scale(scale, scale);
      context.translate(width / 2 - area.x, height / 2 - area.y);
      context.rotate((quarter * Math.PI) / 2);
      context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
      return surface;
    }

    // The edited image at full size. PNG and WebP keep their type, so transparency survives;
    // anything else becomes a high-quality JPEG. Compression, if chosen, happens in prepare.
    async function edit(blob, {turns, crop}) {
      const bitmap = await window.createImageBitmap(blob);
      try {
        const type = ['image/png', 'image/webp'].includes(blob.type) ? blob.type : 'image/jpeg';
        return await encode(drawTurned(bitmap, {turns, crop}), type, 0.92);
      } finally {
        bitmap.close?.();
      }
    }

    // A JPEG of at most THUMB_PREVIEW px, transparency on white. Null when it cannot decode.
    async function thumbnail(blob) {
      let bitmap;
      try {
        bitmap = await window.createImageBitmap(blob);
      } catch (_) {
        return null;
      }
      try {
        const [width, height] = fit(bitmap.width, bitmap.height, THUMB_PREVIEW);
        const surface = canvas(width, height);
        const context = surface.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, width, height);
        const jpeg = await encode(surface, 'image/jpeg', 0.8);
        return jpeg?.type === 'image/jpeg' ? jpeg : null;
      } finally {
        bitmap.close?.();
      }
    }

    return {drawTurned, edit, prepare, thumbnail};
  }

  root.VylkImageCompress = Object.freeze({create, IMAGE_TYPES});
})(typeof window !== 'undefined' ? window : globalThis);
