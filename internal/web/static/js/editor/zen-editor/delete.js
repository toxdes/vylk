(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const inline = global.VylkZenInline;
  const marks = global.VylkZenMarks;
  const {bodyStart} = doc;
  const {graphemeBoundary} = global.VylkZenText;

  // Backspace and Delete. Inside a line they remove what shows. At a line's edge one press
  // joins the text on both sides, a block that is not text is selected first and removed by
  // the next press, and Backspace at the start of a list item, heading, quote, callout, code
  // block or section turns it into text.
  class Delete {
    // Deletes the visible text before the caret. At a block start it demotes
    // the block, preserving its text, and never deletes hidden syntax.
    deleteBackward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordBackward' : 'deleteContentBackward';
      if (
        this.selectionTouchesTable(selection) &&
        this.beforeInputTable(inputType, selection, null)
      )
        return;
      if (this.nodeSelection) return this.deleteNodeSelection();
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      // An image before the caret is selected first, then removed by the next press.
      const inText = this.imageBeside(selection.start, -1);
      if (inText) return this.selectImage(inText.frame);
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      if (location.visible > 0) {
        const text = inline.visibleText(line.element);
        const word = text.slice(0, location.visible).match(/[^\s\ufffc\u2060]*\s*$/);
        const from = byWord
          ? location.visible - (word?.[0].length ?? location.visible)
          : graphemeBoundary(text, location.visible, true);
        this.replaceVisibleRange(
          this.sourceForVisible(index, Math.max(0, from)),
          this.sourceForVisible(index, location.visible),
          '',
          {inputType},
        );
        return;
      }
      const {block, fence} = line;
      const previous = this.lines[index - 1];
      if (fence.kind === 'close' || this.hiddenLine(index)) return;
      if (fence.kind === 'open' || (fence.kind === 'inside' && previous?.fence.kind === 'open'))
        return this.unwrapCode(index, inputType);
      if (block.type === 'details-summary') return this.unwrapDetails(index, inputType);
      const inTitle = ['paragraph', 'blank'].includes(block.type) && this.firstInSection(index);
      if (inTitle) return this.joinIntoSummary(index, inputType);
      if (this.dropSpacing(index, -1, inputType)) return;
      if (this.dropItem(index, inputType)) return;
      if (this.nestedItem(index)) return this.indent(selection, -1);
      const own = block.type === 'quote' ? block.inner : block;
      if (fence.kind === 'none' && own?.prefix && own.type !== 'continuation') {
        // A heading becomes text, and text leaves its item.
        const frame = places.holder(block, own.type === 'paragraph');
        const text = line.text.slice(bodyStart(block));
        return this.replaceParagraph(index, text, 0, inputType, {frame});
      }
      if (block.type === 'quote' && !this.sameQuote(index, index - 1))
        return this.unwrapQuote(index, inputType);
      const image = this.imageLineBeside(index, -1);
      if (image) return this.selectImage(image.frame);
      const structural = this.structuralUnit(-1);
      if (structural) return this.selectNodeUnit(structural.unit);
      if (!previous) return;
      this.joinText(this.spacingRow(index - 1, index) ? index - 2 : index - 1, index, inputType);
    }

    deleteForward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordForward' : 'deleteContentForward';
      if (
        this.selectionTouchesTable(selection) &&
        this.beforeInputTable(inputType, selection, null)
      )
        return;
      if (this.nodeSelection) return this.deleteNodeSelection();
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      const inText = this.imageBeside(selection.start, 1);
      if (inText) return this.selectImage(inText.frame);
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const base = this.offsets.prefix(index);
      const total = inline.visibleLength(line.element);
      if (location.visible < total) {
        const text = inline.visibleText(line.element);
        const to = byWord
          ? location.visible +
            (text.slice(location.visible).match(/^\s*[^\s\ufffc\u2060]*/)?.[0].length || 1)
          : graphemeBoundary(text, location.visible, false);
        this.replaceVisibleRange(
          this.sourceForVisible(index, location.visible),
          this.sourceForVisible(index, Math.min(total, to)),
          '',
          {inputType},
        );
        return;
      }
      if (line.block.type === 'details-summary') return this.deleteIntoSummary(index, inputType);
      if (this.dropSpacing(index, 1, inputType)) return;
      const image = this.imageLineBeside(index, 1);
      if (image) return this.selectImage(image.frame);
      const structural = this.structuralUnit(1);
      if (structural) return this.selectNodeUnit(structural.unit);
      const below = this.spacingRow(index + 1, index) ? index + 2 : index + 1;
      if (!this.lines[below]) return;
      // An empty line goes, and the block below it stays as it is.
      if (this.spacingRow(index, below) && !this.hiddenLine(below)) {
        this.replaceRange(base, this.offsets.prefix(below), '', {inputType});
        this.setSelection(this.sourceForVisible(index, 0));
        return;
      }
      this.joinText(index, below, inputType);
    }

    // Puts the text of line `right` after that of line `left`, with whatever is
    // between them removed. The right line's block syntax goes, and what is nested
    // in a list item stays nested.
    joinText(left, right, inputType) {
      const [first, last] = [this.lines[left], this.lines[right]];
      if (this.hiddenLine(left) || this.hiddenLine(right)) return;
      if (first.fence.kind !== last.fence.kind || ['open', 'close'].includes(last.fence.kind))
        return;
      const body = this.offsets.prefix(right) + bodyStart(last.block);
      let cut = this.lineEnd(left);
      let resume = body;
      const seam = marks.mergedSeam(
        (from, to) => this.textBetween(from, to),
        this.inlineSpans(cut),
        cut,
        this.inlineSpans(body),
        body,
      );
      if (seam) ({cut, resume} = seam);
      let text = this.textBetween(resume, this.lineEnd(right));
      let end = this.lineEnd(right);
      const list = this.itemLine(left) >= 0;
      if (this.listItemAt(right) && !last.block.inner) {
        if (!list && this.itemEnd(right) > right) text += '\n';
      } else if (list && this.spacingRow(right + 1) && this.listItemAt(right + 2)) {
        // Back in the list, the blank line before the items below goes too.
        end = this.lineEnd(right + 1);
      }
      this.replaceRange(cut, end, text, {inputType});
      this.setSelection(cut);
      this.keepPlace(cut);
    }
  }

  global.VylkZenEditor.add(Delete);
})(typeof window !== 'undefined' ? window : globalThis);
