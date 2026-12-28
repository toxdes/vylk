(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const markdown = global.VylkZenMarkdown;
  const navigation = global.VylkZenNavigation;
  const {fromOne, itemOf, itemsAt, joinList, levelOf, markerWidth, quoteOf, shift} =
    global.VylkZenListModel;
  const {contentOf} = doc;

  // The section a line is in. Its lists are its own.
  const sectionOf = (line) => line?.block.details?.anchor ?? -1;

  // List items: where they are, breaking, leaving and nesting them, and their checkboxes.
  class Lists {
    listItemAt(index) {
      return itemOf(this.lines[index]);
    }

    // The item line that owns `index`, which may be a later line of the item.
    itemLine(index) {
      while (contentOf(this.lines[index])?.type === 'continuation') index--;
      return this.listItemAt(index) ? index : -1;
    }

    // Whether a line is text of an item below its first line: a further line of it or a
    // paragraph of its own.
    textInItem(line) {
      const {block} = line;
      const own = block.type === 'quote' ? block.inner : block;
      const text = own?.type === 'paragraph' || (own?.type === 'continuation' && !own.owner.quotes);
      return text && itemsAt(line).length > 0;
    }

    // The line of the innermost item around line `index`, also one around its quote.
    itemAround(index) {
      const line = this.lines[index];
      let level = levelOf(line);
      while (level && !itemsAt(line, level).length) level--;
      const depth = itemsAt(line, level).length;
      return depth ? this.itemAbove(index, level, depth - 1) : -1;
    }

    // The closest line from `index` up that starts an item `depth` deep in a list or less,
    // `level` quotes in.
    itemAbove(index, level, depth) {
      while (index >= 0) {
        const line = this.lines[index];
        if (levelOf(line) === level && itemOf(line)?.indent <= depth) break;
        index--;
      }
      return index;
    }

    // The item before `index` in the same list, or its parent.
    itemBefore(index, depth) {
      const level = levelOf(this.lines[index]);
      const section = sectionOf(this.lines[index]);
      for (let above = index - 1; above >= 0; above--) {
        const line = this.lines[above];
        if (!itemsAt(line, level).length) return -1;
        if (sectionOf(line) !== section) continue;
        const item = levelOf(line) === level && itemOf(line);
        if (item && item.indent <= depth) return item.indent === depth ? above : -1;
      }
      return -1;
    }

    // The last line of the item at `index`, with everything in it.
    itemEnd(index) {
      const {indent} = this.listItemAt(index);
      const own = this.lines[index];
      const level = levelOf(own);
      let last = index;
      for (let next = index + 1; next < this.lines.length; next++) {
        const line = this.lines[next];
        const inside =
          itemsAt(line, level).length > indent && places.sameItems(own.block, line.block, level);
        if (!inside || (levelOf(line) === level && itemOf(line)?.indent <= indent)) break;
        last = next;
      }
      return last;
    }

    // The line of the item that holds the item at `index`.
    parentLine(index) {
      const {indent} = this.listItemAt(index);
      return this.itemAbove(index - 1, levelOf(this.lines[index]), indent - 1);
    }

    // Whether an item is in another one. The first items in a section are not.
    nestedItem(index) {
      const nested = this.listItemAt(index)?.indent > 0;
      return nested && this.parentLine(index) > sectionOf(this.lines[index]);
    }

    // The last item directly in the item at `index`, or null.
    lastNested(index) {
      const {indent} = this.listItemAt(index);
      const level = levelOf(this.lines[index]);
      for (let line = this.itemEnd(index); line > index; line--) {
        const same = sectionOf(this.lines[line]) === sectionOf(this.lines[index]);
        const item = same && levelOf(this.lines[line]) === level && this.listItemAt(line);
        if (item?.indent === indent + 1) return item;
      }
      return null;
    }

    // Where the text of the item's next line starts, or the end of this line
    // when the item has no further line.
    textAfter(index) {
      const next = this.lines[index + 1];
      const text = contentOf(next);
      if (text?.type !== 'continuation') return this.lineEnd(index);
      return this.offsets.prefix(index + 1) + quoteOf(next).length + text.prefix.length;
    }

    // Enter and Shift+Enter in a list item. Returns whether it handled them.
    enterItem(index, visible, soft, inputType) {
      const line = this.lines[index];
      const block = contentOf(line);
      if (this.itemLine(index) < 0) return false;
      const quote = quoteOf(line);
      const base = this.offsets.prefix(index);
      const at = this.sourceForVisible(index, visible);
      const empty = !block.body.trim();
      // At the start of an item a line break has no line to end; it acts as Enter.
      if (soft && (empty || visible)) {
        // A second break on an empty line would end the item in Markdown.
        if (!empty) this.replaceVisibleRange(at, at, markdown.lineBreak(line.block), {inputType});
        return true;
      }
      const next = this.nextItem(index);
      if (block.type === 'continuation') {
        if (empty) {
          this.replaceRange(base, this.textAfter(index), next, {inputType});
          this.setSelection(base + next.length);
          this.listEdit = {first: index, last: index, step: this.history.at(-1)};
        } else if (visible) this.splitItem(index, at, next, inputType);
        else {
          this.replaceRange(base, at, next, {inputType});
          this.listEdit = {first: index, last: index, step: this.history.at(-1)};
        }
        return true;
      }
      if (empty) {
        this.leaveItem(index, inputType);
      } else if (visible === 0) {
        // The text keeps its own marker, tick and nested items.
        const above = `${quote}${markdown.emptyItem(block)}\n`;
        this.replaceRange(base, base, above, {inputType});
        this.setSelection(base + above.length + quote.length + block.prefix.length);
      } else {
        this.splitItem(index, at, next, inputType);
      }
      return true;
    }

    // The syntax of the item Enter starts below line `index`. An item keeps what is nested
    // in it, so there the new one is the first of those.
    nextItem(index, owner = this.itemLine(index)) {
      const line = this.lines[owner];
      const last = this.itemEnd(owner);
      let below = index + 1;
      const ownText = (row) =>
        !row.text.slice(quoteOf(row, levelOf(line)).length).trim() ||
        contentOf(row).type === 'continuation';
      while (below <= last && ownText(this.lines[below])) below++;
      if (below > last) return markdown.continuation(line.block);
      const item = this.listItemAt(owner);
      const nested = this.listItemAt(below) || item;
      const {content} = item.items.at(-1);
      return quoteOf(line) + ' '.repeat(content) + markdown.emptyItem(nested).trimStart();
    }

    // Starts a new item at `at`. At the end of a line, the item's next line
    // becomes the new item's text.
    splitItem(index, at, prefix, inputType) {
      const end = this.textAfter(index);
      if (at !== this.lineEnd(index) || end === at)
        this.replaceVisibleRange(at, at, `\n${prefix}`, {inputType});
      else this.replaceRange(at, end, `\n${prefix}`, {inputType});
    }

    // An empty item moves out one level; a top-level one becomes an empty
    // paragraph, inside the quote when the list is quoted.
    leaveItem(index, inputType) {
      const line = this.lines[index];
      if (this.nestedItem(index)) {
        const at = this.sourceForVisible(index, 0);
        this.indent({start: at, end: at}, -1);
        return;
      }
      this.replaceParagraph(index, '', 0, inputType, {frame: places.holder(line.block)});
    }

    // Removes an empty item that holds others, which stay as deep in the item before it.
    dropItem(index, inputType) {
      const item = this.listItemAt(index);
      if (!item || item.body.trim()) return false;
      const before = this.itemBefore(index, item.indent);
      const rows = this.lines.slice(index + 1, this.itemEnd(index) + 1);
      const level = levelOf(this.lines[index]);
      if (before < 0 || !rows.some((row) => row.text.slice(quoteOf(row, level).length).trim()))
        return false;
      const delta = this.listItemAt(before).items.at(-1).content - item.items.at(-1).content;
      const caret = this.selection();
      navigation.moveHorizontal(this, -1, true);
      const {start} = this.selection();
      let above = index - 1;
      while (this.spacingRow(above, index)) above--;
      const end = this.lineEnd(above);
      this.replaceRange(
        end,
        this.lineEnd(index + rows.length),
        rows.map((row) => `\n${shift(row, delta, level)}`).join(''),
        {inputType},
      );
      this.setSelection(Math.min(start, end));
      this.amendLastStep(caret);
      const [{text, block}] = rows;
      const type = contentOf(rows[0]).type;
      if (text.trim()) this.below = {line: this.lines[above + 1], held: block.levels, type};
      return true;
    }

    // Gives a line another mark, or none, in the quote or item it is in. What is nested in
    // an item moves along to the text of the item it is now.
    remark(index, mark, inputType) {
      const line = this.lines[index];
      const own = contentOf(line);
      const body = line.text.slice(quoteOf(line).length + own.prefix.length).trimStart();
      const item = this.listItemAt(index);
      const list = /^(?:[-+*]|\d+[.)]) /.test(mark);
      const frame = places.holder(line.block);
      const alone = item || !mark || (mark === '> ' && !line.block.quotes);
      if (!list && alone)
        return this.replaceParagraph(index, mark + body, mark.length, inputType, {frame});
      const moves = item && list;
      const last = moves ? this.itemEnd(index) : index;
      const indent = list ? places.indentation(own.prefix) : 0;
      const delta = moves ? indent + markerWidth(mark) - item.items.at(-1).content : 0;
      const start = (list ? quoteOf(line) + ' '.repeat(indent) : frame) + mark;
      const level = levelOf(line);
      const rows = this.lines.slice(index + 1, last + 1).map((row) => shift(row, delta, level));
      const base = this.offsets.prefix(index);
      const before = [{...line}];
      this.replaceRange(base, this.lineEnd(last), [start + body, ...rows].join('\n'), {inputType});
      this.setSelection(base + start.length);
      this.noteListEdit(index, last, before);
    }

    // Nests or lifts every item the selection touches, each with everything
    // under it, keeping the caret on the same characters.
    indent(selection, direction) {
      const first = this.visibleLocation(selection.start);
      const last = this.visibleLocation(selection.end);
      const texts = new Map();
      const targets = new Map();
      let end = -1;
      for (let index = Math.max(0, this.itemAround(first.line)); index <= last.line; index++) {
        const item = this.listItemAt(index);
        if (!item || index <= end) continue;
        end = this.itemEnd(index);
        const own = item.items.at(-1).indent;
        let target = null;
        let like = null;
        if (direction > 0) {
          const before = this.itemBefore(index, item.indent);
          // Items selected together stay siblings.
          if (before >= 0) {
            target = targets.get(before)?.indent ?? this.listItemAt(before).items.at(-1).content;
            like = targets.get(before) ? null : this.lastNested(before);
          }
        } else if (this.nestedItem(index)) {
          target = item.items.at(-2).indent;
          like = this.listItemAt(this.parentLine(index));
        }
        if (target === null) {
          // Under an item at the margin, the selected ones still move out.
          if (direction < 0) end = index;
          continue;
        }
        const quote = quoteOf(this.lines[index]);
        const level = levelOf(this.lines[index]);
        const text = shift(this.lines[index], target - own).slice(quote.length);
        const joined = like ? joinList(text, item, like) : fromOne(text.trimStart());
        const moved = quote + ' '.repeat(target) + joined;
        const content = target + markerWidth(joined);
        targets.set(index, {indent: target, content});
        texts.set(index, moved);
        const delta = content - item.items.at(-1).content;
        for (let line = index + 1; line <= end; line++)
          texts.set(line, shift(this.lines[line], delta, level));
      }
      if (!texts.size) return false;
      // Items that followed the last lifted one are nested in it now.
      const lifted = direction < 0 ? [...targets.keys()].at(-1) : -1;
      const {items} = lifted < 0 ? {items: null} : this.listItemAt(lifted);
      const level = lifted < 0 ? 0 : levelOf(this.lines[lifted]);
      const follows = (line) =>
        line && levelOf(line) === level && itemOf(line)?.indent === items.length - 1;
      for (let line = end + 1; items && follows(this.lines[line]); line++) {
        const sibling = this.listItemAt(line).items.at(-1).indent;
        const last = this.itemEnd(line);
        const delta = targets.get(lifted).content - sibling;
        const moved = shift(this.lines[line], delta);
        texts.set(line, fromOne(moved));
        const inner = delta + texts.get(line).length - moved.length;
        while (line < last) texts.set(++line, shift(this.lines[line], inner, level));
      }
      const from = Math.min(...texts.keys());
      const to = Math.max(...texts.keys());
      const rows = [];
      for (let line = from; line <= to; line++) rows.push(texts.get(line) ?? this.lines[line].text);
      this.replaceRange(this.offsets.prefix(from), this.lineEnd(to), rows.join('\n'), {
        inputType: 'insertReplacementText',
      });
      this.setSelection(
        this.sourceForVisible(first.line, first.visible),
        this.sourceForVisible(last.line, last.visible),
        selection.direction,
      );
      this.listEdit = {first: from, last: to, restart: true, step: this.history.at(-1)};
      return true;
    }

    // Ticks the tasks of the selection, or unticks them when all are done.
    toggleTodos() {
      const {start, end} = this.selection();
      const [first, last] = [start, end].map((offset) => this.visibleLocation(offset).line);
      const own = (line) => (line.block.type === 'todo' ? line.block : line.block.inner);
      const from = Math.max(0, this.itemLine(first));
      const tasks = this.lines.slice(from, last + 1).filter((line) => own(line)?.type === 'todo');
      if (!tasks.length) return false;
      const done = !tasks.every((line) => own(line).checked);
      this.inOneStep(() => tasks.forEach(({index}) => this.toggleTodo(this.lines[index], done)));
      return true;
    }

    toggleTodo(line, done = null) {
      const block = line.block.type === 'todo' ? line.block : line.block.inner;
      if (block?.type !== 'todo') return;
      const next = done ?? !block.checked;
      if (next === Boolean(block.checked)) return;
      const {start, end, direction} = this.selection();
      const box = line.text.match(/\[[ xX]?\]/);
      const at = this.offsets.prefix(line.index) + box.index + 1;
      const old = box[0].length - 2;
      this.replaceRange(at, at + old, next ? 'x' : ' ', {
        inputType: 'insertReplacementText',
      });
      // Ticking a task never moves the caret, which may be in another one.
      const kept = (offset) => (offset > at ? offset + 1 - old : offset);
      this.setSelection(kept(start), kept(end), direction);
      this.settle();
    }
  }

  global.VylkZenEditor.add(Lists);
})(typeof window !== 'undefined' ? window : globalThis);
