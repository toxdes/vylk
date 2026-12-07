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
      const type = event.inputType || '';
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
      if (this.insertWithPendingFormats(selection, data, inputType)) return;
      this.pendingFormats = null;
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
          this.replaceRange(base, base + line.text.length, rule.source, {inputType});
          this.setSelection(base + rule.caret);
          return;
        }
      }
      const change = this.replaceVisibleRange(selection.start, selection.end, data, {
        inputType,
        group: inputType === 'insertText',
      });
      if (!data.includes('\n')) this.keepMarks(change.caret);
    }

    onKeyDown(event) {
      this.flushPointerReveal();
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      if (this.slash?.isOpen() && this.slash.onKey(event)) return;
      // Moving the caret ends a pending mark, even where it cannot move.
      if (/^(Arrow|Home$|End$|Page)/.test(event.key)) this.pendingFormats = null;
      const mod = event.ctrlKey || event.metaKey;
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
      } else if (event.key === 'Tab' && !mod && !event.altKey) {
        // Tab nests list items. Elsewhere it types a tab, and Shift+Tab
        // keeps moving focus out of the editor.
        const selection = this.selection();
        const first = this.offsets.locate(selection.start).line;
        const last = this.offsets.locate(selection.end).line;
        if (this.lines.slice(first, last + 1).some((line) => helpers.doc.isList(line.block.type))) {
          event.preventDefault();
          this.indent(selection, event.shiftKey ? -1 : 1);
        } else if (!event.shiftKey) {
          event.preventDefault();
          this.replaceSelection('\t');
        }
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
      if (!event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key))
        this.scheduleTypingAnchor();
    }

    onPaste(event) {
      if (!this.active) return;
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
        return;
      }
      this.replaceVisibleRange(selection.start, selection.end, text.replace(/\r\n?/g, '\n'), {
        inputType: 'insertFromPaste',
      });
    }

    copyRange(start, end) {
      const spans = this.inlineSpans(start, end).filter(
        (span) => span.kind !== 'link' || (start <= span.contentStart && end >= span.contentEnd),
      );
      return start === 0 && end === this.length
        ? this.value
        : helpers.inline.fragment((from, to) => this.textBetween(from, to), spans, start, end);
    }

    onCopy(event) {
      if (!this.active) return;
      const selection = this.selection();
      if (selection.start === selection.end) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', this.copyRange(selection.start, selection.end));
    }

    onCut(event) {
      if (!this.active) return;
      const selection = this.selection();
      if (selection.start === selection.end) return;
      this.onCopy(event);
      this.replaceVisibleRange(selection.start, selection.end, '', {inputType: 'deleteByCut'});
    }

    onClick(event) {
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
        else if (child.nodeType === 1 && !child.matches('[data-zen-line], .zen-list-nested'))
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

    updateActiveLine() {
      const selection = global.getSelection?.();
      const element =
        selection?.focusNode && this.element.contains(selection.focusNode)
          ? (selection.focusNode.nodeType === 1
              ? selection.focusNode
              : selection.focusNode.parentElement
            )?.closest?.('[data-zen-line]')
          : null;
      if (element === this.activeLine) return;
      this.activeLine?.classList.remove('is-active');
      this.activeLine = element;
      this.activeLine?.classList.add('is-active');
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
