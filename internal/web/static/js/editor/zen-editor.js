(function (global) {
  'use strict';

  // The Rich editor. The note is Markdown source, one element for each line of it. An edit
  // changes the source and draws again what it touched, so nothing is read back from the page
  // but what the browser wrote there itself.
  //
  // This file holds the session. The methods are in `zen-editor/`, one file for each concern,
  // and build on these modules:
  //   zen-text, zen-places, zen-document   what each line is
  //   zen-markdown, zen-list-model, zen-table-model, zen-escapes, zen-forms   writing Markdown
  //   zen-line, zen-inline, zen-marks, zen-typed-marks   a line's box, its text and its marks
  //   zen-groups, zen-table   the boxes around lines
  //   zen-units, zen-navigation   blocks, and moving between them
  // The menus and overlays are controllers that the editor creates.

  const groups = global.VylkZenGroups;
  const {changedRange, FenwickTree} = global.VylkZenText;

  // What the editor keeps each controller as.
  const controllers = Object.entries({
    selectionController: 'VylkZenSelection',
    slash: 'VylkZenSlash',
    mention: 'VylkZenMention',
    callout: 'VylkZenCallout',
    tableMenu: 'VylkZenTableMenu',
    math: 'VylkZenMath',
    blockMenu: 'VylkZenBlockMenu',
    chrome: 'VylkZenBlockChrome',
  });

  class ZenEditor extends EventTarget {
    // Gives every editor the methods of `Part`.
    static add(Part) {
      const own = Object.getOwnPropertyDescriptors(Part.prototype);
      delete own.constructor;
      for (const name in own)
        if (name in ZenEditor.prototype) throw new Error(`Two editor methods are named ${name}`);
      Object.defineProperties(ZenEditor.prototype, own);
    }

    // Draws lines as the editor shows them, for a view that nobody edits. It has neither a
    // session nor the editor's menus.
    static drawing(element) {
      const drawing = Object.create(ZenEditor.prototype);
      Object.assign(drawing, {element, lines: [], lineOf: new WeakMap(), activeLine: null});
      const math = global.VylkZenMath.create({
        document,
        window: global,
        editor: drawing,
        getEditor: () => drawing,
      });
      return Object.assign(drawing, {math});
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
      this.listen();
      this.setValue('');
      const options = {document, window: global, editor: this, getEditor: () => this};
      for (const [name, controller] of controllers) this[name] = global[controller].create(options);
    }

    destroy() {
      this.listeners.abort();
      this.resetSession();
      for (const [name] of controllers) this[name]?.destroy();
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
      this.dropDraft();
      this.pendingFormats = null;
      this.nativeEdit = null;
      this.dragSource = null;
      this.internalDrop = null;
      this.typingGroup = null;
      this.noteSelected = null;
      this.tablePendingSpace = null;
      this.selectionGoalX = null;
      this.clearNodeSelection();
      this.clearRangeSelection();
      this.callout?.close();
      this.tableMenu?.close();
      this.blockMenu?.close();
      this.resetTableRange();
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
      for (const [index, text] of texts.entries())
        this.lines.push(this.createLine(text, index, this.lines[index - 1], texts[index + 1]));
      this.offsets = new FenwickTree(this.lines.map((line) => line.text.length + 1));
      this.cachedValue = source;
      this.draft = null;
      this.history = [];
      this.future = [];
      this.typedFence = null;
      this.draw();
      this.structureVersion++;
      this.element.classList.toggle('is-empty', source.length === 0);
      this.setSelection(selectionStart, selectionEnd);
    }

    // Puts the boxes of every line on the page.
    draw() {
      this.element.replaceChildren(...groups.paginate(groups.groupLines(this.lines)));
      this.applyGaps(0, this.lines.length - 1);
      this.syncSectionPlaceholders();
      this.syncComments();
      this.math?.sync(0, this.lines.length - 1);
    }

    // A value coming from another view is a document boundary. Keeping
    // transactions whose offsets refer to the old revision would corrupt
    // text on undo, so history is reset instead of rebased.
    applyValue(value, start = 0, end = start, direction = 'forward') {
      const next = String(value ?? '');
      this.dropDraft();
      if (next !== this.source) {
        this.below = null;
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

    // `end` is where the edit ended. The caret can go on from there, over a file.
    emitInput(inputType, data, end) {
      this.dispatchEvent(
        new CustomEvent('input', {detail: {inputType, data, end, length: this.length}}),
      );
    }
  }

  global.VylkZenEditor = ZenEditor;
})(typeof window !== 'undefined' ? window : globalThis);
