(function (global) {
  'use strict';

  let helpers = null;
  const navigation = () => global.VylkZenNavigation;
  const unitRange = (editor, unit) => navigation().sourceRange(editor, unit.first, unit.last);
  const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;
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

  // The rendered images in a line, with their Markdown's offsets in the document.
  function lineImages(editor, index) {
    const element = editor.lines[index]?.element;
    if (!element) return [];
    const base = editor.offsets.prefix(index);
    return [...element.querySelectorAll('.zen-image')].map((frame) => ({
      frame,
      line: index,
      start: base + Number(frame.dataset.zenStart),
      end: base + Number(frame.dataset.zenEnd),
      body: base + Number(frame.dataset.zenBody),
    }));
  }

  // The image that is the whole of a line, which removes like a block.
  function soleImage(editor, index) {
    const images = lineImages(editor, index);
    if (images.length !== 1) return null;
    const base = editor.offsets.prefix(index);
    const {text} = editor.lines[index];
    const [image] = images;
    const alone = !text.slice(0, image.start - base).trim() && !text.slice(image.end - base).trim();
    return alone ? image : null;
  }

  // A list item acts on its own; other blocks act whole.
  function unitAtLine(editor, index) {
    return navigation().listItemUnit(editor, index) || editor.blockUnitAt(index);
  }

  function caretUnit(editor) {
    return unitAtLine(editor, editor.visibleLocation(editor.selection().start).line);
  }

  // An item that is its whole list acts as the list, so it moves past blocks.
  function wholeList(editor, unit) {
    if (!unit?.item) return unit;
    const list = editor.blockUnitAt(unit.first);
    return list && list.first === unit.first && list.last === unit.last ? list : unit;
  }

  function blockEntry(editor, unit) {
    return {
      ...unitRange(editor, unit),
      kind: 'block',
      scope: 'rich',
      indent: 0,
      parent: null,
      element: unit.element || editor.lines[unit.first].element,
      label: unit.label,
    };
  }

  // An item's box without the nested list inside it, so a drop aimed at a
  // nested item reaches that item.
  function ownLineRect(element) {
    const rect = element.getBoundingClientRect();
    const nested = element.querySelector(':scope > .zen-list-nested');
    if (!nested) return rect;
    const bottom = nested.getBoundingClientRect().top;
    return {top: rect.top, bottom, left: rect.left, right: rect.right, height: bottom - rect.top};
  }

  // The items of one list, in the shape the shared Markdown mover reads.
  function listEntries(editor, unit) {
    const range = unitRange(editor, unit);
    const lineAt = new Map();
    for (let index = unit.first; index <= unit.last; index++)
      lineAt.set(editor.offsets.prefix(index), index);
    const items = global.VylkInteractive.listItemRanges(
      editor.source.slice(range.start, range.end),
      range.start,
      `rich-list:${range.start}`,
    );
    return items.flatMap((item) => {
      const index = lineAt.get(item.start);
      const own = index === undefined ? null : navigation().listItemUnit(editor, index);
      if (!own) return [];
      // Nested items render inside their parent's element; keep only the outermost.
      const elements = [];
      for (let line = own.first; line <= own.last; line++) {
        const element = editor.lines[line].element;
        if (!editor.hiddenLine(line) && !elements.some((outer) => outer.contains(element)))
          elements.push(element);
      }
      return [
        {
          ...item,
          element: own.element,
          afterElement: editor.lines[own.last].element,
          rect: () => ownLineRect(own.element),
          dragElements: elements,
          shell: unit.element,
          label: own.label,
        },
      ];
    });
  }

  // Removing a block takes the smaller of the gaps beside it along, so its neighbours
  // stay as far apart as they were. Without a gap, only a picture's go together.
  function removalRange(editor, unit, range) {
    const blank = (index) => editor.lines[index]?.text.trim() === '';
    let first = unit.first;
    let last = unit.last;
    while (blank(first - 1)) first--;
    while (blank(last + 1)) last++;
    const after = editor.lines[last + 1];
    const start = first ? editor.lineEnd(first - 1) : 0;
    if (!after) return {start, end: range.end, replacement: ''};
    const end = editor.offsets.prefix(last + 1);
    if (!first) return {start, end, replacement: ''};
    const least = soleImage(editor, unit.first) ? 0 : 1;
    const gap = Math.max(least, unit.first - first, last - unit.last);
    return {start, end, replacement: '\n'.repeat(gap + 1)};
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

    // Drag entries: whole blocks, except that a list offers its items.
    blockEntries() {
      return this.blockUnits().flatMap((unit) => {
        if (unit.element?.classList?.contains('zen-list')) return listEntries(this, unit);
        const entry = blockEntry(this, unit);
        entry.dragElements = navigation()
          .units(this)
          .filter((box) => overlaps(box, unit) && box.element?.getBoundingClientRect?.().height)
          .map((box) => box.element);
        return [entry];
      });
    }

    listItemEntries(unit) {
      const entries = this.blockEntries();
      const start = this.offsets.prefix(unit.first);
      const entry = entries.find(
        (candidate) => candidate.kind === 'list-item' && candidate.start === start,
      );
      if (!entry) return null;
      const siblings = global.VylkInteractive.listSiblings(entries, entry);
      return {entries, entry, siblings, index: siblings.indexOf(entry)};
    }

    // Whether an item has a sibling to move past, for the block menu.
    listItemNeighbours(unit) {
      const found = this.listItemEntries(unit);
      if (!found) return {before: false, after: false};
      return {before: found.index > 0, after: found.index < found.siblings.length - 1};
    }

    // The neighbouring items of one list, or the blocks, that `range` covers:
    // `entries[from]` to `entries[to]`, out of `all` entries of that kind.
    coveredRun({start, end}) {
      const covers = (entries, all) => {
        const from = entries.findIndex((entry) => entry.start <= start && start <= entry.end);
        const to = entries.findLastIndex((entry) => entry.start <= end);
        return from >= 0 && end <= entries[to].end ? {all, entries, from, to} : null;
      };
      const item = navigation().listItemUnit(this, this.offsets.locate(start).line);
      const list = item && this.listItemEntries(item);
      for (let entry = list?.entry; entry;) {
        const {parent, scope} = entry;
        const run = covers(global.VylkInteractive.listSiblings(list.entries, entry), list.entries);
        const whole = parent === null && run?.from === 0 && run.to === run.entries.length - 1;
        if (run && !whole) return run;
        entry = list.entries.find((outer) => outer.start === parent && outer.scope === scope);
      }
      // Blocks inside a section are neighbours of each other, not of the section.
      const blocks = this.blockUnits().map((unit) => blockEntry(this, unit));
      const holds = (outer, entry) =>
        outer !== entry && outer.start <= entry.start && entry.end <= outer.end;
      const sections = blocks.filter((outer) => blocks.some((entry) => holds(outer, entry)));
      const sectionOf = (entry) => sections.findLast((outer) => holds(outer, entry)) || null;
      for (const section of [...sections.toReversed(), null]) {
        const level = blocks.filter((entry) => sectionOf(entry) === section);
        const run = covers(level, blocks);
        if (run) return {...run, section};
      }
      return null;
    }

    // The first or last blocks of a section step out of it.
    leaveSection({entries, from, to, section}, direction) {
      const {source} = this;
      const {start} = entries[from];
      const {end} = entries[to];
      const chunk = source.slice(start, end);
      const below = source.slice(end, section.end).replace(/^\n+/, '');
      const inside = source.slice(section.start, start) + below;
      const text = direction < 0 ? `${chunk}\n\n${inside}` : `${inside}\n\n${chunk}`;
      this.replaceRange(section.start, section.end, text, {inputType: 'insertReplacementText'});
      return direction < 0 ? section.start : section.start + text.length - chunk.length;
    }

    // A hand-written section may run to the end of the note without
    // `</details>`. Moving or copying blocks next to it needs the closer, so it
    // is written first and folded into the action's undo step.
    withClosedSections(unit, action) {
      const open = this.lines.at(-1)?.details?.stack?.length || 0;
      if (!open) return action(unit || caretUnit(this));
      const before = this.source;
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
      const diff = helpers.doc.changedRange(before, this.source);
      Object.assign(this.history.at(-1), {
        start: diff.start,
        removed: before.slice(diff.start, diff.end),
        inserted: diff.inserted,
        selectionBefore: selection,
      });
      return done;
    }

    // Puts the neighbour of a run on its other side. Returns where the run now starts.
    passNeighbour({all, entries, from, to}, neighbour, direction) {
      const top = entries[from];
      const edge = entries[direction < 0 ? to : from];
      const change = global.VylkInteractive.moveMarkdownUnit(
        this.source,
        all,
        neighbour.start,
        neighbour.scope,
        edge.start,
        edge.scope,
        direction < 0 ? 'after' : 'before',
      );
      if (!change) return null;
      const length = entries[to].end - top.start;
      const diff = helpers.doc.changedRange(this.source, change.source);
      this.replaceRange(diff.start, diff.end, diff.inserted, {inputType: 'insertReplacementText'});
      if (top.kind === 'list-item')
        return global.VylkInteractive.listSiblings(this.blockEntries(), top)[from + direction]
          .start;
      const {destination} = change;
      return direction < 0 ? destination - 2 - length : destination + change.length + 2;
    }

    // Moves the selected blocks or items, or `unit`, one step: the neighbour goes to
    // their other side, so they stay as they are and stay selected.
    moveBlock(direction, unit = null) {
      const {start, end, direction: selected} = this.selection();
      return this.withClosedSections(unit, (moving) => {
        const range = unit ? unitRange(this, moving) : {start, end};
        const run = this.coveredRun(range);
        if (!run) return false;
        const top = run.entries[run.from];
        const length = run.entries[run.to].end - top.start;
        const neighbour = run.entries[direction < 0 ? run.from - 1 : run.to + 1];
        let at = null;
        if (neighbour) at = this.passNeighbour(run, neighbour, direction);
        else if (run.section) at = this.leaveSection(run, direction);
        if (at === null) return false;
        const place = (offset) => at + Math.min(length, offset - top.start);
        if (unit) this.setSelection(at);
        else this.setSelection(place(start), place(end), selected);
        this.announce(run.from === run.to ? `Moved ${top.label || 'block'}` : 'Moved blocks');
        return true;
      });
    }

    duplicateBlock(unit = null) {
      const start = this.selection().start;
      return this.withClosedSections(unit, (source) => {
        if (!source) return false;
        const range = unitRange(this, source);
        const chunk = this.source.slice(range.start, range.end);
        if (!chunk) return false;
        const within = Math.max(0, Math.min(chunk.length, start - range.start));
        // An item's copy joins its list; a block's copy keeps a blank line between.
        const gap = source.item ? '\n' : '\n\n';
        this.replaceRange(range.end, range.end, `${gap}${chunk}`, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(range.end + gap.length + within);
        this.announce(`Duplicated ${source.label || 'block'}`);
        return true;
      });
    }

    deleteBlock(unit = null) {
      const source = wholeList(this, unit || caretUnit(this));
      if (!source) return false;
      if (source.item) {
        let {start, end} = unitRange(this, source);
        if (source.last + 1 < this.lines.length) end += 1;
        else start = Math.max(0, start - 1);
        this.replaceRange(start, end, '', {inputType: 'deleteContentBackward'});
        this.setSelection(Math.min(start, this.length));
        this.announce(`Deleted ${source.label}`);
        return true;
      }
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

    // Tab and Shift+Tab, for a phone and for the menu.
    indentUnit(unit, direction) {
      const at = this.offsets.prefix(unit.first);
      const {start, end, direction: way} = this.selection();
      const [from, to] = [start, end].map((offset) => this.visibleLocation(offset));
      if (!this.indent({start: at, end: at}, direction)) return false;
      const place = ({line, visible}) => this.sourceForVisible(line, visible);
      this.setSelection(place(from), place(to), way);
      return true;
    }

    blockMenuAction(action, unit = null) {
      const run = {
        'move-up': () => this.moveBlock(-1, unit),
        'move-down': () => this.moveBlock(1, unit),
        indent: () => this.indentUnit(unit, 1),
        outdent: () => this.indentUnit(unit, -1),
        duplicate: () => this.duplicateBlock(unit),
        delete: () => this.deleteBlock(unit),
      }[action];
      const done = run ? run() : false;
      this.settle();
      return done;
    }

    openBlockMenu(trigger = null, line = null) {
      const index = line ?? this.visibleLocation(this.selection().start).line;
      const unit = wholeList(this, unitAtLine(this, index));
      if (!unit) return false;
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

    // An image selects like a block, so Delete or Backspace removes it. An image
    // inside text removes alone; one that is its whole line removes the line.
    selectImage(frame) {
      const line = this.lineAt(frame);
      const image = line && lineImages(this, line.index).find((entry) => entry.frame === frame);
      if (!image) return false;
      const whole = soleImage(this, line.index)?.frame === frame;
      const range = whole ? unitRange(this, {first: line.index, last: line.index}) : image;
      this.clearNodeSelection();
      this.nodeSelection = {
        first: line.index,
        last: line.index,
        start: range.start,
        end: range.end,
        inline: !whole,
        image,
        label: 'Image',
        elements: [frame],
      };
      frame.classList.add('is-node-selected');
      const place = frame.nextElementSibling;
      if (!place.closest('.zen-table-cell')) {
        this.lastSelection = {start: image.body, end: image.body, direction: 'forward'};
        global.getSelection?.()?.collapse(place.firstChild, 1);
      }
      this.announce('Image selected');
      return true;
    }

    // Selects the whole caption that was pressed, without its image.
    selectCaption(target) {
      const caption = target.closest?.('.zen-md-image-alt');
      if (!caption) return false;
      this.clearNodeSelection();
      global.getSelection?.()?.selectAllChildren(caption);
      return true;
    }

    captionImage(frame, caption) {
      const line = this.lineAt(frame);
      const image = line && lineImages(this, line.index).find((entry) => entry.frame === frame);
      if (!image) return;
      const raw = this.textBetween(image.start, image.end);
      const inTable = line.block.type === 'table';
      const next = global.VylkAssetLinks.withCaption(raw, caption, inTable);
      this.replaceRange(image.start, image.end, next, {inputType: 'insertReplacementText'});
      this.setSelection(image.start);
    }

    // Where the block of a whole-line image starts, so dragging the image moves it. An image
    // sharing its line or block with other text doesn't drag.
    imageBlockStart(frame) {
      const line = this.lineAt(frame);
      if (!line || soleImage(this, line.index)?.frame !== frame) return null;
      const unit = this.blockUnitAt(line.index);
      return unit?.first === line.index && unit.last === line.index
        ? this.offsets.prefix(line.index)
        : null;
    }

    // The image right beside the caret.
    imageBeside(offset, direction) {
      const {line} = this.visibleLocation(offset);
      const edge = direction < 0 ? 'body' : 'start';
      return lineImages(this, line).find((image) => image[edge] === offset) || null;
    }

    // No caret can show at a picture, so a caret there goes to the text after it, or
    // else selects the picture. Opening a note selects nothing until the person does
    // something.
    syncPicture() {
      const selection = global.getSelection?.();
      if (!this.element.contains(selection?.focusNode)) return;
      const {closest} = helpers.inline;
      // Firefox puts a click beside a picture into its frame, or between the line's elements.
      const node = selection.focusNode.childNodes[selection.focusOffset] || selection.focusNode;
      const frame =
        selection.isCollapsed &&
        !closest(node, '.zen-table-cell') &&
        (closest(node, '.zen-image') || closest(node, '.zen-image-place')?.previousElementSibling);
      const selected = this.nodeSelection?.image;
      if (selected?.frame === frame || (!selected && !frame)) return;
      if (!frame) return this.clearNodeSelection();
      if (this.untouched) return;
      const image = lineImages(this, this.lineAt(frame).index).find((it) => it.frame === frame);
      if (!navigation().stepOffPicture(this, image, 1)) this.selectImage(frame);
    }

    // The image that is the whole of the nearest non-blank line on one side.
    imageLineBeside(index, direction) {
      let probe = index + direction;
      while (this.lines[probe]?.block.type === 'blank') probe += direction;
      return probe >= 0 && probe < this.lines.length ? soleImage(this, probe) : null;
    }

    // An image at the start of a line, which arrow keys stop on.
    leadingImage(index) {
      const [image] = lineImages(this, index);
      return image &&
        !this.lines[index].text.slice(0, image.start - this.offsets.prefix(index)).trim()
        ? image
        : null;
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
      } else this.removeUnit(state, state, `${state.label} removed`);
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
      while (this.lines[probe]?.block.type === 'blank') probe += direction;
      const near = this.lines[probe];
      const plain =
        near?.fence.kind === 'none' && plainTypes.has(near.block.type) && !near.block.callout;
      if (!near || (plain && !this.hiddenLine(probe))) return null;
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
