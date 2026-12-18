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
      const type = event.inputType || '';
      // A selected block is removed only by Delete or Backspace; typing goes
      // to the caret and leaves the block alone.
      if (this.nodeSelection) {
        if (type.startsWith('delete')) {
          event.preventDefault();
          this.deleteNodeSelection();
          return;
        }
        this.clearNodeSelection();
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
          this.internalDrop.value === this.value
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
          this.moveDrop(this.internalDrop, selection.start);
          this.internalDrop = null;
          return;
        }
        this.insertText(selection, data, type);
      }
    }

    // Moves dragged text to `target`, keeping its formatting, as one edit.
    moveDrop(selection, target) {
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
      if (target > removal.start && target < removal.end) {
        this.element.dispatchEvent(new Event('zendropunsupported', {bubbles: true}));
        return;
      }
      const moved = this.copyRange(source.start, source.end);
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
      selection = this.outsideLink(selection);
      if (this.insertWithPendingFormats(selection, data, inputType)) return;
      this.pendingFormats = null;
      // Typing in a gap keeps the paragraph its own source block: the old blank
      // line stays above and a new one is added below.
      if (
        selection.start === selection.end &&
        data.length === 1 &&
        !/\s/.test(data) &&
        !data.includes('\n')
      ) {
        const location = this.visibleLocation(selection.start);
        const line = this.lines[location.line];
        const previous = this.lines[location.line - 1];
        const next = this.lines[location.line + 1];
        if (
          line?.block.type === 'blank' &&
          !line.text &&
          location.visible === 0 &&
          previous &&
          next &&
          previous.text.trim() &&
          next.text.trim() &&
          !this.hiddenLine(location.line - 1) &&
          !this.hiddenLine(location.line + 1)
        ) {
          const base = this.offsets.prefix(location.line);
          this.replaceRange(base, base, `\n${data}\n`, {inputType});
          this.setSelection(base + 1 + data.length);
          // The gap keeps two blank lines around the new paragraph; the caret
          // lands in the middle one, so the menu must look again from there.
          this.slash?.sync();
          return;
        }
      }
      if (selection.start === selection.end && !data.includes('\n')) {
        const location = this.visibleLocation(selection.start);
        const line = this.lines[location.line];
        const local = helpers.inline.sourceFromVisible(line.element, location.visible);
        // Whitespace typed right after a block prefix would only widen the
        // hidden prefix, e.g. the space after `[]` that made a checklist.
        if (location.visible === 0 && /^\s+$/.test(data) && /\s$/.test(line.block.prefix)) return;
        const rule = helpers.doc.inputRule(
          line.text.slice(0, local),
          data,
          line.text.slice(local),
          line.fence.kind !== 'none',
        );
        if (rule) {
          const base = this.offsets.prefix(location.line);
          const leading = rule.table && this.lines[location.line - 1]?.text.trim() ? '\n' : '';
          this.replaceRange(base, base + line.text.length, leading + rule.source, {inputType});
          // The rule completes on a character that is not in the model yet, so
          // undo would otherwise lose that keystroke. `undo` is the line as the
          // person typed it.
          if (rule.undo && this.history.length) this.history.at(-1).removed = rule.undo;
          this.setSelection(base + leading.length + rule.caret);
          return;
        }
      }
      const change = this.replaceVisibleRange(selection.start, selection.end, data, {
        inputType,
        group: inputType === 'insertText',
      });
      if (!data.includes('\n')) this.keepMarks(change.caret);
    }

    // A link is closed at both ends: text typed at the start or end of its
    // label goes outside it, so a space after a link is plain text.
    outsideLink(selection) {
      if (selection.start !== selection.end) return selection;
      const at = selection.start;
      const link = this.inlineSpans(at).find(
        (span) =>
          span.kind === 'link' &&
          span.contentStart < span.contentEnd &&
          (at === span.contentEnd || at === span.contentStart),
      );
      if (!link) return selection;
      const outside = at === link.contentEnd ? link.end : link.start;
      return {...selection, start: outside, end: outside};
    }

    onKeyDown(event) {
      this.flushPointerReveal();
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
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
      if (this.slash?.isOpen() && this.slash.onKey(event)) return;
      if (this.keyTable?.(event)) return;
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
        this.pendingFormats = null;
        this.typingGroup = false;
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
        // The browser's document end is after the final newline, on a spacing
        // line; the last block's end is the caret stop the spec names.
        event.preventDefault();
        const bounds = this.visibleBounds();
        this.setSelection(event.key === 'Home' ? bounds.start : bounds.end);
      } else if (event.key === 'Tab' && !mod && !event.altKey) {
        // Tab never sends focus to a control elsewhere in the note. Lists indent,
        // code indents with spaces, a section title steps into its body and the
        // body steps back. Shift+Tab in other prose leaves the editor, as does
        // Escape. Tables handle Tab before this branch.
        const selection = this.selection();
        const first = this.offsets.locate(selection.start).line;
        const last = this.offsets.locate(selection.end).line;
        const rows = this.lines.slice(first, last + 1);
        const sectionRow = (line) =>
          ['details-open', 'details-summary', 'details-close'].includes(line.block.type);
        const listRow = (line) =>
          helpers.doc.isList(line.block.type) || helpers.doc.isList(line.block.inner?.type);
        if (rows.some(sectionRow)) {
          const moved = first === last && this.sectionTab(first, event.shiftKey);
          if (!moved && event.shiftKey) return;
        } else if (rows.some(listRow)) {
          // Shift+Tab at the top level outdents as far as it can, then acts as in prose.
          const indented = this.indent(selection, event.shiftKey ? -1 : 1);
          if (!indented && event.shiftKey && !this.sectionTab(first, true)) return;
        } else if (
          rows.some((line) => line.block.type === 'code' || line.fence.kind !== 'none') &&
          !rows.some((line) => line.block.type === 'math')
        ) {
          if (event.shiftKey) this.outdentCode(selection);
          else this.replaceSelection('  ');
        } else if (event.shiftKey && !this.sectionTab(first, true)) {
          return;
        }
        event.preventDefault();
      } else if (global.VylkZenBlocks?.blockShortcut(event)) {
        event.preventDefault();
        this.setBlock(global.VylkZenBlocks.blockShortcut(event));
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
          this.formatShortcut(kind);
        } else if (key === 'e' && !event.shiftKey) {
          const selection = this.selection();
          if (selection.start !== selection.end) {
            event.preventDefault();
            this.formatShortcut('codespan');
          }
        }
      }
    }

    formatShortcut(kind) {
      const selection = this.selection();
      if (selection.start === selection.end) {
        this.togglePendingFormat(kind);
        return;
      }
      const change = this.inlineFormatChange(selection.start, selection.end, kind);
      if (!change || change.unsupported) {
        this.element.dispatchEvent(new Event('zenformatunsupported', {bubbles: true}));
        return;
      }
      this.replaceRange(change.start, change.end, change.inserted, {
        inputType: 'insertReplacementText',
      });
      this.setSelection(change.selection.start, change.selection.end);
      if (this.history.length) this.history.at(-1).selectionAfter = this.selection();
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

    // Escape clears a node selection, then leaves the editor. Zen mode keeps
    // its own Escape handling, which leaves the mode.
    escapeEditor() {
      if (this.nodeSelection) {
        this.clearNodeSelection();
        return true;
      }
      if (this.element.closest?.('#editor')?.classList.contains('zen-mode')) return false;
      this.element.blur();
      this.element.dispatchEvent(new global.CustomEvent('zenescape', {bubbles: true}));
      return true;
    }

    // Shift+Tab in code removes up to two leading spaces from the caret line.
    outdentCode(selection) {
      const location = this.visibleLocation(selection.start);
      const line = this.lines[location.line];
      if (line.fence.kind === 'open' || line.fence.kind === 'close') return false;
      const base = this.offsets.prefix(location.line);
      const leading = line.text.match(/^ {1,2}/)?.[0].length || 0;
      if (!leading) return false;
      this.replaceRange(base, base + leading, '', {inputType: 'deleteContentBackward'});
      this.setSelection(
        Math.max(base, selection.start - Math.min(leading, selection.start - base)),
      );
      return true;
    }

    onPaste(event) {
      if (!this.active) return;
      this.selectionGoalX = null;
      if (this.pasteTable?.(event)) return;
      if (
        event.clipboardData?.types &&
        !Array.from(event.clipboardData.types).includes('text/plain')
      ) {
        event.preventDefault();
        return;
      }
      const text = event.clipboardData?.getData('text/plain');
      if (typeof text !== 'string') return;
      event.preventDefault();
      const selection = this.selection();
      const href = this.pastePlain ? null : global.VylkMarkdownLinks.inputHref(text);
      const normalized = text.replace(/\r\n?/g, '\n');
      let inserted = helpers.doc.expandCollapsibleFences(
        helpers.doc.normalizePastedBlocks(normalized),
      );
      inserted = helpers.doc.expandMathFences(inserted);
      if (inserted !== normalized && inserted.startsWith('<details')) {
        // A section is an HTML block: it needs its own line and a blank line
        // before it, or CommonMark keeps it inside the surrounding paragraph.
        const location = this.visibleLocation(selection.start);
        const line = this.lines[location.line];
        const visible = helpers.inline.visibleText(line.element);
        const before = visible.slice(0, location.visible);
        if (before) inserted = `\n\n${inserted}`;
        else if (this.lines[location.line - 1]?.text.trim()) inserted = `\n${inserted}`;
        const endLocation = this.visibleLocation(selection.end);
        if (endLocation.line === location.line && visible.slice(endLocation.visible).trim())
          inserted = `${inserted}\n\n`;
      }
      this.pastePlain = false;
      if (
        href &&
        selection.start !== selection.end &&
        this.canLinkSelection(selection.start, selection.end) &&
        !this.linkAt(selection.start, selection.end) &&
        !this.inlineSpans(selection.start, selection.end).some(
          (span) =>
            span.kind === 'codespan' &&
            selection.start < span.contentEnd &&
            selection.end > span.contentStart,
        )
      ) {
        // The link wraps whole format tokens, as the toolbar's link does.
        const {start, end} = this.expandVisibleRange(selection.start, selection.end);
        const link = `[${this.textBetween(start, end)}](${global.VylkMarkdownLinks.destination(href)})`;
        this.replaceRange(start, end, link, {inputType: 'insertFromPaste'});
        this.setSelection(start + link.length);
        return;
      }
      this.replaceVisibleRange(selection.start, selection.end, inserted, {
        inputType: 'insertFromPaste',
      });
    }

    copyRange(start, end) {
      const spans = this.inlineSpans(start, end).filter(
        (span) => span.kind !== 'link' || (start <= span.contentStart && end >= span.contentEnd),
      );
      const bounds = this.visibleBounds();
      return start <= bounds.start && end >= bounds.end
        ? this.value
        : helpers.inline.fragment((from, to) => this.textBetween(from, to), spans, start, end);
    }

    // The exact source a copy should carry. A whole table includes its row
    // syntax, and a boundary at the start of a block does not pull in hidden
    // structure rows (a callout marker, a fence opener) that sit before it.
    copySourceRange(start, end) {
      return this.visibleSourceRange(start, end);
    }

    onCopy(event) {
      if (!this.active) return;
      const range = this.tableRangeSelection || this.rangeFromNative?.();
      if (
        range &&
        (this.tableRangeSelection ||
          range.anchorRow !== range.headRow ||
          range.anchorCol !== range.headCol) &&
        this.copyTable(event, range)
      ) {
        event.preventDefault();
        return;
      }
      const selection = this.selection();
      if (selection.start === selection.end) return;
      event.preventDefault();
      const source = this.copySourceRange(selection.start, selection.end);
      event.clipboardData?.setData('text/plain', this.copyRange(source.start, source.end));
    }

    onCut(event) {
      if (!this.active) return;
      const range = this.tableRangeSelection || this.rangeFromNative?.();
      if (
        range &&
        (this.tableRangeSelection ||
          range.anchorRow !== range.headRow ||
          range.anchorCol !== range.headCol)
      ) {
        this.copyTable(event, range);
        event.preventDefault();
        this.clearSelectedCells(range);
        return;
      }
      const selection = this.selection();
      if (selection.start === selection.end) return;
      this.onCopy(event);
      this.replaceVisibleRange(selection.start, selection.end, '', {inputType: 'deleteByCut'});
    }

    onClick(event) {
      this.selectionGoalX = null;
      if (this.onClickTable?.(event)) {
        this.clearNodeSelection();
        return;
      }
      // A click in the empty space below the document creates the trailing
      // paragraph in the source, so a note may end on a table or callout.
      if (event.target === this.element) {
        const index = this.nearestVisibleLine(this.lines.length - 1, -1);
        const rect = this.lines[index]?.element.getBoundingClientRect?.();
        if (rect?.height && event.clientY > rect.bottom) {
          const type = this.lines[index].block.type;
          const structural =
            this.hiddenLine(index) ||
            ['table', 'quote', 'callout', 'code', 'math', 'divider'].includes(type) ||
            helpers.doc.isList(type);
          event.preventDefault?.();
          if (structural) {
            this.replaceRange(this.length, this.length, '\n\n', {
              inputType: 'insertParagraph',
            });
            this.setSelection(this.length);
          } else {
            this.setSelection(
              this.sourceForVisible(index, helpers.inline.visibleLength(this.lines[index].element)),
            );
          }
          return;
        }
      }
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
      // A first click on a link selects its label; the Link action opens the dialog.
      const link = event.target.closest?.('.zen-md-link');
      if (link && !(event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        const line = this.lineAt(link);
        if (!line) return;
        const anchors = [...line.element.querySelectorAll('.zen-md-link')];
        const entries = helpers.inline.links(line.element) || [];
        const entry = entries[Math.max(0, anchors.indexOf(link))];
        if (!entry) return;
        const base = this.offsets.prefix(line.index);
        this.setSelection(base + entry.labelStart, base + entry.labelEnd);
      }
    }

    // Native edits (IME, autocorrect, non-cancelable replacements) are read
    // back from the live DOM. Every model line contributes exactly one part,
    // joined by a separator, so soft breaks are not flattened into their
    // parent's text. Mapping the visible diff through a snapshot of per-line
    // maps keeps surrounding Markdown syntax intact.
    ownText(node) {
      let result = '';
      for (const child of node.childNodes) {
        if (child.nodeType === 3) result += child.data;
        else if (
          child.nodeType === 1 &&
          !child.matches('[data-zen-line], .zen-list-nested, [data-zen-caret]')
        )
          result += child.textContent || '';
      }
      return result;
    }

    visibleText() {
      return [...this.element.querySelectorAll('[data-zen-line]')]
        .map((node) => this.ownText(node))
        .join('\n');
    }

    // The model is not touched while the browser edits natively, so line
    // states still describe the DOM as it was before the edit.
    captureRegion(selection, inputType) {
      return {
        selection,
        inputType,
        visible: this.lines.map((line) => line.state.text).join('\n'),
      };
    }

    regionSourceOffset(visible) {
      let remaining = visible;
      for (const line of this.lines) {
        const {state} = line;
        if (remaining <= state.visible)
          return this.offsets.prefix(line.index) + (state.map[remaining] ?? line.text.length);
        remaining -= state.visible + 1;
      }
      return this.length;
    }

    // The browser's edit is replayed on the model as a visible edit, so hidden
    // wrappers around the changed text survive, and a plain insertion at a
    // pending caret takes the pending marks.
    applyRegionChange(state) {
      if (!state) return;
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
        this.insertWithPendingFormats({start: from, end: from}, change.inserted, state.inputType)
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
