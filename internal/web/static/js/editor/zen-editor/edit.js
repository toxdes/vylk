(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const navigation = global.VylkZenNavigation;
  const {FenwickTree} = doc;

  // Changes to the source. Every edit goes through `replaceRange`.
  class Edit {
    textBetween(start, end) {
      if (end <= start) return '';
      const first = this.offsets.locate(start);
      const last = this.offsets.locate(end);
      if (first.line === last.line)
        return this.lines[first.line].text.slice(first.offset, last.offset);
      const parts = [this.lines[first.line].text.slice(first.offset)];
      for (let index = first.line + 1; index < last.line; index++)
        parts.push(this.lines[index].text);
      parts.push(this.lines[last.line].text.slice(0, last.offset));
      return parts.join('\n');
    }

    visibleTextBetween(start, end) {
      const first = this.visibleLocation(start);
      const last = this.visibleLocation(end);
      if (first.line === last.line)
        return inline
          .visibleText(this.lines[first.line].element)
          .slice(first.visible, last.visible);
      const parts = [inline.visibleText(this.lines[first.line].element).slice(first.visible)];
      for (let index = first.line + 1; index < last.line; index++)
        parts.push(inline.visibleText(this.lines[index].element));
      parts.push(inline.visibleText(this.lines[last.line].element).slice(0, last.visible));
      return parts.join('\n');
    }

    replaceRange(start, end, inserted, options = {}) {
      const {inputType = 'insertText', record = true, group = null, draft = false} = options;
      this.clearNodeSelection();
      const selectionBefore = record ? this.selection() : null;
      const safeStart = Math.max(0, Math.min(this.length, start));
      const safeEnd = Math.max(safeStart, Math.min(this.length, end));
      const replacement = String(inserted ?? '');
      const removed = this.textBetween(safeStart, safeEnd);
      const first = this.offsets.locate(safeStart);
      const last = this.offsets.locate(safeEnd);
      const combined =
        this.lines[first.line].text.slice(0, first.offset) +
        replacement +
        this.lines[last.line].text.slice(last.offset);
      const nextTexts = combined.split('\n');
      const oldLines = this.lines.slice(first.line, last.line + 1);
      // Whole lines taken out leave the line after them as it is.
      const whole = !last.offset && (replacement ? replacement.endsWith('\n') : !first.offset);
      const below = record ? this.rowBelow(last.line - (whole ? 1 : 0)) : null;
      if (record) this.noteLead(first.line);
      if (this.words !== null) {
        const count = global.VylkZenOverlays.countWords;
        for (const line of oldLines) this.words -= count(line.text);
        for (const text of nextTexts) this.words += count(text);
      }
      const caret = safeStart + replacement.length;
      const oldType = oldLines[0].block.type;
      const countChanged = nextTexts.length !== oldLines.length;
      if (countChanged) {
        let previous = this.lines[first.line - 1];
        const after = this.lines[first.line + oldLines.length]?.text;
        const newLines = nextTexts.map((text, index) => {
          previous = this.createLine(
            text,
            first.line + index,
            previous?.fence.next,
            previous?.block,
            previous?.details,
            index + 1 < nextTexts.length ? nextTexts[index + 1] : after,
            previous?.table,
            previous?.math,
          );
          return previous;
        });
        // Detach replaced elements, with what grouping nested in them, so no
        // stale node survives the regroup.
        for (const line of oldLines) line.element.remove();
        this.lines.splice(first.line, oldLines.length, ...newLines);
        const moved = first.line + newLines.length;
        const shift = doc.lineShift(
          first.line + oldLines.length,
          newLines.length - oldLines.length,
        );
        for (let index = moved; index < this.lines.length; index++) {
          const line = this.lines[index];
          line.index = index;
          shift(line);
        }
        // `through` keeps the first line after the new block, so an unchanged line
        // before it does not end the walk before that line is checked.
        this.refresh({
          from: first.line,
          through: moved,
          regroup: [first.line, first.line + newLines.length - 1],
        });
        this.offsets = new FenwickTree(this.lines.map((line) => line.text.length + 1));
      } else {
        oldLines.forEach((line, index) => {
          line.text = nextTexts[index];
          this.offsets.set(line.index, line.text.length + 1);
        });
        this.refresh({from: first.line, through: last.line});
      }
      this.cachedValue = null;
      this.element.classList.toggle('is-empty', this.length === 0);
      this.setSelection(caret, caret);
      if (record && (removed || replacement))
        this.recordChange({
          start: safeStart,
          removed,
          inserted: replacement,
          selectionBefore,
          group,
        });
      if (record && countChanged)
        this.noteListEdit(first.line, first.line + nextTexts.length - 1, oldLines);
      if (below?.line === oldLines.at(-1))
        below.line = this.lines[first.line + nextTexts.length - 1];
      if (below) this.noteBelow(below);
      // A transform is its own undo step, not part of the preceding typing run.
      const newType = this.lines[first.line].block.type;
      const plainTypes = ['paragraph', 'blank'];
      const transform =
        countChanged ||
        (oldType !== newType && !(plainTypes.includes(oldType) && plainTypes.includes(newType)));
      if (transform) this.typingGroup = null;
      if (!draft) this.emitInput(inputType, replacement);
      this.scheduleTypingAnchor();
      this.slash?.sync();
      this.mention?.sync(inputType);
    }

    replaceSelection(inserted, inputType = 'insertText') {
      const selection = this.selection();
      this.replaceVisibleRange(selection.start, selection.end, inserted, {inputType});
    }

    // Edits are expressed in visible offsets, then converted to source ranges.
    // `visibleEdit` closes and reopens wrappers a line break splits.
    // The image whose caption holds the range, or null.
    captionAt(start, end = start) {
      return (
        this.inlineSpans(start).find(
          (span) =>
            span.kind === 'image' &&
            span.contentStart < span.contentEnd &&
            start >= span.contentStart &&
            end <= span.contentEnd,
        ) || null
      );
    }

    replaceVisibleRange(start, end, inserted, options = {}) {
      // Replacing the whole note starts a new document instead of keeping the
      // first block's hidden prefix.
      if (this.coversNote({start, end})) {
        this.replaceRange(0, this.length, inserted, options);
        return {start: 0, end: this.length, inserted, caret: inserted.length};
      }
      ({start, end} = navigation.trimRange(this, start, end));
      const range = this.joinedRange(this.visibleSourceRange(start, end), end, inserted);
      // A caption is one line of plain text, where a bracket would end it.
      if (inserted && this.captionAt(range.start, range.end))
        inserted = inserted.replace(/\s*\n\s*/g, ' ').replace(/[\\[\]]/g, '\\$&');
      range.start = this.wholeSection(range);
      const sections = start === end ? null : this.cutSections(range);
      const spans = this.inlineSpans(range.start, range.end);
      const change = inline.visibleEdit(
        (from, to) => this.textBetween(from, to),
        range.start,
        range.end,
        inserted,
        spans,
      );
      const {text: fence, opener, held} = this.cutFence(range);
      const whole = change.inserted + fence;
      if (sections) this.replaceAcrossSections({...change, inserted: whole}, sections, options);
      else this.replaceRange(change.start, change.end, whole, options);
      if (held) {
        const {line} = this.offsets.locate(change.start + change.inserted.length + fence.length);
        this.below = {line: this.lines[opener ? line - 1 : line], held};
      }
      this.setSelection(change.caret);
      const {active, caret: offset} = change;
      if (active) this.pendingFormats = {caret: this.selection().start, offset, active, raw: true};
      else this.keepPlace(offset);
      return change;
    }

    // A range over several lines that ends where a block's text starts joins that
    // text to what is left before it. The block's own prefix (`- `, `## `) goes
    // with the range, or it would show as text. A block with rows of syntax
    // cannot be joined, so the blank line before it stays.
    joinedRange(range, end, inserted) {
      const first = this.offsets.locate(range.start);
      const last = this.visibleLocation(end);
      // Code whose text goes to its end goes whole.
      const close = this.lines[last.line + 1];
      if (close?.fence.kind === 'close' && range.end === this.lineEnd(last.line)) {
        if (this.codeBlock(last.line).open > first.line)
          return {...range, end: this.lineEnd(close.index)};
      }
      // Nothing joins a table: a range from its end starts at the text below it.
      const {table} = this.lines[first.line].block;
      if (table && range.start === this.lineEnd(first.line) && first.line < last.line) {
        let below = first.line + 1;
        while (below < last.line && doc.emptyRow(this.lines[below])) below++;
        const whole = this.hiddenLine(below) || this.lines[below].block.type === 'divider';
        const start = whole ? this.offsets.prefix(below) : this.sourceForVisible(below, 0);
        return this.joinedRange({start, end: Math.max(start, range.end)}, end, inserted);
      }
      if (first.line >= last.line || this.isGap(last.line)) return range;
      // Whole lines removed: the next block keeps its form.
      if (!first.offset && !inserted && !last.visible) return range;
      // What is left or typed in place of a divider or table stays in its item and quotes.
      const frame = this.frameBelow(first.line);
      if (first.offset < frame.length && this.lines[first.line].text.startsWith(frame))
        range = {...range, start: range.start + frame.length - first.offset};
      if (last.visible) return range;
      const {block} = this.lines[last.line];
      if (block.table && last.line > this.tableRange(block.table.anchor).header) return range;
      let top = last.line;
      while (this.hiddenLine(top - 1) && top - 1 > first.line) top--;
      const rows = top < last.line || ['table', 'divider', 'details-summary'].includes(block.type);
      if (!rows) {
        const prefix = (block.prefix?.length || 0) + (block.inner?.prefix.length || 0);
        return {...range, end: this.offsets.prefix(last.line) + prefix};
      }
      while (top - 1 > first.line && !this.lines[top - 1].text.trim()) top--;
      return {...range, end: Math.max(range.start, this.lineEnd(top - 1))};
    }

    // The fences to write for a code block or formula a range covers in part, whether they
    // end with an opener, and the items the rest of the range's last line is in.
    // Without it the rest of the note would turn into code, or out of it.
    cutFence({start, end}) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const inside = (index) => this.lines[index].fence.kind === 'inside';
      const nearest = (index, step, kind) => {
        while (this.lines[index] && this.lines[index].fence.kind !== kind) index += step;
        return this.lines[index];
      };
      if (first === last) return {text: ''};
      const closer = inside(first) && nearest(first, 1, 'close');
      const opener = inside(last) && nearest(last, -1, 'open');
      const closes = closer && closer.index < last;
      const opens = opener && opener.index > first;
      if (!closes && !opens) return {text: ''};
      // What is left of the last line stays in its quotes and item.
      const rest = this.lines[last];
      const frame = opens ? doc.codePrefix(rest.fence.next) : doc.holder(rest.block);
      const gap = this.sameBox(first, last) ? frame.trimEnd() : '';
      const rows = [''];
      if (closes) rows.push(closer.text);
      const next = this.lines[last + 1];
      if (!opens && next && end === this.lineEnd(last)) {
        if (!doc.emptyRow(next)) rows.push(gap);
        return {text: rows.join('\n')};
      }
      rows.push(gap);
      if (opens) rows.push(opener.text);
      const {levels: held} = (opens ? opener : rest).block;
      // A line that stays whole has its frame.
      const lead = end > this.offsets.prefix(last) ? frame : '';
      return {text: [...rows, lead].join('\n'), opener: opens, held};
    }

    // Replaces a structural line's text in one undo step; the caret keeps its
    // place instead of moving onto the hidden line.
    rewriteLine(index, next, inputType) {
      const line = this.lines[index];
      if (next === line.text) return false;
      const selectionBefore = this.selection();
      const base = this.offsets.prefix(index);
      const shift = (offset) => (offset >= base ? offset + next.length - line.text.length : offset);
      this.replaceRange(base, base + line.text.length, next, {inputType});
      this.setSelection(shift(selectionBefore.start), shift(selectionBefore.end));
      this.amendLastStep(selectionBefore);
      return true;
    }
  }

  global.VylkZenEditor.add(Edit);
})(typeof window !== 'undefined' ? window : globalThis);
