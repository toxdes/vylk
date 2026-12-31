(function (root) {
  'use strict';

  // Crop rectangles are {x, y, w, h} in the turned image's pixels. A ratio of null is free.
  const MIN_SIDE = 16;

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // The largest centred rectangle of `ratio` inside the image.
  function fitAspect(ratio, width, height) {
    if (!ratio) return {x: 0, y: 0, w: width, h: height};
    const w = Math.min(width, height * ratio);
    const h = w / ratio;
    return {x: (width - w) / 2, y: (height - h) / 2, w, h};
  }

  function move(rect, dx, dy, width, height) {
    return {
      ...rect,
      x: clamp(rect.x + dx, 0, width - rect.w),
      y: clamp(rect.y + dy, 0, height - rect.h),
    };
  }

  // Drags a handle to (x, y): a corner ('nw', 'ne', 'sw', 'se') or an edge ('n', 'e', 's', 'w').
  // The opposite side stays put. With a ratio, an edge also grows the other axis around its centre.
  function resize(rect, handle, x, y, ratio, width, height) {
    const across = span(rect.x, rect.w, x, width, handle.includes('e'), handle.includes('w'));
    const down = span(rect.y, rect.h, y, height, handle.includes('s'), handle.includes('n'));
    let w = across.size;
    let h = down.size;
    // Shrinking the longer side keeps the shape inside the room both sides already fit.
    if (ratio && across.dragged && down.dragged) {
      if (w / h > ratio) w = h * ratio;
      else h = w / ratio;
    } else if (ratio && across.dragged) {
      h = Math.min(w / ratio, down.room);
      w = h * ratio;
    } else if (ratio) {
      w = Math.min(h * ratio, across.room);
      h = w / ratio;
    }
    return {x: across.place(w), y: down.place(h), w, h};
  }

  // One axis of a resize. A dragged side moves against the fixed opposite side; an axis that
  // isn't dragged keeps its centre, with room to grow evenly both ways.
  function span(start, size, pointer, limit, forward, back) {
    if (!forward && !back) {
      const centre = start + size / 2;
      return {
        dragged: false,
        size,
        room: 2 * Math.min(centre, limit - centre),
        place: (length) => centre - length / 2,
      };
    }
    const anchor = forward ? start : start + size;
    const room = forward ? limit - anchor : anchor;
    return {
      dragged: true,
      size: clamp((pointer - anchor) * (forward ? 1 : -1), MIN_SIDE, room),
      room,
      place: (length) => (forward ? anchor : anchor - length),
    };
  }

  // Whole pixels for drawing; a rectangle within a pixel of the edges keeps the whole image.
  function pixels(rect, width, height) {
    const x = Math.round(rect.x);
    const y = Math.round(rect.y);
    return {
      x,
      y,
      w: Math.min(width - x, Math.round(rect.w)),
      h: Math.min(height - y, Math.round(rect.h)),
    };
  }

  function isWhole(rect, width, height) {
    const area = pixels(rect, width, height);
    return area.x === 0 && area.y === 0 && area.w === width && area.h === height;
  }

  root.VylkImageCrop = Object.freeze({fitAspect, isWhole, move, pixels, resize});
})(typeof window !== 'undefined' ? window : globalThis);
