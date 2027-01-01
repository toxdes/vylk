(function (global) {
  'use strict';

  const inline = global.VylkZenInline;
  const navigation = global.VylkZenNavigation;
  const {cellAtVisible, cellPoint} = global.VylkZenTable;

  // The caret and the selection: offsets in the source, places on the screen, and the way
  // from one to the other.
  class Caret {
    onSelectionChange() {
      this.leaveTodoBox();
      this.updateActiveLine();
      this.element.toggleAttribute('data-zen-range', !global.getSelection().isCollapsed);
      this.syncPicture();
      this.syncFormula();
      if (this.noteSelected && !this.coversNote(this.selection())) this.noteSelected = null;
      this.leaveDraft();
      this.syncRangeSelection();
    }

    selection() {
      const selection = global.getSelection?.();
      if (
        !selection?.rangeCount ||
        !this.element.contains(selection.anchorNode) ||
        !this.element.contains(selection.focusNode)
      )
        return {...this.lastSelection};
      const anchor = this.pointOffset(selection.anchorNode, selection.anchorOffset);
      const focus = this.pointOffset(selection.focusNode, selection.focusOffset);
      this.lastSelection = {
        start: Math.min(anchor, focus),
        end: Math.max(anchor, focus),
        direction: anchor > focus ? 'backward' : 'forward',
      };
      return {...this.lastSelection};
    }

    // A caret in the formula's rendered row belongs to the first source line;
    // a caret in the closing fence belongs after the block. A caret in a code
    // block's opening fence belongs to its first line. Null for other lines.
    structureOffset(line) {
      if (this.codeOpenerRow(line.index)) return this.offsets.prefix(line.index + 1);
      if (line.block.type === 'math-open') {
        const next = this.nearestVisibleLine(line.index + 1, 1);
        return this.offsets.prefix(next >= 0 ? next : line.index);
      }
      if (line.block.type === 'math-close') {
        const next = this.nearestVisibleLine(line.index + 1, 1);
        if (next >= 0) return this.offsets.prefix(next);
        const previous = this.nearestVisibleLine(line.index - 1, -1);
        return previous >= 0 ? this.lineEnd(previous) : this.offsets.prefix(line.index);
      }
      return null;
    }

    pointOffset(node, offset) {
      if (node === this.element || node.classList?.contains('zen-page')) {
        const child = node.childNodes[offset] || (node !== this.element && node.nextSibling);
        const line = this.lineAt(
          child?.matches?.('[data-zen-line]') ? child : child?.querySelector?.('[data-zen-line]'),
        );
        if (!line) return offset <= 0 ? 0 : this.length;
        return this.structureOffset(line) ?? this.offsets.prefix(line.index);
      }
      const line = this.lineAt(node);
      if (!line) return 0;
      // Every caret in a formula row or a fence belongs to a source line beside
      // it, so typing can never reach the fence.
      const structure = this.structureOffset(line);
      if (structure !== null) return structure;
      const element = line.element;
      [node, offset] = inline.besideFile(node, offset);
      const range = document.createRange();
      range.setStart(element, 0);
      try {
        range.setEnd(node, offset);
      } catch (_) {
        range.setEnd(element, element.childNodes.length);
      }
      const visible = range.toString().replaceAll('\u200b', '').length;
      const base = this.offsets.prefix(line.index);
      const cell = line.block.table && this.cellAtPoint(node, offset);
      const mapped = cell
        ? this.cellOffset(cell) - base
        : (inline.boundary(line.state, visible) ?? line.text.length);
      // A caret at the end of a link label sits before the hidden closing
      // bracket. The visible boundary alone cannot tell it from the caret after
      // the link, so the selection names the label end while the DOM caret is
      // there; typing still goes outside the link (`typingPlace`).
      // The same goes for a caption, which typing continues.
      const kind = inline.closest(node, '.zen-md-link')
        ? 'link'
        : inline.closest(node, '.zen-md-image-alt') && 'image';
      const label = kind
        ? line.state.spans.find(
            (entry) =>
              entry.kind === kind &&
              mapped === entry.end &&
              visible === inline.visibleFromSource(element, entry.contentEnd),
          )
        : null;
      if (label) return Math.min(this.length, base + label.contentEnd);
      return Math.min(this.length, base + mapped);
    }

    // Where to look for the caret of a line that shows none of its text: below it (1), above
    // it (-1), or both in turn.
    awayFrom({index, block}) {
      const {type, table, closer} = block;
      if (['callout', 'details-open', 'math-open'].includes(type)) return [1];
      if (type === 'details-close') return [-1];
      const hidden =
        type === 'math-close' ||
        (type === 'code' && closer) ||
        ['delimiter', 'widths'].includes(table?.row);
      if (hidden) return [1, -1];
      return this.codeOpenerRow(index) ? [1] : [];
    }

    domPoint(offset) {
      const location = this.offsets.locate(Math.max(0, Math.min(this.length, offset)));
      const line = this.lines[location.line];
      const details = line?.block?.details;
      // Hidden source belongs to a closed section: the caret goes to the
      // outermost closed section's title, which is always visible.
      if (details?.hidden && details.collapsedSummary >= 0) {
        const summary = this.lines[details.collapsedSummary];
        if (summary) return this.domPointForVisible(summary, inline.visibleLength(summary.element));
      }
      for (const direction of this.awayFrom(line)) {
        const beside = this.lines[this.nearestVisibleLine(location.line + direction, direction)];
        if (beside)
          return this.domPointForVisible(
            beside,
            direction > 0 ? 0 : inline.visibleLength(beside.element),
          );
      }
      const visible = inline.visibleFromSource(line.element, location.offset);
      // The end of a cell and the start of the next are the same place in the row's text.
      const cell = line.state.cells?.find((entry) => location.offset <= entry.segmentEnd);
      if (cell) return cellPoint(cell, visible);
      return this.domPointForVisible(line, visible);
    }

    // Walks only the line's own text: nested lines and lists come after it.
    // An empty line's caret sits at its placeholder break, after any checkbox.
    domPointForVisible(line, visible) {
      const cell = line.block.table ? cellAtVisible(line.element, visible) : null;
      if (cell) return cellPoint(cell, visible);
      const own = (node) => node.parentElement.closest('[data-zen-line]') === line.element;
      const place = inline.textPoint(line.element, visible, own);
      if (place) return place;
      const placeholder = [...line.element.querySelectorAll('br')].find(own);
      return placeholder
        ? {
            node: placeholder.parentNode,
            offset: [...placeholder.parentNode.childNodes].indexOf(placeholder),
          }
        : {node: line.element, offset: 0};
    }

    setSelection(start, end = start, direction = 'forward') {
      this.lastSelection = {start: Math.min(start, end), end: Math.max(start, end), direction};
      this.placeSelection(start, end, direction);
      this.updateActiveLine();
      this.syncPicture();
      this.syncFormula();
      this.syncRangeSelection();
    }

    // Each selection write makes the browser update the whole selection,
    // which is slow in long notes, so an unchanged selection is not rewritten.
    placeSelection(start, end, direction) {
      const selection = global.getSelection?.();
      if (!selection) return;
      const anchor = this.domPoint(direction === 'backward' ? end : start);
      const focus = this.domPoint(direction === 'backward' ? start : end);
      if (
        selection.anchorNode === anchor.node &&
        selection.anchorOffset === anchor.offset &&
        selection.focusNode === focus.node &&
        selection.focusOffset === focus.offset
      )
        return;
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    }

    visibleLocation(offset) {
      const location = this.offsets.locate(Math.max(0, Math.min(this.length, offset)));
      const line = this.lines[location.line];
      return {
        line: location.line,
        offset: location.offset,
        visible: inline.visibleFromSource(line.element, location.offset),
      };
    }

    sourceForVisible(lineIndex, visible) {
      return (
        this.offsets.prefix(lineIndex) +
        inline.sourceFromVisible(this.lines[lineIndex].element, visible)
      );
    }

    // The first place for the caret, and the last one. The newline that ends a file is not
    // a line to write on.
    noteStart() {
      const first = this.nearestVisibleLine(0, 1);
      return this.standsOn(first) ? this.sourceForVisible(first, 0) : this.visibleBounds().start;
    }

    noteEnd() {
      const length = (index) => inline.visibleLength(this.lines[index].element);
      const last = this.nearestVisibleLine(this.lines.length - 1, -1);
      const newline = this.lines[last]?.block.type === 'blank' && last && length(last - 1);
      if (newline || !this.standsOn(last)) return this.visibleBounds().end;
      return this.sourceForVisible(last, length(last));
    }

    standsOn(index) {
      return index >= 0 && this.lines[index].block.type !== 'divider';
    }

    // A visible selection that covers the document from its first to its last
    // visible character is the whole note, including hidden syntax around it.
    // Lines hidden by structure (fences, closers) do not extend the bounds.
    visibleBounds() {
      let first = this.nearestVisibleLine(0, 1);
      for (let index = first; index >= 0 && index < this.lines.length; index++) {
        if (this.hiddenLine(index)) continue;
        if (inline.visibleLength(this.lines[index].element) > 0) {
          first = index;
          break;
        }
      }
      let last = this.nearestVisibleLine(this.lines.length - 1, -1);
      for (let index = last; index >= 0; index--) {
        if (this.hiddenLine(index)) continue;
        if (inline.visibleLength(this.lines[index].element) > 0) {
          last = index;
          break;
        }
      }
      if (first < 0 || last < 0) return {start: 0, end: 0};
      return {
        start: this.sourceForVisible(first, 0),
        end: this.sourceForVisible(last, inline.visibleLength(this.lines[last].element)),
      };
    }

    // Select all takes the note with the syntax and dividers its visible text leaves out.
    selectNote() {
      const {start, end} = this.visibleBounds();
      this.setSelection(start, end);
      this.noteSelected = this.selection();
    }

    // Whether a range takes the whole note, hidden syntax included. The text of the only
    // block is just that text, unless Select all took it: replacing it keeps the block.
    coversNote({start, end}) {
      if (start === end) return false;
      const all = this.noteSelected;
      if (all?.start === start && all.end === end) return true;
      if (this.offsets.locate(start).line === this.offsets.locate(end).line) return false;
      const bounds = this.visibleBounds();
      return start <= bounds.start && end >= bounds.end;
    }

    // The source of a selection as Markdown that stands on its own: a mark that it cuts through
    // is in it whole, and so is the marker of a line that it starts with and goes on past.
    wholeSourceRange(start, end) {
      const range = this.visibleSourceRange(start, end);
      const first = this.visibleLocation(start);
      if (!first.visible && this.offsets.locate(range.end).line > first.line)
        range.start = this.offsets.prefix(first.line);
      const spans = this.inlineSpans(range.start, range.end);
      const cut = (span) =>
        span.start < range.end &&
        span.end > range.start &&
        (span.start < range.start || span.end > range.end) &&
        !(span.contentStart <= range.start && span.contentEnd >= range.end);
      for (let span = spans.find(cut); span; span = spans.find(cut)) {
        range.start = Math.min(range.start, span.start);
        range.end = Math.max(range.end, span.end);
      }
      return range;
    }

    // The source range covered by a visible selection. Collapsed caret
    // positions use boundary offsets; ranges use exact visible characters.
    visibleSourceRange(start, end) {
      ({start, end} = navigation.trimRange(this, start, end));
      const first = this.visibleLocation(start);
      const last = this.visibleLocation(end);
      const line = this.lines[first.line];
      const base = this.offsets.prefix(first.line);
      const leading = inline.charRange(line.element, first.visible);
      let from =
        start === end
          ? this.collapsedSource(first)
          : base + (leading?.start ?? inline.sourceFromVisible(line.element, first.visible));
      let to = from;
      if (first.line === last.line) {
        const trailing = inline.charRange(line.element, Math.max(0, last.visible - 1));
        to =
          base +
          (start === end
            ? from - base
            : (trailing?.end ?? inline.sourceFromVisible(line.element, last.visible)));
      } else {
        to = this.sourceForVisible(last.line, last.visible);
      }
      if (start !== end) {
        // A range that ends at a block's first visible character does not
        // include the hidden structure before it (a callout marker, a fence
        // opener, a section tag); deleting that structure would corrupt the
        // block the person is selecting up to.
        if (last.visible === 0) {
          let hidden = last.line;
          while (hidden > 0 && this.hiddenLine(hidden - 1)) hidden--;
          to = Math.min(to, this.offsets.prefix(hidden));
        }
        // Beside a divider the empty line stays.
        if (this.isGap(last.line)) to = this.lineEnd(last.line - 1);
        if (this.isGap(first.line)) from = this.offsets.prefix(first.line + 1);
        return this.tableSourceRange({start: from, end: Math.max(from, to)}, first, last);
      }
      return {start: from, end: Math.max(from, to)};
    }

    // A collapsed caret at a wrapper boundary keeps the source offset the DOM
    // caret names. Only a caret strictly inside hidden syntax snaps to the
    // visible boundary.
    collapsedSource(location) {
      const line = this.lines[location.line];
      const base = this.offsets.prefix(location.line);
      const hidden = line.state.syntax.some(
        (run) => location.offset > run.from && location.offset < run.to,
      );
      if (hidden) return base + inline.sourceFromVisible(line.element, location.visible);
      return base + location.offset;
    }

    // A range that crosses a table's edge, or covers it from its first cell to
    // its last, takes the whole table with its row syntax (`|` and padding).
    // Part of a table is no table: a copy would lose it and a delete would
    // leave stray pipes. A range that only touches the edge takes none of it.
    tableSourceRange(range, first, last) {
      const tableAt = ({line}) => {
        const {table} = this.lines[line].block;
        return table ? this.tableRange(table.anchor) : null;
      };
      const length = (line) => inline.visibleLength(this.lines[line].element);
      const from = tableAt(first);
      const to = tableAt(last);
      let {start, end} = range;
      const atStart = from && first.line === from.header && first.visible === 0;
      // The rows under the last one, column widths, are never a caret's line.
      const lastRow = (table) => table.rows.at(-1) ?? table.header;
      const atEnd = to && last.line === lastRow(to) && last.visible === length(last.line);
      if (from && from.header === to?.header) {
        if (atStart && atEnd) {
          start = this.offsets.prefix(from.header);
          end = Math.max(end, this.lineEnd(from.end));
        }
        return {start, end};
      }
      if (from) {
        const none = first.line === lastRow(from) && first.visible === length(first.line);
        start = none ? this.lineEnd(from.end) : this.offsets.prefix(from.header);
      }
      if (to && !(last.line === to.header && last.visible === 0))
        end = Math.max(end, this.lineEnd(to.end));
      return {start, end: Math.max(start, end)};
    }

    selectedLines(line) {
      const {start, end} = this.selection();
      const first = line ?? this.visibleLocation(start).line;
      const last = line ?? this.visibleLocation(end).line;
      return {first, last, lines: this.lines.slice(first, last + 1)};
    }

    // Native Home puts a caret inside a to-do's box, where the browser drops
    // typing. The box is the item's marker, so that caret belongs at the text
    // start. Key handling runs this before the browser acts on the key.
    leaveTodoBox() {
      const selection = global.getSelection?.();
      if (!selection?.isCollapsed || !this.element.contains(selection.focusNode)) return;
      const box = inline.closest(selection.focusNode, '.zen-todo-hit');
      if (!box) return;
      selection.collapse(box.parentNode, [...box.parentNode.childNodes].indexOf(box) + 1);
    }

    updateActiveLine() {
      const selection = global.getSelection?.();
      const element = this.element.contains(selection?.focusNode)
        ? inline.closest(selection.focusNode, '[data-zen-line]')
        : null;
      // The cell holding the caret, outlined so row and column actions have a visible target.
      const cell = element?.closest?.('.zen-table-frame')
        ? inline.closest(selection.focusNode, '.zen-table-cell')
        : null;
      if ((cell || null) !== (this.activeCell || null)) {
        this.activeCell?.classList.remove('is-caret-cell');
        this.activeCell = cell;
        cell?.classList.add('is-caret-cell');
      }
      if (element === this.activeLine) return;
      this.activeLine?.classList.remove('is-active');
      this.activeLine = element;
      this.activeLine?.classList.add('is-active');
      this.syncCaretGaps();
      // Focus stays on the editor root, so `:focus-within` cannot see a cell.
      // The frame carries an explicit class for its touch chrome.
      const frame = this.activeLine?.closest?.('.zen-table-frame') || null;
      if (frame !== this.activeFrame) {
        this.activeFrame?.classList.remove('is-caret-active');
        this.activeFrame = frame;
        frame?.classList.add('is-caret-active');
      }
    }

    caretRect() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount || !this.element.contains(selection.focusNode)) return null;
      return this.rectAt(selection.focusNode, selection.focusOffset);
    }

    rectAt(node, offset) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const [caret] = range.getClientRects?.() || [];
      if (caret) return caret;
      // Before a line break Chrome gives no box for a caret, only for the break.
      if (node.data?.[offset] === '\n') range.setEnd(node, offset + 1);
      const lineElement = inline.closest(node, '[data-zen-line]');
      return range.getClientRects?.()[0] || lineElement?.getBoundingClientRect() || null;
    }

    cancelTypingAnchor() {
      if (this.typingAnchorFrame != null) global.cancelAnimationFrame(this.typingAnchorFrame);
      this.typingAnchorFrame = null;
    }

    // After typing or a jump, scrolls just enough to show the caret's line, clear
    // of the scroll padding, so each new line scrolls by exactly one line.
    scheduleTypingAnchor() {
      if (this.typingAnchorFrame !== null) return;
      this.typingAnchorFrame = global.requestAnimationFrame(() => {
        this.typingAnchorFrame = null;
        if (!this.active || document.activeElement !== this.element) return;
        const rect = this.caretRect();
        if (!rect) return;
        const style = global.getComputedStyle(this.element);
        const box = this.element.getBoundingClientRect();
        const top = box.top + (Number.parseFloat(style.scrollPaddingTop) || 0);
        const bottom = box.bottom - (Number.parseFloat(style.scrollPaddingBottom) || 0);
        if (rect.bottom - bottom > 1) this.element.scrollTop += rect.bottom - bottom;
        else if (top - rect.top > 1) this.element.scrollTop -= top - rect.top;
      });
    }

    ensureSelectionVisible() {
      this.scheduleTypingAnchor();
    }
  }

  global.VylkZenEditor.add(Caret);
})(typeof window !== 'undefined' ? window : globalThis);
