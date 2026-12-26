(function (global) {
  'use strict';

  const edge = 36;
  const maximumSpeed = 240; // CSS pixels per second, including outside the pane.

  function velocity(y, top, bottom) {
    const zone = Math.min(edge, (bottom - top) / 3);
    if (zone <= 0) return 0;
    if (y < top + zone) return -maximumSpeed * Math.min(1, (top + zone - y) / zone) ** 2;
    if (y > bottom - zone) return maximumSpeed * Math.min(1, (y - bottom + zone) / zone) ** 2;
    return 0;
  }

  function create({editor, document, window}) {
    const element = editor.element;
    const listeners = new window.AbortController();
    const {signal} = listeners;
    let pointerType = 'mouse';
    let drag = null;
    let frame = null;

    // A press in a table cell's padding belongs to that cell, but the nearest
    // caret position the browser finds can be in the cell beside it. The point
    // moves into the cell's content box, and an empty cell takes its start.
    // A cell's start shares its offset with the previous cell's end, so the
    // press also keeps the cell, for placing the caret in it.
    let pressedCell = null;

    function cellHit(cell, x, y) {
      const line = editor.lineAt(cell);
      const own = line?.state.cells?.[Number(cell.dataset.column)];
      if (!own) return null;
      const box = cell.getBoundingClientRect();
      const style = window.getComputedStyle(cell);
      const inset = (side) => Number.parseFloat(style[`padding${side}`]) || 0;
      const left = box.left + inset('Left') + 1;
      const right = box.right - inset('Right') - 1;
      const top = box.top + inset('Top') + 1;
      const bottom = box.bottom - inset('Bottom') - 1;
      const point = caretAt(Math.max(left, Math.min(right, x)), Math.max(top, Math.min(bottom, y)));
      const column = Number(cell.dataset.column);
      if (point && cell.contains(point.node) && !point.node.parentElement?.closest('button')) {
        const visible = editor.cellAtPoint(point.node, point.offset)?.visible ?? 0;
        pressedCell = {line: line.index, column, visible};
        return editor.pointOffset(point.node, point.offset);
      }
      pressedCell = {line: line.index, column, visible: 0};
      return (
        editor.offsets.prefix(line.index) +
        (window.VylkZenInline.boundary(own.state, 0) ?? own.start)
      );
    }

    function caretAt(x, y) {
      const position = document.caretPositionFromPoint?.(x, y);
      const range = position ? null : document.caretRangeFromPoint?.(x, y);
      const node = position?.offsetNode || range?.startContainer;
      return node ? {node, offset: position?.offset ?? range?.startOffset} : null;
    }

    function hit(x, y) {
      pressedCell = null;
      const rect = element.getBoundingClientRect();
      x = Math.max(rect.left + 1, Math.min(rect.right - 1, x));
      y = Math.max(rect.top + 1, Math.min(rect.bottom - 1, y));
      const cell = document.elementFromPoint?.(x, y)?.closest?.('.zen-table-cell');
      if (cell && element.contains(cell)) return cellHit(cell, x, y);
      const position = document.caretPositionFromPoint?.(x, y);
      const range = position ? null : document.caretRangeFromPoint?.(x, y);
      const node = position?.offsetNode || range?.startContainer;
      const offset = position?.offset ?? range?.startOffset;
      if (!node || !element.contains(node)) return null;
      if (node === element) return Math.min(editor.length, editor.offsets.prefix(offset));
      return editor.pointOffset(node, offset);
    }

    function cancel() {
      const wasSelecting = editor.selecting;
      drag = null;
      editor.selecting = false;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      if (wasSelecting) document.dispatchEvent(new window.Event('selectionchange'));
    }

    function extend() {
      const end = hit(drag.x, drag.y);
      if (end === null) return;
      editor.setSelection(
        Math.min(drag.anchor, end),
        Math.max(drag.anchor, end),
        end < drag.anchor ? 'backward' : 'forward',
      );
    }

    // A side-scrolling box under the pointer scrolls itself, so a drag can
    // select text in a table that is wider than its column.
    function sideScroller(x, y) {
      let node = document.elementFromPoint?.(x, y) || null;
      while (node && node !== element && node !== document.body) {
        if (node.scrollWidth > node.clientWidth + 1) {
          const rect = node.getBoundingClientRect();
          const speed = velocity(x, rect.left, rect.right);
          return speed ? {node, speed} : null;
        }
        node = node.parentElement;
      }
      return null;
    }

    function scrollHorizontally(x, y, elapsed) {
      const target = sideScroller(x, y);
      if (!target) return false;
      const maximum = Math.max(0, target.node.scrollWidth - target.node.clientWidth);
      const next = Math.max(
        0,
        Math.min(maximum, target.node.scrollLeft + (target.speed * elapsed) / 1000),
      );
      if (next !== target.node.scrollLeft) target.node.scrollLeft = next;
      return target.speed < 0 ? target.node.scrollLeft > 0 : target.node.scrollLeft < maximum;
    }

    function step(time) {
      frame = null;
      if (!drag || !editor.active || document.hidden) return cancel();
      const rect = element.getBoundingClientRect();
      const speed = velocity(drag.y, rect.top, rect.bottom);
      const elapsed = drag.time === null ? 0 : Math.min(32, Math.max(0, time - drag.time));
      drag.time = time;
      const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
      drag.scroll = Math.max(0, Math.min(maximum, drag.scroll + (speed * elapsed) / 1000));
      element.scrollTop = drag.scroll;
      extend();
      const sideways = scrollHorizontally(drag.x, drag.y, elapsed);
      const vertical = speed < 0 ? drag.scroll > 0 : speed > 0 && drag.scroll < maximum;
      if (vertical || sideways) frame = window.requestAnimationFrame(step);
    }

    function schedule() {
      if (frame !== null || !drag) return;
      const rect = element.getBoundingClientRect();
      if (!velocity(drag.y, rect.top, rect.bottom) && !sideScroller(drag.x, drag.y)) return;
      drag.time = null;
      drag.scroll = element.scrollTop;
      frame = window.requestAnimationFrame(step);
    }

    element.addEventListener(
      'pointerdown',
      (event) => {
        pointerType = event.pointerType || 'mouse';
      },
      {signal},
    );
    element.addEventListener(
      'mousedown',
      (event) => {
        if (
          !editor.active ||
          editor.composing ||
          pointerType !== 'mouse' ||
          event.button !== 0 ||
          event.detail > 1 ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          (element.scrollHeight <= element.clientHeight + 1 &&
            !event.target.closest?.('.zen-table-cell'))
        )
          return;
        const offset = hit(event.clientX, event.clientY);
        if (offset === null) return;
        const selection = editor.selection();
        const anchor = event.shiftKey
          ? selection.direction === 'backward'
            ? selection.end
            : selection.start
          : offset;
        // Own this mouse gesture from its start. Preventing native mousedown
        // selection also prevents the browser's unbounded edge auto-scroll; a
        // second competing scroll loop cannot accelerate our capped movement.
        event.preventDefault();
        editor.cancelTypingAnchor();
        editor.focus();
        drag = {
          anchor,
          x: event.clientX,
          y: event.clientY,
          startX: event.clientX,
          startY: event.clientY,
          time: null,
        };
        if (anchor === offset && pressedCell)
          editor.cellCaret(pressedCell.line, pressedCell.column, pressedCell.visible);
        else
          editor.setSelection(
            Math.min(anchor, offset),
            Math.max(anchor, offset),
            offset < anchor ? 'backward' : 'forward',
          );
      },
      {signal},
    );
    window.addEventListener(
      'mousemove',
      (event) => {
        if (!drag) return;
        if (!(event.buttons & 1)) return cancel();
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (!editor.selecting && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 3) return;
        editor.selecting = true;
        event.preventDefault();
        extend();
        schedule();
      },
      {signal},
    );
    window.addEventListener('mouseup', cancel, {signal});
    window.addEventListener('blur', cancel, {signal});
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) cancel();
      },
      {signal},
    );

    return {
      cancel,
      destroy() {
        cancel();
        listeners.abort();
      },
    };
  }

  global.VylkZenSelection = {create, velocity};
})(typeof window !== 'undefined' ? window : globalThis);
