(function (global) {
  'use strict';

  const zenText = global.VylkZenText;
  const places = global.VylkZenPlaces;
  const units = global.VylkZenUnits;
  const {unitRange} = global.VylkZenUnits;

  // In a list the item acts, from any line in it; other blocks act whole.
  function unitAtLine(editor, index) {
    return units.itemUnit(editor, index) || editor.blockUnitAt(index);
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

  // The boxes a unit covers. A list's items share its box, so they stand for themselves.
  function unitBoxes(editor, unit) {
    const boxes = [];
    for (let index = unit.first; index <= unit.last; index++) {
      const box = units.unitForLine(editor, index)?.element;
      const {element} = editor.lines[index];
      const shown = box?.classList.contains('zen-list') ? element : box;
      if (shown && !editor.hiddenLine(index) && !boxes.at(-1)?.contains(shown)) boxes.push(shown);
    }
    return boxes;
  }

  // A paragraph of several lines measures from its first to its last.
  function linesEntry(editor, unit) {
    const [first, last] = [unit.first, unit.last].map((index) => editor.lines[index].element);
    const rect = () => {
      const {top, left, right} = first.getBoundingClientRect();
      const {bottom} = last.getBoundingClientRect();
      return {top, bottom, left, right, height: bottom - top};
    };
    return {afterElement: last, rect};
  }

  function blockEntry(editor, unit) {
    return {
      ...unitRange(editor, unit),
      first: unit.first,
      last: unit.last,
      kind: 'block',
      scope: 'rich',
      indent: 0,
      parent: null,
      element: unit.element || editor.lines[unit.first].element,
      ...(unit.label === 'paragraph' && unit.last > unit.first && linesEntry(editor, unit)),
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

  // The blocks in lines `first` to `last`, `depth` items deep. A list has `items`, and an
  // item has the `blocks` below its text, as a section has those in it.
  function blocksIn(editor, first, last, depth = 0) {
    const blocks = [];
    for (let index = first; index <= last; index++) {
      const line = editor.lines[index];
      if (line.block.type === 'blank') continue;
      const item = units.listItemUnit(editor, index);
      if (!item) {
        const unit = units.blockUnitForLine(editor, index);
        const {body} = unit;
        blocks.push(
          body ? {...unit, blocks: blocksIn(editor, body.first, body.last, depth)} : unit,
        );
        index = unit.last;
        continue;
      }
      const mark = units.listMark(line);
      if (blocks.at(-1)?.mark !== mark) blocks.push({first: index, mark, items: [], label: 'list'});
      let text = index;
      while (text < item.last && units.listItemUnit(editor, text + 1)?.first === index) text++;
      blocks.at(-1).last = index = item.last;
      const {indent, content} = line.block.items[depth];
      const ordered = line.block.type === 'ordered';
      const inside = blocksIn(editor, text + 1, item.last, depth + 1);
      blocks.at(-1).items.push({...item, indent, content, ordered, blocks: inside});
    }
    return blocks;
  }

  const holds = (line) => (unit) => unit.first <= line && line <= unit.last;

  // The items and blocks beside each other around a line in a list, from the innermost out,
  // with the section they are the blocks of.
  function levelsAt(editor, line) {
    if (!units.itemUnit(editor, line)) return [];
    const list = units.listUnit(editor, line);
    const levels = [];
    let blocks = blocksIn(editor, list.first, list.last);
    for (let section = null; blocks;) {
      const held = blocks.find(holds(line));
      levels.unshift({entries: blocks, section});
      if (held?.items) levels.unshift({entries: held.items});
      ({blocks} = held?.items?.find(holds(line)) || held || {});
      section = held?.body && blockEntry(editor, held);
    }
    return levels.slice(0, -1);
  }

  // Everything in a list that drags, in the shape the shared Markdown mover reads.
  function listEntries(editor, blocks, item = null) {
    const parent = item && editor.offsets.prefix(item.first);
    return blocks.flatMap((block) => {
      const entry = blockEntry(editor, block);
      if (!block.items)
        return [
          {...entry, dragElements: unitBoxes(editor, block), indent: item.content, parent},
          ...listEntries(editor, block.blocks || [], item),
        ];
      return block.items.flatMap((own) => [
        {
          ...blockEntry(editor, own),
          kind: 'list-item',
          scope: `rich-list:${entry.start}`,
          indent: own.indent,
          ordered: own.ordered,
          marker: editor.lines[own.first].text.match(/\d+[.)]|[-+*]/)?.[0] || '-',
          parent,
          afterElement: editor.lines[own.last].element,
          rect: () => ownLineRect(own.element),
          dragElements: unitBoxes(editor, own),
          shell: units.unitForLine(editor, own.first).element,
        },
        ...listEntries(editor, own.blocks, own),
      ]);
    });
  }

  // Whether the block at line `below` stays a block of its own right below line `above`,
  // without a blank line between them.
  function standsAlone(editor, above, below) {
    if (!editor.lines[above] || !editor.lines[below]) return true;
    if (editor.lines[above].block.type === 'details-close') return false;
    const {type, prefix} = editor.lines[below].block;
    if (['heading', 'code', 'bullet', 'todo'].includes(type)) return true;
    if (type === 'ordered') return Number.parseInt(prefix, 10) === 1;
    const text = (index) => editor.lines[index].block.type === 'paragraph';
    const picture = editor.isPicture(above) || editor.isPicture(below);
    return picture && text(above) && text(below);
  }

  // Removing a block takes the smaller of the gaps beside it along, so its neighbours
  // stay as far apart as they were.
  function removalRange(editor, unit) {
    const {block} = editor.lines[unit.first];
    const inQuote = block.quotes && block.type !== 'quote';
    const beside = (index) =>
      editor.lines[index] && (!inQuote || editor.sameBox(index, unit.first));
    const blank = (index) => beside(index) && places.emptyRow(editor.lines[index]);
    let {first, last} = unit;
    while (blank(first - 1)) first--;
    while (blank(last + 1)) last++;
    const start = first ? editor.lineEnd(first - 1) : 0;
    const {end} = unitRange(editor, {first, last});
    if (inQuote && !beside(first - 1) && beside(last + 1))
      return {start: editor.offsets.prefix(first), end: end + 1, replacement: ''};
    // A callout keeps a line to type on.
    if (inQuote && !beside(last + 1) && editor.lines[first - 1]?.block.callout?.header)
      return {start, end, replacement: `\n${places.frame(block, block.quotes, false)}`};
    if (inQuote && !beside(last + 1) && beside(first - 1)) return {start, end, replacement: ''};
    if (!editor.lines[last + 1]) return {start, end: unitRange(editor, unit).end, replacement: ''};
    if (!first) return {start, end: editor.offsets.prefix(last + 1), replacement: ''};
    const least = unit.item || standsAlone(editor, first - 1, last + 1) ? 0 : 1;
    let gap = Math.max(least, unit.first - first, last - unit.last);
    // The next item stays right below the item the block was in.
    const frame = editor.frameBelow(unit.first);
    if (!unit.item && !unit.list && frame && !editor.textBelow(last, frame)) gap = 0;
    const row = inQuote ? places.frame(block, block.quotes, false).trimEnd() : '';
    return {start, end, replacement: `\n${row}`.repeat(gap)};
  }

  // Moving, duplicating and removing whole blocks, with the keys, the block menu or the
  // handle.
  class BlockActions {
    blockUnitAt(index) {
      return units.blockUnitForLine(this, index);
    }

    blockUnits() {
      return units.blockUnits(this);
    }

    // Drag entries: whole blocks, except that a list offers its items and what is in them.
    blockEntries() {
      return this.blockUnits().flatMap((unit) => {
        if (unit.list) return listEntries(this, blocksIn(this, unit.first, unit.last));
        return [{...blockEntry(this, unit), dragElements: unitBoxes(this, unit)}];
      });
    }

    // Whether a unit has a block to move past on either side, for the block menu.
    neighbours(unit) {
      const run = this.coveredRun(unit, unit);
      const beside = (index) => Boolean(run && (run.entries[index] || run.section));
      return {before: beside(run?.from - 1), after: beside(run?.to + 1)};
    }

    // The neighbouring items of one list, or blocks, that lines `first` to `last` cover:
    // `entries[from]` to `entries[to]`. A block inside an item counts only as `unit`.
    coveredRun({first, last}, unit = null) {
      const blank = (index) => this.lines[index].block.type === 'blank';
      while (first < last && blank(first)) first++;
      while (last > first && blank(last)) last--;
      if (blank(first)) return null;
      const covers = (entries) => {
        const from = entries.findIndex(holds(first));
        const to = entries.findLastIndex((entry) => entry.first <= last);
        return from >= 0 && last <= entries[to].last ? {entries, from, to} : null;
      };
      // All items of a list act as the list, which moves past blocks.
      let whole = Boolean(unit && !unit.item);
      for (const {entries, section} of levelsAt(this, first)) {
        const run = covers(entries);
        const items = entries[0]?.item;
        const all = run && run.to - run.from === entries.length - 1;
        if (run && (items ? !all : whole || section)) return {...run, section};
        whole = Boolean(run && items);
      }
      // Blocks inside a section are neighbours of each other, not of the section.
      const blocks = this.blockUnits().map((entry) => blockEntry(this, entry));
      const within = (outer, entry) =>
        outer !== entry && outer.start <= entry.start && entry.end <= outer.end;
      const sections = blocks.filter((outer) => blocks.some((entry) => within(outer, entry)));
      const sectionOf = (entry) => sections.findLast((outer) => within(outer, entry)) || null;
      for (const section of [...sections.toReversed(), null]) {
        const run = covers(blocks.filter((entry) => sectionOf(entry) === section));
        if (run) return {...run, section};
      }
      return null;
    }

    // The first or last blocks of a section step out of it.
    leaveSection({section}, {start, end}, direction) {
      const {source} = this;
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
      const section = unit?.label === 'section';
      const done = action(section ? this.blockUnitAt(unit.first) : unit || caretUnit(this));
      if (!done) {
        this.replaceRange(before.length, this.length, '', {record: false});
        this.setSelection(selection.start, selection.end);
        return done;
      }
      const diff = zenText.changedRange(before, this.source);
      Object.assign(this.history.at(-1), {
        start: diff.start,
        removed: before.slice(diff.start, diff.end),
        inserted: diff.inserted,
        selectionBefore: selection,
      });
      return done;
    }

    // Puts the neighbour of a run on its other side, with the space between them where it
    // was. Numbers stay in place too. Returns where the run now starts.
    passNeighbour({entries, from, to}, direction) {
      const parts = entries.slice(direction < 0 ? from - 1 : from, direction < 0 ? to + 1 : to + 2);
      const {first} = parts[0];
      const {last} = parts.at(-1);
      const text = (part) => {
        const {start, end} = unitRange(this, part);
        return this.textBetween(start, end);
      };
      const number = (part) => Number.parseInt(this.lines[part.first].block.prefix, 10);
      const numbers = parts.map((part) => part.ordered && number(part));
      const order = [...parts];
      if (direction < 0) order.push(order.shift());
      else order.unshift(order.pop());
      const gap = (above, below, lines) => {
        const alone = below.item || standsAlone(this, above.last, below.first);
        return '\n'.repeat(Math.max(alone ? 1 : 2, lines));
      };
      const blank = (index) => this.lines[index]?.block.type === 'blank';
      const starts = [];
      let inserted = first && !blank(first - 1) ? gap({last: first - 1}, order[0], 1).slice(1) : '';
      order.forEach((part, index) => {
        if (index) {
          const above = parts[index - 1];
          inserted += gap(order[index - 1], part, parts[index].first - above.last);
        }
        starts.push(inserted.length);
        const own = text(part);
        inserted += part.ordered
          ? global.VylkInteractive.renumberOrderedChunk(own, numbers[index])
          : own;
      });
      if (!parts[0].item && this.lines[last + 1] && !blank(last + 1))
        inserted += gap(order.at(-1), {first: last + 1}, 1).slice(1);
      const {start, end} = unitRange(this, {first, last});
      this.replaceRange(start, end, inserted, {inputType: 'insertReplacementText'});
      return start + starts[direction < 0 ? 0 : 1];
    }

    // Moves the selected blocks or items, or `unit`, one step: the neighbour goes to
    // their other side, so they stay as they are and stay selected.
    moveBlock(direction, unit = null) {
      const {start, end, direction: selected} = this.selection();
      return this.withClosedSections(unit, (moving) => {
        const [from, to] = [start, end].map((offset) => this.visibleLocation(offset));
        const run = this.coveredRun(unit ? moving : {first: from.line, last: to.line}, unit);
        if (!run) return false;
        const top = run.entries[run.from];
        const {first} = top;
        const {last} = run.entries[run.to];
        const neighbour = run.entries[direction < 0 ? run.from - 1 : run.to + 1];
        let at = null;
        if (neighbour) at = this.passNeighbour(run, direction);
        else if (run.section) {
          const range = unitRange(this, {first, last});
          at = this.leaveSection(run, range, direction);
        }
        if (at === null) return false;
        const {line} = this.offsets.locate(at);
        const place = (caret) => this.sourceForVisible(line + caret.line - first, caret.visible);
        const inside = from.line >= first && to.line <= last;
        if (inside) this.setSelection(place(from), place(to), selected);
        else this.setSelection(at);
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
      this.removeUnit(source, `Deleted ${source.label || 'block'}`);
      return true;
    }

    removeUnit(unit, message) {
      const removal = removalRange(this, unit);
      this.replaceRange(removal.start, removal.end, removal.replacement, {
        inputType: 'deleteContentBackward',
      });
      this.setSelection(removal.start);
      this.announce(message);
    }

    // Whether an item can go a level in, and out.
    indentSteps(unit) {
      const depth = this.listItemAt(unit.first)?.indent;
      return {indent: this.itemBefore(unit.first, depth) >= 0, outdent: depth > 0};
    }

    // The list item with the caret, or null.
    caretItem() {
      const line = this.activeLine && this.lineAt(this.activeLine);
      const unit = line && units.listItemUnit(this, line.index);
      return unit?.item ? unit : null;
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
      const own = line !== null && (units.listItemUnit(this, line) || this.blockUnitAt(line));
      const unit = wholeList(this, own || unitAtLine(this, index));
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
  }

  global.VylkZenEditor.add(BlockActions);
})(typeof window !== 'undefined' ? window : globalThis);
