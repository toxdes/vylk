(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const {blockEscapes} = global.VylkZenEscapes;

  // Typed text, and the other edits the browser asks for before it makes them.
  class Input {
    onBeforeInput(event) {
      if (!this.active || this.composing || event.defaultPrevented) return;
      this.selectionGoalX = null;
      this.touch();
      const type = event.inputType || '';
      // A selected block is removed only by Delete or Backspace; typing starts a
      // paragraph below it.
      if (this.nodeSelection) {
        if (type.startsWith('delete')) {
          event.preventDefault();
          this.deleteNodeSelection();
          return;
        }
        this.leaveNodeSelection();
        if (/^insert(Paragraph|LineBreak)$/.test(type)) {
          this.typingGroup = null;
          event.preventDefault();
          return;
        }
      }
      let selection = this.selection();
      if (
        ['insertReplacementText', 'insertFromDictation', 'insertFromDrop', 'deleteByDrag'].includes(
          type,
        ) &&
        typeof event.getTargetRanges === 'function'
      ) {
        const ranges = event.getTargetRanges();
        const range = ranges.length === 1 ? ranges[0] : null;
        if (
          ranges.length &&
          (!range ||
            !this.element.contains(range.startContainer) ||
            !this.element.contains(range.endContainer))
        ) {
          event.preventDefault();
          if (this.internalDrop) this.internalDrop = {cancel: true};
          return;
        }
        if (range) {
          const start = this.pointOffset(range.startContainer, range.startOffset);
          const end = this.pointOffset(range.endContainer, range.endOffset);
          selection = {start: Math.min(start, end), end: Math.max(start, end)};
        }
      }
      if (type === 'historyUndo') {
        event.preventDefault();
        this.undo();
      } else if (type === 'historyRedo') {
        event.preventDefault();
        this.redo();
      } else if (
        this.beforeInputTable?.(
          type,
          selection,
          typeof event.data === 'string' ? event.data : event.dataTransfer?.getData('text/plain'),
        )
      ) {
        event.preventDefault();
      } else if (type.startsWith('deleteWordBackward')) {
        event.preventDefault();
        this.deleteBackward(selection, true);
      } else if (type.startsWith('deleteWordForward')) {
        event.preventDefault();
        this.deleteForward(selection, true);
      } else if (type.startsWith('deleteContentBackward')) {
        event.preventDefault();
        this.deleteBackward(selection);
      } else if (type.startsWith('deleteContentForward')) {
        event.preventDefault();
        this.deleteForward(selection);
      } else if (type === 'deleteByDrag' && this.internalDrop) {
        // Moving text inside the note is one edit, applied at the drop. Editing
        // here would replace the DOM the browser is about to drop into.
        event.preventDefault();
        this.internalDrop =
          this.internalDrop.revision === this.documentRevision &&
          this.internalDrop.value === this.source
            ? {...selection, direction: this.internalDrop.direction, move: true}
            : {cancel: true};
      } else if (type.startsWith('delete')) {
        event.preventDefault();
        this.replaceVisibleRange(selection.start, selection.end, '', {inputType: type});
      } else if (type === 'insertParagraph') {
        event.preventDefault();
        this.enter(selection, false);
      } else if (type === 'insertLineBreak') {
        event.preventDefault();
        this.enter(selection, true);
      } else if (type.startsWith('insert')) {
        if (
          type === 'insertFromDrop' &&
          (this.internalDrop?.cancel ||
            !Array.from(event.dataTransfer?.types || []).includes('text/plain'))
        ) {
          event.preventDefault();
          this.internalDrop = null;
          return;
        }
        const data =
          typeof event.data === 'string' ? event.data : event.dataTransfer?.getData('text/plain');
        if (typeof data !== 'string' || event.cancelable === false) {
          // The browser will write into the DOM itself. Reconcile on `input`.
          this.rememberNativeEdit(selection, type);
          return;
        }
        event.preventDefault();
        if (type === 'insertFromDrop' && this.internalDrop?.move) {
          const [point] = event.getTargetRanges?.() || [];
          const cell = point
            ? this.cellAtPoint(point.startContainer, point.startOffset)
            : this.currentCell();
          this.moveDrop(this.internalDrop, cell ? this.cellOffset(cell) : selection.start, cell);
          this.internalDrop = null;
          return;
        }
        this.insertText(selection, data, type);
      }
    }

    // Typing or pasting with a block or a picture selected starts a paragraph below it.
    leaveNodeSelection() {
      const {image, first, last} = this.nodeSelection;
      const before = this.selection();
      this.clearNodeSelection();
      const end = this.lineEnd(last);
      if (image) this.enter({start: end, end}, false);
      else {
        const {gap, caret} = this.paragraphBelow(last, this.frameBelow(first));
        this.replaceRange(end, end, gap, {inputType: 'insertParagraph'});
        this.setSelection(end + caret);
        this.amendLastStep(before);
      }
      // The text typed next and its paragraph are one undo step.
      this.history.at(-1).selectionAfter = this.selection();
      this.typingGroup = 'type';
    }

    // Where text put at `offset` goes when it would otherwise join a block's
    // hidden syntax, with the line breaks that keep it apart: before a table's
    // pipe, a callout's marker or a section's tag, after a divider, and between
    // the fences of a code block without lines. An empty line is a paragraph of its
    // own too, unless a line break just made it. Null for ordinary text.
    ownParagraph(offset) {
      const {line: index, offset: local} = this.offsets.locate(offset);
      const {block, fence, text} = this.lines[index];
      const {type, opener, quotes, levels} = block;
      const beside = (step) => (this.lines[index + step]?.text.trim() ? '\n' : '');
      const above = this.lines[index - 1]?.block;
      // Text in an item takes in the line below it, however that is indented.
      const own = text.slice(doc.quotePart(text, levels.length - 1).length);
      const inItem =
        above?.levels.length >= levels.length &&
        doc.itemsOf(above).at(-1)?.content > own.length &&
        doc.textLine(this.lines[index - 1]);
      const broken = this.lineBreak && this.lineBreak === this.history.at(-1);
      if (!quotes && ['blank', 'paragraph'].includes(type) && !text.trim()) {
        const after = !text || this.textBelow(index, text) ? beside(1) : '';
        const takes = inItem || ['table', 'callout', 'details-close'].includes(above?.type);
        const before = after || takes || doc.continuable(above) ? beside(-1) : '';
        // An empty line of a section in an item is in that item.
        const holder = doc.holder(block);
        const lead = text.startsWith(holder) ? text : holder;
        if ((!before && !after && lead === text) || broken) return null;
        return {at: offset - local, to: this.lineEnd(index), before: before + lead, after};
      }
      if (type === 'quote' && text.endsWith('>') && this.isGap(index))
        return {
          at: this.lineEnd(index),
          before: `\n${text} `,
          after: `\n${text}`,
          between: true,
        };
      if (quotes && doc.emptyRow(this.lines[index])) {
        const row = text.trimEnd();
        const deeper = above?.levels.length > levels.length && doc.continuable(above);
        const apart = inItem || deeper || above?.type === 'table';
        if (!apart && row !== text) return null;
        const before = `${apart ? `${row}\n` : ''}${row === text ? `${row} ` : text}`;
        return {at: offset - local, to: this.lineEnd(index), before, after: ''};
      }
      if (opener && this.lines[index + 1]?.fence.kind === 'close')
        return {
          at: this.lineEnd(index),
          before: `\n${doc.codePrefix(fence.next)}`,
          after: '',
        };
      if (type === 'divider' && (index || local)) {
        const {gap, caret} = this.paragraphBelow(index);
        return {at: this.lineEnd(index), before: gap.slice(0, caret), after: gap.slice(caret)};
      }
      if (local || !['table', 'callout', 'details-open', 'divider'].includes(type)) return null;
      const frame = this.frameBelow(index);
      const gap = `${frame.trimEnd()}\n`;
      const before = this.textAbove(index, frame) ? gap + frame : frame;
      return {at: offset, before, after: `\n${gap}`};
    }

    insertOwnParagraph(selection, text, inputType) {
      const own = selection.start === selection.end && this.ownParagraph(selection.start);
      // A space alone would join two paragraphs of a quote.
      if (!own || (!text.trim() && !own.between)) return false;
      this.pendingFormats = null;
      this.replaceRange(own.at, own.to ?? own.at, own.before + text + own.after, {inputType});
      this.typingGroup = inputType === 'insertText' ? 'type' : null;
      this.setSelection(own.at + own.before.length + text.length);
      // The caret's line moved, so the menus must look again from there.
      this.slash?.sync();
      this.mention?.sync();
      return true;
    }

    // Moves dragged text to `target`, which can be in a cell, as one edit that keeps
    // its formatting.
    moveDrop(selection, target, cell = null) {
      // Selection ends at a visible boundary can sit after hidden syntax such
      // as a link's `[`; the move covers exactly the visible characters.
      const source = {
        ...this.visibleSourceRange(selection.start, selection.end),
        direction: selection.direction,
      };
      if (target >= source.start && target <= source.end) return;
      const removal = inline.visibleEdit(
        (from, to) => this.textBetween(from, to),
        source.start,
        source.end,
        '',
        this.inlineSpans(source.start, source.end),
      );
      if (cell?.cell.virtual || (target > removal.start && target < removal.end)) {
        this.element.dispatchEvent(new Event('zendropunsupported', {bubbles: true}));
        return;
      }
      const dragged = this.copyRange(source.start, source.end);
      const moved = cell
        ? dragged.replace(/\\?\|/g, '\\|').replaceAll('\n', '<br>')
        : this.held({start: target, end: target}, dragged);
      const start = Math.min(target, removal.start);
      const end = Math.max(target, removal.end);
      const between = this.textBetween(start, end);
      const without =
        between.slice(0, removal.start - start) +
        removal.inserted +
        between.slice(removal.end - start);
      const insertion =
        target <= removal.start
          ? target - start
          : target - start - (removal.end - removal.start) + removal.inserted.length;
      this.replaceRange(
        start,
        end,
        without.slice(0, insertion) + moved + without.slice(insertion),
        {
          inputType: 'insertFromDrop',
        },
      );
      this.setSelection(start + insertion + moved.length);
      const transaction = this.history.at(-1);
      transaction.selectionBefore = selection;
      transaction.selectionAfter = this.selection();
    }

    insertText(selection, data, inputType) {
      // `***` draws a divider until more is typed, as in `***bold***`.
      const last = this.history.at(-1);
      const typed =
        /[-*_]$/.test(last?.inserted) && last.start + last.inserted.length === selection.start;
      if (!typed && this.insertOwnParagraph(selection, data, inputType)) return;
      const run = this.typingRun();
      selection = this.placeTyping(selection);
      if (this.insertWithPendingFormats(selection, data, inputType)) return;
      this.pendingFormats = null;
      if (selection.start === selection.end && !data.includes('\n')) {
        const location = this.visibleLocation(selection.start);
        const line = this.lines[location.line];
        const local = inline.sourceFromVisible(line.element, location.visible);
        // Whitespace typed right after a block prefix would only widen the
        // hidden prefix, e.g. the space after `[]` that made a checklist. In a list it may
        // be the indentation of a nested item's marker.
        if (location.visible === 0 && /^\s+$/.test(data) && /\s$/.test(line.block.prefix)) {
          const {at, spaces} = this.typedIndent || {};
          const typed = at === selection.start ? spaces : '';
          this.typedIndent = {at: selection.start, spaces: typed + data};
          return;
        }
        const base = this.offsets.prefix(location.line);
        const old = line.text;
        // A change keeps the line as typed for undo.
        const keepTyped = () => {
          const text = old.slice(0, local) + data + old.slice(local);
          const escapes = blockEscapes(text.slice(0, local + data.length)) || [];
          const typedAt = local + data.length - 1;
          const change = {...this.history.at(-1)};
          this.keepTyped(run, {base, old, text, typed: typedAt, escapes, change});
        };
        if (this.changeBlock(location, data)) return keepTyped();
        // `- --` is a divider in Markdown, so two dashes on an empty item are escaped.
        if (data === '-' && /^[ \t>]*- -$/.test(old)) {
          this.replaceRange(base + old.length - 1, base + old.length, '\\--', {
            inputType,
            group: 'type',
          });
          return;
        }
        const {fence} = line;
        const closers = [fence.next?.marker, line.block.type === 'math' && '$$'];
        const code = old.slice(line.block.prefix.length) + data;
        if (fence.kind === 'inside' && closers.includes(code.trim()))
          return this.closeCode(location.line, inputType);
        const rule = doc.inputRule(
          line.text.slice(0, local),
          data,
          line.text.slice(local),
          line.fence.kind !== 'none',
        );
        if (rule) {
          // Right under text, `---` would make that text a heading.
          const apart = rule.table || rule.divider;
          const leading = apart && this.lines[location.line - 1]?.text.trim() ? '\n' : '';
          this.replaceRange(base, base + line.text.length, leading + rule.source, {inputType});
          keepTyped();
          this.setSelection(base + leading.length + rule.caret);
          if (rule.fence) this.typeFence();
          if (rule.divider) this.newLine = this.history.at(-1);
          return;
        }
      }
      const {line: index} = this.offsets.locate(selection.start);
      const before = {...this.lines[index]};
      const old = before.text;
      const text = this.held(selection, data);
      const change = this.replaceVisibleRange(selection.start, selection.end, text, {
        inputType,
        group: inputType === 'insertText' ? 'type' : null,
      });
      if (selection.start === selection.end && inputType === 'insertText' && !data.includes('\n'))
        this.checkTyped(run, index, old, change.caret - 1 - this.offsets.prefix(index));
      if (data === ' ') this.noteTypedItem(index, before);
      // What is typed over a selection is one step with it.
      if (selection.start !== selection.end && inputType === 'insertText')
        this.typingGroup = 'type';
    }

    // A marker typed at the start of a block makes it that kind of block. In plain text
    // the Markdown itself does so, except for a box. The mark a block already has adds
    // nothing, and an item's marker typed after two spaces nests the item.
    changeBlock({line: index, visible}, key) {
      const line = this.lines[index];
      if (line.fence.kind !== 'none') return false;
      const quoted = line.block.type === 'quote';
      const own = quoted ? line.block.inner : line.block;
      const shown = inline.visibleText(line.element);
      const typed = shown.slice(0, visible);
      const kind = doc.typedKind(typed + (key === ' ' ? '' : key), key);
      const item = doc.isList(own?.type);
      const plain = !own || ['paragraph', 'blank', 'continuation'].includes(own.type);
      // In an item, a quote or a callout these do what the block menu does. Backticks also
      // take the text after them.
      const block = {'```': 'code', '---': 'divider', '|--': 'table'}[typed + key];
      const alone = shown === typed;
      const around = item || this.textInItem(line) || (quoted && plain);
      if (block === 'code' ? around : block && alone && around) {
        const rest = line.text.slice(
          this.sourceForVisible(index, visible) - this.offsets.prefix(index),
        );
        this.inOneStep(() => {
          this.setBlock(block, {line: index, body: ''});
          const {start} = this.selection();
          this.replaceRange(start, start, rest, {inputType: 'insertReplacementText'});
          this.setSelection(start);
        });
        if (block === 'divider') this.newLine = this.history.at(-1);
        if (block === 'code') this.typeFence();
        return true;
      }
      // A space after `[!TIP]` at the start of a quote opens the callout.
      const start = this.sourceForVisible(index, visible);
      const text = line.text.slice(0, start - this.offsets.prefix(index));
      const first = quoted && !this.sameQuote(index, index - 1);
      if (key === ' ' && first && doc.calloutMarkerMatch(text)) {
        const rest = line.text.slice(text.length).trimStart();
        const next = `\n${doc.frame(line.block)}`;
        this.replaceRange(start, this.lineEnd(index), next + rest, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(start + next.length);
        return true;
      }
      if (!kind || !(around || own?.type === 'heading' || (plain && kind === 'todo'))) return false;
      this.inOneStep(() => {
        const start = this.sourceForVisible(index, 0);
        const nests = this.typedIndent?.at === start && this.typedIndent.spaces.length > 1;
        this.replaceRange(start, start + typed.length, '', {inputType: 'insertReplacementText'});
        this.setSelection(start);
        if (nests && doc.isList(kind)) this.indent(this.selection(), 1);
        const same = kind === own?.type;
        if (same && kind !== 'heading') return;
        const mark = {
          heading: `${typed} `,
          quote: '> ',
          bullet: '- ',
          ordered: `${typed} `,
          todo: `- [${/x/i.test(typed) ? 'x' : ' '}] `,
        }[kind];
        this.remark(index, mark, 'insertReplacementText');
      });
      return true;
    }

    // The first thing a person does in a note just opened.
    touch() {
      if (!this.untouched) return;
      this.untouched = false;
      this.syncPicture();
      this.syncFormula();
    }
  }

  global.VylkZenEditor.add(Input);
})(typeof window !== 'undefined' ? window : globalThis);
