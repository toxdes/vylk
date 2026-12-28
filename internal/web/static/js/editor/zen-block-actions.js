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

  // In a list the item acts, from any line in it; other blocks act whole.
  function unitAtLine(editor, index) {
    return navigation().itemUnit(editor, index) || editor.blockUnitAt(index);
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
      const box = navigation().unitForLine(editor, index)?.element;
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
  // item has the `blocks` below its text.
  function blocksIn(editor, first, last, depth = 0) {
    const nav = navigation();
    const blocks = [];
    for (let index = first; index <= last; index++) {
      const line = editor.lines[index];
      if (line.block.type === 'blank') continue;
      const item = nav.listItemUnit(editor, index);
      if (!item) {
        const unit = nav.blockUnitForLine(editor, index);
        blocks.push(unit);
        index = unit.last;
        continue;
      }
      const mark = nav.listMark(line);
      if (blocks.at(-1)?.mark !== mark) blocks.push({first: index, mark, items: [], label: 'list'});
      let text = index;
      while (text < item.last && nav.listItemUnit(editor, text + 1)?.first === index) text++;
      blocks.at(-1).last = index = item.last;
      const {indent, content} = line.block.items[depth];
      const ordered = line.block.type === 'ordered';
      const inside = blocksIn(editor, text + 1, item.last, depth + 1);
      blocks.at(-1).items.push({...item, indent, content, ordered, blocks: inside});
    }
    return blocks;
  }

  const holds = (line) => (unit) => unit.first <= line && line <= unit.last;

  // The items and blocks beside each other around a line in a list, from the innermost out.
  function levelsAt(editor, line) {
    if (!navigation().itemUnit(editor, line)) return [];
    const list = navigation().listUnit(editor, line);
    const levels = [];
    for (let blocks = blocksIn(editor, list.first, list.last); blocks;) {
      const items = blocks.find(holds(line))?.items;
      levels.unshift(...(items ? [items, blocks] : [blocks]));
      blocks = items?.find(holds(line)).blocks;
    }
    return levels.slice(0, -1);
  }

  // Everything in a list that drags, in the shape the shared Markdown mover reads.
  function listEntries(editor, blocks, item = null) {
    const parent = item && editor.offsets.prefix(item.first);
    return blocks.flatMap((block) => {
      const entry = blockEntry(editor, block);
      if (!block.items)
        return [{...entry, dragElements: unitBoxes(editor, block), indent: item.content, parent}];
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
          shell: navigation().unitForLine(editor, own.first).element,
        },
        ...listEntries(editor, own.blocks, own),
      ]);
    });
  }

  // Whether the block at line `below` stays a block of its own right below line `above`,
  // without a blank line between them.
  function standsAlone(editor, above, below) {
    if (!editor.lines[above] || !editor.lines[below]) return true;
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
    const blank = (index) => beside(index) && helpers.doc.emptyRow(editor.lines[index]);
    let {first, last} = unit;
    while (blank(first - 1)) first--;
    while (blank(last + 1)) last++;
    const start = first ? editor.lineEnd(first - 1) : 0;
    const {end} = unitRange(editor, {first, last});
    if (inQuote && !beside(first - 1) && beside(last + 1))
      return {start: editor.offsets.prefix(first), end: end + 1, replacement: ''};
    // A callout keeps a line to type on.
    if (inQuote && !beside(last + 1) && editor.lines[first - 1]?.block.callout?.header)
      return {start, end, replacement: `\n${helpers.doc.frame(block, block.quotes, false)}`};
    if (inQuote && !beside(last + 1) && beside(first - 1)) return {start, end, replacement: ''};
    if (!editor.lines[last + 1]) return {start, end: unitRange(editor, unit).end, replacement: ''};
    if (!first) return {start, end: editor.offsets.prefix(last + 1), replacement: ''};
    const least = unit.item || standsAlone(editor, first - 1, last + 1) ? 0 : 1;
    let gap = Math.max(least, unit.first - first, last - unit.last);
    // The next item stays right below the item the block was in.
    const frame = editor.frameBelow(unit.first);
    if (!unit.item && !unit.list && frame && !editor.textBelow(last, frame)) gap = 0;
    const row = inQuote ? helpers.doc.frame(block, block.quotes, false).trimEnd() : '';
    return {start, end, replacement: `\n${row}`.repeat(gap)};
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

    isPicture(index) {
      return Boolean(soleImage(this, index));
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
      for (const entries of levelsAt(this, first)) {
        const run = covers(entries);
        const all = run && run.to - run.from === entries.length - 1;
        if (run && (entries[0].item ? !all : whole)) return run;
        whole = Boolean(run);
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
      const diff = helpers.doc.changedRange(before, this.source);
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
      const own =
        line !== null && (navigation().listItemUnit(this, line) || this.blockUnitAt(line));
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

    // A structural block can be selected as a node, so Delete or Backspace can
    // remove it without the caret ever sitting inside its hidden syntax.
    selectNodeUnit(unit, {quiet = false} = {}) {
      if (!unit) return false;
      const label = navigation().selectableLabel(this, unit) || unit.label || 'Block';
      const boxes = navigation()
        .units(this)
        .filter((box) => overlaps(box, unit));
      const inside = boxes.length === 1 && boxes[0].last - boxes[0].first > unit.last - unit.first;
      const elements = (inside ? navigation().stops(this) : boxes)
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

    // The image right above or below the caret's row, in its line or the next one.
    // It stands on a row of its own, where Up and Down stop.
    imageAcross(index, direction) {
      const images = [index, index + direction].flatMap((line) =>
        lineImages(this, line).toSorted((a, b) => (a.start - b.start) * direction),
      );
      const caret = images.length && this.caretRect();
      if (!caret) return null;
      return images.find(({frame}) => {
        const {top, bottom} = frame.getBoundingClientRect();
        const gap = direction < 0 ? caret.top - bottom : top - caret.bottom;
        return Math.abs(gap) < caret.height;
      });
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
        for (const unit of navigation().stops(this)) {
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
      while (this.spacingRow(probe, line)) probe += direction;
      const near = this.lines[probe];
      const plain =
        near?.fence.kind === 'none' && plainTypes.has(near.block.type) && !near.block.callout;
      if (!near || (plain && !this.hiddenLine(probe))) return null;
      // In an item or a quote its tables, code and dividers are blocks of their own.
      const stop = (index) => navigation().stopForLine(this, index);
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
          ? navigation().sectionUnit(this, block.details?.anchor)
          : quoted(cursor) && (!block.callout || this.sameBox(cursor, line))
            ? stop(cursor)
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
