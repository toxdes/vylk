(function (global) {
  'use strict';

  let helpers = null;
  const navigation = () => global.VylkZenNavigation;

  // Source length of the syntax before a line's inline body.
  const bodyStart = (block) => block.prefix.length + (block.inner?.prefix.length || 0);

  const sectionRow = (line) =>
    ['details-open', 'details-summary', 'details-close'].includes(line?.block.type);

  // Backspace and Delete. Inside a line they remove what shows. At a line's edge
  // one press joins the text on both sides, a block that is not text is selected
  // first and removed by the next press, and Backspace at the start of a list
  // item, heading, quote, callout, code block or section turns it into text.
  // `attach` copies these onto the editor prototype.
  class DeleteMethods {
    // Deletes the visible text before the caret. At a block start it demotes
    // the block, preserving its text, and never deletes hidden syntax.
    deleteBackward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordBackward' : 'deleteContentBackward';
      if (
        this.selectionTouchesTable?.(selection) &&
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
        const text = helpers.inline.visibleText(line.element);
        const word = text.slice(0, location.visible).match(/[^\s\ufffc]*\s*$/);
        const from = byWord
          ? location.visible - (word?.[0].length ?? location.visible)
          : helpers.graphemeBoundary(text, location.visible, true);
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
      if (this.listItemAt(index)?.indent) return this.indent(selection, -1);
      const own = block.type === 'quote' ? block.inner : block;
      if (fence.kind === 'none' && own?.prefix && own.type !== 'continuation') {
        // A heading becomes text, and text leaves its item.
        const frame = helpers.doc.holder(block, own.type === 'paragraph');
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
        this.selectionTouchesTable?.(selection) &&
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
      const total = helpers.inline.visibleLength(line.element);
      if (location.visible < total) {
        const text = helpers.inline.visibleText(line.element);
        const to = byWord
          ? location.visible +
            (text.slice(location.visible).match(/^\s*[^\s\ufffc]*/)?.[0].length || 1)
          : helpers.graphemeBoundary(text, location.visible, false);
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

    // Whether two lines are rows of one quote or callout, below its header. A quote in a
    // quote is one of its own, but both are in the same box.
    sameQuote(index, other) {
      return (
        this.sameBox(index, other) &&
        this.lines[index].block.quotes === this.lines[other].block.quotes
      );
    }

    sameBox(index, other) {
      const [block, near] = [this.lines[index]?.block, this.lines[other]?.block];
      return Boolean(
        block?.quotes &&
        near?.quotes &&
        near.callout?.anchor === block.callout?.anchor &&
        helpers.doc.sameItems(block, near, 1),
      );
    }

    // A blank line, or in a quote an empty quoted one, next to line `beside`. A deeper
    // one is an empty quote in that quote.
    spacingRow(index, beside) {
      const block = this.lines[index]?.block;
      if (block?.type === 'blank') return this.lines[index].fence.kind === 'none';
      if (!this.sameBox(index, beside) || block.quotes > this.lines[beside].block.quotes)
        return false;
      return !block.inner && helpers.doc.emptyRow(this.lines[index]);
    }

    // One blank line is the space between two blocks. Each further one is an empty
    // line of its own, which goes before anything beside it does.
    dropSpacing(index, direction, inputType) {
      const {block, fence} = this.lines[index];
      if (fence.kind !== 'none') return false;
      const kept = block.type === 'continuation' || this.sameQuote(index, index - 1);
      if (direction < 0 && bodyStart(block) && !kept) return false;
      const near = index + direction;
      const extra = this.spacingRow(near, index) && !this.filled(near + direction, index);
      if (extra) this.removeRow(near, inputType);
      return extra || (block.type === 'blank' && this.leaveEmptyLine(index, direction, inputType));
    }

    // The one empty line between two blocks, which shows as the space between them.
    isGap(index) {
      return (
        this.spacingRow(index, index - 1) &&
        this.filled(index - 1, index) &&
        this.filled(index + 1, index)
      );
    }

    filled(index, beside) {
      return Boolean(this.lines[index]) && !this.spacingRow(index, beside);
    }

    // An empty line beside a block that is not text goes, and the caret moves into
    // the block, or selects it when it holds no text.
    leaveEmptyLine(index, direction, inputType) {
      if (!this.structuralUnit(direction) && !this.imageLineBeside(index, direction)) return false;
      const before = this.selection();
      if (!navigation().moveHorizontal(this, direction, true)) return false;
      const node = this.nodeSelection;
      const {start} = this.selection();
      const edge = this.filled(index + direction, index)
        ? index + direction
        : index + 2 * direction;
      // Between two blocks one blank line stays.
      const stays = this.filled(index - direction, index) ? direction : 0;
      const from =
        direction < 0 ? this.lineEnd(Math.min(index, edge - stays)) : this.offsets.prefix(index);
      const to =
        direction < 0 ? this.lineEnd(index) : this.offsets.prefix(Math.max(index, edge - stays));
      if (from === to) return true;
      const rows = direction < 0 ? 0 : edge - stays - index;
      this.replaceRange(from, to, '', {inputType});
      if (node?.image) this.selectImage(this.imageLineBeside(edge - rows + 1, -1)?.frame);
      else if (node) this.selectNodeUnit({first: node.first - rows, last: node.last - rows});
      else this.setSelection(direction < 0 ? start : start - (to - from));
      this.amendLastStep(before);
      return true;
    }

    removeRow(index, inputType) {
      const {start} = this.selection();
      const at = this.offsets.prefix(index);
      const last = index === this.lines.length - 1;
      const size = this.lines[index].text.length + 1;
      this.replaceRange(last ? at - 1 : at, last ? at + size - 1 : at + size, '', {inputType});
      this.setSelection(start > at ? start - size : start);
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
      const seam = helpers.inline.mergedSeam(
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

    // Takes every line of the quote or callout at `index` out of it, to text or to the
    // quote around it.
    unwrapQuote(index, inputType) {
      const {block, text} = this.lines[index];
      const header = this.lines[index - 1]?.block.callout?.header && block.quotes === 1 ? 1 : 0;
      const inside = (line) =>
        line?.block.quotes >= block.quotes && line.block.callout?.anchor === block.callout?.anchor;
      let last = index;
      while (inside(this.lines[last + 1])) last++;
      const rows = this.lines
        .slice(index, last + 1)
        .map((line) => helpers.doc.unquote(line.text, block.quotes));
      const frame = helpers.doc.frame(block, block.quotes - 1);
      const gap = this.textAbove(index - header, frame) ? `${frame.trimEnd()}\n` : '';
      const start = this.offsets.prefix(index - header);
      const caret = this.selection().start - this.offsets.prefix(index);
      this.replaceRange(start, this.lineEnd(last), gap + rows.join('\n'), {inputType});
      this.setSelection(start + gap.length + Math.max(0, caret - text.length + rows[0].length));
    }

    // Turns a section into its title and its body, as text.
    unwrapDetails(index, inputType) {
      const range = this.detailsRange(this.lines[index].block.details.anchor);
      if (!range) return;
      const {text, block} = this.lines[range.summary];
      const title = text.slice(block.prefix.length, text.length - (block.suffix?.length || 0));
      const body = this.lines
        .slice(range.summary + 1, range.close)
        .map((line) => line.text)
        .join('\n')
        .replace(/^\n+|\n+$/g, '');
      const start = this.offsets.prefix(range.anchor);
      const source = [title, body].filter((part) => part.trim()).join('\n\n');
      this.replaceRange(start, this.sectionEnd(range), source, {inputType});
      this.setSelection(start);
    }

    // The first line with text in a section's body, or the empty line there.
    firstInSection(index) {
      const {details, type} = this.lines[index].block;
      if (!(details?.anchor >= 0) || sectionRow(this.lines[index])) return false;
      const {summaryLine} = details;
      if (type === 'blank') return index === summaryLine + 1;
      for (let row = summaryLine + 1; row < index; row++)
        if (this.lines[row].text.trim()) return false;
      return index > summaryLine;
    }

    // Appends a paragraph body line to the title, keeping the summary tags.
    mergeIntoSummary(range, line, inputType) {
      const summary = this.lines[range.summary];
      const suffix = summary.block.suffix?.length || 0;
      const end = summary.text.length - suffix;
      const body = line.text.slice(bodyStart(line.block));
      const merged = `${summary.text.slice(0, end)}${body}${summary.text.slice(end)}`;
      const start = this.offsets.prefix(range.summary);
      const lineBase = this.offsets.prefix(line.index);
      // A blank line stays below the title, also when its only body line moved up.
      const tail = this.lines[line.index + 1]?.text.trim() ? '\n' : '';
      this.replaceRange(start, lineBase + line.text.length, merged + tail, {inputType});
      this.setSelection(start + end);
    }

    // Backspace at the start of the first body line joins it into the title.
    joinIntoSummary(index, inputType) {
      const details = this.lines[index].block.details;
      const range = this.titleRange(details.anchor);
      if (!range || index <= range.summary) return;
      // Only the first content line merges; a later line is ordinary text.
      for (let cursor = range.summary + 1; cursor < index; cursor++)
        if (this.lines[cursor].text.trim()) return;
      const line = this.lines[index];
      if (!line.text.trim()) {
        if (index !== range.summary + 1) return;
        const base = this.offsets.prefix(index);
        this.replaceRange(base - 1, base, '', {inputType});
        return this.setSelection(this.titleEnd(range.summary));
      }
      if (line.block.type !== 'paragraph') return;
      this.mergeIntoSummary(range, line, inputType);
    }

    // Delete at the end of the title moves the first text of the body into it, and
    // selects a block that is not text. It leaves the hidden body of a closed section.
    deleteIntoSummary(index, inputType) {
      const {anchor, open} = this.lines[index].block.details;
      const range = open && this.detailsRange(anchor);
      if (!range) return;
      let row = range.summary + 1;
      while (row < range.close && !this.lines[row].text.trim()) row++;
      if (row >= range.close) return;
      const line = this.lines[row];
      const text =
        ['paragraph', 'heading'].includes(line.block.type) || helpers.doc.isList(line.block.type);
      if (text) return this.mergeIntoSummary(range, line, inputType);
      this.selectNodeUnit(this.blockUnitAt(row));
    }

    // Where a range starts once it takes the whole of a section it covers from the
    // start of the title to past the end.
    wholeSection({start, end}) {
      const {line, offset} = this.offsets.locate(start);
      const {block} = this.lines[line];
      if (block.type !== 'details-summary' || offset > block.prefix.length) return start;
      const range = this.detailsRange(block.details.anchor);
      const covered = range?.closed && end > this.sectionEnd(range);
      return covered ? this.offsets.prefix(range.anchor) : start;
    }

    // What a deletion over a section's tags leaves to put right: the tags to write
    // after the text that stays, and the closing tags left without a section.
    cutSections(range) {
      const first = this.offsets.locate(range.start).line;
      const last = this.offsets.locate(range.end).line;
      if (!this.lines.slice(first, last + 1).some(sectionRow)) return null;
      const opened = [];
      let closers = 0;
      for (let index = first; index <= last; index++) {
        const {type, details} = this.lines[index].block;
        if (type === 'details-open') opened.push(details.anchor);
        else if (type === 'details-close' && !opened.pop() && !this.opensWithin(index, first))
          closers++;
      }
      const {block, text} = this.lines[first];
      const title =
        first !== last &&
        block.type === 'details-summary' &&
        range.start <= this.lineEnd(first) - block.suffix.length
          ? text.slice(-block.suffix.length)
          : '';
      const orphans = opened
        .map((anchor) => this.detailsRange(anchor))
        .filter((section) => section?.closed)
        .map((section) => section.close);
      if (!closers && !title && !orphans.length) return null;
      return {last, orphans, tags: title + (closers ? '\n' : '') + '\n</details>'.repeat(closers)};
    }

    opensWithin(close, first) {
      const range = this.detailsRange(this.lines[close].block.details?.anchor);
      return Boolean(range) && range.anchor >= first;
    }

    replaceAcrossSections(change, {last, orphans, tags}, options) {
      const {block} = this.lines[last];
      const suffix = block.type === 'details-summary' ? block.suffix.length : 0;
      const rest = this.textBetween(change.end, Math.max(change.end, this.lineEnd(last) - suffix));
      const end = orphans.length ? Math.max(...orphans) : last;
      const below = this.lines
        .slice(last + 1, end + 1)
        .filter(
          ({index, text}) =>
            !orphans.includes(index) &&
            // Of the blank lines around a closing tag that goes, one stays.
            (text.trim() || !orphans.includes(index + 1) || this.lines[index + 2]?.text.trim()),
        )
        .map((line) => `\n${line.text}`)
        .join('');
      this.replaceRange(
        change.start,
        this.lineEnd(end),
        change.inserted + rest + tags + below,
        options,
      );
    }
  }

  global.VylkZenDelete = {
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(DeleteMethods.prototype))
        if (name !== 'constructor') prototype[name] = DeleteMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
