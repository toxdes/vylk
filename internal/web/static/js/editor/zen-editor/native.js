(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const {changedRange} = doc;
  const {cellPoint} = global.VylkZenTable;

  // Edits the browser makes itself, such as those of an input method: read from the page and
  // written to the source.
  class NativeInput {
    // Native edits (IME, autocorrect, non-cancelable replacements) are read
    // back from the live DOM. Every model line contributes exactly one part,
    // joined by a separator, so soft breaks are not flattened into their
    // parent's text. Mapping the visible diff through a snapshot of per-line
    // maps keeps surrounding Markdown syntax intact. An empty line's caret span
    // counts too, without its placeholder: the browser types into it.
    ownText(node) {
      let result = '';
      for (const child of node.childNodes) {
        if (child.nodeType === 3) result += child.data;
        else if (child.nodeType === 1 && !child.matches('[data-zen-line], .zen-list-nested')) {
          const placeholder = child.matches('[data-zen-caret], .zen-table-cell');
          result += placeholder ? this.cellText(child) : child.textContent || '';
        }
      }
      return result;
    }

    cellText(element) {
      return element.textContent.replaceAll('\u200b', '');
    }

    visibleText() {
      return [...this.element.querySelectorAll('[data-zen-line]')]
        .map((node) => this.ownText(node))
        .join('\n');
    }

    // The model is not touched while the browser edits natively, so line
    // states still describe the DOM as it was before the edit.
    captureRegion(selection, inputType) {
      const cell = this.currentCell?.();
      return {
        selection,
        inputType,
        cell: cell && {
          line: cell.line.index,
          column: cell.column,
          text: this.cellText(cell.element),
        },
        visible: this.visibleText(),
      };
    }

    // A native edit in a table cell is replayed as a cell edit. The row's text
    // alone cannot name the cell: one cell's end and the next one's start are
    // the same visible position.
    applyCellChange({cell, inputType}) {
      const line = this.lines[cell.line];
      const {element} = line.state.cells[cell.column];
      const change = changedRange(cell.text, this.cellText(element));
      this.renderLine(line, line.block);
      this.structureVersion++;
      const fresh = line.state.cells[cell.column];
      const point = (visible) => cellPoint(fresh, fresh.visibleStart + visible);
      this.cellCaret(cell.line, cell.column, change.end);
      if (change.start === change.end && !change.inserted) return;
      if (change.end > change.start) {
        const from = point(change.start);
        const to = point(change.end);
        global.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      }
      this.replaceInCell(this.currentCell(), change.inserted, inputType);
    }

    regionSourceOffset(visible) {
      let remaining = visible;
      for (const line of this.lines) {
        const {state} = line;
        if (remaining <= state.visible)
          return (
            this.offsets.prefix(line.index) +
            (inline.boundary(state, remaining) ?? line.text.length)
          );
        remaining -= state.visible + 1;
      }
      return this.length;
    }

    // The browser's edit is replayed on the model as a visible edit, so hidden
    // wrappers around the changed text survive, and a plain insertion at a
    // pending caret takes the pending marks.
    applyRegionChange(state) {
      if (!state) return;
      if (state.cell) {
        this.applyCellChange(state);
        return;
      }
      const visible = this.visibleText();
      if (visible === state.visible) {
        this.setSelection(state.selection.start, state.selection.end, state.selection.direction);
        return;
      }
      const change = changedRange(state.visible, visible);
      const from = this.regionSourceOffset(change.start);
      const to = change.end === change.start ? from : this.regionSourceOffset(change.end);
      if (
        from === to &&
        !change.inserted.includes('\n') &&
        this.insertWithPendingFormats(
          this.placeTyping({start: from, end: from}),
          change.inserted,
          state.inputType,
        )
      ) {
        this.history.at(-1).selectionBefore = state.selection;
        return;
      }
      this.pendingFormats = null;
      this.replaceVisibleRange(from, to, change.inserted, {inputType: state.inputType});
      if (this.history.length) this.history.at(-1).selectionBefore = state.selection;
    }

    rememberNativeEdit(selection, inputType) {
      this.nativeEdit = this.captureRegion(selection, inputType);
    }

    onNativeInput() {
      if (this.composing) return;
      const state = this.nativeEdit;
      this.nativeEdit = null;
      if (state) this.applyRegionChange(state);
    }

    onCompositionStart() {
      // The browser is about to write at the caret, so that must be a line.
      if (this.nodeSelection) this.leaveNodeSelection();
      this.insertOwnParagraph(this.selection(), '', 'insertParagraph');
      this.composing = true;
      this.composition = this.captureRegion(this.selection(), 'insertCompositionText');
    }

    finishComposition({commit = true} = {}) {
      if (!this.composing && !this.composition) return;
      this.composing = false;
      const state = this.composition;
      this.composition = null;
      if (!state) return;
      if (!commit) {
        this.refresh({force: true});
        this.setSelection(state.selection.start, state.selection.end, state.selection.direction);
        return;
      }
      this.applyRegionChange(state);
    }
  }

  global.VylkZenEditor.add(NativeInput);
})(typeof window !== 'undefined' ? window : globalThis);
