(function (global) {
  'use strict';

  let helpers = null;
  const formatShortcuts = {
    u: 'underline',
    '`': 'codespan',
    x: 'del',
    e: 'codespan',
  };

  // Input, keyboard, clipboard, IME and native-edit reconciliation live here.
  // `attach` copies them onto the editor prototype so `this` stays the editor.
  class InputMethods {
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
      const own = text.slice(helpers.doc.quotePart(text, levels.length - 1).length);
      const inItem =
        above?.levels.length >= levels.length &&
        helpers.doc.itemsOf(above).at(-1)?.content > own.length &&
        helpers.doc.textLine(this.lines[index - 1]);
      if (!quotes && ['blank', 'paragraph'].includes(type) && !text.trim()) {
        const after = !text || this.textBelow(index, text) ? beside(1) : '';
        const takes = inItem || ['table', 'callout', 'details-close'].includes(above?.type);
        const before = after || takes || helpers.doc.continuable(above) ? beside(-1) : '';
        const broken = this.lineBreak && this.lineBreak === this.history.at(-1);
        if ((!before && !after) || broken) return null;
        return {at: offset - local, to: this.lineEnd(index), before: before + text, after};
      }
      if (type === 'quote' && text.endsWith('>') && this.isGap(index))
        return {at: this.lineEnd(index), before: `\n${text} `, after: `\n${text}`};
      if (quotes && helpers.doc.emptyRow(this.lines[index])) {
        const row = text.trimEnd();
        const deeper = above?.levels.length > levels.length && helpers.doc.continuable(above);
        const apart = inItem || deeper || above?.type === 'table';
        if (!apart && row !== text) return null;
        const before = `${apart ? `${row}\n` : ''}${row === text ? `${row} ` : text}`;
        return {at: offset - local, to: this.lineEnd(index), before, after: ''};
      }
      if (opener && this.lines[index + 1]?.fence.kind === 'close')
        return {
          at: this.lineEnd(index),
          before: `\n${helpers.doc.codePrefix(fence.next)}`,
          after: '',
        };
      if (type === 'divider' && (index || local)) {
        const {gap, caret} = this.paragraphBelow(index);
        return {at: this.lineEnd(index), before: gap.slice(0, caret), after: gap.slice(caret)};
      }
      if (local || !['table', 'callout', 'details-open', 'divider'].includes(type)) return null;
      const frame = this.frameBelow(index);
      const row = frame.trimEnd();
      const before = this.textAbove(index, frame) ? `${row}\n${frame}` : frame;
      return {at: offset, before, after: `\n${row}\n`};
    }

    insertOwnParagraph(selection, text, inputType) {
      const own = selection.start === selection.end && this.ownParagraph(selection.start);
      if (!own || !text.trim()) return false;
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
      const removal = helpers.inline.visibleEdit(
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
        const local = helpers.inline.sourceFromVisible(line.element, location.visible);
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
          const escapes =
            global.VylkZenHistory.blockEscapes(text.slice(0, local + data.length)) || [];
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
        const rule = helpers.doc.inputRule(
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
      const shown = helpers.inline.visibleText(line.element);
      const typed = shown.slice(0, visible);
      const kind = helpers.doc.typedKind(typed + (key === ' ' ? '' : key), key);
      const item = helpers.doc.isList(own?.type);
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
      if (key === ' ' && first && helpers.doc.calloutMarkerMatch(text)) {
        const rest = line.text.slice(text.length).trimStart();
        const next = `\n${helpers.doc.frame(line.block)}`;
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
        if (nests && helpers.doc.isList(kind)) this.indent(this.selection(), 1);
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

    // Backticks were typed above the caret, so a name typed next is their language.
    typeFence() {
      const {line} = this.offsets.locate(this.selection().start);
      this.typedFence = {open: line - 1, step: this.history.at(-1)};
    }

    // The first thing a person does in a note just opened.
    touch() {
      if (!this.untouched) return;
      this.untouched = false;
      this.syncPicture();
      this.syncFormula();
    }

    onKeyDown(event) {
      this.flushPointerReveal();
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      this.touch();
      this.leaveTodoBox();
      const shiftArrowKey =
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key);
      const modifierOnly = ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key);
      // A plain vertical run keeps the pixel column that started it, so five
      // presses down and five back return to the exact caret.
      const verticalArrow =
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown');
      if (!shiftArrowKey && !modifierOnly && !verticalArrow) this.selectionGoalX = null;
      for (const list of [this.slash, this.mention])
        if (list?.isOpen() && list.onKey(event)) return;
      const leaves = this.escaped && event.key === 'Tab';
      if (!modifierOnly) this.escaped = false;
      if (leaves) {
        event.preventDefault();
        this.element.blur();
        this.element.dispatchEvent(new global.CustomEvent('zenleave', {bubbles: true}));
        return;
      }
      if (this.keyTable?.(event)) return;
      if (this.keyFormula?.(event)) return;
      if (this.blockArrow?.(event)) return;
      if (this.shiftArrow?.(event)) return;
      if (this.math?.key?.(event)) return;
      const mod = event.ctrlKey || event.metaKey;
      // Alt+Shift+Left/Right stays word selection on macOS.
      if (event.altKey && event.shiftKey && !mod && /^Arrow(Up|Down)$/.test(event.key)) {
        event.preventDefault();
        this.clearNodeSelection();
        this.moveBlock(event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (event.altKey && !mod && !event.shiftKey && event.key === 'F10') {
        event.preventDefault();
        this.openBlockMenu();
        return;
      }
      if (
        event.key === 'Escape' &&
        !mod &&
        !event.altKey &&
        !event.shiftKey &&
        this.escapeEditor()
      ) {
        event.preventDefault();
        return;
      }
      if (
        [
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'Home',
          'End',
          'PageUp',
          'PageDown',
        ].includes(event.key)
      ) {
        if (event.key.startsWith('Page')) this.clearNodeSelection();
        this.pendingFormats = null;
        this.typingGroup = null;
        this.typedIndent = null;
        this.cancelTypingAnchor();
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 'v') this.pastePlain = true;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) this.redo();
        else this.undo();
      } else if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        this.redo();
      } else if (
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'Home' || event.key === 'End')
      ) {
        event.preventDefault();
        this.clearNodeSelection();
        this.setSelection(event.key === 'Home' ? this.noteStart() : this.noteEnd());
        this.scheduleTypingAnchor();
      } else if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
        // The browser's own Select all stops short when a table ends the note.
        event.preventDefault();
        this.selectNote();
      } else if (mod && !event.altKey && !event.shiftKey && event.key === 'Enter') {
        if (this.toggleTodos()) event.preventDefault();
      } else if (event.key === 'Tab' && !mod && !event.altKey) {
        // Tab never moves the focus: only Escape and then Tab leaves the editor. Lists
        // indent, code indents with spaces, a section title steps into its body and the
        // body steps back. Tables handle Tab before this branch.
        const selection = this.selection();
        const first = this.offsets.locate(selection.start).line;
        const last = this.offsets.locate(selection.end).line;
        const rows = this.lines.slice(first, last + 1);
        const sectionRow = (line) =>
          ['details-open', 'details-summary', 'details-close'].includes(line.block.type);
        if (rows.some(sectionRow)) {
          if (first === last) this.sectionTab(first, event.shiftKey);
        } else {
          const moved = this.changeLevel(selection, event.shiftKey ? -1 : 1);
          const prose = moved === null && !rows.some((line) => line.fence.kind === 'inside');
          if (prose && event.shiftKey) this.sectionTab(first, true);
        }
        event.preventDefault();
      } else if (
        event.ctrlKey &&
        !(event.metaKey || event.altKey || event.shiftKey) &&
        (event.key === ']' || event.key === '[')
      ) {
        // The same levels without the moves Tab makes elsewhere, where the key is the browser's.
        if (this.changeLevel(this.selection(), event.key === ']' ? 1 : -1) !== null)
          event.preventDefault();
      } else if (mod && !event.altKey) {
        const key = event.key.toLowerCase();
        const kind = formatShortcuts[key];
        // Ctrl+Shift+U belongs to Attach files; only unshifted U and backtick
        // are formatting aliases. E and X require the shift modifier.
        const allowed =
          key === 'u' || key === '`'
            ? !event.shiftKey
            : key === 'x' || key === 'e'
              ? event.shiftKey
              : false;
        if (kind && allowed) {
          event.preventDefault();
          this.applyFormat(kind);
        } else if (key === 'e' && !event.shiftKey) {
          const selection = this.selection();
          if (selection.start !== selection.end) {
            event.preventDefault();
            this.applyFormat('codespan');
          }
        }
      }
    }

    onKeyUp(event) {
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      if (event.key.toLowerCase() === 'v') this.pastePlain = false;
      if (event.shiftKey && (event.key === 'PageUp' || event.key === 'PageDown')) {
        global.VylkZenNavigation?.snapFocus(this, event.key === 'PageUp' ? -1 : 1);
        return;
      }
      if (!event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key))
        this.scheduleTypingAnchor();
    }

    // Arrow keys move between blocks once the caret reaches the block's edge;
    // before that the browser's own line movement is right.
    blockArrow(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        const moved = global.VylkZenNavigation?.moveHorizontal(this, direction);
        if (moved) event.preventDefault();
        return Boolean(moved);
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
      const moved = global.VylkZenNavigation?.moveVertical(this, event.key === 'ArrowUp' ? -1 : 1);
      if (moved) event.preventDefault();
      return Boolean(moved);
    }

    // Shift+arrows extend the selection across visible blocks. A table cell
    // range is handled before this in `keyTable`; word/line keys stay native.
    shiftArrow(event) {
      if (!event.shiftKey || event.altKey) return false;
      if (event.ctrlKey || event.metaKey) {
        if (event.key === 'Home' || event.key === 'End') {
          const moved = global.VylkZenNavigation?.extendToBound(
            this,
            event.key === 'Home' ? 'start' : 'end',
          );
          if (moved) event.preventDefault();
          return Boolean(moved);
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
        const moved = global.VylkZenNavigation?.extendParagraph(
          this,
          event.key === 'ArrowUp' ? -1 : 1,
        );
        if (moved) event.preventDefault();
        return Boolean(moved);
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
      const moved = global.VylkZenNavigation?.extendSelection(this, event.key);
      if (moved) event.preventDefault();
      return Boolean(moved);
    }

    navigateBlock(direction, options = {}) {
      return global.VylkZenNavigation?.moveVertical(this, direction, options) || false;
    }

    // Escape clears a node selection. With nothing to close it only lets the next Tab
    // leave the editor, so that a press too many loses no typing. Zen mode keeps its own
    // Escape handling, which leaves the mode.
    escapeEditor() {
      if (this.nodeSelection) {
        this.clearNodeSelection();
        return true;
      }
      if (this.element.closest?.('#editor')?.classList.contains('zen-mode')) return false;
      this.escaped = true;
      this.announce('Press Tab to leave the editor');
      return true;
    }

    // Moves the selected list items a level in or out, or the selected lines of code by two
    // spaces. Returns whether anything moved, and null where there is neither.
    changeLevel(selection, direction) {
      const first = this.offsets.locate(selection.start).line;
      const last = this.offsets.locate(selection.end).line;
      const rows = this.lines.slice(first, last + 1);
      const text = ({block, fence}) =>
        fence.kind === 'none' && !['code', 'table', 'divider'].includes(block.type);
      if (rows.some((line) => text(line) && this.itemAround(line.index) >= 0))
        return this.indent(selection, direction);
      const code = ({block, fence}) => block.type === 'code' || fence.kind !== 'none';
      if (!rows.some(code) || rows.some(({block}) => block.type === 'math')) return null;
      if (direction > 0 && selection.start === selection.end) {
        this.replaceSelection('  ');
        return true;
      }
      return this.shiftCode(selection, direction);
    }

    shiftCode(selection, direction) {
      const from = this.visibleLocation(selection.start);
      const to = this.visibleLocation(selection.end);
      const moved = new Map();
      for (let index = from.line; index <= to.line; index++) {
        const {block, fence, text} = this.lines[index];
        const code = text.slice(block.prefix.length);
        if (fence.kind !== 'inside' || !code.trim()) continue;
        const next = direction > 0 ? `  ${code}` : code.replace(/^ {1,2}/, '');
        if (next !== code) moved.set(index, next.length - code.length);
      }
      if (!moved.size) return false;
      const rows = this.lines.slice(from.line, to.line + 1).map(({block, text, index}) => {
        const by = moved.get(index) || 0;
        const {length} = block.prefix;
        return (
          text.slice(0, length) + ' '.repeat(Math.max(0, by)) + text.slice(length - Math.min(0, by))
        );
      });
      this.replaceRange(this.offsets.prefix(from.line), this.lineEnd(to.line), rows.join('\n'), {
        inputType: 'insertReplacementText',
      });
      const place = ({line, visible}) =>
        this.sourceForVisible(line, visible && Math.max(0, visible + (moved.get(line) || 0)));
      this.setSelection(place(from), place(to), selection.direction);
      return true;
    }

    onClick(event) {
      this.selectionGoalX = null;
      this.escaped = false;
      this.typedIndent = null;
      this.touch();
      if (this.onClickTable?.(event)) {
        this.clearNodeSelection();
        return;
      }
      // A click in the empty space above or below the note goes to its first or last
      // line, or starts a paragraph beside a block that is not text.
      if (event.target === this.element && global.getSelection?.()?.isCollapsed !== false) {
        const {closedBlock, filledLine} = global.VylkZenNavigation;
        const beside = (index, direction) => {
          const line = this.lines[index];
          const edge = filledLine(this, direction < 0 ? 0 : this.lines.length - 1, -direction);
          if (closedBlock(this, edge) || helpers.doc.isList(line.block.type))
            this.startParagraph(direction);
          else
            this.setSelection(
              this.sourceForVisible(
                index,
                direction < 0 ? 0 : helpers.inline.visibleLength(line.element),
              ),
            );
          event.preventDefault?.();
        };
        const first = this.nearestVisibleLine(0, 1);
        const last = this.nearestVisibleLine(this.lines.length - 1, -1);
        const rect = (index) => this.lines[index]?.element.getBoundingClientRect?.();
        if (event.clientY < rect(first)?.top) return beside(first, -1);
        if (rect(last)?.height && event.clientY > rect(last).bottom) return beside(last, 1);
      }
      if (event.detail >= 3 && this.selectCaption(event.target)) return;
      // A triple click selects one paragraph's text, not the start of the next.
      const line = event.detail === 3 && this.lineAt(event.target);
      if (line && line.block.type !== 'table' && !this.hiddenLine(line.index)) {
        this.setSelection(
          this.sourceForVisible(line.index, 0),
          this.sourceForVisible(line.index, helpers.inline.visibleLength(line.element)),
        );
        return;
      }
      const frame = event.target.closest?.('.zen-image');
      if (frame && this.selectImage(frame)) return;
      const divider = event.target.closest?.('.zen-block-divider');
      if (divider) {
        const line = this.lineAt(divider);
        if (line) {
          const unit = this.blockUnitAt(line.index);
          if (unit) this.selectNodeUnit(unit);
        }
        return;
      }
      this.clearNodeSelection();
      this.syncPicture();
      if (this.openPressedFormula()) return;
      const formula = event.target.closest?.('[data-zen-math-preview]');
      if (formula) {
        const line = this.lineAt(formula);
        // A drag that selected rendered formula text keeps its selection.
        if (line?.block.type === 'math-open' && global.getSelection?.()?.isCollapsed !== false) {
          const next = this.nearestVisibleLine(line.index + 1, 1);
          if (next >= 0) this.setSelection(this.offsets.prefix(next));
        }
        return;
      }
      const picker = event.target.closest?.('[data-zen-callout-picker]');
      if (picker) {
        const line = this.lineAt(picker);
        if (line) this.callout?.toggle(line, picker);
        return;
      }
      const toggle = event.target.closest?.('[data-zen-details-toggle]');
      if (toggle) {
        const line = this.lineAt(toggle);
        if (!line) return;
        this.toggleDetails(line);
        // A press that also focused the editor leaves the caret in this title, not at
        // whatever offset focus restored.
        if (!this.focusedBeforePress) this.setSelection(this.titleEnd(line.index));
        return;
      }
      const checkbox = event.target.closest?.('.zen-todo-checkbox');
      if (checkbox) {
        const line = this.lineAt(checkbox);
        if (line) this.toggleTodo(line);
        return;
      }
      // A click in a link puts the caret there, as in other text. A file asks the app for its
      // menu instead, or to open it with Ctrl or Cmd, and a tapped link for its actions: a
      // finger can't point at it.
      const link = event.target.closest?.('.zen-md-link');
      const file = link?.classList.contains('asset-file');
      if (link && (file || !(event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        if (!file && !this.touched) return;
        const line = this.lineAt(link);
        if (!line) return;
        const anchors = [...line.element.querySelectorAll('.zen-md-link')];
        const entries = helpers.inline.links(line.element) || [];
        const entry = entries[Math.max(0, anchors.indexOf(link))];
        if (!entry) return;
        const base = this.offsets.prefix(line.index);
        const detail = {
          link,
          href: entry.href,
          open: event.ctrlKey || event.metaKey,
          start: base + entry.start,
          end: base + entry.end,
          labelStart: base + entry.labelStart,
          labelEnd: base + entry.labelEnd,
        };
        this.element.dispatchEvent(
          new global.CustomEvent(file ? 'zen-file-click' : 'zen-link-tap', {bubbles: true, detail}),
        );
      }
    }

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
      const change = helpers.changedRange(cell.text, this.cellText(element));
      this.renderLine(line, line.block);
      this.structureVersion++;
      const fresh = line.state.cells[cell.column];
      const point = (visible) => global.VylkZenTable.cellPoint(fresh, fresh.visibleStart + visible);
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
            (helpers.inline.boundary(state, remaining) ?? line.text.length)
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
      const change = helpers.changedRange(state.visible, visible);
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

    finishPointerSelection() {
      if (!this.pointerSelecting) return;
      this.pointerSelecting = false;
      global.VylkZenNavigation?.leaveGaps(this);
      this.updateActiveLine();
    }

    flushPointerReveal() {
      this.pointerSelecting = false;
    }

    // Native Home puts a caret inside a to-do's box, where the browser drops
    // typing. The box is the item's marker, so that caret belongs at the text
    // start. Key handling runs this before the browser acts on the key.
    leaveTodoBox() {
      const selection = global.getSelection?.();
      if (!selection?.isCollapsed || !this.element.contains(selection.focusNode)) return;
      const box = helpers.inline.closest(selection.focusNode, '.zen-todo-hit');
      if (!box) return;
      selection.collapse(box.parentNode, [...box.parentNode.childNodes].indexOf(box) + 1);
    }

    updateActiveLine() {
      const selection = global.getSelection?.();
      const element = this.element.contains(selection?.focusNode)
        ? helpers.inline.closest(selection.focusNode, '[data-zen-line]')
        : null;
      // The cell holding the caret, outlined so row and column actions have a visible target.
      const cell = element?.closest?.('.zen-table-frame')
        ? helpers.inline.closest(selection.focusNode, '.zen-table-cell')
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
  }

  global.VylkZenInput = {
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(InputMethods.prototype))
        if (name !== 'constructor') prototype[name] = InputMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
