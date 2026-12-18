(function (global) {
  'use strict';

  // One shared handle in the Rich editor's left gutter. A pointer follows the
  // block under it; on a touch screen the handle follows the caret's block
  // instead, so the caret always has a way to its block actions. A press and
  // drag moves the block; a tap opens the block menu.
  function create({document, editor, window}) {
    const stage = editor.element.closest('.editor-source-wrap') || editor.element.parentElement;
    if (!stage) return null;
    const nav = global.VylkZenNavigation;
    const layer = document.createElement('div');
    layer.className = 'zen-block-gutter';
    layer.innerHTML = `<button type="button" class="zen-block-drag" data-zen-block-drag tabindex="-1"
      aria-label="Drag to move" aria-haspopup="menu" aria-expanded="false" aria-keyshortcuts="Alt+F10"
      title="Drag to move. Click for block actions."
      ><svg class="icon" aria-hidden="true"><use href="#icon-grip-vertical"></use></svg
    ></button>`;
    const handle = layer.firstElementChild;
    stage.append(layer);

    const listeners = new window.AbortController();
    const signal = listeners.signal;
    let current = null;
    let frame = null;
    let over = false;
    let pointer = null;
    // A coarse pointer never hovers before it taps, so the caret, not the
    // pointer, decides which block the handle belongs to.
    const caretDriven = Boolean(window.matchMedia?.('(hover: none), (pointer: coarse)').matches);

    function chromeUnit(index) {
      const type = editor.lines[index]?.block.type;
      if (type === undefined || type === 'blank') return null;
      return nav.listItemUnit(editor, index) || nav.blockUnitForLine(editor, index);
    }

    // The box nearest a gutter point. Boxes are in document order, so a binary
    // search reads a handful of rects instead of one per block. A hidden box
    // takes the rect of the next shown one, which keeps the order intact.
    function unitAtPoint(y) {
      const boxes = nav.units(editor);
      const rectAt = (index) => {
        for (let next = index; next < boxes.length; next++) {
          const rect = boxes[next].element.getBoundingClientRect();
          if (rect.height) return {rect, index: next};
        }
        return null;
      };
      let low = 0;
      let high = boxes.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((rectAt(middle)?.rect.bottom ?? Infinity) < y) low = middle + 1;
        else high = middle;
      }
      const below = rectAt(low);
      let previous = low - 1;
      while (previous >= 0 && !boxes[previous].element.getBoundingClientRect().height) previous--;
      const above = previous >= 0 ? boxes[previous].element.getBoundingClientRect() : null;
      const pick =
        above && (!below || y - above.bottom < below.rect.top - y) ? previous : below?.index;
      return pick === undefined ? null : chromeUnit(lineInBox(boxes[pick], y));
    }

    // A list's items each have a handle, so the point picks the line beside it.
    function lineInBox(box, y) {
      if (!box.element.classList?.contains('zen-list')) return box.first;
      let line = box.first;
      for (let index = box.first; index <= box.last; index++) {
        const element = editor.lines[index].element;
        const rect = element.getBoundingClientRect();
        if (!rect.height) continue;
        line = index;
        // A nested list renders inside its parent item; the parent ends where it starts.
        const nested = element.querySelector(':scope > .zen-list-nested');
        if (y <= (nested ? nested.getBoundingClientRect().top : rect.bottom)) break;
      }
      return line;
    }

    function unitAtEvent(event) {
      const line = editor.lineAt(event.target);
      return line ? chromeUnit(line.index) : unitAtPoint(event.clientY);
    }

    // The handle shows only while the pointer is in the gutter, where a press
    // grabs the block; over the text the pointer belongs to editing.
    function inGutter(event) {
      if (event.target.closest?.('.zen-block-gutter')) return true;
      const view = editor.element.getBoundingClientRect();
      const inset = Number.parseFloat(window.getComputedStyle(editor.element).paddingLeft) || 0;
      return event.clientX < view.left + inset;
    }

    function position() {
      if (pointer) {
        if (caretDriven || inGutter(pointer)) show(unitAtEvent(pointer));
        else hide();
        pointer = null;
        if (!current) {
          layer.classList.remove('is-visible');
          return (frame = null);
        }
      }
      frame = null;
      const rect = current?.element?.getBoundingClientRect?.();
      const view = editor.element.getBoundingClientRect();
      if (!rect?.height || rect.bottom < view.top || rect.top > view.bottom)
        return layer.classList.remove('is-visible');
      const stageRect = stage.getBoundingClientRect();
      const line =
        Number.parseFloat(window.getComputedStyle(editor.element).lineHeight) || rect.height;
      const glyph = handle.offsetHeight || rect.height;
      const top = rect.top - stageRect.top + Math.max(0, (Math.min(rect.height, line) - glyph) / 2);
      layer.style.setProperty('--zen-chrome-top', `${top}px`);
      // A list item's marker or to-do box hangs in its list's gutter; the handle sits outside it.
      // On a touch screen it keeps to the page margin, clear of a nested to-do's wide hit area.
      let left = current.item
        ? current.element.parentElement.getBoundingClientRect().left
        : rect.left;
      if (caretDriven)
        left = Math.min(
          left,
          view.left + (Number.parseFloat(window.getComputedStyle(editor.element).paddingLeft) || 0),
        );
      layer.style.setProperty('--zen-chrome-left', `${left - stageRect.left}px`);
      layer.classList.add('is-visible');
    }

    function schedule() {
      if (frame === null) frame = window.requestAnimationFrame(position);
    }

    function show(unit) {
      current = unit;
      if (unit) {
        handle.dataset.unitStart = String(nav.sourceRange(editor, unit.first, unit.last).start);
        handle.dataset.unitFirst = String(unit.first);
        handle.dataset.unitLabel = unit.label || 'block';
      }
      schedule();
    }

    function hide() {
      if (over) return;
      current = null;
      layer.classList.remove('is-visible');
    }

    // The caret's block. A table keeps its own row and column handles in the
    // gutter; the docked bar is its path to block actions.
    function caretUnit() {
      const entry = editor.activeLine && editor.lineAt(editor.activeLine);
      const unit = entry && chromeUnit(entry.index);
      return unit?.element?.closest?.('.zen-table-scroll') ? null : unit;
    }

    function syncCaret() {
      if (!caretDriven) return;
      const focused = editor.element.contains(document.activeElement);
      const unit = focused && caretUnit();
      if (unit) show(unit);
      else hide();
    }

    function openMenu() {
      const first = Number(handle.dataset.unitFirst);
      if (Number.isFinite(first)) editor.openBlockMenu(handle, first);
    }

    const leave = () => {
      over = false;
      pointer = null;
      hide();
    };
    layer.addEventListener('pointerenter', () => (over = true), {signal});
    layer.addEventListener('pointerleave', leave, {signal});
    stage.addEventListener(
      'pointermove',
      (event) => {
        over = true;
        pointer = event;
        schedule();
      },
      {signal},
    );
    stage.addEventListener('pointerleave', leave, {signal});
    editor.element.addEventListener('scroll', schedule, {passive: true, signal});
    window.addEventListener('resize', schedule, {signal});
    // A touch moves the caret without a pointermove over the block, so the
    // handle follows the selection rather than the pointer.
    document.addEventListener('selectionchange', syncCaret, {signal});
    editor.element.addEventListener('focus', syncCaret, {signal});
    editor.element.addEventListener('blur', hide, {signal});
    handle.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openMenu();
      },
      {signal},
    );

    return {
      destroy() {
        if (frame !== null) window.cancelAnimationFrame(frame);
        listeners.abort();
        layer.remove();
      },
      onTap: openMenu,
      sync: schedule,
    };
  }

  global.VylkZenBlockChrome = {create};
})(typeof window !== 'undefined' ? window : globalThis);
