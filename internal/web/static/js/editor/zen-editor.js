(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const {changedRange, graphemeBoundary, FenwickTree} = doc;
  const {SHOW_TEXT = 4, FILTER_ACCEPT = 1, FILTER_SKIP = 3} = global.NodeFilter || {};

  // What `groupLines` reads from a line. While it is unchanged, a
  // re-rendered line can take the old element's place in its container.
  const groupKey = (block) =>
    `${block.type}\u0000${block.indent || 0}\u0000${block.type === 'ordered' ? block.prefix : ''}${
      block.inner ? `\u0000${groupKey(block.inner)}` : ''
    }`;

  class ZenEditor extends EventTarget {
    constructor(element) {
      super();
      this.element = element;
      this.lines = [];
      // Line elements are rebuilt freely; this maps each one to its model line.
      this.lineOf = new WeakMap();
      this.offsets = new FenwickTree([1]);
      this.cachedValue = '';
      this._active = false;
      this.documentRevision = 0;
      this.composing = false;
      this.composition = null;
      this.pendingFormats = null;
      this.history = [];
      this.future = [];
      this.typingGroup = false;
      this.lastSelection = {start: 0, end: 0, direction: 'none'};
      this.activeLine = null;
      this.pointerSelecting = false;
      this.selecting = false;
      this.pastePlain = false;
      this.nativeEdit = null;
      this.dragSource = null;
      this.internalDrop = null;
      this.typingAnchorFrame = null;
      element.contentEditable = 'true';
      element.spellcheck = true;
      element.setAttribute('role', 'textbox');
      element.setAttribute('aria-multiline', 'true');
      element.setAttribute('aria-label', 'Markdown note content');
      element.setAttribute(
        'aria-description',
        'Tab indents a list item. Shift+Tab outdents it. Press / for commands.',
      );
      element.setAttribute('autocapitalize', 'sentences');
      element.setAttribute('enterkeyhint', 'enter');
      element.addEventListener('beforeinput', (event) => this.onBeforeInput(event));
      // Non-cancelable browser replacements provide no data in beforeinput.
      // The native input event is the only record of what the browser wrote.
      element.addEventListener('input', () => this.onNativeInput());
      element.addEventListener('pointerdown', (event) => {
        if (event.button === 0 && event.isPrimary !== false) this.pointerSelecting = true;
      });
      element.addEventListener('wheel', () => this.cancelTypingAnchor(), {passive: true});
      element.addEventListener('touchstart', () => this.cancelTypingAnchor(), {passive: true});
      element.addEventListener('blur', () => {
        this.pastePlain = false;
        this.cancelTypingAnchor();
      });
      element.addEventListener('keydown', (event) => this.onKeyDown(event));
      element.addEventListener('keyup', (event) => this.onKeyUp(event));
      element.addEventListener('paste', (event) => this.onPaste(event));
      // A drag inside the note is a move. The drop applies it as one edit.
      element.addEventListener('dragstart', () => {
        const selection = this.selection();
        this.dragSource =
          selection.start === selection.end
            ? null
            : {...selection, value: this.value, revision: this.documentRevision};
      });
      element.addEventListener('drop', () => {
        this.internalDrop = this.dragSource;
      });
      element.addEventListener('dragend', () => {
        this.dragSource = null;
        this.internalDrop = null;
      });
      element.addEventListener('copy', (event) => this.onCopy(event));
      element.addEventListener('cut', (event) => this.onCut(event));
      element.addEventListener('click', (event) => this.onClick(event));
      element.addEventListener('compositionstart', () => this.onCompositionStart());
      element.addEventListener('compositionend', () => this.finishComposition());
      document.addEventListener('selectionchange', () => this.updateActiveLine());
      for (const type of ['pointerup', 'pointercancel'])
        document.addEventListener(type, () => this.finishPointerSelection());
      this.setValue('');
      this.selectionController = global.VylkZenSelection?.create({
        editor: this,
        document,
        window: global,
      });
      this.slash = global.VylkZenSlash?.create({document, window: global, getEditor: () => this});
    }

    get value() {
      if (this.cachedValue === null)
        this.cachedValue = this.lines.map((line) => line.text).join('\n');
      return this.cachedValue;
    }

    get active() {
      return this._active;
    }

    set active(value) {
      this._active = Boolean(value);
      if (!this._active) {
        this.clearEditingState();
        this.slash?.close();
      }
    }

    get length() {
      return Math.max(0, this.offsets.prefix(this.lines.length) - 1);
    }

    get selectionStart() {
      return this.selection().start;
    }

    get selectionEnd() {
      return this.selection().end;
    }

    clearEditingState() {
      this.pendingFormats = null;
      this.nativeEdit = null;
      this.dragSource = null;
      this.internalDrop = null;
      this.typingGroup = false;
      this.selectionController?.cancel();
      this.cancelTypingAnchor();
    }

    resetSession() {
      if (this.composing) this.finishComposition({commit: false});
      this.clearEditingState();
      this.slash?.close();
      this.history = [];
      this.future = [];
      this.documentRevision++;
    }

    // A line re-renders when its text, fence state or continuation context
    // changes. The fence state includes the marker and quote depth it passes
    // on, which decide where the fence closes. The context is whether the
    // previous line can be continued.
    lineSignature(text, fence, context) {
      const next = fence.next ? `${fence.next.marker}\u0000${fence.next.depth}` : '';
      return `${text}\u0000${fence.kind}\u0000${fence.language || ''}\u0000${next}\u0000${doc.continuable(context) ? 1 : 0}`;
    }

    // Each source line owns one editable element. Containers that group
    // consecutive lines are assembled separately by `refresh`.
    createLine(text, index, previousFence, context) {
      const fence = doc.fenceState(text, previousFence);
      const block = doc.describe(text, fence, context);
      const built = inline.build(text, block);
      const line = {
        text,
        index,
        element: built.element,
        state: built.state,
        block,
        fence,
        signature: this.lineSignature(text, fence, context),
      };
      this.lineOf.set(built.element, line);
      return line;
    }

    lineAt(node) {
      const element = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(
        '[data-zen-line]',
      );
      return element && this.element.contains(element) ? this.lineOf.get(element) || null : null;
    }

    setValue(value, selectionStart = 0, selectionEnd = selectionStart) {
      this.clearEditingState();
      this.slash?.close();
      this.documentRevision++;
      this.composing = false;
      this.composition = null;
      const source = String(value ?? '');
      this.lines = [];
      for (const [index, text] of source.split('\n').entries()) {
        const previous = this.lines[index - 1];
        this.lines.push(this.createLine(text, index, previous?.fence.next, previous?.block));
      }
      this.offsets = new FenwickTree(this.lines.map((line) => line.text.length + 1));
      this.cachedValue = source;
      this.history = [];
      this.future = [];
      this.element.replaceChildren(...inline.groupLines(this.lines));
      this.element.classList.toggle('is-empty', source.length === 0);
      this.setSelection(selectionStart, selectionEnd);
    }

    // Re-renders lines from `from` until, past `through`, one's signature is
    // unchanged: from there on fence and continuation state agree again.
    // Containers are regrouped around `regroup`, a [first, last] line range,
    // and around each line whose grouping changed.
    refresh({from = 0, through = from, force = false, regroup = null} = {}) {
      let [low, high] = force ? [0, this.lines.length - 1] : regroup || [Infinity, -Infinity];
      let previous = this.lines[from - 1] || null;
      for (let index = from; index < this.lines.length; index++) {
        const line = this.lines[index];
        const fence = doc.fenceState(line.text, previous?.fence.next);
        const context = previous?.block;
        previous = line;
        const signature = this.lineSignature(line.text, fence, context);
        line.fence = fence;
        if (!force && line.signature === signature) {
          if (index >= through) break;
          continue;
        }
        const block = doc.describe(line.text, fence, context);
        if (groupKey(block) !== groupKey(line.block)) {
          low = Math.min(low, index);
          high = Math.max(high, index);
        }
        this.renderLine(line, block);
        line.signature = signature;
      }
      if (low <= high) inline.regroup(this.element, this.lines, low, high);
    }

    renderLine(line, block) {
      const old = line.element;
      const built = inline.build(line.text, block, old);
      if (built.element !== old) old.parentNode?.replaceChild(built.element, old);
      else if (old === this.activeLine) old.classList.add('is-active');
      line.element = built.element;
      line.state = built.state;
      line.block = block;
      this.lineOf.set(built.element, line);
    }

    // A value coming from another view is a document boundary. Keeping
    // transactions whose offsets refer to the old revision would corrupt
    // text on undo, so history is reset instead of rebased.
    applyValue(value, start = 0, end = start, direction = 'forward') {
      const next = String(value ?? '');
      if (next !== this.value) {
        this.history = [];
        this.future = [];
        const change = changedRange(this.value, next);
        this.replaceRange(change.start, change.end, change.inserted, {
          inputType: 'insertReplacementText',
          record: false,
        });
      }
      this.setSelection(start, end, direction);
    }

    focus(options = {preventScroll: true}) {
      this.element.focus(options);
    }

    selection() {
      const selection = global.getSelection?.();
      if (
        !selection?.rangeCount ||
        !this.element.contains(selection.anchorNode) ||
        !this.element.contains(selection.focusNode)
      )
        return {...this.lastSelection};
      const anchor = this.pointOffset(selection.anchorNode, selection.anchorOffset);
      const focus = this.pointOffset(selection.focusNode, selection.focusOffset);
      this.lastSelection = {
        start: Math.min(anchor, focus),
        end: Math.max(anchor, focus),
        direction: anchor > focus ? 'backward' : 'forward',
      };
      return {...this.lastSelection};
    }

    pointOffset(node, offset) {
      if (node === this.element) {
        const child = this.element.childNodes[offset];
        const line = this.lineAt(
          child?.matches?.('[data-zen-line]') ? child : child?.querySelector?.('[data-zen-line]'),
        );
        return line ? this.offsets.prefix(line.index) : offset <= 0 ? 0 : this.length;
      }
      const line = this.lineAt(node);
      if (!line) return 0;
      const element = line.element;
      const range = document.createRange();
      range.setStart(element, 0);
      try {
        range.setEnd(node, offset);
      } catch (_) {
        range.setEnd(element, element.childNodes.length);
      }
      const visible = range.toString().length;
      return Math.min(
        this.length,
        this.offsets.prefix(line.index) + (line.state.map[visible] ?? line.text.length),
      );
    }

    domPoint(offset) {
      const location = this.offsets.locate(Math.max(0, Math.min(this.length, offset)));
      const line = this.lines[location.line];
      const visible = inline.visibleFromSource(line.element, location.offset);
      return this.domPointForVisible(line, visible);
    }

    // Walks only the line's own text: nested lines and lists come after it.
    // An empty line's caret sits at its placeholder break, after any checkbox.
    domPointForVisible(line, visible) {
      const own = (node) => node.parentElement.closest('[data-zen-line]') === line.element;
      let remaining = visible;
      const walker = document.createTreeWalker(line.element, SHOW_TEXT, {
        acceptNode: (node) => (own(node) ? FILTER_ACCEPT : FILTER_SKIP),
      });
      let node;
      while ((node = walker.nextNode())) {
        if (remaining <= node.data.length) return {node, offset: remaining};
        remaining -= node.data.length;
      }
      const placeholder = [...line.element.querySelectorAll('br')].find(own);
      return placeholder
        ? {
            node: placeholder.parentNode,
            offset: [...placeholder.parentNode.childNodes].indexOf(placeholder),
          }
        : {node: line.element, offset: 0};
    }

    setSelection(start, end = start, direction = 'forward') {
      this.lastSelection = {start: Math.min(start, end), end: Math.max(start, end), direction};
      this.placeSelection(start, end, direction);
      this.updateActiveLine();
    }

    // Each selection write makes the browser update the whole selection,
    // which is slow in long notes, so an unchanged selection is not rewritten.
    placeSelection(start, end, direction) {
      const selection = global.getSelection?.();
      if (!selection) return;
      const anchor = this.domPoint(direction === 'backward' ? end : start);
      const focus = this.domPoint(direction === 'backward' ? start : end);
      if (
        selection.anchorNode === anchor.node &&
        selection.anchorOffset === anchor.offset &&
        selection.focusNode === focus.node &&
        selection.focusOffset === focus.offset
      )
        return;
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    }

    visibleLocation(offset) {
      const location = this.offsets.locate(Math.max(0, Math.min(this.length, offset)));
      const line = this.lines[location.line];
      return {
        line: location.line,
        offset: location.offset,
        visible: inline.visibleFromSource(line.element, location.offset),
      };
    }

    sourceForVisible(lineIndex, visible) {
      return (
        this.offsets.prefix(lineIndex) +
        inline.sourceFromVisible(this.lines[lineIndex].element, visible)
      );
    }

    // The source range covered by a visible selection. Collapsed caret
    // positions use boundary offsets; ranges use exact visible characters.
    visibleSourceRange(start, end) {
      const first = this.visibleLocation(start);
      const last = this.visibleLocation(end);
      const line = this.lines[first.line];
      const base = this.offsets.prefix(first.line);
      const leading = inline.charRange(line.element, first.visible);
      const from =
        base +
        (start === end
          ? inline.sourceFromVisible(line.element, first.visible)
          : (leading?.start ?? inline.sourceFromVisible(line.element, first.visible)));
      let to = from;
      if (first.line === last.line) {
        const trailing = inline.charRange(line.element, Math.max(0, last.visible - 1));
        to =
          base +
          (start === end
            ? from - base
            : (trailing?.end ?? inline.sourceFromVisible(line.element, last.visible)));
      } else {
        to = this.sourceForVisible(last.line, last.visible);
      }
      return {start: from, end: Math.max(from, to)};
    }

    caretRect() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount || !this.element.contains(selection.focusNode)) return null;
      const range = document.createRange();
      range.setStart(selection.focusNode, selection.focusOffset);
      range.collapse(true);
      const lineElement = (
        selection.focusNode.nodeType === 1 ? selection.focusNode : selection.focusNode.parentElement
      )?.closest?.('[data-zen-line]');
      return range.getClientRects?.()[0] || lineElement?.getBoundingClientRect() || null;
    }

    cancelTypingAnchor() {
      if (this.typingAnchorFrame != null) global.cancelAnimationFrame(this.typingAnchorFrame);
      this.typingAnchorFrame = null;
    }

    // Typing below the editor's bottom scroll padding scrolls just enough to
    // keep the line above it, so each new line scrolls by exactly one line.
    scheduleTypingAnchor() {
      if (this.typingAnchorFrame !== null) return;
      this.typingAnchorFrame = global.requestAnimationFrame(() => {
        this.typingAnchorFrame = null;
        if (!this.active || document.activeElement !== this.element) return;
        const rect = this.caretRect();
        if (!rect) return;
        const margin =
          Number.parseFloat(global.getComputedStyle(this.element).scrollPaddingBottom) || 0;
        const delta = rect.bottom - (this.element.getBoundingClientRect().bottom - margin);
        if (delta > 1) this.element.scrollTop += delta;
      });
    }

    ensureSelectionVisible() {
      this.scheduleTypingAnchor();
    }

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

    emitInput(inputType, data) {
      this.dispatchEvent(
        new CustomEvent('input', {detail: {inputType, data, length: this.length}}),
      );
    }

    replaceRange(start, end, inserted, options = {}) {
      const {inputType = 'insertText', record = true, group = false} = options;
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
      const caret = safeStart + replacement.length;
      const oldType = oldLines[0].block.type;
      const countChanged = nextTexts.length !== oldLines.length;
      if (countChanged) {
        let previous = this.lines[first.line - 1];
        const newLines = nextTexts.map((text, index) => {
          previous = this.createLine(
            text,
            first.line + index,
            previous?.fence.next,
            previous?.block,
          );
          return previous;
        });
        // Detach replaced elements, with what grouping nested in them, so no
        // stale node survives the regroup.
        for (const line of oldLines) line.element.remove();
        this.lines.splice(first.line, oldLines.length, ...newLines);
        for (let index = first.line; index < this.lines.length; index++)
          this.lines[index].index = index;
        this.refresh({
          from: first.line + newLines.length,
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
      // A transform is its own undo step, not part of the preceding typing run.
      const newType = this.lines[first.line].block.type;
      const plainTypes = ['paragraph', 'blank'];
      const typeChanged =
        oldType !== newType && !(plainTypes.includes(oldType) && plainTypes.includes(newType));
      const transform = countChanged || typeChanged || /[^\p{L}\p{N}\s]/u.test(replacement);
      if (transform) this.typingGroup = false;
      this.emitInput(inputType, replacement);
      this.scheduleTypingAnchor();
      this.slash?.sync();
    }

    // Consecutive typing extends the previous undo step.
    recordChange({start, removed, inserted, selectionBefore, group}) {
      const selectionAfter = this.selection();
      const previous = this.history.at(-1);
      if (
        group &&
        this.typingGroup &&
        !removed &&
        previous &&
        !previous.removed &&
        previous.start + previous.inserted.length === start &&
        previous.selectionAfter.start === selectionBefore.start &&
        previous.selectionAfter.end === selectionBefore.end
      ) {
        previous.inserted += inserted;
        previous.selectionAfter = selectionAfter;
      } else {
        this.history.push({start, removed, inserted, selectionBefore, selectionAfter});
        if (this.history.length > 200) this.history.shift();
      }
      this.typingGroup = group && !removed;
      this.future = [];
    }

    replaceSelection(inserted, inputType = 'insertText') {
      const selection = this.selection();
      this.replaceVisibleRange(selection.start, selection.end, inserted, {inputType});
    }

    // Edits are expressed in visible offsets, then converted to source ranges.
    // `visibleEdit` closes and reopens wrappers a line break splits.
    replaceVisibleRange(start, end, inserted, options = {}) {
      // Select All covers every visible character. Replacing it starts a new
      // document instead of keeping the first block's hidden prefix.
      if (start !== end && start <= this.sourceForVisible(0, 0) && end >= this.length) {
        this.replaceRange(0, this.length, inserted, options);
        return {start: 0, end: this.length, inserted, caret: inserted.length};
      }
      const range = this.visibleSourceRange(start, end);
      const spans = this.inlineSpans(range.start, range.end);
      const change = inline.visibleEdit(
        (from, to) => this.textBetween(from, to),
        range.start,
        range.end,
        inserted,
        spans,
      );
      this.replaceRange(change.start, change.end, change.inserted, options);
      this.setSelection(change.caret);
      if (this.history.length) this.history.at(-1).selectionAfter = this.selection();
      return change;
    }

    inlineSelections(start, end) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const selections = [];
      for (let index = first; index <= last; index++) {
        const base = this.offsets.prefix(index);
        selections.push({
          element: this.lines[index].element,
          source: this.lines[index].text,
          start: Math.max(0, start - base),
          end: Math.min(this.lines[index].text.length, end - base),
        });
      }
      return selections;
    }

    inlineSpans(start, end = start) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const entries = [];
      for (let index = first; index <= last; index++) {
        const base = this.offsets.prefix(index);
        for (const span of inline.spans(this.lines[index].element))
          entries.push({
            ...span,
            start: base + span.start,
            end: base + span.end,
            contentStart: base + span.contentStart,
            contentEnd: base + span.contentEnd,
          });
      }
      return entries;
    }

    undo() {
      this.pendingFormats = null;
      this.typingGroup = false;
      this.slash?.close();
      const transaction = this.history.pop();
      if (!transaction) return;
      this.replaceRange(
        transaction.start,
        transaction.start + transaction.inserted.length,
        transaction.removed,
        {inputType: 'historyUndo', record: false},
      );
      if (transaction.selectionBefore)
        this.setSelection(
          transaction.selectionBefore.start,
          transaction.selectionBefore.end,
          transaction.selectionBefore.direction,
        );
      this.future.push(transaction);
    }

    redo() {
      this.pendingFormats = null;
      this.typingGroup = false;
      const transaction = this.future.pop();
      if (!transaction) return;
      this.replaceRange(
        transaction.start,
        transaction.start + transaction.removed.length,
        transaction.inserted,
        {inputType: 'historyRedo', record: false},
      );
      if (transaction.selectionAfter)
        this.setSelection(
          transaction.selectionAfter.start,
          transaction.selectionAfter.end,
          transaction.selectionAfter.direction,
        );
      this.history.push(transaction);
    }
  }

  global.VylkZenInput?.attach(ZenEditor.prototype, {changedRange, doc, inline});
  global.VylkZenFormat?.attach(ZenEditor.prototype, {doc, inline, changedRange});
  global.VylkZenBlocks?.attach(ZenEditor.prototype, {doc, inline, graphemeBoundary});
  global.VylkZenEditor = ZenEditor;
})(typeof window !== 'undefined' ? window : globalThis);
