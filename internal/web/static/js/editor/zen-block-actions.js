(function (global) {
  'use strict';

  let helpers = null;
  const navigation = () => global.VylkZenNavigation;
  const unitRange = (editor, unit) => navigation().sourceRange(editor, unit.first, unit.last);
  const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;
  // Blocks that show their own type picker or triangle instead of the block menu.
  const ownChrome = new Set(['callout', 'details-summary', 'details-open']);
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

  function caretUnit(editor) {
    return editor.blockUnitAt(editor.visibleLocation(editor.selection().start).line);
  }

  // Removing a block also removes one neighbouring blank separator, so the
  // blocks on each side keep a single empty line between them.
  function removalRange(editor, unit, range) {
    const separated = unit.first > 0 && editor.lines[unit.first - 1]?.text === '';
    const start = separated && unit.first >= 2 ? range.start - 2 : range.start;
    const before = editor.lines[separated ? unit.first - 2 : unit.first - 1];
    const after = editor.lines[unit.last + 1];
    const replacement = !separated && before?.text.trim() && after?.text.trim() ? '\n' : '';
    return {start, end: range.end, replacement};
  }

  // Block moves, duplication and deletion, and node selection of structural
  // blocks. `attach` copies these onto the editor prototype.
  class BlockActions {
    blockUnitAt(index) {
      return navigation().blockUnitForLine(this, index);
    }

    blockUnits() {
      return navigation().blockUnits(this);
    }

    // Moves `moving` next to `target` through the shared Markdown mover, as one
    // local edit. `within` keeps the caret's place in the block.
    moveUnit(moving, target, place, within = 0) {
      const list = this.blockUnits();
      const entries = list.map((unit) => ({
        ...unitRange(this, unit),
        kind: 'block',
        scope: 'rich',
        indent: 0,
        parent: null,
      }));
      const change = global.VylkInteractive?.moveMarkdownUnit(
        this.value,
        entries,
        unitRange(this, moving).start,
        'rich',
        unitRange(this, target).start,
        'rich',
        place,
      );
      if (!change) return false;
      const diff = helpers.doc.changedRange(this.value, change.source);
      this.replaceRange(diff.start, diff.end, diff.inserted, {inputType: 'insertReplacementText'});
      this.setSelection(change.destination + Math.max(0, Math.min(change.length ?? 0, within)));
      this.announce(`Moved ${moving.label || 'block'}`);
      return true;
    }

    // A hand-written section may run to the end of the note without
    // `</details>`. Moving or copying blocks next to it needs the closer, so it
    // is written first and folded into the action's undo step.
    withClosedSections(unit, action) {
      const open = this.lines.at(-1)?.details?.stack?.length || 0;
      if (!open) return action(unit || caretUnit(this));
      const before = this.value;
      const selection = this.selection();
      const closers = Array(open).fill('</details>').join('\n');
      // An empty last line takes the first closer instead of keeping a blank.
      const inserted = before === '' || before.endsWith('\n') ? closers : `\n${closers}`;
      this.replaceRange(before.length, before.length, inserted, {record: false});
      this.setSelection(selection.start, selection.end);
      const done = action(unit ? this.blockUnitAt(unit.first) : caretUnit(this));
      if (!done) {
        this.replaceRange(before.length, this.length, '', {record: false});
        this.setSelection(selection.start, selection.end);
        return done;
      }
      const diff = helpers.doc.changedRange(before, this.value);
      Object.assign(this.history.at(-1), {
        start: diff.start,
        removed: before.slice(diff.start, diff.end),
        inserted: diff.inserted,
        selectionBefore: selection,
      });
      return done;
    }

    // The neighbour never overlaps the moving range, so a section cannot land
    // inside itself.
    moveBlock(direction, unit = null) {
      const start = this.selection().start;
      return this.withClosedSections(unit, (moving) => {
        if (!moving) return false;
        const list = this.blockUnits();
        const target =
          direction < 0
            ? list.findLast((candidate) => candidate.last < moving.first)
            : list.find((candidate) => candidate.first > moving.last);
        if (!target) return false;
        const range = unitRange(this, moving);
        const within = unit ? 0 : Math.min(range.end - range.start, start - range.start);
        return this.moveUnit(moving, target, direction < 0 ? 'before' : 'after', within);
      });
    }

    duplicateBlock(unit = null) {
      const start = this.selection().start;
      return this.withClosedSections(unit, (source) => {
        if (!source) return false;
        const range = unitRange(this, source);
        const chunk = this.value.slice(range.start, range.end);
        if (!chunk) return false;
        const within = Math.max(0, Math.min(chunk.length, start - range.start));
        this.replaceRange(range.end, range.end, `\n\n${chunk}`, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(range.end + 2 + within);
        this.announce(`Duplicated ${source.label || 'block'}`);
        return true;
      });
    }

    deleteBlock(unit = null) {
      const source = unit || caretUnit(this);
      if (!source) return false;
      this.removeUnit(source, unitRange(this, source), `Deleted ${source.label || 'block'}`);
      return true;
    }

    removeUnit(unit, range, message) {
      const removal = removalRange(this, unit, range);
      this.replaceRange(removal.start, removal.end, removal.replacement, {
        inputType: 'deleteContentBackward',
      });
      this.setSelection(removal.start);
      this.announce(message);
    }

    blockMenuAction(action, unit = null) {
      const run = {
        'move-up': () => this.moveBlock(-1, unit),
        'move-down': () => this.moveBlock(1, unit),
        duplicate: () => this.duplicateBlock(unit),
        delete: () => this.deleteBlock(unit),
      }[action];
      return run ? run() : false;
    }

    openBlockMenu(trigger = null, line = null) {
      const unit = this.blockUnitAt(line ?? this.visibleLocation(this.selection().start).line);
      if (!unit || ownChrome.has(this.lines[unit.first]?.block.type)) return false;
      this.blockMenu?.open(unit, trigger);
      return true;
    }

    announce(text) {
      if (!this.announcer) {
        const doc = this.element.ownerDocument;
        this.announcer = Object.assign(doc.createElement('div'), {className: 'sr-only'});
        this.announcer.setAttribute('aria-live', 'polite');
        this.announcer.setAttribute('aria-atomic', 'true');
        (this.element.parentElement || doc.body).append(this.announcer);
      }
      this.announcer.textContent = text;
    }

    // A structural block can be selected as a node, so Delete or Backspace can
    // remove it without the caret ever sitting inside its hidden syntax.
    selectNodeUnit(unit, {quiet = false} = {}) {
      if (!unit) return false;
      const label = navigation().selectableLabel(this, unit) || unit.label || 'Block';
      const elements = navigation()
        .units(this)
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
      this.removeUnit(state, state, `${state.label} removed`);
      return true;
    }

    replaceNodeSelection(text, inputType = 'insertText') {
      const state = this.nodeSelection;
      if (!state) return false;
      this.clearNodeSelection();
      this.replaceRange(state.start, state.end, text, {inputType});
      this.setSelection(state.start + text.length);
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
        for (const unit of navigation().units(this)) {
          if (unit.last < from) continue;
          if (unit.first > to) break;
          if (!outlined.has(this.lines[unit.first]?.block.type)) continue;
          let {start, end} = navigation().sourceRange(this, unit.first, unit.last);
          // A table's row pipes are hidden, so its edges are the first and last cells.
          const first = this.lines[unit.first].state?.cells?.[0];
          const last = this.lines[unit.last].state?.cells?.at(-1);
          if (first) start = this.offsets.prefix(unit.first) + first.start;
          if (last) end = this.offsets.prefix(unit.last) + last.end;
          if (selection.start <= start && selection.end >= end) wanted.push(unit.element);
        }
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
      while (this.lines[probe]?.block.type === 'blank') probe += direction;
      const near = this.lines[probe]?.block;
      if (!near || (plainTypes.has(near.type) && !near.callout && !this.hiddenLine(probe)))
        return null;
      const current = this.blockUnitAt(line) || {first: line, last: line};
      if (line !== (direction < 0 ? current.first : current.last)) return null;
      let separated = false;
      for (
        let cursor = direction < 0 ? current.first - 1 : current.last + 1;
        cursor >= 0 && cursor < this.lines.length;
        cursor += direction
      ) {
        const block = this.lines[cursor].block;
        if (block.type === 'blank') {
          separated = true;
          continue;
        }
        const closer = direction < 0 && block.type === 'details-close';
        if (!closer && this.hiddenLine(cursor)) continue;
        const unit = closer
          ? navigation().sectionUnit(this, block.details?.anchor)
          : this.blockUnitAt(cursor);
        if (!unit || overlaps(unit, current)) return null;
        if (!closer && !navigation().selectableLabel(this, unit)) return null;
        return {unit, separated};
      }
      return null;
    }
  }

  global.VylkZenBlockActions = {
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(BlockActions.prototype))
        if (name !== 'constructor') prototype[name] = BlockActions.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
