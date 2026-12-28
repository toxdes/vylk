(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const model = global.VylkZenTableModel;
  const {bodyStart, contentOf} = doc;

  // Enter: a new line, item or paragraph, or the way out of a block.
  class Enter {
    enter(selection, soft) {
      if (selection.start === selection.end) return this.breakLine(selection, soft);
      this.inOneStep(() => {
        this.replaceVisibleRange(selection.start, selection.end, '', {
          inputType: 'deleteContentBackward',
        });
        this.settleLists();
        this.breakLine(this.selection(), soft);
      });
    }

    // An image or a formula cannot be split: a new line in one goes below it.
    pastWhole(offset) {
      const {line, offset: at} = this.offsets.locate(offset);
      const {spans, formulas} = this.lines[line].state;
      const whole = [...spans, ...formulas].find(
        ({kind, contentStart, end}) =>
          ['image', 'math'].includes(kind) && at >= contentStart && at < end,
      );
      return whole ? offset - at + whole.end : offset;
    }

    breakLine(selection, soft) {
      // Enter right after closing backticks or a divider: the new line is there already.
      const opened = this.newLine;
      this.newLine = null;
      if (
        opened &&
        opened === this.history.at(-1) &&
        opened.selectionAfter.start === selection.start
      )
        return;
      const inputType = soft ? 'insertLineBreak' : 'insertParagraph';
      const start = this.pastWhole(selection.start);
      selection = {...selection, start, end: start};
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const {block, fence} = line;
      const base = this.offsets.prefix(index);
      if (!soft && this.enterTyped(index, location.visible)) return;
      // A summary is inline-only: Enter and Shift+Enter both start the body.
      if (block.type === 'details-summary') return this.enterSummary(index);
      if (block.type === 'table') return;
      if (
        block.type === 'details-open' ||
        block.type === 'details-close' ||
        block.type === 'callout' ||
        block.type === 'math-open' ||
        block.type === 'math-close'
      )
        return;
      if (block.details?.anchor >= 0 && this.sectionTail(index)) return this.exitSection(index);
      if (fence.item) {
        // The code goes on below its opening backticks.
        const end = this.lineEnd(index);
        this.replaceRange(end, end, `\n${doc.codePrefix(fence.next)}`, {inputType});
        return;
      }
      if (this.enterItem(index, location.visible, soft, inputType)) return;
      const empty = !block.body.trim();
      const own = contentOf(line);
      // An empty paragraph of an item becomes the next item.
      if (!own.body?.trim() && own.type === 'paragraph' && this.textInItem(line)) {
        const next = this.nextItem(index, this.itemAround(index));
        const top = this.spacingRow(index - 1, index) ? index - 1 : index;
        const from = this.offsets.prefix(top);
        this.replaceRange(from, this.lineEnd(index), next, {inputType});
        this.goOn(from + next.length);
        return;
      }
      // Enter on an empty heading makes it a paragraph, as on an empty list item.
      if (own.type === 'heading' && !own.body.trim()) {
        this.replaceParagraph(index, '', 0, inputType, {frame: doc.holder(block)});
        return;
      }
      // A line break keeps the next line in the same paragraph or quote.
      if (soft) {
        const lineBreak = doc.lineBreak(block);
        this.replaceVisibleRange(selection.start, selection.start, lineBreak, {inputType});
        this.lineBreak = this.history.at(-1);
        return;
      }
      const atEnd = location.visible === inline.visibleLength(line.element);
      if (empty && atEnd && block.callout && !block.callout.header && block.quotes === 1) {
        if (this.calloutTail(index)) return this.exitCallout(index, inputType);
        const next = `\n${doc.frame(block)}`;
        this.replaceVisibleRange(selection.start, selection.start, next, {inputType});
        return;
      }
      if (empty && atEnd && block.type === 'quote') {
        // Leaving a quote takes the empty quoted lines above along.
        const from = this.emptyFrom(index);
        const frame = doc.frame(block, block.quotes - 1);
        this.replaceParagraph(index, '', 0, inputType, {from, frame});
        return;
      }
      if (fence.kind === 'inside' && this.enterCode(index, selection, inputType)) return;
      // At the start of a heading, a new paragraph opens above it.
      if (!location.visible && !empty && own.type === 'heading') {
        const above = `${doc.holder(block)}\n`;
        this.replaceRange(base, base, above, {inputType});
        this.setSelection(base + above.length + bodyStart(block));
        return;
      }
      // A paragraph needs a blank line before the next one: a single newline
      // would be a soft break in the saved Markdown and in Preview. Lists,
      // quotes and code continue with their own prefix instead.
      const owner = block.type === 'continuation' ? block.owner : block;
      const prefix = doc.continuation(block);
      // After a line break the text is on a line of its own already.
      if (!location.visible && !empty && block.type === 'paragraph') {
        const broken = this.lines[index - 1]?.block.type === 'paragraph';
        if (broken) return this.replaceRange(base, base, '\n', {inputType});
      }
      const breakSource = prefix
        ? `\n${prefix}`
        : ['paragraph', 'heading'].includes(owner?.type) && !empty
          ? `\n\n${doc.holder(block)}`
          : '\n';
      this.replaceVisibleRange(selection.start, selection.start, breakSource, {
        inputType,
      });
    }

    // Enter after `$$` starts a formula, and after a row typed with its pipes a table.
    // Right after undo it is a plain Enter. Returns whether it did either.
    enterTyped(index, visible) {
      const {block, element, fence, text} = this.lines[index];
      const shown = inline.visibleText(element);
      if (fence.kind !== 'none' || visible < shown.trimEnd().length || this.future.length)
        return false;
      const {type} = contentOf(this.lines[index]);
      const plain = type === 'paragraph' || this.textInItem(this.lines[index]);
      if (shown.trim() === '$$' && (plain || this.listItemAt(index))) {
        this.setBlock('math', {line: index, body: ''});
        return true;
      }
      const cells = plain && model.typedRow(text.slice(bodyStart(block)));
      if (!cells) return false;
      const frame = doc.holder(block);
      const base = this.offsets.prefix(index);
      const before = this.textAbove(index, frame) ? '\n' : '';
      const after = this.lines[index + 1]?.text === '' ? '' : '\n';
      const table = before + model.canonicalTable([cells, []]) + after;
      const {source} = doc.framed(table, before.length, frame);
      this.replaceRange(base, this.lineEnd(index), source, {inputType: 'insertReplacementText'});
      return this.cellCaret(index + before.length + 2, 0);
    }

    // Replaces line `index` with a paragraph, in the quotes and item that `frame` tells of.
    // `from` is an earlier line to replace along with it.
    replaceParagraph(index, text, caret, inputType, {from = index, frame = ''} = {}) {
      const base = this.offsets.prefix(from);
      const {above, below} = this.gapsAround(from, index, frame);
      const {block} = this.lines[index];
      const item = !text && doc.isList(contentOf(this.lines[index]).type);
      this.replaceRange(base, this.lineEnd(index), above + frame + text + below, {inputType});
      if (this.below) this.below.emptied = item ? block.levels.length - 1 : -1;
      this.setSelection(base + above.length + frame.length + caret);
    }

    // Puts a block below the text of a line, as Enter and then the menu would, and takes
    // out what was typed to ask for it, from `start` to `caret`.
    insertBelow(kind, {line, start, caret, selectionBefore}) {
      this.inOneStep(() => {
        this.replaceRange(start, caret, '', {inputType: 'insertReplacementText'});
        const end = this.lineEnd(this.textEnd(line));
        this.enter({start: end, end}, false);
        const {line: below} = this.visibleLocation(this.selection().start);
        this.setBlock(kind, {line: below, body: ''});
      });
      this.amendLastStep(selectionBefore);
    }

    // Puts the caret on the line an edit opened, which can be an item to number.
    goOn(caret) {
      this.setSelection(caret);
      const {line} = this.offsets.locate(caret);
      this.listEdit = {first: line, last: line, step: this.history.at(-1)};
    }
  }

  global.VylkZenEditor.add(Enter);
})(typeof window !== 'undefined' ? window : globalThis);
