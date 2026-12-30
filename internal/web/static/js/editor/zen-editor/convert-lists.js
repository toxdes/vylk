(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const markdown = global.VylkZenMarkdown;
  const {bodyStart, contentOf} = doc;
  const {itemsAt, levelOf, quoteOf, shift, writeItems} = global.VylkZenListModel;

  // Turning lines into list items, and items into other blocks.
  class ConvertLists {
    // Makes the line the item that `kind` typed at its start would make.
    setItem(kind, line, options) {
      const at = this.offsets.prefix(line.index) + bodyStart(line.block);
      this.inOneStep(() => {
        this.replaceRange(at, this.lineEnd(line.index), options.body, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(at);
        if (contentOf(line).type !== kind)
          this.convertToList(kind, this.selection(), line.index, line.index);
      });
      this.amendLastStep(options.selectionBefore);
    }

    convertItem(kind, {index, block}, {body, selectionBefore}) {
      this.inOneStep(() => {
        const at = this.offsets.prefix(index) + bodyStart(block);
        this.replaceRange(at, this.lineEnd(index), '', {inputType: 'insertReplacementText'});
        this.remark(index, '', 'insertReplacementText');
        const {line} = this.visibleLocation(this.selection().start);
        this.setBlock(kind, {line, body});
      });
      this.amendLastStep(selectionBefore);
    }

    // Turns the selected lines into items of `kind`.
    makeList(kind, selection, first, last) {
      // The heading an item starts with becomes the item's text.
      const heading = first === last && first && /^h/.test(this.leads(first - 1));
      if (!heading) return this.convertToList(kind, selection, first, last);
      this.inOneStep(() => {
        this.setBlock('paragraph');
        this.fillItem();
        if (this.listItemAt(first - 1)?.type !== kind) this.setBlock(kind);
      });
      this.amendLastStep(selection);
    }

    // Turns lines into items of `kind`, or list items back into paragraphs when
    // they all are that kind. Blank lines between them go, nesting stays, and
    // the caret keeps its place in the text.
    convertToList(kind, selection, first, last) {
      const chosen = this.lines.slice(first, last + 1).filter((line) => line.text.trim());
      // A caret on an empty line starts the list there.
      if (!chosen.length) chosen.push(this.lines[first]);
      const point = (offset) => {
        const {line: index, visible} = this.visibleLocation(offset);
        return {line: chosen.findLast((line) => line.index <= index) || chosen[0], visible};
      };
      const [start, end] = [point(selection.start), point(selection.end)];
      // In a quote or callout the list is made in it.
      const quoted = this.inOneQuote(chosen);
      const own = (line) => (quoted ? contentOf(line) : line.block);
      const from = {
        quoted,
        chosen,
        own,
        textOf: (line) => line.text.slice(quoted ? quoteOf(line).length : 0),
        items: chosen.filter((line) => own(line).type !== 'continuation'),
      };
      if (!from.items.length) from.items = chosen;
      const undo = from.items.every((line) => own(line).type === kind);
      const {rows, at, bottom} = undo ? this.rowsOfText(from) : this.rowsOfList(kind, from);
      const top = chosen[0].index;
      const before = chosen.map((line) => ({...line}));
      const quote = quoted ? places.frame(chosen[0].block, undefined, false) : '';
      const source = rows.map((row) => (row ? quote + row : quote.trimEnd())).join('\n');
      this.replaceRange(this.offsets.prefix(top), this.lineEnd(bottom), source, {
        inputType: 'insertReplacementText',
      });
      const offset = ({line, visible}) => this.sourceForVisible(top + at.get(line), visible);
      this.setSelection(offset(start), offset(end), selection.direction);
      this.amendLastStep(selection);
      this.noteListEdit(top, top + rows.length - 1, before);
    }

    // Whether there is text right beside the lines to convert, in what holds them.
    textBeside(index, {quoted, chosen, textOf}) {
      const line = this.lines[index];
      return line && (!quoted || this.sameBox(chosen[0].index, index)) && textOf(line).trim();
    }

    // The items `from` as paragraphs: the new rows, which of them each line is `at`, and the
    // last line they take the place of.
    rowsOfText(from) {
      const {chosen, items, own, textOf} = from;
      const rows = [];
      const at = new Map();
      const bottom = chosen.at(-1).index;
      // Out of a nested list, they are text of the item around it.
      const around = items.map((line) => own(line).items.at(-2)?.content || 0);
      const inset = ' '.repeat(Math.min(...around));
      if (this.textBeside(chosen[0].index - 1, from)) rows.push('');
      for (const line of chosen) {
        const {type, prefix} = own(line);
        if (at.size && type !== 'continuation') rows.push('');
        at.set(line, rows.length);
        rows.push(inset + textOf(line).slice(prefix.length));
      }
      if (this.textBeside(bottom + 1, from)) rows.push('');
      return {rows, at, bottom};
    }

    // The same for the lines `from` as items.
    rowsOfList(kind, from) {
      const {quoted, chosen, items, own, textOf} = from;
      const rows = [];
      const at = new Map();
      let bottom = chosen.at(-1).index;
      // In the text of an item, the list is made in it.
      const depth = ({indent, items}) => indent ?? (items?.length || 0);
      const outer = itemsAt(chosen[0]).slice(0, depth(own(chosen[0])));
      const written = writeItems(
        items.map((line) => {
          const {prefix, inner, checked} = own(line);
          return {
            kind,
            depth: depth(own(line)),
            body: textOf(line).slice(prefix.length + (inner?.prefix.length || 0)),
            checked: kind === 'todo' ? Boolean(checked || inner?.checked) : undefined,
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
      if (places.isList(own(tail).type)) {
        const delta = written.at(-1).content - own(tail).items.at(-1).content;
        const nested = this.itemEnd(tail.index);
        const level = quoted ? levelOf(tail) : 0;
        for (const line of this.lines.slice(bottom + 1, nested + 1))
          rows.push(shift(line, delta, level).slice(quoteOf(line, level).length));
        bottom = Math.max(bottom, nested);
      }
      // Text right below would be more of the last item.
      const below = this.lines[bottom + 1];
      if (
        this.textBeside(bottom + 1, from) &&
        ['paragraph', 'continuation'].includes(own(below).type)
      )
        rows.push('');
      return {rows, at, bottom};
    }

    // A list item becomes a block other than an item: it leaves the list, as with Backspace
    // at its start, and an empty one is replaced.
    insertBlockFromListItem(kind, line, options) {
      if (options.body.trim()) return this.convertItem(kind, line, options);
      const block = markdown.blockSource(kind, '');
      if (!block) return false;
      const selectionBefore = options.selectionBefore || this.selection();
      const start = this.offsets.prefix(line.index);
      const end = start + line.text.length;
      const frame = this.frameAround(kind, [line]);
      const parts =
        ['callout', 'collapsible'].includes(kind) && this.lines[line.index + 1]?.block.quotes;
      // A numbered item right below a quote would be more of its text.
      const {below} = ['quote', 'callout'].includes(kind)
        ? this.gapsAround(line.index, line.index, frame)
        : {};
      const trailing = kind === 'table' || parts || below ? '\n' : '';
      const leading = this.breakAbove({kind, first: line.index, frame});
      const {source, caret} = places.framed(
        leading + block.source + trailing,
        leading.length + block.bodyStart,
        frame,
      );
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + caret);
      this.amendLastStep(selectionBefore);
      return true;
    }
  }

  global.VylkZenEditor.add(ConvertLists);
})(typeof window !== 'undefined' ? window : globalThis);
