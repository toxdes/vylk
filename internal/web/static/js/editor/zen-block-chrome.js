(function (global) {
  'use strict';

  // One shared handle in the Rich editor's left gutter. It follows the pointer to
  // the block under it; on a touch screen the handle follows the caret's block
  // instead, so the caret always has a way to its block actions. A press and
  // drag moves the block; a tap opens the block menu.
  function create({document, editor, window}) {
    const stage = editor.element.closest('.editor-source-wrap') || editor.element.parentElement;
    if (!stage) return null;
    const units = global.VylkZenUnits;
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
    // Where the pointer last was, for the block that a scroll brings under it.
    let resting = null;
    // A coarse pointer never hovers before it taps, so the caret, not the
    // pointer, decides which block the handle belongs to.
    const caretDriven = Boolean(window.matchMedia?.('(hover: none), (pointer: coarse)').matches);

    function chromeUnit(index) {
      const type = editor.lines[index]?.block.type;
      if (type === undefined || type === 'blank') return null;
      return units.listItemUnit(editor, index) || units.blockUnitForLine(editor, index);
    }

    // A table's box holds its controls too, which reach over the blocks around it.
    const visibleRect = (element) =>
      (element.querySelector?.(':scope > .zen-table-frame') || element).getBoundingClientRect();

    // The block nearest a point. Boxes are in document order, so a binary search reads
    // a handful of rects instead of one per block. A hidden box or a spacing line takes
    // the rect of the next block, which keeps the order intact.
    function unitAtPoint(y) {
      const boxes = units.units(editor);
      const shownFrom = (index, step) => {
        for (let next = index; boxes[next]; next += step) {
          if (editor.lines[boxes[next].first].block.type === 'blank') continue;
          const rect = visibleRect(boxes[next].element);
          if (rect.height) return {rect, box: boxes[next]};
        }
        return null;
      };
      let low = 0;
      let high = boxes.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((shownFrom(middle, 1)?.rect.bottom ?? Infinity) < y) low = middle + 1;
        else high = middle;
      }
      const near = [shownFrom(low, 1), shownFrom(low - 1, -1)]
        .filter(Boolean)
        .map(({rect, box}) => ({box, gap: Math.max(rect.top - y, y - rect.bottom, 0)}))
        .sort((left, right) => left.gap - right.gap)[0];
      // Empty space further away, such as below the note, belongs to no block.
      return near && near.gap <= lineHeight() ? chromeUnit(lineInBox(near.box, y)) : null;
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

    // The spacing between blocks belongs to the nearest one, so the handle does not
    // blink on the way from block to block.
    function unitAtEvent({target, clientY}) {
      const line = target && editor.lineAt(target);
      return (line && chromeUnit(line.index)) || unitAtPoint(clientY);
    }

    const lineHeight = (element = editor.element) =>
      Number.parseFloat(window.getComputedStyle(element).lineHeight) || 0;

    function position() {
      if (pointer) {
        show(unitAtEvent(pointer));
        pointer = null;
        if (!current) {
          layer.classList.remove('is-visible');
          return (frame = null);
        }
      }
      frame = null;
      const rect = current?.element && visibleRect(current.element);
      const view = editor.element.getBoundingClientRect();
      if (!rect?.height || rect.bottom < view.top || rect.top > view.bottom)
        return layer.classList.remove('is-visible');
      const stageRect = stage.getBoundingClientRect();
      const own = current.label === 'heading' ? current.element : editor.element;
      const line = lineHeight(own) || rect.height;
      const glyph = handle.offsetHeight || rect.height;
      const top = rect.top - stageRect.top + (Math.min(rect.height, line) - glyph) / 2;
      layer.style.setProperty('--zen-chrome-top', `${top}px`);
      // A list item's marker or to-do box hangs in its list's gutter; the handle sits outside it.
      // On a touch screen it keeps to the page margin, clear of a nested to-do's wide hit area.
      // A section's title reaches past the text column, where the handle would be cut off.
      const column =
        view.left + (Number.parseFloat(window.getComputedStyle(editor.element).paddingLeft) || 0);
      const start = current.item
        ? current.element.parentElement.getBoundingClientRect().left
        : rect.left;
      const left = caretDriven ? column : Math.max(start, column);
      layer.style.setProperty('--zen-chrome-left', `${left - stageRect.left}px`);
      layer.classList.add('is-visible');
    }

    function schedule() {
      if (frame === null) frame = window.requestAnimationFrame(position);
    }

    function show(unit) {
      current = unit;
      if (unit) {
        handle.dataset.unitStart = String(units.sourceRange(editor, unit.first, unit.last).start);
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
      pointer = resting = null;
      hide();
    };
    const onScroll = () => {
      if (resting && !resting.typed) pointer = {clientY: resting.clientY};
      schedule();
    };
    layer.addEventListener('pointerenter', () => (over = true), {signal});
    layer.addEventListener('pointerleave', leave, {signal});
    stage.addEventListener(
      'pointermove',
      (event) => {
        // A press selects text, and a layout change can repeat the last position.
        const moved = event.clientX !== resting?.clientX || event.clientY !== resting?.clientY;
        if (event.buttons || !moved) return;
        over = true;
        pointer = resting = event;
        schedule();
      },
      {signal},
    );
    stage.addEventListener('pointerleave', leave, {signal});
    editor.element.addEventListener('scroll', onScroll, {passive: true, signal});
    // Out of the way while typing, until the pointer moves again.
    if (!caretDriven)
      editor.element.addEventListener(
        'beforeinput',
        () => {
          over = false;
          pointer = null;
          resting &&= {clientX: resting.clientX, clientY: resting.clientY, typed: true};
          hide();
        },
        {signal},
      );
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
