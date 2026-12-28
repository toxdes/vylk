(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const navigation = global.VylkZenNavigation;

  // Clicks in the note, and selecting with the pointer.
  class Click {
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
        const {closedBlock, filledLine} = navigation;
        const beside = (index, direction) => {
          const line = this.lines[index];
          const edge = filledLine(this, direction < 0 ? 0 : this.lines.length - 1, -direction);
          if (closedBlock(this, edge) || doc.isList(line.block.type))
            this.startParagraph(direction);
          else
            this.setSelection(
              this.sourceForVisible(index, direction < 0 ? 0 : inline.visibleLength(line.element)),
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
          this.sourceForVisible(line.index, inline.visibleLength(line.element)),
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
        const entries = inline.links(line.element) || [];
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

    finishPointerSelection() {
      if (!this.pointerSelecting) return;
      this.pointerSelecting = false;
      navigation.leaveGaps(this);
      this.updateActiveLine();
    }

    flushPointerReveal() {
      this.pointerSelecting = false;
    }
  }

  global.VylkZenEditor.add(Click);
})(typeof window !== 'undefined' ? window : globalThis);
