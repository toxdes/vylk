(function (global) {
  'use strict';

  const places = global.VylkZenPlaces;
  const inline = global.VylkZenInline;
  const navigation = global.VylkZenNavigation;

  const collapsed = () => global.getSelection?.()?.isCollapsed !== false;

  // What a click on a part of a line does, by the first part that is found.
  const parts = [
    ['[data-zen-math-preview]', 'clickFormula'],
    ['[data-zen-callout-picker]', 'clickCallout'],
    ['[data-zen-details-toggle]', 'clickSection'],
    ['.zen-todo-checkbox', 'clickTodo'],
    ['.zen-md-link', 'clickLink'],
  ];

  // Clicks in the note, and selecting with the pointer.
  class Click {
    onPointerDown(event) {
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
      else this.resetTableRange();
      if (event.button === 0 && event.isPrimary !== false) this.pointerSelecting = true;
    }

    onClick(event) {
      this.selectionGoalX = null;
      this.escaped = false;
      this.typedIndent = null;
      this.touch();
      if (this.onClickTable(event)) {
        this.clearNodeSelection();
        return;
      }
      if (this.clickBeside(event)) return;
      if (event.detail >= 3 && this.clickThrice(event)) return;
      const at = (selector) => event.target.closest?.(selector);
      const frame = at('.zen-image');
      if (frame && this.selectImage(frame)) {
        const file = frame.querySelector('.zen-md-link');
        if (file) this.clickLink(this.lineAt(file), file, event);
        return;
      }
      const divider = at('.zen-block-divider');
      if (divider) {
        const line = this.lineAt(divider);
        const unit = line && this.blockUnitAt(line.index);
        if (unit) this.selectNodeUnit(unit);
        return;
      }
      this.clearNodeSelection();
      this.syncPicture();
      if (this.openPressedFormula()) return;
      for (const [selector, click] of parts) {
        const part = at(selector);
        if (!part) continue;
        const line = this.lineAt(part);
        if (line) this[click](line, part, event);
        return;
      }
    }

    // A click in the empty space above or below the note goes to its first or last
    // line, or starts a paragraph beside a block that is not text. Returns whether it
    // was one.
    clickBeside(event) {
      if (event.target !== this.element || !collapsed()) return false;
      const first = this.nearestVisibleLine(0, 1);
      const last = this.nearestVisibleLine(this.lines.length - 1, -1);
      const rect = (index) => this.lines[index]?.element.getBoundingClientRect?.();
      const above = event.clientY < rect(first)?.top;
      if (!above && !(rect(last)?.height && event.clientY > rect(last).bottom)) return false;
      const [index, direction] = above ? [first, -1] : [last, 1];
      const {closedBlock, filledLine} = navigation;
      const line = this.lines[index];
      const edge = filledLine(this, above ? 0 : this.lines.length - 1, -direction);
      if (closedBlock(this, edge) || places.isList(line.block.type)) this.startParagraph(direction);
      else
        this.setSelection(
          this.sourceForVisible(index, above ? 0 : inline.visibleLength(line.element)),
        );
      event.preventDefault?.();
      return true;
    }

    // A triple click selects one paragraph's text, not the start of the next.
    clickThrice({target, detail}) {
      if (this.selectCaption(target)) return true;
      const line = detail === 3 && this.lineAt(target);
      if (!line || line.block.type === 'table' || this.hiddenLine(line.index)) return false;
      this.setSelection(
        this.sourceForVisible(line.index, 0),
        this.sourceForVisible(line.index, inline.visibleLength(line.element)),
      );
      return true;
    }

    // A drag that selected rendered formula text keeps its selection.
    clickFormula(line) {
      if (line.block.type !== 'math-open' || !collapsed()) return;
      const next = this.nearestVisibleLine(line.index + 1, 1);
      if (next >= 0) this.setSelection(this.offsets.prefix(next));
    }

    clickCallout(line, picker) {
      this.callout?.toggle(line, picker);
    }

    clickSection(line) {
      this.toggleDetails(line);
      // A press that also focused the editor leaves the caret in this title, not at
      // whatever offset focus restored.
      if (!this.focusedBeforePress) this.setSelection(this.titleEnd(line.index));
    }

    clickTodo(line) {
      this.toggleTodo(line);
    }

    // A click in a link puts the caret there, as in other text. A file asks the app for its
    // menu instead, or to open it with Ctrl or Cmd, and a tapped link for its actions: a
    // finger can't point at it.
    clickLink(line, link, event) {
      const file = global.VylkAssetView?.hasMenu(link);
      const open = event.ctrlKey || event.metaKey;
      if (!file && open) return;
      event.preventDefault();
      if (!file && !this.touched) return;
      const place = this.linkPlace(line, link);
      if (!place) return;
      const detail = {link, open, ...place};
      this.element.dispatchEvent(
        new global.CustomEvent(file ? 'zen-file-click' : 'zen-link-tap', {bubbles: true, detail}),
      );
    }

    // Where the Markdown of a link in `line` and its text are, and its address.
    linkPlace(line, link) {
      const anchors = [...line.element.querySelectorAll('.zen-md-link')];
      const entry = inline.links(line.element)[Math.max(0, anchors.indexOf(link))];
      if (!entry) return null;
      const base = this.offsets.prefix(line.index);
      return {
        href: entry.href,
        start: base + entry.start,
        end: base + entry.end,
        labelStart: base + entry.labelStart,
        labelEnd: base + entry.labelEnd,
      };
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
