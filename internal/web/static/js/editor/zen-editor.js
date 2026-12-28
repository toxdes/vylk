(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const {changedRange, FenwickTree} = doc;
  class ZenEditor extends EventTarget {
    // Gives every editor the methods of `Part`.
    static add(Part) {
      const own = Object.getOwnPropertyDescriptors(Part.prototype);
      delete own.constructor;
      for (const name in own)
        if (name in ZenEditor.prototype) throw new Error(`Two editor methods are named ${name}`);
      Object.defineProperties(ZenEditor.prototype, own);
    }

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
      this.typingGroup = null;
      this.stepTime = 0;
      this.openStep = null;
      this.draft = null;
      this.lastSelection = {start: 0, end: 0, direction: 'none'};
      this.activeLine = null;
      this.pointerSelecting = false;
      this.selecting = false;
      this.pastePlain = false;
      this.nativeEdit = null;
      this.dragSource = null;
      this.internalDrop = null;
      this.typingAnchorFrame = null;
      this.nodeSelection = null;
      this.selectionGoalX = null;
      this.structureVersion = 0;
      element.contentEditable = 'true';
      element.spellcheck = true;
      element.setAttribute('role', 'textbox');
      element.setAttribute('aria-multiline', 'true');
      element.setAttribute('aria-label', 'Markdown note content');
      element.setAttribute(
        'aria-description',
        'Tab indents a list item or a code block. Shift+Tab outdents. Alt+Shift+Up or Down moves a block. Press / for commands.',
      );
      element.setAttribute('autocapitalize', 'sentences');
      element.setAttribute('enterkeyhint', 'enter');
      this.listeners = new global.AbortController();
      const {signal} = this.listeners;
      const listen = (type, fn, options) =>
        element.addEventListener(type, fn, {...options, signal});
      const listenAndSettle = (type, fn) =>
        listen(type, (event) => {
          fn(event);
          this.settle();
        });
      listenAndSettle('beforeinput', (event) => this.onBeforeInput(event));
      // Non-cancelable browser replacements provide no data in beforeinput.
      // The native input event is the only record of what the browser wrote.
      listen('input', () => this.onNativeInput());
      listen('pointerdown', (event) => {
        this.touched = event.pointerType === 'touch';
        if (event.target.closest?.('[data-zen-table-resize]')) {
          this.startColumnResize(event);
          return;
        }
        // The triangle, a box and the callout picker work without moving the caret.
        this.focusedBeforePress = this.element.ownerDocument.activeElement === this.element;
        if (
          event.target.closest?.(
            '.zen-todo-hit, [data-zen-details-toggle], [data-zen-callout-picker], [data-zen-table-action], [data-zen-table-menu]',
          )
        )
          event.preventDefault();
        else this.resetTableRange?.();
        if (event.button === 0 && event.isPrimary !== false) this.pointerSelecting = true;
      });
      listen('wheel', () => this.cancelTypingAnchor(), {passive: true});
      listen('touchstart', () => this.cancelTypingAnchor(), {passive: true});
      listen('blur', () => {
        this.pastePlain = false;
        this.cancelTypingAnchor();
      });
      listenAndSettle('keydown', (event) => this.onKeyDown(event));
      listen('keyup', (event) => this.onKeyUp(event));
      listenAndSettle('paste', (event) => this.onPaste(event));
      // A drag inside the note is a move. The drop applies it as one edit.
      listen('dragstart', () => {
        const selection = this.selection();
        this.dragSource =
          selection.start === selection.end
            ? null
            : {...selection, value: this.source, revision: this.documentRevision};
      });
      listen('drop', () => {
        this.internalDrop = this.dragSource;
      });
      listen('dragend', () => {
        this.dragSource = null;
        this.internalDrop = null;
      });
      listen('copy', (event) => this.onCopy(event));
      listenAndSettle('cut', (event) => this.onCut(event));
      listen('mousedown', (event) => {
        this.pressedFormula = event.target.closest?.('zen-formula')?.parentElement;
        // A tap on a link opens its actions, so it must not bring up the keyboard first.
        if (this.touched && event.target.closest?.('.zen-md-link')) event.preventDefault();
      });
      listen('click', (event) => this.onClick(event));
      listen('dblclick', (event) => {
        if (event.target.closest?.('[data-zen-table-resize]')) this.resetColumnWidths(event);
        else this.selectCaption(event.target);
      });
      listen('compositionstart', () => this.onCompositionStart());
      listen('compositionend', () => this.finishComposition());
      document.addEventListener(
        'selectionchange',
        () => {
          this.leaveTodoBox();
          this.updateActiveLine();
          this.element.toggleAttribute('data-zen-range', !global.getSelection().isCollapsed);
          this.syncPicture();
          this.syncFormula();
          if (this.noteSelected && !this.coversNote(this.selection())) this.noteSelected = null;
          this.leaveDraft();
          this.syncRangeSelection?.();
        },
        {signal},
      );
      for (const type of ['pointerup', 'pointercancel'])
        document.addEventListener(type, () => this.finishPointerSelection(), {signal});
      this.setValue('');
      this.selectionController = global.VylkZenSelection?.create({
        editor: this,
        document,
        window: global,
      });
      this.slash = global.VylkZenSlash?.create({document, window: global, getEditor: () => this});
      this.mention = global.VylkZenMention?.create({
        document,
        window: global,
        getEditor: () => this,
      });
      this.callout = global.VylkZenCallout?.create({
        document,
        window: global,
        getEditor: () => this,
      });
      this.tableMenu = global.VylkZenTableMenu?.create({
        document,
        window: global,
        getEditor: () => this,
      });
      this.math = global.VylkZenMath?.create({
        document,
        window: global,
        getEditor: () => this,
      });
      this.blockMenu = global.VylkZenBlockMenu?.create({
        document,
        window: global,
        getEditor: () => this,
      });
      this.chrome = global.VylkZenBlockChrome?.create({
        document,
        editor: this,
        getEditor: () => this,
        window: global,
      });
      // A phone keyboard shrinks the editor without moving the caret into view.
      const keepCaret = () => {
        if (document.activeElement !== element) return;
        global.requestAnimationFrame(() =>
          global.VylkZenNavigation?.revealFocus(this, this.selectionEnd),
        );
      };
      global.addEventListener('resize', keepCaret, {signal});
      global.visualViewport?.addEventListener('resize', keepCaret, {signal});
    }

    destroy() {
      this.listeners.abort();
      this.resetSession();
      for (const controller of [
        this.selectionController,
        this.slash,
        this.mention,
        this.callout,
        this.tableMenu,
        this.math,
        this.blockMenu,
        this.chrome,
      ])
        controller?.destroy();
    }

    wordCount() {
      const countWords = global.VylkZenOverlays.countWords;
      this.words ??= this.lines.reduce((total, line) => total + countWords(line.text), 0);
      return this.words;
    }

    // The note as saved: without an empty paragraph nothing was typed in yet.
    get value() {
      const {source, draft} = this;
      if (!draft) return source;
      return source.slice(0, draft.start) + source.slice(draft.start + draft.inserted.length);
    }

    get source() {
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
        this.closeLists();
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
      this.dropDraft?.();
      this.pendingFormats = null;
      this.nativeEdit = null;
      this.dragSource = null;
      this.internalDrop = null;
      this.typingGroup = null;
      this.noteSelected = null;
      this.tablePendingSpace = null;
      this.selectionGoalX = null;
      this.clearNodeSelection();
      this.clearRangeSelection?.();
      this.callout?.close();
      this.tableMenu?.close();
      this.blockMenu?.close();
      this.resetTableRange?.();
      this.selectionController?.cancel();
      this.cancelTypingAnchor();
    }

    resetSession() {
      if (this.composing) this.finishComposition({commit: false});
      this.clearEditingState();
      this.closeLists();
      this.history = [];
      this.future = [];
      this.documentRevision++;
    }

    setValue(value, selectionStart = 0, selectionEnd = selectionStart) {
      this.clearEditingState();
      this.untouched = true;
      this.closeLists();
      this.documentRevision++;
      this.composing = false;
      this.composition = null;
      const source = String(value ?? '');
      this.lines = [];
      this.unitCache = this.blockUnitCache = null;
      this.words = null;
      const texts = source.split('\n');
      for (const [index, text] of texts.entries()) {
        const previous = this.lines[index - 1];
        this.lines.push(
          this.createLine(
            text,
            index,
            previous?.fence.next,
            previous?.block,
            previous?.details,
            texts[index + 1],
            previous?.table,
            previous?.math,
          ),
        );
      }
      this.offsets = new FenwickTree(this.lines.map((line) => line.text.length + 1));
      this.cachedValue = source;
      this.draft = null;
      this.history = [];
      this.future = [];
      this.typedFence = null;
      this.element.replaceChildren(...inline.paginate(inline.groupLines(this.lines)));
      this.structureVersion++;
      this.applyGaps(0, this.lines.length - 1);
      this.syncSectionPlaceholders();
      this.element.classList.toggle('is-empty', source.length === 0);
      this.math?.sync(0, this.lines.length - 1);
      this.setSelection(selectionStart, selectionEnd);
    }

    // A value coming from another view is a document boundary. Keeping
    // transactions whose offsets refer to the old revision would corrupt
    // text on undo, so history is reset instead of rebased.
    applyValue(value, start = 0, end = start, direction = 'forward') {
      const next = String(value ?? '');
      this.dropDraft();
      if (next !== this.source) {
        this.history = [];
        this.future = [];
        const change = changedRange(this.source, next);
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

    emitInput(inputType, data) {
      this.dispatchEvent(
        new CustomEvent('input', {detail: {inputType, data, length: this.length}}),
      );
    }
  }

  global.VylkZenEditor = ZenEditor;
})(typeof window !== 'undefined' ? window : globalThis);
