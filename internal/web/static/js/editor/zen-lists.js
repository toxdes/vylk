(function (global) {
  'use strict';

  let helpers = null;
  const listKinds = new Set(['bullet', 'ordered', 'todo']);

  // The item or continuation a line holds, itself or inside a quote.
  const contentOf = (line) => (line?.block.type === 'quote' ? line.block.inner : line?.block);

  function itemOf(line) {
    const block = contentOf(line);
    return block && listKinds.has(block.type) ? block : null;
  }

  // The items still open after a line, with the quote apart from the note.
  const itemsOf = (line) =>
    line?.block.type === 'quote' ? line.block.innerItems : line?.block.items;

  const quoteOf = (line) => (line.block.type === 'quote' ? line.block.prefix : '');

  // Lists in different quotes are different lists.
  const levelOf = (line) => (line.block.type === 'quote' ? line.block.quotes : 0);

  // The dash or number of an item. `[ ]` without a dash counts as if it had one.
  const markerOf = (item) => item.prefix.match(/^\s*([-+*]|\d+[.)])/)?.[1] || '-';

  // The item at the start of `text` with the dash or number of `like`, the item it now
  // follows. A box is content: only an empty item gains or loses one.
  function joinList(text, item, like) {
    const box = item.type === 'todo';
    const own = text.trimStart();
    if (box && item.body.trim() && like.type === 'ordered') return own;
    const marker = markerOf(like);
    const rest = own.replace(/^(?:[-+*]|\d+[.)])[ \t]*/, '');
    if (item.body.trim()) return `${marker} ${rest}`;
    return `${marker} ${like.type === 'todo' ? '[ ] ' : ''}`;
  }

  // A list right below text counts from 1: with any other number it would be that text.
  const fromOne = (text) => text.replace(/^([\s>]*)\d+(?=[.)])/, (_, before) => `${before}1`);

  // From the start of a marker to the item's text.
  const markerWidth = (text) => text.match(/^(?:[-+*]|\d+[.)])/)[0].length + 1;

  // Moves a line sideways by `delta` columns, behind any quote prefix.
  function shift(line, delta) {
    const prefix = quoteOf(line);
    const text = line.text.slice(prefix.length);
    if (!delta || !text.trim()) return line.text;
    const indent = Math.max(0, helpers.doc.indentation(text) + delta);
    return prefix + ' '.repeat(indent) + text.trimStart();
  }

  // Writes items as Markdown. A nested item starts at its parent's text, so it
  // nests in every reader: two spaces under `- `, three under `1. `. `outer`
  // holds the text columns of the items around the first one.
  function writeItems(items, outer = []) {
    const contents = [...outer];
    const numbers = [];
    return items.map(({kind, depth, body, checked, marker}) => {
      const level = Math.min(depth, contents.length);
      contents.length = level;
      numbers.length = Math.min(numbers.length, level + 1);
      const number = kind === 'ordered' ? (numbers[level] || 0) + 1 : 0;
      numbers[level] = number;
      const bullet = kind === 'ordered' ? `${number}.` : marker || '-';
      const indent = contents[level - 1] || 0;
      contents.push(indent + bullet.length + 1);
      const box = kind === 'todo' ? `[${checked ? 'x' : ' '}] ` : '';
      const prefix = `${' '.repeat(indent)}${bullet} ${box}`;
      return {text: prefix + body, prefix, content: contents.at(-1)};
    });
  }

  // Lists: breaking and leaving items, nesting, numbering, conversion and
  // paste. `attach` copies these onto the editor prototype.
  class ListMethods {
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
    textInItem({block}) {
      return ['paragraph', 'continuation'].includes(block.type) && block.items?.length > 0;
    }

    // The line of the innermost item around line `index`.
    itemAround(index) {
      const depth = itemsOf(this.lines[index])?.length;
      if (!depth) return -1;
      while (this.listItemAt(index)?.indent !== depth - 1) index--;
      return index;
    }

    // The last line of the item at `index`, with everything nested in it.
    itemEnd(index) {
      const {indent} = this.listItemAt(index);
      let last = index;
      for (let next = index + 1; next < this.lines.length; next++) {
        const line = this.lines[next];
        const item = itemOf(line);
        if (item ? item.indent <= indent : (itemsOf(line)?.length || 0) <= indent) break;
        last = next;
      }
      return last;
    }

    // The item before `index` in the same list, or its parent.
    itemBefore(index, depth) {
      const level = levelOf(this.lines[index]);
      for (let above = index - 1; above >= 0; above--) {
        const line = this.lines[above];
        if (!itemsOf(line)?.length || levelOf(line) !== level) return -1;
        const item = itemOf(line);
        if (item && item.indent <= depth) return item.indent === depth ? above : -1;
      }
      return -1;
    }

    // Gives a line another mark, or none, behind any quote prefix. What is nested in an
    // item moves along to the text of the item it is now.
    remark(index, mark, inputType) {
      const line = this.lines[index];
      const quote = quoteOf(line);
      const own = contentOf(line);
      const body = line.text.slice(quote.length + (own?.prefix.length || 0)).trimStart();
      const item = this.listItemAt(index);
      const list = /^(?:[-+*]|\d+[.)]) /.test(mark);
      const level = own?.type === 'heading' && mark.startsWith('#');
      if (!list && !quote && !level)
        return this.replaceParagraph(index, mark + body, mark.length, inputType);
      const moves = item && list;
      const last = moves ? this.itemEnd(index) : index;
      const indent = list ? helpers.doc.indentation(own?.prefix || '') : 0;
      const delta = moves ? indent + markerWidth(mark) - item.items.at(-1).content : 0;
      const start = quote + ' '.repeat(indent) + mark;
      const rows = this.lines.slice(index + 1, last + 1).map((row) => shift(row, delta));
      const base = this.offsets.prefix(index);
      const before = [{...line}];
      this.replaceRange(base, this.lineEnd(last), [start + body, ...rows].join('\n'), {inputType});
      this.setSelection(base + start.length);
      this.noteListEdit(index, last, before);
    }

    // The line of the item that holds the item at `index`.
    parentLine(index) {
      const {indent} = this.listItemAt(index);
      do index--;
      while (index >= 0 && !(this.listItemAt(index)?.indent < indent));
      return index;
    }

    // The last item directly in the item at `index`, or null.
    lastNested(index) {
      const {indent} = this.listItemAt(index);
      for (let line = this.itemEnd(index); line > index; line--) {
        const item = this.listItemAt(line);
        if (item?.indent === indent + 1) return item;
      }
      return null;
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
        if (!empty)
          this.replaceVisibleRange(at, at, helpers.doc.lineBreak(line.block), {inputType});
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
        const above = `${quote}${helpers.doc.emptyItem(block)}\n`;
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
        !row.text.slice(quoteOf(row).length).trim() || contentOf(row)?.type === 'continuation';
      while (below <= last && ownText(this.lines[below])) below++;
      if (below > last) return helpers.doc.continuation(line.block);
      const item = this.listItemAt(owner);
      const nested = this.listItemAt(below) || item;
      const {content} = item.items.at(-1);
      return quoteOf(line) + ' '.repeat(content) + helpers.doc.emptyItem(nested).trimStart();
    }

    // Where the text of the item's next line starts, or the end of this line
    // when the item has no further line.
    textAfter(index) {
      const next = this.lines[index + 1];
      const text = contentOf(next);
      if (text?.type !== 'continuation') return this.lineEnd(index);
      return this.offsets.prefix(index + 1) + quoteOf(next).length + text.prefix.length;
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
      const {indent} = itemOf(line);
      if (indent) {
        const at = this.sourceForVisible(index, 0);
        this.indent({start: at, end: at}, -1);
        return;
      }
      if (line.block.type !== 'quote') {
        this.replaceParagraph(index, '', 0, inputType);
        return;
      }
      const above = this.lines[index - 1];
      const below = this.lines[index + 1];
      const quote = quoteOf(line);
      const gap = helpers.doc.continuable(contentOf(above)) ? `${quote.trimEnd()}\n` : '';
      const joined = this.listItemAt(index + 1) && levelOf(below) === levelOf(line);
      const after = joined ? `\n${quote.trimEnd()}` : '';
      const base = this.offsets.prefix(index);
      this.replaceRange(base, this.lineEnd(index), gap + quote + after, {inputType});
      this.setSelection(base + gap.length + quote.length);
    }

    // Removes an empty item that holds others, which stay as deep in the item before it.
    dropItem(index, inputType) {
      const item = this.listItemAt(index);
      if (!item || item.body.trim()) return false;
      const before = this.itemBefore(index, item.indent);
      const rows = this.lines.slice(index + 1, this.itemEnd(index) + 1);
      if (before < 0 || !rows.some((row) => row.text.slice(quoteOf(row).length).trim()))
        return false;
      const delta = this.listItemAt(before).items.at(-1).content - item.items.at(-1).content;
      const caret = this.selection();
      global.VylkZenNavigation.moveHorizontal(this, -1, true);
      const {start} = this.selection();
      let above = index - 1;
      while (this.spacingRow(above, index)) above--;
      const end = this.lineEnd(above);
      this.replaceRange(
        end,
        this.lineEnd(index + rows.length),
        rows.map((row) => `\n${shift(row, delta)}`).join(''),
        {inputType},
      );
      this.setSelection(Math.min(start, end));
      this.amendLastStep(caret);
      return true;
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
        } else if (item.indent) {
          target = item.items.at(-2).indent;
          like = this.listItemAt(this.parentLine(index));
        }
        if (target === null) {
          // Under an item at the margin, the selected ones still move out.
          if (direction < 0) end = index;
          continue;
        }
        const quote = quoteOf(this.lines[index]);
        const text = shift(this.lines[index], target - own).slice(quote.length);
        const joined = like ? joinList(text, item, like) : fromOne(text.trimStart());
        const moved = quote + ' '.repeat(target) + joined;
        const content = target + markerWidth(joined);
        targets.set(index, {indent: target, content});
        texts.set(index, moved);
        const delta = content - item.items.at(-1).content;
        for (let line = index + 1; line <= end; line++)
          texts.set(line, shift(this.lines[line], delta));
      }
      if (!texts.size) return false;
      // Items that followed the last lifted one are nested in it now.
      const lifted = direction < 0 ? [...targets.keys()].at(-1) : -1;
      const {items} = lifted < 0 ? {items: null} : this.listItemAt(lifted);
      for (
        let line = end + 1;
        items && this.listItemAt(line)?.indent === items.length - 1;
        line++
      ) {
        const sibling = this.listItemAt(line).items.at(-1).indent;
        const last = this.itemEnd(line);
        const delta = targets.get(lifted).content - sibling;
        const moved = shift(this.lines[line], delta);
        texts.set(line, fromOne(moved));
        const inner = delta + texts.get(line).length - moved.length;
        while (line < last) texts.set(++line, shift(this.lines[line], inner));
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

    // Remembers which lines an edit replaced, so `settleLists` can number the
    // lists it touched. `removed` are the old lines.
    noteListEdit(first, last, removed) {
      const starts = [];
      for (const line of removed) {
        const item = itemOf(line);
        const [, number, delimiter] = item?.prefix.match(/(\d+)([.)])/) || [];
        if (number) starts[item.indent] ??= {number: Number(number), delimiter};
      }
      const kept = removed.length > 1 && this.lines[last]?.text === removed.at(-1).text;
      this.listEdit = {
        first,
        last,
        starts,
        head: kept ? last : last + 1,
        step: this.history.at(-1),
        made: removed.length === 1 && !itemOf(removed[0]),
      };
    }

    // A marker typed in plain text, which was the line `before`, starts or continues a list.
    noteTypedItem(index, before) {
      if (!itemOf(before) && itemOf(this.lines[index])) this.noteListEdit(index, index, [before]);
    }

    // A list started right below another of its kind is more of that list in Markdown, so
    // the empty line between them goes.
    joinAbove(index) {
      const item = this.listItemAt(index);
      const above = item ? this.itemBefore(index, item.indent) : -1;
      const own = (row) => this.lines[row].text.slice(quoteOf(this.lines[row]).length).trim();
      if (above < 0 || own(index - 1) || !own(index - 2)) return;
      const mark = ({prefix}) => prefix.match(/[-+*.)]/)?.[0];
      if (mark(item) !== mark(this.listItemAt(above))) return;
      const {text} = this.lines[index];
      this.rewriteInStep(
        new Map([
          [index - 1, null],
          [index, text],
        ]),
      );
    }

    // The next row with text below line `index`: how many items it is in, and whether it
    // is a numbered one.
    rowBelow(index) {
      const empty = (line) => line && !line.text.slice(quoteOf(line).length).trim();
      do index++;
      while (empty(this.lines[index]));
      const line = this.lines[index];
      return (
        line && {line, depth: itemsOf(line)?.length || 0, ordered: itemOf(line)?.type === 'ordered'}
      );
    }

    // Of several edits in one step, the first knows how deep the row was.
    noteBelow(below) {
      const {line, depth} = this.below || {};
      if (!depth || this.lines[line.index] !== line) this.below = below;
    }

    // What the row below an edit was before it, it stays: nested as far as its items are
    // still there, and an item of its own.
    keepBelow() {
      const {line, depth, ordered, emptied} = this.below || {};
      this.below = null;
      if (!line || this.lines[line.index] !== line) return;
      if (emptied || (itemsOf(line)?.length || 0) < depth) this.moveOut(line, emptied);
      const text = ['paragraph', 'continuation', 'quote'];
      if (!ordered || itemOf(line) || !text.includes(line.block.type)) return;
      const {index} = line;
      this.rewriteInStep(new Map([[index, fromOne(line.text)]]));
      this.listEdit ||= {first: index, last: index, step: this.history.at(-1)};
    }

    // Moves the rows from `line` on out of an item that is gone. Set in that far, they
    // would be read as code, or, where an empty line took its place, as part of the item
    // above it.
    moveOut(line, emptied) {
      if (['inside', 'close'].includes(line.fence.kind)) return;
      const level = levelOf(line);
      const column = (row) => helpers.doc.indentation(row.text.slice(quoteOf(row).length));
      const above = this.lines[line.index - 1];
      const open = (!emptied && above && levelOf(above) === level && itemsOf(above)) || [];
      let margin = column(line);
      const limit = open.findLast(({content}) => content <= margin)?.content ?? 0;
      const texts = new Map();
      for (let {index} = line, row; (row = this.lines[index]); index++) {
        if (levelOf(row) !== level) break;
        if (!row.text.slice(quoteOf(row).length).trim()) continue;
        if (column(row) < limit + 2) break;
        margin = Math.min(margin, column(row));
        texts.set(row.index, shift(row, limit - margin));
      }
      if (texts.size) this.rewriteInStep(texts);
    }

    // Numbers the lists around the last edit 1, 2, 3 as they show, as part of
    // that edit's undo step. A list keeps the number it starts with, also when
    // its first item was the one removed.
    settleLists() {
      this.keepBelow();
      const edit = this.listEdit;
      this.listEdit = null;
      if (!edit || edit.step !== this.history.at(-1)) return;
      if (edit.made) this.joinAbove(edit.first);
      const texts = new Map();
      const seen = new Set();
      for (let index = Math.max(0, edit.first - 1); index <= edit.last + 1; index++) {
        if (seen.has(index) || !itemsOf(this.lines[index])?.length) continue;
        const level = levelOf(this.lines[index]);
        const member = (line) => line && itemsOf(line)?.length && levelOf(line) === level;
        let from = index;
        while (member(this.lines[from - 1])) from--;
        let to = index;
        while (member(this.lines[to + 1])) to++;
        this.numberRun(from, to, edit, texts);
        for (let line = from; line <= to; line++) seen.add(line);
      }
      if (texts.size) this.rewriteInStep(texts);
    }

    numberRun(from, to, edit, texts) {
      const levels = [];
      const shiftAt = (column) => levels.findLast((level) => level?.content <= column)?.shift || 0;
      for (let index = from; index <= to; index++) {
        const line = this.lines[index];
        const item = itemOf(line);
        if (!item) {
          const literal = line.block.type === 'blank';
          const column = helpers.doc.indentation(line.text.slice(quoteOf(line).length));
          const delta = literal ? 0 : shiftAt(column);
          if (delta) texts.set(index, shift(line, delta));
          continue;
        }
        levels.length = Math.min(levels.length, item.indent + 1);
        const level = (levels[item.indent] ||= {});
        const outer = item.indent ? levels[item.indent - 1]?.shift || 0 : 0;
        level.content = item.items.at(-1).content;
        level.shift = outer;
        let text = shift(line, outer);
        const marker = item.type === 'ordered' && item.prefix.match(/(\d+)([.)])/);
        if (marker) {
          let number = Number.parseInt(marker[1], 10);
          if (level.delimiter === marker[2]) number = level.next;
          else if (edit.restart && index >= edit.first && index <= edit.last + 1) {
            if (index <= edit.last || item.indent) number = 1;
          } else if (index === edit.head) {
            const start = edit.starts?.[item.indent];
            if (start?.delimiter === marker[2]) number = Math.min(number, start.number);
          }
          text = text.replace(/\d+(?=[.)])/, String(number));
          level.shift += String(number).length - marker[1].length;
          level.next = number + 1;
        }
        level.delimiter = marker ? marker[2] : null;
        if (text !== line.text) texts.set(index, text);
      }
    }

    // Replaces whole lines, or takes out those that are null, as part of the last undo
    // step. The caret stays the same distance from the end of its line.
    rewriteInStep(texts) {
      const step = this.history.at(-1);
      const now = this.source;
      const before =
        now.slice(0, step.start) + step.removed + now.slice(step.start + step.inserted.length);
      const selection = this.selection();
      const place = (offset) => {
        const {line} = this.offsets.locate(offset);
        const gone = [...texts].filter(([row, text]) => text === null && row < line).length;
        return {line: line - gone, back: this.lineEnd(line) - offset};
      };
      const [start, end] = [place(selection.start), place(selection.end)];
      const first = Math.min(...texts.keys());
      const last = Math.max(...texts.keys());
      const rows = this.lines
        .slice(first, last + 1)
        .map(({text}, at) => (texts.has(first + at) ? texts.get(first + at) : text));
      this.replaceRange(
        this.offsets.prefix(first),
        this.lineEnd(last),
        rows.filter((text) => text !== null).join('\n'),
        {
          inputType: 'insertReplacementText',
          record: false,
        },
      );
      const at = ({line, back}) => Math.max(this.offsets.prefix(line), this.lineEnd(line) - back);
      this.setSelection(at(start), at(end), selection.direction);
      const {start: from, end: to, inserted} = helpers.doc.changedRange(before, this.source);
      Object.assign(step, {start: from, removed: before.slice(from, to), inserted});
    }

    // Turns lines into items of `kind`, or list items back into paragraphs when
    // they all are that kind. Blank lines between them go, nesting stays, and
    // the caret keeps its place in the text.
    convertToList(kind, selection, first, last) {
      const chosen = this.lines.slice(first, last + 1).filter((line) => line.text.trim());
      // A caret on an empty line starts the list there.
      if (!chosen.length) chosen.push(this.lines[first]);
      const point = (location) => ({
        line: chosen.findLast((line) => line.index <= location.line) || chosen[0],
        visible: location.visible,
      });
      const [start, end] = [selection.start, selection.end].map((offset) =>
        point(this.visibleLocation(offset)),
      );
      // In a quote or callout the list is made in it.
      const quote = this.quoteAround(chosen);
      const own = (line) =>
        quote ? contentOf(line) || {type: 'paragraph', prefix: ''} : line.block;
      const textOf = (line) => line.text.slice(quote ? quoteOf(line).length : 0);
      let items = chosen.filter((line) => own(line).type !== 'continuation');
      if (!items.length) items = chosen;
      const undo = items.length && items.every((line) => own(line).type === kind);
      const top = chosen[0].index;
      let bottom = chosen.at(-1).index;
      const rows = [];
      const at = new Map();
      const gap = (index) =>
        this.lines[index] &&
        (!quote || this.sameBox(top, index)) &&
        textOf(this.lines[index]).trim();
      if (undo) {
        for (const line of chosen) {
          const {type, prefix} = own(line);
          if (rows.length && type !== 'continuation') rows.push('');
          at.set(line, rows.length);
          rows.push(textOf(line).slice(prefix.length));
        }
        if (gap(top - 1)) {
          rows.unshift('');
          for (const [line, row] of at) at.set(line, row + 1);
        }
        if (gap(bottom + 1)) rows.push('');
      } else {
        // In the text of an item, the list is made in it.
        const depth = ({indent, items}) => indent ?? (items?.length || 0);
        const outer = (own(chosen[0]).items || []).slice(0, depth(own(chosen[0])));
        const written = writeItems(
          items.map((line) => {
            const {prefix, inner, checked} = own(line);
            return {
              kind,
              depth: depth(own(line)),
              body: textOf(line).slice(prefix.length + (inner?.prefix.length || 0)),
              checked: checked || inner?.checked,
            };
          }),
          outer.map((item) => item.content),
        );
        let item = null;
        for (const line of chosen) {
          const first = items.includes(line);
          if (first) item = written[items.indexOf(line)];
          at.set(line, rows.length);
          if (first) rows.push(item.text);
          else rows.push(item ? ' '.repeat(item.content) + own(line).body : textOf(line));
        }
        // What is nested in the last item follows its text.
        const tail = items.at(-1);
        if (tail && listKinds.has(own(tail).type)) {
          const delta = written.at(-1).content - own(tail).items.at(-1).content;
          const nested = this.itemEnd(tail.index);
          for (let index = bottom + 1; index <= nested; index++)
            rows.push(textOf({...this.lines[index], text: shift(this.lines[index], delta)}));
          bottom = Math.max(bottom, nested);
        }
      }
      const before = chosen.map((line) => ({...line}));
      const source = rows.map((row) => (row ? quote + row : quote.trimEnd())).join('\n');
      this.replaceRange(this.offsets.prefix(top), this.lineEnd(bottom), source, {
        inputType: 'insertReplacementText',
      });
      const offset = ({line, visible}) => this.sourceForVisible(top + at.get(line), visible);
      this.setSelection(offset(start), offset(end), selection.direction);
      this.amendLastStep(selection);
      this.noteListEdit(top, top + rows.length - 1, before);
    }

    // A block pasted on an empty item or heading takes its place, as one from the menu
    // does. Returns whether it did.
    pasteOver(selection, text) {
      const {line: index} = this.visibleLocation(selection.start);
      const line = this.lines[index];
      const own = contentOf(line);
      const item = itemOf(line);
      if (!(item || own?.type === 'heading') || own.body.trim()) return false;
      if (item && this.itemEnd(index) > index) return false;
      const first = global.marked?.lexer?.(text, {gfm: true}).find(({type}) => type !== 'space');
      const joins = ['paragraph', 'text', item && 'list'];
      if (!first || joins.includes(first.type)) return false;
      const quote = quoteOf(line);
      const beside = (step) => {
        const row = this.lines[index + step];
        return row && levelOf(row) === levelOf(line) && row.text.slice(quoteOf(row).length).trim();
      };
      const rows = text.trimEnd().split('\n');
      if (beside(-1)) rows.unshift('');
      const blank = quote.trimEnd();
      const source = rows.map((row) => (row ? quote + row : blank)).join('\n');
      const after = beside(1) ? `\n${blank}` : '';
      const start = this.offsets.prefix(index);
      this.replaceRange(start, this.lineEnd(index), source + after, {inputType: 'insertFromPaste'});
      this.setSelection(start + source.length);
      this.amendLastStep(selection);
      return true;
    }

    // Several pasted lines in a list item become items. Returns whether it did;
    // text with other blocks in it is pasted as it is.
    pasteItems(selection, text) {
      const start = this.visibleLocation(selection.start);
      const end = this.visibleLocation(selection.end);
      const line = this.lines[start.line];
      const item = itemOf(line);
      if (!item || start.line !== end.line) return false;
      if (/^\s*(?:`{3}|~{3}|\$\$)/m.test(text)) return false;
      const pasted = [];
      let context = null;
      for (const row of text.split('\n')) {
        context = helpers.doc.describe(row, {kind: 'none'}, context);
        if (context.type !== 'blank') pasted.push({...context, row});
      }
      const simple = ['paragraph', 'continuation', ...listKinds];
      if (!pasted.length || !pasted.every((block) => simple.includes(block.type))) return false;
      const quote = quoteOf(line);
      const skip = quote.length + item.prefix.length;
      const base = this.offsets.prefix(start.line);
      const head = line.text.slice(skip, this.sourceForVisible(start.line, start.visible) - base);
      const tail = line.text.slice(this.sourceForVisible(end.line, end.visible) - base);
      const own = {
        kind: item.type,
        marker: item.type === 'bullet' ? item.prefix.trim() : null,
        checked: item.checked,
      };
      const rows = pasted.map((block) =>
        listKinds.has(block.type)
          ? {
              kind: block.type,
              depth: item.indent + block.indent,
              body: block.body,
              checked: block.checked,
            }
          : {...own, checked: false, depth: item.indent, body: block.row.trim()},
      );
      // The first line goes on the caret's item, unless it is an item itself.
      if (head.trim() && listKinds.has(pasted[0].type))
        rows.unshift({...own, depth: item.indent, body: head.trimEnd()});
      else if (head.trim()) rows[0] = {...own, depth: item.indent, body: head + rows[0].body};
      const outer = item.items.slice(0, -1).map((entry) => entry.content);
      const written = writeItems(rows, outer).map((row) => quote + row.text);
      const source = written.join('\n');
      this.replaceRange(base, base + line.text.length, source + tail, {
        inputType: 'insertFromPaste',
      });
      this.setSelection(base + source.length);
      this.amendLastStep(selection);
      return true;
    }
  }

  global.VylkZenLists = {
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(ListMethods.prototype))
        if (name !== 'constructor') prototype[name] = ListMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
