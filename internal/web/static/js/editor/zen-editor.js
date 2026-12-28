(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const tableModule = global.VylkZenTable;
  const {changedRange, graphemeBoundary, FenwickTree} = doc;
  const pendingParagraph = {type: 'paragraph'};
  const emptyLine = {type: 'blank'};

  // What `groupLines` reads from a line. While it is unchanged, a
  // re-rendered line can take the old element's place in its container.
  const groupKey = (block) =>
    `${block.type}\u0000${doc.itemsKey(block)}\u0000${block.details?.depth || 0}\u0000${
      block.details?.hidden ? 1 : 0
    }\u0000${block.callout?.anchor ?? ''}\u0000${block.callout?.kind || ''}\u0000${
      block.callout?.header ? 1 : 0
    }\u0000${block.table?.anchor ?? ''}\u0000${block.table?.row || ''}\u0000${
      block.table?.columns ?? ''
    }\u0000${block.math?.anchor ?? ''}\u0000${block.math?.role || ''}\u0000${
      block.type === 'ordered' ? block.prefix : ''
    }${block.inner ? `\u0000${groupKey(block.inner)}` : ''}`;

  // Whether the line below `block` goes on with its text, is the text its item waits for, or
  // is a line of the same paragraph.
  function takes(block) {
    if (doc.continuable(block)) return 1;
    if (doc.awaitsText(block)) return 2;
    return block?.type === 'paragraph' && block.body.trim() ? 3 : 0;
  }

  // A CRLF note keeps its `\r` bytes; block grammar sees the line without it.
  function lineSource(text) {
    return text.endsWith('\r') ? text.slice(0, -1) : text;
  }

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

    // The lists that open at the caret while typing.
    closeLists() {
      this.slash?.close();
      this.mention?.close();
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

    // A line re-renders when its text, fence state, continuation context or
    // section/callout state changes. The fence state includes the marker and
    // quote depth it passes on, which decide where the fence closes. The details
    // state carries open/hidden/depth, which decide grouping and layout. The
    // callout state carries its kind and header row. Which lines these belong to is
    // compared apart (`doc.placesKey`), because those numbers move with the lines.
    lineSignature(text, fence, details, context, callout = null, table = null, math = null) {
      const next = fence.next ? `${fence.next.marker}\u0000${fence.next.contents}` : '';
      const section =
        details && (details.depth || details.hidden || details.anchor >= 0 || details.firstBody)
          ? `${details.kind}\u0000${details.open ? 1 : 0}\u0000${details.depth}\u0000${
              details.hidden ? 1 : 0
            }\u0000${details.firstBody ? 1 : 0}`
          : '';
      const alert = callout ? `${callout.kind}\u0000${callout.header ? 1 : 0}` : '';
      const cells = table
        ? `${table.row}\u0000${table.visualRow}\u0000${table.columns}\u0000${table.aligns.join(
            ',',
          )}\u0000${table.cells.length}`
        : '';
      const above = context?.inner || context;
      const bare = doc.isList(above?.type) && doc.bare(above) ? 1 : 0;
      const formula = math ? `${math.role}\u0000${math.depth}` : '';
      return `${text}\u0000${fence.kind}\u0000${fence.language || ''}\u0000${next}\u0000${takes(
        context,
      )}${takes(context?.inner)}${bare}${doc.itemsKey(context)}\u0000${section}\u0000${alert}\u0000${cells}\u0000${formula}`;
    }

    // Each source line owns one editable element. Containers that group
    // consecutive lines are assembled separately by `refresh`.
    createLine(
      text,
      index,
      previousFence,
      context,
      previousDetails,
      nextText,
      previousTable,
      previousMath,
    ) {
      const sourceText = lineSource(text);
      const next = typeof nextText === 'string' ? lineSource(nextText) : nextText;
      const fence = doc.fenceState(sourceText, previousFence, context);
      const details = doc.detailsState(sourceText, fence, previousDetails, index, next, context);
      const callout = doc.calloutState(sourceText, fence, context, index, next);
      const table = doc.tableState(sourceText, fence, previousTable, index, next, context);
      const math = doc.mathState(fence, previousMath, index);
      const block = doc.describe(sourceText, fence, context, details, callout, table, math);
      const built = inline.build(text, block);
      const line = {
        text,
        index,
        element: built.element,
        state: built.state,
        block,
        fence,
        details,
        callout,
        table,
        math,
        signature: this.lineSignature(text, fence, details, context, callout, table, math),
      };
      this.lineOf.set(built.element, line);
      return line;
    }

    lineAt(node) {
      const element = inline.closest(node, '[data-zen-line]');
      return element && this.element.contains(element) ? this.lineOf.get(element) || null : null;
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

    // Re-renders lines from `from` until, past `through`, one's signature is
    // unchanged: from there on fence and continuation state agree again.
    // Containers are regrouped around `regroup`, a [first, last] line range,
    // and around each line whose grouping changed.
    refresh({from = 0, through = from, force = false, regroup = null} = {}) {
      // What a line opens (a section, a callout or a table) depends on the line
      // after it, so the line before a change is checked again.
      if (!force && from > 0) from--;
      let [low, high] = force ? [0, this.lines.length - 1] : regroup || [Infinity, -Infinity];
      let previous = this.lines[from - 1] || null;
      let visited = Math.min(from, this.lines.length - 1);
      for (let index = from; index < this.lines.length; index++) {
        visited = index;
        const line = this.lines[index];
        const sourceText = lineSource(line.text);
        const next = this.lines[index + 1] ? lineSource(this.lines[index + 1].text) : undefined;
        const context = previous?.block;
        const fence = doc.fenceState(sourceText, previous?.fence.next, context);
        const details = doc.detailsState(
          sourceText,
          fence,
          previous?.details,
          index,
          next,
          context,
        );
        const previousTable = previous?.table;
        const callout = doc.calloutState(sourceText, fence, context, index, next);
        const table = doc.tableState(sourceText, fence, previousTable, index, next, context);
        const math = doc.mathState(fence, previous?.math, index);
        previous = line;
        const signature = this.lineSignature(
          line.text,
          fence,
          details,
          context,
          callout,
          table,
          math,
        );
        line.fence = fence;
        const places = doc.placesKey({details, callout, table, math});
        if (!force && line.signature === signature && doc.placesKey(line) === places) {
          if (index >= through) break;
          continue;
        }
        const block = doc.describe(sourceText, fence, context, details, callout, table, math);
        if (groupKey(block) !== groupKey(line.block)) {
          low = Math.min(low, index);
          high = Math.max(high, index);
        }
        const oldElement = line.element;
        this.renderLine(line, block);
        if (line.element !== oldElement) this.structureVersion++;
        line.details = details;
        line.callout = callout;
        line.table = table;
        line.math = math;
        line.signature = signature;
      }
      if (low <= high) inline.regroup(this.element, this.lines, low, high);
      // A changed line can change the gap of the blank line before or after it.
      const gapFrom = Math.max(0, Math.min(from, regroup?.[0] ?? from) - 1);
      const gapTo = Math.min(this.lines.length - 1, Math.max(visited, regroup?.[1] ?? through) + 1);
      if (low <= high) this.structureVersion++;
      this.applyGaps(gapFrom, gapTo);
      // The first and last line of a blank run take their gap from the blocks at
      // both of its ends.
      const blank = (index) => this.spacing(index);
      let top = gapFrom;
      while (blank(top) && blank(top - 1)) top--;
      if (top < gapFrom) this.applyGaps(top, top);
      let bottom = gapTo;
      while (blank(bottom) && blank(bottom + 1)) bottom++;
      if (bottom > gapTo) this.applyGaps(bottom, bottom);
      this.syncSectionPlaceholders();
      // A changed formula body repaints its opener's preview, so the sync window
      // backs up to the opener from any source or closer line in the walk.
      let syncFrom = Math.min(from, regroup?.[0] ?? from);
      while (syncFrom > 0) {
        const type = this.lines[syncFrom]?.block.type;
        if (type !== 'math' && type !== 'math-close') break;
        syncFrom--;
      }
      this.math?.sync(syncFrom, Math.max(visited, regroup?.[1] ?? visited));
      this.chrome?.sync();
    }

    // The first body line of a section names its placeholder while the body is
    // still empty. It is derived state, so it is recomputed from the lines, not
    // stored on the block.
    syncSectionPlaceholders() {
      for (const line of this.lines) {
        if (line.block.type !== 'details-summary') continue;
        const range = this.detailsRange(line.block.details?.anchor);
        if (!range) continue;
        const first = this.lines[range.summary + 1];
        if (!first || first.index >= range.close) continue;
        const empty = this.lines
          .slice(range.summary + 1, range.close)
          .every((entry) => !entry.text.trim());
        if (empty && first.block.type === 'blank') first.element.dataset.empty = 'true';
        else delete first.element.dataset.empty;
      }
    }

    // Each blank line carries the gap it represents, and so does an empty line between
    // two blocks of a quote. The attribute is written only when it changes, so typing
    // never rewrites unchanged lines.
    applyGaps(from, to) {
      const last = Math.min(to, this.lines.length - 1);
      for (let index = Math.max(0, from); index <= last; index++) {
        const {block, element} = this.lines[index];
        const lead = this.leads(index);
        if ((element.dataset.zenLead || '') !== lead) {
          if (lead) element.dataset.zenLead = lead;
          else delete element.dataset.zenLead;
        }
        if (block.type !== 'blank' && !block.quotes) continue;
        const gap = this.spacing(index) ? this.gapAt(index) : undefined;
        if (element.dataset.zenGap === gap) continue;
        if (gap) element.dataset.zenGap = gap;
        else delete element.dataset.zenGap;
      }
      this.syncCaretGaps();
    }

    // Whether the line at `index` is part of the space between two blocks. The last empty
    // line of a quote or a callout is where its text goes on.
    spacing(index) {
      const {block} = this.lines[index] || {};
      if (!block?.quotes) return block?.type === 'blank';
      return this.spacingRow(index, index - 1) && this.sameBox(index, index + 1);
    }

    // The kind of block that starts an item without text, whose marker is drawn beside it.
    leads(index) {
      const [line, below] = [this.lines[index], this.lines[index + 1]];
      const item = line.block.inner || line.block;
      if (!below || !['bullet', 'ordered'].includes(item.type) || !doc.bare(item)) return '';
      const {block} = below;
      const level = line.block.levels.length - 1;
      const inside = block.levels[level]?.length > item.indent;
      if (!inside || !doc.sameItems(line.block, block, level)) return '';
      const own = block.levels.length > level + 1 ? block : block.inner || block;
      if (own.type === 'heading') return `h${own.level}`;
      if (doc.isList(own.type)) return own.indent > item.indent ? 'item' : '';
      if (block.type === 'code' || block.type === 'table' || block.type === 'divider')
        return block.levels.length > level + 1 ? 'block' : block.type;
      return ['paragraph', 'continuation'].includes(own.type) ? '' : 'block';
    }

    // A line that shows no text and no empty line. The caret passes it; an empty line that
    // shows as a line is a place to write.
    onlySpace(index) {
      if (this.lines[index]?.element.dataset.zenLead) return true;
      return this.spacing(index) && this.gapAt(index) !== 'line';
    }

    spacedBlock(index) {
      if (this.spacing(index)) return emptyLine;
      const block = this.lines[index]?.block;
      return block?.inner || block;
    }

    // The spacing of the blank line at `index`, from the blocks `blockAt` puts
    // around it. A run of blanks opens with the gap its neighbours name; each
    // further blank is an empty line, and a run of three or more closes with the
    // gap again, so an empty paragraph keeps the spacing it had holding the caret.
    gapAt(index, blockAt = (i) => this.spacedBlock(i)) {
      if (index === 0) return 'first';
      // Inside a run neither edge is needed; finding them would rescan the run per blank.
      if (blockAt(index - 1)?.type === 'blank' && blockAt(index + 1)?.type === 'blank')
        return 'line';
      let start = index;
      while (blockAt(start - 1)?.type === 'blank') start--;
      let end = index;
      while (blockAt(end + 1)?.type === 'blank') end++;
      const closes = index === end && end - start >= 2 && start > 0;
      if (index !== start && !closes) return 'line';
      return doc.blankGap(blockAt(start - 1), blockAt(end + 1));
    }

    // A blank line holding the caret is spaced as the paragraph it is about to
    // become; its blank neighbours carry that spacing until the caret leaves.
    syncCaretGaps() {
      for (const element of this.caretGaps || []) delete element.dataset.zenCaretGap;
      this.caretGaps = [];
      const active = this.lineAt(this.activeLine);
      if (!active || !this.spacing(active.index)) return;
      const block = (index) =>
        index === active.index ? pendingParagraph : this.spacedBlock(index);
      for (const index of [active.index - 1, active.index + 1]) {
        if (!this.spacing(index)) continue;
        const {element} = this.lines[index];
        const gap = this.gapAt(index, block);
        if (gap === element.dataset.zenGap) continue;
        element.dataset.zenCaretGap = gap;
        this.caretGaps.push(element);
      }
    }

    renderLine(line, block) {
      const old = line.element;
      const built = inline.build(line.text, block, old);
      if (built.element !== old) old.parentNode?.replaceChild(built.element, old);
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

    // A caret in the formula's rendered row belongs to the first source line;
    // a caret in the closing fence belongs after the block. A caret in a code
    // block's opening fence belongs to its first line. Null for other lines.
    structureOffset(line) {
      if (this.codeOpenerRow(line.index)) return this.offsets.prefix(line.index + 1);
      if (line.block.type === 'math-open') {
        const next = this.nearestVisibleLine(line.index + 1, 1);
        return this.offsets.prefix(next >= 0 ? next : line.index);
      }
      if (line.block.type === 'math-close') {
        const next = this.nearestVisibleLine(line.index + 1, 1);
        if (next >= 0) return this.offsets.prefix(next);
        const previous = this.nearestVisibleLine(line.index - 1, -1);
        return previous >= 0 ? this.lineEnd(previous) : this.offsets.prefix(line.index);
      }
      return null;
    }

    pointOffset(node, offset) {
      if (node === this.element || node.classList?.contains('zen-page')) {
        const child = node.childNodes[offset] || (node !== this.element && node.nextSibling);
        const line = this.lineAt(
          child?.matches?.('[data-zen-line]') ? child : child?.querySelector?.('[data-zen-line]'),
        );
        if (!line) return offset <= 0 ? 0 : this.length;
        return this.structureOffset(line) ?? this.offsets.prefix(line.index);
      }
      const line = this.lineAt(node);
      if (!line) return 0;
      // Every caret in a formula row or a fence belongs to a source line beside
      // it, so typing can never reach the fence.
      const structure = this.structureOffset(line);
      if (structure !== null) return structure;
      const element = line.element;
      const range = document.createRange();
      range.setStart(element, 0);
      try {
        range.setEnd(node, offset);
      } catch (_) {
        range.setEnd(element, element.childNodes.length);
      }
      const visible = range.toString().replaceAll('\u200b', '').length;
      const base = this.offsets.prefix(line.index);
      const cell = line.block.table && this.cellAtPoint(node, offset);
      const mapped = cell
        ? this.cellOffset(cell) - base
        : (inline.boundary(line.state, visible) ?? line.text.length);
      // A caret at the end of a link label sits before the hidden closing
      // bracket. The visible boundary alone cannot tell it from the caret after
      // the link, so the selection names the label end while the DOM caret is
      // there; typing still goes outside the link (`typingPlace`).
      // The same goes for a caption, which typing continues.
      const kind = inline.closest(node, '.zen-md-link')
        ? 'link'
        : inline.closest(node, '.zen-md-image-alt') && 'image';
      const label = kind
        ? line.state.spans.find(
            (entry) =>
              entry.kind === kind &&
              mapped === entry.end &&
              visible === inline.visibleFromSource(element, entry.contentEnd),
          )
        : null;
      if (label) return Math.min(this.length, base + label.contentEnd);
      return Math.min(this.length, base + mapped);
    }

    domPoint(offset) {
      const location = this.offsets.locate(Math.max(0, Math.min(this.length, offset)));
      const line = this.lines[location.line];
      const details = line?.block?.details;
      // Hidden source belongs to a closed section: the caret goes to the
      // outermost closed section's title, which is always visible.
      if (details?.hidden && details.collapsedSummary >= 0) {
        const summary = this.lines[details.collapsedSummary];
        if (summary) return this.domPointForVisible(summary, inline.visibleLength(summary.element));
      }
      if (
        line?.block.type === 'details-open' ||
        line?.block.type === 'callout' ||
        line?.block.type === 'math-open' ||
        this.codeOpenerRow(location.line)
      ) {
        const next = this.nearestVisibleLine(location.line + 1, 1);
        if (next >= 0) return this.domPointForVisible(this.lines[next], 0);
      }
      if (line?.block.type === 'math-close') {
        const next = this.nearestVisibleLine(location.line + 1, 1);
        if (next >= 0) return this.domPointForVisible(this.lines[next], 0);
        const previous = this.nearestVisibleLine(location.line - 1, -1);
        if (previous >= 0)
          return this.domPointForVisible(
            this.lines[previous],
            inline.visibleLength(this.lines[previous].element),
          );
      }
      // A code closing fence is hidden; its offset belongs after the block.
      if (line?.block.type === 'code' && line.block.closer) {
        const next = this.nearestVisibleLine(location.line + 1, 1);
        if (next >= 0) return this.domPointForVisible(this.lines[next], 0);
        const previous = this.nearestVisibleLine(location.line - 1, -1);
        if (previous >= 0)
          return this.domPointForVisible(
            this.lines[previous],
            inline.visibleLength(this.lines[previous].element),
          );
      }
      if (line?.block.type === 'details-close') {
        const previous = this.nearestVisibleLine(location.line - 1, -1);
        if (previous >= 0)
          return this.domPointForVisible(
            this.lines[previous],
            inline.visibleLength(this.lines[previous].element),
          );
      }
      if (['delimiter', 'widths'].includes(line?.block.table?.row)) {
        const next = this.nearestVisibleLine(location.line + 1, 1);
        if (next >= 0) return this.domPointForVisible(this.lines[next], 0);
        const previous = this.nearestVisibleLine(location.line - 1, -1);
        if (previous >= 0)
          return this.domPointForVisible(
            this.lines[previous],
            inline.visibleLength(this.lines[previous].element),
          );
        return {node: line.element, offset: 0};
      }
      const visible = inline.visibleFromSource(line.element, location.offset);
      // The end of a cell and the start of the next are the same place in the row's text.
      const cell = line.state.cells?.find((entry) => location.offset <= entry.segmentEnd);
      if (cell) return tableModule.cellPoint(cell, visible);
      return this.domPointForVisible(line, visible);
    }

    // A code block's opening fence, when the block has a line to type on.
    codeOpenerRow(index) {
      return (
        Boolean(this.lines[index]?.block.opener) && this.lines[index + 1]?.fence.kind === 'inside'
      );
    }

    hiddenLine(index) {
      const block = this.lines[index]?.block;
      return (
        !block ||
        this.codeOpenerRow(index) ||
        block.type === 'details-open' ||
        block.type === 'details-close' ||
        block.type === 'callout' ||
        block.type === 'math-open' ||
        block.type === 'math-close' ||
        (block.table && ['delimiter', 'widths'].includes(block.table.row)) ||
        Boolean(block.details?.hidden)
      );
    }

    nearestVisibleLine(index, direction) {
      for (let cursor = index; cursor >= 0 && cursor < this.lines.length; cursor += direction)
        if (!this.hiddenLine(cursor)) return cursor;
      return -1;
    }

    // Walks only the line's own text: nested lines and lists come after it.
    // An empty line's caret sits at its placeholder break, after any checkbox.
    domPointForVisible(line, visible) {
      const cell = line.block.table ? tableModule.cellAtVisible(line.element, visible) : null;
      if (cell) return tableModule.cellPoint(cell, visible);
      const own = (node) => node.parentElement.closest('[data-zen-line]') === line.element;
      const place = inline.textPoint(line.element, visible, own);
      if (place) return place;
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
      this.syncPicture();
      this.syncFormula();
      this.syncRangeSelection?.();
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

    // The first place for the caret, and the last one. The newline that ends a file is not
    // a line to write on.
    noteStart() {
      const first = this.nearestVisibleLine(0, 1);
      return this.standsOn(first) ? this.sourceForVisible(first, 0) : this.visibleBounds().start;
    }

    noteEnd() {
      const length = (index) => inline.visibleLength(this.lines[index].element);
      const last = this.nearestVisibleLine(this.lines.length - 1, -1);
      const newline = this.lines[last]?.block.type === 'blank' && last && length(last - 1);
      if (newline || !this.standsOn(last)) return this.visibleBounds().end;
      return this.sourceForVisible(last, length(last));
    }

    standsOn(index) {
      return index >= 0 && this.lines[index].block.type !== 'divider';
    }

    // A visible selection that covers the document from its first to its last
    // visible character is the whole note, including hidden syntax around it.
    // Lines hidden by structure (fences, closers) do not extend the bounds.
    visibleBounds() {
      let first = this.nearestVisibleLine(0, 1);
      for (let index = first; index >= 0 && index < this.lines.length; index++) {
        if (this.hiddenLine(index)) continue;
        if (inline.visibleLength(this.lines[index].element) > 0) {
          first = index;
          break;
        }
      }
      let last = this.nearestVisibleLine(this.lines.length - 1, -1);
      for (let index = last; index >= 0; index--) {
        if (this.hiddenLine(index)) continue;
        if (inline.visibleLength(this.lines[index].element) > 0) {
          last = index;
          break;
        }
      }
      if (first < 0 || last < 0) return {start: 0, end: 0};
      return {
        start: this.sourceForVisible(first, 0),
        end: this.sourceForVisible(last, inline.visibleLength(this.lines[last].element)),
      };
    }

    // Select all takes the note with the syntax and dividers its visible text leaves out.
    selectNote() {
      const {start, end} = this.visibleBounds();
      this.setSelection(start, end);
      this.noteSelected = this.selection();
    }

    // Whether a range takes the whole note, hidden syntax included. The text of the only
    // block is just that text, unless Select all took it: replacing it keeps the block.
    coversNote({start, end}) {
      if (start === end) return false;
      const all = this.noteSelected;
      if (all?.start === start && all.end === end) return true;
      if (this.offsets.locate(start).line === this.offsets.locate(end).line) return false;
      const bounds = this.visibleBounds();
      return start <= bounds.start && end >= bounds.end;
    }

    // The source range covered by a visible selection. Collapsed caret
    // positions use boundary offsets; ranges use exact visible characters.
    visibleSourceRange(start, end) {
      ({start, end} = global.VylkZenNavigation.trimRange(this, start, end));
      const first = this.visibleLocation(start);
      const last = this.visibleLocation(end);
      const line = this.lines[first.line];
      const base = this.offsets.prefix(first.line);
      const leading = inline.charRange(line.element, first.visible);
      let from =
        start === end
          ? this.collapsedSource(first)
          : base + (leading?.start ?? inline.sourceFromVisible(line.element, first.visible));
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
      if (start !== end) {
        // A range that ends at a block's first visible character does not
        // include the hidden structure before it (a callout marker, a fence
        // opener, a section tag); deleting that structure would corrupt the
        // block the person is selecting up to.
        if (last.visible === 0) {
          let hidden = last.line;
          while (hidden > 0 && this.hiddenLine(hidden - 1)) hidden--;
          to = Math.min(to, this.offsets.prefix(hidden));
        }
        // Beside a divider the empty line stays.
        if (this.isGap(last.line)) to = this.lineEnd(last.line - 1);
        if (this.isGap(first.line)) from = this.offsets.prefix(first.line + 1);
        return this.tableSourceRange({start: from, end: Math.max(from, to)}, first, last);
      }
      return {start: from, end: Math.max(from, to)};
    }

    // A collapsed caret at a wrapper boundary keeps the source offset the DOM
    // caret names. Only a caret strictly inside hidden syntax snaps to the
    // visible boundary.
    collapsedSource(location) {
      const line = this.lines[location.line];
      const base = this.offsets.prefix(location.line);
      const hidden = line.state.syntax.some(
        (run) => location.offset > run.from && location.offset < run.to,
      );
      if (hidden) return base + inline.sourceFromVisible(line.element, location.visible);
      return base + location.offset;
    }

    // A range that crosses a table's edge, or covers it from its first cell to
    // its last, takes the whole table with its row syntax (`|` and padding).
    // Part of a table is no table: a copy would lose it and a delete would
    // leave stray pipes. A range that only touches the edge takes none of it.
    tableSourceRange(range, first, last) {
      const tableAt = ({line}) => {
        const {table} = this.lines[line].block;
        return table ? this.tableRange(table.anchor) : null;
      };
      const length = (line) => inline.visibleLength(this.lines[line].element);
      const from = tableAt(first);
      const to = tableAt(last);
      let {start, end} = range;
      const atStart = from && first.line === from.header && first.visible === 0;
      // The rows under the last one, column widths, are never a caret's line.
      const lastRow = (table) => table.rows.at(-1) ?? table.header;
      const atEnd = to && last.line === lastRow(to) && last.visible === length(last.line);
      if (from && from.header === to?.header) {
        if (atStart && atEnd) {
          start = this.offsets.prefix(from.header);
          end = Math.max(end, this.lineEnd(from.end));
        }
        return {start, end};
      }
      if (from) {
        const none = first.line === lastRow(from) && first.visible === length(first.line);
        start = none ? this.lineEnd(from.end) : this.offsets.prefix(from.header);
      }
      if (to && !(last.line === to.header && last.visible === 0))
        end = Math.max(end, this.lineEnd(to.end));
      return {start, end: Math.max(start, end)};
    }

    caretRect() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount || !this.element.contains(selection.focusNode)) return null;
      return this.rectAt(selection.focusNode, selection.focusOffset);
    }

    rectAt(node, offset) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const [caret] = range.getClientRects?.() || [];
      if (caret) return caret;
      // Before a line break Chrome gives no box for a caret, only for the break.
      if (node.data?.[offset] === '\n') range.setEnd(node, offset + 1);
      const lineElement = inline.closest(node, '[data-zen-line]');
      return range.getClientRects?.()[0] || lineElement?.getBoundingClientRect() || null;
    }

    cancelTypingAnchor() {
      if (this.typingAnchorFrame != null) global.cancelAnimationFrame(this.typingAnchorFrame);
      this.typingAnchorFrame = null;
    }

    // After typing or a jump, scrolls just enough to show the caret's line, clear
    // of the scroll padding, so each new line scrolls by exactly one line.
    scheduleTypingAnchor() {
      if (this.typingAnchorFrame !== null) return;
      this.typingAnchorFrame = global.requestAnimationFrame(() => {
        this.typingAnchorFrame = null;
        if (!this.active || document.activeElement !== this.element) return;
        const rect = this.caretRect();
        if (!rect) return;
        const style = global.getComputedStyle(this.element);
        const box = this.element.getBoundingClientRect();
        const top = box.top + (Number.parseFloat(style.scrollPaddingTop) || 0);
        const bottom = box.bottom - (Number.parseFloat(style.scrollPaddingBottom) || 0);
        if (rect.bottom - bottom > 1) this.element.scrollTop += rect.bottom - bottom;
        else if (top - rect.top > 1) this.element.scrollTop -= top - rect.top;
      });
    }

    ensureSelectionVisible() {
      this.scheduleTypingAnchor();
    }

    visibleTextBetween(start, end) {
      const first = this.visibleLocation(start);
      const last = this.visibleLocation(end);
      if (first.line === last.line)
        return inline
          .visibleText(this.lines[first.line].element)
          .slice(first.visible, last.visible);
      const parts = [inline.visibleText(this.lines[first.line].element).slice(first.visible)];
      for (let index = first.line + 1; index < last.line; index++)
        parts.push(inline.visibleText(this.lines[index].element));
      parts.push(inline.visibleText(this.lines[last.line].element).slice(0, last.visible));
      return parts.join('\n');
    }

    // Offset just past line `index`'s text.
    lineEnd(index) {
      return this.offsets.prefix(index) + this.lines[index].text.length;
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
      const {inputType = 'insertText', record = true, group = null, draft = false} = options;
      this.clearNodeSelection();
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
      // Whole lines taken out leave the line after them as it is.
      const whole = !last.offset && (replacement ? replacement.endsWith('\n') : !first.offset);
      const below = record ? this.rowBelow(last.line - (whole ? 1 : 0)) : null;
      if (record) this.noteLead(first.line);
      if (this.words !== null) {
        const count = global.VylkZenOverlays.countWords;
        for (const line of oldLines) this.words -= count(line.text);
        for (const text of nextTexts) this.words += count(text);
      }
      const caret = safeStart + replacement.length;
      const oldType = oldLines[0].block.type;
      const countChanged = nextTexts.length !== oldLines.length;
      if (countChanged) {
        let previous = this.lines[first.line - 1];
        const after = this.lines[first.line + oldLines.length]?.text;
        const newLines = nextTexts.map((text, index) => {
          previous = this.createLine(
            text,
            first.line + index,
            previous?.fence.next,
            previous?.block,
            previous?.details,
            index + 1 < nextTexts.length ? nextTexts[index + 1] : after,
            previous?.table,
            previous?.math,
          );
          return previous;
        });
        // Detach replaced elements, with what grouping nested in them, so no
        // stale node survives the regroup.
        for (const line of oldLines) line.element.remove();
        this.lines.splice(first.line, oldLines.length, ...newLines);
        const moved = first.line + newLines.length;
        const shift = doc.lineShift(
          first.line + oldLines.length,
          newLines.length - oldLines.length,
        );
        for (let index = moved; index < this.lines.length; index++) {
          const line = this.lines[index];
          line.index = index;
          shift(line);
        }
        // `through` keeps the first line after the new block, so an unchanged line
        // before it does not end the walk before that line is checked.
        this.refresh({
          from: first.line,
          through: moved,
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
      if (record && countChanged)
        this.noteListEdit(first.line, first.line + nextTexts.length - 1, oldLines);
      if (below?.line === oldLines.at(-1))
        below.line = this.lines[first.line + nextTexts.length - 1];
      if (below) this.noteBelow(below);
      // A transform is its own undo step, not part of the preceding typing run.
      const newType = this.lines[first.line].block.type;
      const plainTypes = ['paragraph', 'blank'];
      const transform =
        countChanged ||
        (oldType !== newType && !(plainTypes.includes(oldType) && plainTypes.includes(newType)));
      if (transform) this.typingGroup = null;
      if (!draft) this.emitInput(inputType, replacement);
      this.scheduleTypingAnchor();
      this.slash?.sync();
      this.mention?.sync(inputType);
    }

    replaceSelection(inserted, inputType = 'insertText') {
      const selection = this.selection();
      this.replaceVisibleRange(selection.start, selection.end, inserted, {inputType});
    }

    // Edits are expressed in visible offsets, then converted to source ranges.
    // `visibleEdit` closes and reopens wrappers a line break splits.
    // The image whose caption holds the range, or null.
    captionAt(start, end = start) {
      return (
        this.inlineSpans(start).find(
          (span) =>
            span.kind === 'image' &&
            span.contentStart < span.contentEnd &&
            start >= span.contentStart &&
            end <= span.contentEnd,
        ) || null
      );
    }

    replaceVisibleRange(start, end, inserted, options = {}) {
      // Replacing the whole note starts a new document instead of keeping the
      // first block's hidden prefix.
      if (this.coversNote({start, end})) {
        this.replaceRange(0, this.length, inserted, options);
        return {start: 0, end: this.length, inserted, caret: inserted.length};
      }
      ({start, end} = global.VylkZenNavigation.trimRange(this, start, end));
      const range = this.joinedRange(this.visibleSourceRange(start, end), end, inserted);
      // A caption is one line of plain text, where a bracket would end it.
      if (inserted && this.captionAt(range.start, range.end))
        inserted = inserted.replace(/\s*\n\s*/g, ' ').replace(/[\\[\]]/g, '\\$&');
      range.start = this.wholeSection(range);
      const sections = start === end ? null : this.cutSections(range);
      const spans = this.inlineSpans(range.start, range.end);
      const change = inline.visibleEdit(
        (from, to) => this.textBetween(from, to),
        range.start,
        range.end,
        inserted,
        spans,
      );
      const {text: fence, opener, held} = this.cutFence(range);
      if (sections) this.replaceAcrossSections(change, sections, options);
      else this.replaceRange(change.start, change.end, change.inserted + fence, options);
      if (held) {
        const {line} = this.offsets.locate(change.start + change.inserted.length + fence.length);
        this.below = {line: this.lines[opener ? line - 1 : line], held};
      }
      this.setSelection(change.caret);
      const {active, caret: offset} = change;
      if (active) this.pendingFormats = {caret: this.selection().start, offset, active, raw: true};
      else this.keepPlace(offset);
      return change;
    }

    // A range over several lines that ends where a block's text starts joins that
    // text to what is left before it. The block's own prefix (`- `, `## `) goes
    // with the range, or it would show as text. A block with rows of syntax
    // cannot be joined, so the blank line before it stays.
    joinedRange(range, end, inserted) {
      const first = this.offsets.locate(range.start);
      const last = this.visibleLocation(end);
      // Code whose text goes to its end goes whole.
      const close = this.lines[last.line + 1];
      if (close?.fence.kind === 'close' && range.end === this.lineEnd(last.line)) {
        if (this.codeBlock(last.line).open > first.line)
          return {...range, end: this.lineEnd(close.index)};
      }
      // Nothing joins a table: a range from its end starts at the text below it.
      const {table} = this.lines[first.line].block;
      if (table && range.start === this.lineEnd(first.line) && first.line < last.line) {
        let below = first.line + 1;
        while (below < last.line && doc.emptyRow(this.lines[below])) below++;
        const whole = this.hiddenLine(below) || this.lines[below].block.type === 'divider';
        const start = whole ? this.offsets.prefix(below) : this.sourceForVisible(below, 0);
        return this.joinedRange({start, end: Math.max(start, range.end)}, end, inserted);
      }
      if (first.line >= last.line || this.isGap(last.line)) return range;
      // Whole lines removed: the next block keeps its form.
      if (!first.offset && !inserted && !last.visible) return range;
      // What is left or typed in place of a divider or table stays in its item and quotes.
      const frame = this.frameBelow(first.line);
      if (first.offset < frame.length && this.lines[first.line].text.startsWith(frame))
        range = {...range, start: range.start + frame.length - first.offset};
      if (last.visible) return range;
      const {block} = this.lines[last.line];
      if (block.table && last.line > this.tableRange(block.table.anchor).header) return range;
      let top = last.line;
      while (this.hiddenLine(top - 1) && top - 1 > first.line) top--;
      const rows = top < last.line || ['table', 'divider', 'details-summary'].includes(block.type);
      if (!rows) {
        const prefix = (block.prefix?.length || 0) + (block.inner?.prefix.length || 0);
        return {...range, end: this.offsets.prefix(last.line) + prefix};
      }
      while (top - 1 > first.line && !this.lines[top - 1].text.trim()) top--;
      return {...range, end: Math.max(range.start, this.lineEnd(top - 1))};
    }

    // The fences to write for a code block or formula a range covers in part, whether they
    // end with an opener, and the items the rest of the range's last line is in.
    // Without it the rest of the note would turn into code, or out of it.
    cutFence({start, end}) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const inside = (index) => this.lines[index].fence.kind === 'inside';
      const nearest = (index, step, kind) => {
        while (this.lines[index] && this.lines[index].fence.kind !== kind) index += step;
        return this.lines[index];
      };
      if (first === last) return {text: ''};
      const closer = inside(first) && nearest(first, 1, 'close');
      const opener = inside(last) && nearest(last, -1, 'open');
      const closes = closer && closer.index < last;
      const opens = opener && opener.index > first;
      if (!closes && !opens) return {text: ''};
      // What is left of the last line stays in its quotes and item.
      const rest = this.lines[last];
      const frame = opens ? doc.codePrefix(rest.fence.next) : doc.holder(rest.block);
      const gap = this.sameBox(first, last) ? frame.trimEnd() : '';
      const rows = [''];
      if (closes) rows.push(closer.text);
      const next = this.lines[last + 1];
      if (!opens && next && end === this.lineEnd(last)) {
        if (!doc.emptyRow(next)) rows.push(gap);
        return {text: rows.join('\n')};
      }
      rows.push(gap);
      if (opens) rows.push(opener.text);
      const {levels: held} = (opens ? opener : rest).block;
      // A line that stays whole has its frame.
      const lead = end > this.offsets.prefix(last) ? frame : '';
      return {text: [...rows, lead].join('\n'), opener: opens, held};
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
  }

  global.VylkZenInput?.attach(ZenEditor.prototype, {changedRange, doc, inline});
  global.VylkZenClipboard?.attach(ZenEditor.prototype, {
    doc,
    inline,
    links: global.VylkMarkdownLinks,
    table: global.VylkZenTableModel,
  });
  global.VylkZenHistory?.attach(ZenEditor.prototype);
  global.VylkZenMath?.attach(ZenEditor.prototype);
  global.VylkZenFormat?.attach(ZenEditor.prototype, {doc, inline, changedRange});
  global.VylkZenBlocks?.attach(ZenEditor.prototype, {
    doc,
    inline,
    graphemeBoundary,
    table: global.VylkZenTableModel,
  });
  global.VylkZenDelete?.attach(ZenEditor.prototype, {doc, inline, graphemeBoundary});
  global.VylkZenLists?.attach(ZenEditor.prototype, {doc});
  global.VylkZenBlockActions?.attach(ZenEditor.prototype, {doc, inline});
  global.VylkZenTable?.attach(ZenEditor.prototype);
  global.VylkZenEditor = ZenEditor;
})(typeof window !== 'undefined' ? window : globalThis);
