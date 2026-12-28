(function (global) {
  'use strict';

  const navigation = global.VylkZenNavigation;
  const {overlaps, unitRange} = navigation;

  const outlined = new Set(['table', 'math-open', 'divider']);

  const plainTypes = new Set([
    'paragraph',
    'heading',
    'bullet',
    'ordered',
    'todo',
    'quote',
    'code',
  ]);

  // Selecting a block that is not text, such as a divider or a table, as a whole.
  class BlockSelection {
    // A structural block can be selected as a node, so Delete or Backspace can
    // remove it without the caret ever sitting inside its hidden syntax.
    selectNodeUnit(unit, {quiet = false} = {}) {
      if (!unit) return false;
      const label = navigation.selectableLabel(this, unit) || unit.label || 'Block';
      const boxes = navigation.units(this).filter((box) => overlaps(box, unit));
      const inside = boxes.length === 1 && boxes[0].last - boxes[0].first > unit.last - unit.first;
      const elements = (inside ? navigation.stops(this) : boxes)
        .filter((box) => box.element && overlaps(box, unit))
        .map((box) => box.element);
      this.clearNodeSelection();
      this.nodeSelection = {
        first: unit.first,
        last: unit.last,
        ...unitRange(this, unit),
        label,
        elements,
      };
      for (const element of elements) element.classList.add('is-node-selected');
      if (!quiet) this.announce(`${label} selected`);
      return true;
    }

    clearNodeSelection() {
      const current = this.nodeSelection;
      if (!current) return;
      this.nodeSelection = null;
      for (const element of current.elements) element.classList.remove('is-node-selected');
    }

    deleteNodeSelection() {
      const state = this.nodeSelection;
      if (!state) return false;
      this.clearNodeSelection();
      if (state.inline) {
        this.replaceRange(state.start, state.end, '', {inputType: 'deleteContentBackward'});
        this.setSelection(state.start);
        this.announce(`${state.label} removed`);
      } else this.removeUnit(state, `${state.label} removed`);
      return true;
    }

    // Structural blocks wholly inside a range get the same outline as a node
    // selection, so a shift selection that crosses a divider, formula or table
    // reads as one object. The class is visual only.
    syncRangeSelection() {
      // Typing keeps a collapsed selection; skip the offset mapping there.
      if (!this.rangeSelection?.length && global.getSelection?.()?.isCollapsed !== false) return;
      const selection = this.selection();
      const wanted = [];
      if (selection.start !== selection.end) {
        const from = this.visibleLocation(selection.start).line;
        const to = this.visibleLocation(selection.end).line;
        for (const unit of navigation.stops(this)) {
          if (unit.last < from) continue;
          if (unit.first > to) break;
          if (!outlined.has(this.lines[unit.first]?.block.type)) continue;
          let {start, end} = navigation.sourceRange(this, unit.first, unit.last);
          // A table's row pipes are hidden, so its edges are the first and last cells.
          const first = this.lines[unit.first].state?.cells?.[0];
          const last = this.lines[unit.last].state?.cells?.at(-1);
          if (first) start = this.offsets.prefix(unit.first) + first.start;
          if (last) end = this.offsets.prefix(unit.last) + last.end;
          // An edit takes the whole of a table whose edge the range crosses.
          const crosses =
            first &&
            selection.start < end &&
            selection.end > start &&
            (selection.start < start || selection.end > end);
          if (crosses || (selection.start <= start && selection.end >= end))
            wanted.push(unit.element);
        }
        const native = global.getSelection();
        for (const formula of this.element.querySelectorAll('.zen-md-math'))
          if (native.containsNode?.(formula, true)) wanted.push(formula);
        for (const image of this.element.querySelectorAll('.zen-image'))
          if (native.containsNode?.(image.nextElementSibling)) wanted.push(image);
      }
      for (const element of this.rangeSelection || [])
        if (!wanted.includes(element)) element.classList.remove('is-range-selected');
      for (const element of wanted) element.classList.add('is-range-selected');
      this.rangeSelection = wanted;
    }

    clearRangeSelection() {
      for (const element of this.rangeSelection || [])
        element.classList.remove('is-range-selected');
      this.rangeSelection = [];
    }

    // The nearest node-selectable block on one side, looking past the blank
    // line that usually separates blocks. `separated` tells the caller whether
    // a blank line was crossed.
    structuralUnit(direction) {
      const line = this.visibleLocation(this.selection().start).line;
      // Plain text never selects as a node; skip the unit lookup on that common path.
      let probe = line + direction;
      while (this.spacingRow(probe, line)) probe += direction;
      const near = this.lines[probe];
      const plain =
        near?.fence.kind === 'none' && plainTypes.has(near.block.type) && !near.block.callout;
      if (!near || (plain && !this.hiddenLine(probe))) return null;
      // In an item or a quote its tables, code and dividers are blocks of their own.
      const stop = (index) => navigation.stopForLine(this, index);
      const quoted = (index) => this.lines[index].block.quotes > 0;
      const current = stop(line) || {first: line, last: line};
      if (line !== (direction < 0 ? current.first : current.last)) return null;
      let separated = false;
      for (
        let cursor = direction < 0 ? current.first - 1 : current.last + 1;
        cursor >= 0 && cursor < this.lines.length;
        cursor += direction
      ) {
        const block = this.lines[cursor].block;
        if (this.spacingRow(cursor, line)) {
          separated = true;
          continue;
        }
        const closer = direction < 0 && block.type === 'details-close';
        if (!closer && this.hiddenLine(cursor)) continue;
        const unit = closer
          ? navigation.sectionUnit(this, block.details?.anchor)
          : quoted(cursor) && (!block.callout || this.sameBox(cursor, line))
            ? stop(cursor)
            : this.blockUnitAt(cursor);
        if (!unit || overlaps(unit, current)) return null;
        if (!closer && !navigation.selectableLabel(this, unit)) return null;
        return {unit, separated};
      }
      return null;
    }
  }

  global.VylkZenEditor.add(BlockSelection);
})(typeof window !== 'undefined' ? window : globalThis);
