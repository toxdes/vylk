(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const markdown = global.VylkZenMarkdown;
  const inline = global.VylkZenInline;
  const marks = global.VylkZenMarks;
  const {blockEscapes} = global.VylkZenEscapes;

  // Typed text, and the other edits the browser asks for before it makes them.
  class Input {
    onBeforeInput(event) {
      if (!this.active || this.composing || event.defaultPrevented) return;
      this.selectionGoalX = null;
      this.touch();
      const type = event.inputType || '';
      if (this.nodeSelection && this.inputOnNode(type)) return event.preventDefault();
      const selection = this.inputRange(event, type);
      if (!selection) {
        event.preventDefault();
        if (this.internalDrop) this.internalDrop = {cancel: true};
        return;
      }
      const data =
        typeof event.data === 'string' ? event.data : event.dataTransfer?.getData('text/plain');
      if (type === 'historyUndo') this.undo();
      else if (type === 'historyRedo') this.redo();
      else if (
        !this.beforeInputTable(type, selection, data) &&
        !this.inputOnText(event, selection, data)
      )
        return;
      event.preventDefault();
    }

    // Returns whether it made the edit, which else is the browser's.
    inputOnText(event, selection, data) {
      const type = event.inputType || '';
      if (type.startsWith('delete')) this.deleteInput(type, selection);
      else if (type === 'insertParagraph') this.enter(selection, false);
      else if (type === 'insertLineBreak') this.enter(selection, true);
      else return type.startsWith('insert') && this.insertInput(event, selection, data);
      return true;
    }

    // A selected block is removed only by Delete or Backspace; typing starts a
    // paragraph below it. Returns whether that is all there is to do.
    inputOnNode(type) {
      if (type.startsWith('delete')) {
        this.deleteNodeSelection();
        return true;
      }
      this.leaveNodeSelection();
      const line = /^insert(Paragraph|LineBreak)$/.test(type);
      if (line) this.typingGroup = null;
      return line;
    }

    // The range an edit is for: the selection, or the one the browser names for text it
    // replaces, moves or takes down. Null when that is not in the note.
    inputRange(event, type) {
      const named = ['insertReplacementText', 'insertFromDictation', 'insertFromDrop'];
      if (![...named, 'deleteByDrag'].includes(type) || typeof event.getTargetRanges !== 'function')
        return this.selection();
      const ranges = event.getTargetRanges();
      if (!ranges.length) return this.selection();
      const [range] = ranges;
      const inNote = [range.startContainer, range.endContainer].every((node) =>
        this.element.contains(node),
      );
      if (ranges.length > 1 || !inNote) return null;
      const start = this.pointOffset(range.startContainer, range.startOffset);
      const end = this.pointOffset(range.endContainer, range.endOffset);
      return {start: Math.min(start, end), end: Math.max(start, end)};
    }

    deleteInput(type, selection) {
      const [, unit, direction] = /^delete(Word|Content)(Backward|Forward)/.exec(type) || [];
      if (direction === 'Backward') this.deleteBackward(selection, unit === 'Word');
      else if (direction === 'Forward') this.deleteForward(selection, unit === 'Word');
      else if (type === 'deleteByDrag' && this.internalDrop) {
        // Moving text inside the note is one edit, applied at the drop. Editing
        // here would replace the DOM the browser is about to drop into.
        const {direction: way, revision, value} = this.internalDrop;
        this.internalDrop =
          revision === this.documentRevision && value === this.source
            ? {...selection, direction: way, move: true}
            : {cancel: true};
      } else this.replaceVisibleRange(selection.start, selection.end, '', {inputType: type});
    }

    // Returns whether it made the edit. Without text the browser writes into the DOM itself,
    // which is read on `input`.
    insertInput(event, selection, data) {
      const {inputType: type, dataTransfer} = event;
      const drop = type === 'insertFromDrop' && this.internalDrop;
      const plain = Array.from(dataTransfer?.types || []).includes('text/plain');
      if (type === 'insertFromDrop' && (drop?.cancel || !plain)) this.internalDrop = null;
      else if (typeof data !== 'string' || event.cancelable === false) {
        this.rememberNativeEdit(selection, type);
        return false;
      } else if (drop?.move) {
        const [point] = event.getTargetRanges?.() || [];
        const cell = point
          ? this.cellAtPoint(point.startContainer, point.startOffset)
          : this.currentCell();
        this.moveDrop(drop, cell ? this.cellOffset(cell) : selection.start, cell);
        this.internalDrop = null;
      } else this.insertText(selection, data, type);
      return true;
    }

    // Typing or pasting with a block or a picture selected starts a paragraph below it.
    leaveNodeSelection() {
      const {image, first, last} = this.nodeSelection;
      const before = this.selection();
      this.clearNodeSelection();
      // Text after a file within text goes on beside it.
      if (image?.chip) return this.setSelection(image.end);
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
      const own = text.slice(places.quotePart(text, levels.length - 1).length);
      const inItem =
        above?.levels.length >= levels.length &&
        places.itemsOf(above).at(-1)?.content > own.length &&
        doc.textLine(this.lines[index - 1]);
      const broken = this.lineBreak && this.lineBreak === this.history.at(-1);
      if (!quotes && ['blank', 'paragraph'].includes(type) && !text.trim()) {
        const after = !text || this.textBelow(index, text) ? beside(1) : '';
        const takes = inItem || ['table', 'callout', 'details-close'].includes(above?.type);
        const before = after || takes || doc.continuable(above) ? beside(-1) : '';
        // An empty line of a section in an item is in that item.
        const holder = places.holder(block);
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
      if (quotes && places.emptyRow(this.lines[index])) {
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
      const removal = marks.visibleEdit(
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
      const plain = selection.start === selection.end && !data.includes('\n');
      if (plain && this.typeMark(run, selection, data, inputType)) return;
      const {line: index} = this.offsets.locate(selection.start);
      const before = {...this.lines[index]};
      const old = before.text;
      const text = this.held(selection, data);
      const change = this.replaceVisibleRange(selection.start, selection.end, text, {
        inputType,
        group: inputType === 'insertText' ? 'type' : null,
      });
      if (plain && inputType === 'insertText')
        this.checkTyped(run, index, old, change.caret - 1 - this.offsets.prefix(index));
      if (data === ' ') this.noteTypedItem(index, before);
      // What is typed over a selection is one step with it.
      if (selection.start !== selection.end && inputType === 'insertText')
        this.typingGroup = 'type';
    }

    // Characters that change what the line is, or end its block. Returns whether they did.
    typeMark(run, {start}, data, inputType) {
      const location = this.visibleLocation(start);
      const line = this.lines[location.line];
      const {text: old, block, fence} = line;
      const local = inline.sourceFromVisible(line.element, location.visible);
      // Whitespace typed right after a block prefix would only widen the
      // hidden prefix, e.g. the space after `[]` that made a checklist. In a list it may
      // be the indentation of a nested item's marker.
      if (location.visible === 0 && /^\s+$/.test(data) && /\s$/.test(block.prefix)) {
        const {at, spaces} = this.typedIndent || {};
        this.typedIndent = {at: start, spaces: (at === start ? spaces : '') + data};
        return true;
      }
      const base = this.offsets.prefix(location.line);
      // A change keeps the line as typed for undo.
      const keepTyped = () => {
        const text = old.slice(0, local) + data + old.slice(local);
        const typed = local + data.length - 1;
        const escapes = blockEscapes(text.slice(0, typed + 1)) || [];
        this.keepTyped(run, {base, old, text, typed, escapes, change: {...this.history.at(-1)}});
      };
      if (this.changeBlock(location, data)) {
        keepTyped();
        return true;
      }
      // `- --` is a divider in Markdown, so two dashes on an empty item are escaped.
      if (data === '-' && /^[ \t>]*- -$/.test(old)) {
        const end = base + old.length;
        this.replaceRange(end - 1, end, '\\--', {inputType, group: 'type'});
        return true;
      }
      const closers = [fence.next?.marker, block.type === 'math' && '$$'];
      const code = old.slice(block.prefix.length) + data;
      if (fence.kind === 'inside' && closers.includes(code.trim())) {
        this.closeCode(location.line, inputType);
        return true;
      }
      const inFence = fence.kind !== 'none';
      const rule = markdown.inputRule(old.slice(0, local), data, old.slice(local), inFence);
      if (!rule) return false;
      // Right under text, `---` would make that text a heading.
      const apart = rule.table || rule.divider;
      const leading = apart && this.lines[location.line - 1]?.text.trim() ? '\n' : '';
      this.replaceRange(base, base + old.length, leading + rule.source, {inputType});
      keepTyped();
      this.setSelection(base + leading.length + rule.caret);
      if (rule.fence) this.typeFence();
      if (rule.divider) this.newLine = this.history.at(-1);
      return true;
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
      const kind = markdown.typedKind(typed + (key === ' ' ? '' : key), key);
      const item = places.isList(own?.type);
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
      if (key === ' ' && first && doc.calloutMarker(text)) {
        const rest = line.text.slice(text.length).trimStart();
        const next = `\n${places.frame(line.block)}`;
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
        if (nests && places.isList(kind)) this.indent(this.selection(), 1);
        const same = kind === own?.type || (kind === 'todo' && places.isTask(own));
        if (same && kind !== 'heading') return;
        const mark = {
          heading: `${typed} `,
          quote: '> ',
          bullet: '- ',
          ordered: `${typed} `,
          // A numbered item keeps its number.
          todo: `${own?.type === 'ordered' ? places.markerOf(own) : '-'} [${/x/i.test(typed) ? 'x' : ' '}] `,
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
