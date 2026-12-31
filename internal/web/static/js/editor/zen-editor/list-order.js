(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const zenText = global.VylkZenText;
  const places = global.VylkZenPlaces;
  const {fromOne, itemOf, itemsAt, levelOf, quoteOf, shift} = global.VylkZenListModel;
  const {contentOf} = doc;

  // What an edit leaves to put right in lists: numbers, the margins of what moved, and lists
  // that came together.
  class ListOrder {
    // The lists that open at the caret while typing.
    closeLists() {
      this.slash?.close();
      this.mention?.close();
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

    // Of several edits in one step, the first knows what the row was in.
    noteBelow(below) {
      const {line, held} = this.below || {};
      if (!held?.some((items) => items.length) || this.lines[line.index] !== line)
        this.below = below;
    }

    // Remembers what the item without text at line `index` or above it starts with, for
    // `fillItem`.
    noteLead(index) {
      const at = [index - 1, index].find((row) => this.lines[row] && this.leads(row));
      if (at !== undefined) this.lead = {index: at, kind: this.leads(at)};
    }

    // Numbers the lists around the last edit 1, 2, 3 as they show, as part of
    // that edit's undo step. A list keeps the number it starts with, also when
    // its first item was the one removed.
    settleLists() {
      this.keepBelow();
      this.fillItem();
      const edit = this.listEdit;
      this.listEdit = null;
      if (!edit || edit.step !== this.history.at(-1)) return;
      if (edit.made) this.joinAbove(edit.first);
      const texts = new Map();
      const seen = [];
      for (let index = Math.max(0, edit.first - 1); index <= edit.last + 1; index++)
        this.lines[index]?.block.levels.forEach((items, level) => {
          if (items.length && !(index <= seen[level]))
            seen[level] = this.numberList(index, level, edit, texts);
        });
      if (texts.size) this.rewriteInStep(texts);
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

    // The next row with text below line `index`: the items it is in, whether it is a
    // numbered one, and whether it is right below an item without text.
    rowBelow(index) {
      const empty = (line) => line && !line.text.slice(quoteOf(line).length).trim();
      do index++;
      while (empty(this.lines[index]));
      const line = this.lines[index];
      if (!line) return line;
      const above = this.lines[line.index - 1];
      const item = itemOf(above);
      const held = item && itemsAt(line, levelOf(above)).length > item.indent;
      const first = Boolean(held && doc.bare(item)) && !itemOf(line);
      const ordered = itemOf(line)?.type === 'ordered';
      return {
        line,
        held: line.block.levels,
        ordered,
        first,
        type: contentOf(line).type,
      };
    }

    // What the row below an edit was before it, it stays: nested as far as its items are
    // still there, and an item of its own.
    keepBelow() {
      const {held, ordered, first, type, emptied = -1} = this.below || {};
      let {line} = this.below || {};
      this.below = null;
      if (!line || this.lines[line.index] !== line) return;
      const lostAt = (from = 0) =>
        held.findIndex(
          (items, level) => level >= from && itemsAt(line, level).length < items.length,
        );
      const lost = lostAt() >= 0;
      if (lost) line = this.closeUp(line);
      const {index: at} = line;
      let next = emptied >= 0 && this.moveOut(line, emptied, true);
      for (let level = lostAt(); level >= 0; level = lostAt(level + 1)) {
        next = this.moveOut(line, level, false);
        line = this.lines[at];
      }
      line = this.keepApart(line, type, held.length, first && !lost);
      const text = ['paragraph', 'continuation', 'quote'];
      for (const row of [ordered && line, next]) {
        if (!row || itemOf(row) || !text.includes(row.block.type)) continue;
        const {index} = row;
        this.rewriteInStep(new Map([[index, fromOne(row.text)]]));
        this.listEdit ||= {first: index, last: index, step: this.history.at(-1)};
        this.listEdit.last = Math.max(this.listEdit.last, index);
      }
    }

    // Puts a blank line above `line`, which was of `type` and in `depth` quotes and the
    // note, where what is above it now would take it in: text makes a heading of a divider
    // and text of a table, and a table, a section or a deeper quote takes in text. So does
    // text typed in an item without any, for what that item holds. Returns the line then.
    keepApart(line, type, depth, first) {
      const above = this.lines[line.index - 1];
      if (!above) return line;
      const {block} = above;
      let joins = false;
      if (type === 'divider') joins = /^[ \t>]*-+[ \t]*$/.test(line.text) && doc.textLine(above);
      else if (type === 'table') joins = !line.block.table && doc.textLine(above);
      else if (['paragraph', 'continuation'].includes(type))
        joins =
          block.table ||
          block.type === 'details-close' ||
          (block.levels.length > depth && doc.continuable(block)) ||
          (first && itemOf(above) && contentOf(above).body);
      if (!joins) return line;
      const level = Math.min(levelOf(line), levelOf(above), depth - 1);
      const blank = quoteOf(line, level).trimEnd();
      this.rewriteInStep(new Map([[line.index, `${blank}\n${line.text}`]]));
      return this.lines[line.index + 1];
    }

    // An item without text holds only what starts right below it, so the blank lines go when
    // its text does. Returns the line as it is then.
    closeUp(line) {
      let top = line.index - 1;
      while (top > 0 && places.emptyRow(this.lines[top])) top--;
      const item = this.listItemAt(top);
      if (!item || !doc.bare(item) || top === line.index - 1) return line;
      const texts = new Map([[line.index, line.text]]);
      for (let row = top + 1; row < line.index; row++) texts.set(row, null);
      this.rewriteInStep(texts);
      return this.lines[top + 1];
    }

    // The text left of the block that started an item goes on the item's own line, and an
    // item moved out of one that held nothing else takes its place.
    fillItem() {
      const {index, kind} = this.lead || {};
      this.lead = null;
      const [line, below] = [this.lines[index], this.lines[index + 1]];
      const item = itemOf(line);
      if (!below || !item || !doc.bare(item) || this.leads(index)) return;
      const own = contentOf(below);
      const level = levelOf(line);
      const nested = itemOf(below);
      const caret = this.offsets.locate(this.selection().start).line;
      if (places.emptyRow(below)) {
        if (caret !== index + 1) return;
      } else {
        const alike = levelOf(below) === level && places.sameItems(line.block, below.block, level);
        const moved = kind === 'item' && nested?.indent === item.indent;
        if (!alike || !(nested ? moved : this.textInItem(below))) return;
      }
      const body = below.text.slice(quoteOf(below).length + own.prefix.length).trimStart();
      const mark = nested
        ? below.text.slice(0, -body.length || undefined)
        : `${line.text.trimEnd()} `;
      this.rewriteInStep(
        new Map([
          [index, null],
          [index + 1, mark + body],
        ]),
      );
      if (caret === index) this.setSelection(this.offsets.prefix(index) + mark.length);
    }

    // Moves the rows from `line` on out of an item that is gone. Set in that far, they
    // would be read as code, or, where an empty line took its place, as part of the item
    // above it. The item was `level` quotes in. Returns the row below them.
    moveOut(line, level, emptied) {
      if (['inside', 'close'].includes(line.fence.kind)) return null;
      const own = (row) => row.text.slice(quoteOf(row, level).length);
      const column = (row) => places.indentation(own(row));
      let margin = column(line);
      let {index} = line;
      // The empty lines of a quote go with what is in it, however they read now.
      const joins = (row) => row && /^[ \t]*>[ \t>]*$/.test(own(row)) && column(row) >= margin;
      while (joins(this.lines[index - 1])) index--;
      const above = this.lines[index - 1];
      const open = !emptied && above ? itemsAt(above, level) : [];
      const section = (!level && line.block.details?.column) || 0;
      const limit = open.findLast(({content}) => content <= margin)?.content ?? section;
      const texts = new Map();
      for (let row; (row = this.lines[index]); index++) {
        if (levelOf(row) < level) break;
        if (!own(row).trim()) continue;
        if (column(row) < limit + 2) break;
        margin = Math.min(margin, column(row));
        texts.set(row.index, shift(row, limit - margin, level));
      }
      if (texts.size) this.rewriteInStep(texts);
      return this.lines[index];
    }

    // Numbers the list around line `index`, `level` quotes in. Returns its last line.
    numberList(index, level, edit, texts) {
      const {block} = this.lines[index];
      const member = (line) =>
        line && itemsAt(line, level).length && places.sameItems(block, line.block, level);
      let from = index;
      while (member(this.lines[from - 1])) from--;
      let to = index;
      while (member(this.lines[to + 1])) to++;
      this.numberRun(from, to, level, edit, texts);
      return to;
    }

    numberRun(from, to, quotes, edit, texts) {
      const levels = [];
      const shiftAt = (column) => levels.findLast((level) => level?.content <= column)?.shift || 0;
      for (let index = from; index <= to; index++) {
        const line = {...this.lines[index], text: texts.get(index) ?? this.lines[index].text};
        const item = levelOf(line) === quotes && itemOf(line);
        if (!item) {
          const literal = line.block.type === 'blank';
          const column = places.indentation(line.text.slice(quoteOf(line, quotes).length));
          const delta = literal ? 0 : shiftAt(column);
          if (delta) texts.set(index, shift(line, delta, quotes));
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
      const {start: from, end: to, inserted} = zenText.changedRange(before, this.source);
      Object.assign(step, {start: from, removed: before.slice(from, to), inserted});
    }
  }

  global.VylkZenEditor.add(ListOrder);
})(typeof window !== 'undefined' ? window : globalThis);
