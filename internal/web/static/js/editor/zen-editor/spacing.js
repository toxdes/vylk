(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const navigation = global.VylkZenNavigation;
  const {bodyStart, contentOf} = doc;

  const pendingParagraph = {type: 'paragraph'};

  const emptyLine = {type: 'blank'};

  // The space between blocks, and the empty lines of the source that make it.
  class Spacing {
    // Each blank line carries the gap it represents, and so does an empty line between
    // two blocks of a quote. The attribute is written only when it changes, so typing
    // never rewrites unchanged lines.
    applyGaps(from, to) {
      const last = Math.min(to, this.lines.length - 1);
      for (let index = Math.max(0, from); index <= last; index++) {
        const {block, element} = this.lines[index];
        const lead = this.leads(index);
        if ((element.dataset.zenLead || '') !== lead) {
          if (lead) element.dataset.zenLead = lead;
          else delete element.dataset.zenLead;
        }
        if (block.type !== 'blank' && !block.quotes) continue;
        const gap = this.spacing(index) ? this.gapAt(index) : undefined;
        if (element.dataset.zenGap === gap) continue;
        if (gap) element.dataset.zenGap = gap;
        else delete element.dataset.zenGap;
      }
      this.syncCaretGaps();
    }

    // Whether the line at `index` is part of the space between two blocks. The last empty
    // line of a quote or a callout is where its text goes on.
    spacing(index) {
      const {block} = this.lines[index] || {};
      if (!block?.quotes) return block?.type === 'blank';
      return this.spacingRow(index, index - 1) && this.sameBox(index, index + 1);
    }

    // The kind of block that starts an item without text, whose marker is drawn beside it.
    leads(index) {
      const [line, below] = [this.lines[index], this.lines[index + 1]];
      const item = line.block.inner || line.block;
      if (!below || !['bullet', 'ordered'].includes(item.type) || !doc.bare(item)) return '';
      const {block} = below;
      const level = line.block.levels.length - 1;
      const inside = block.levels[level]?.length > item.indent;
      if (!inside || !places.sameItems(line.block, block, level)) return '';
      const own = block.levels.length > level + 1 ? block : block.inner || block;
      if (own.type === 'heading') return `h${own.level}`;
      if (places.isList(own.type)) return own.indent > item.indent ? 'item' : '';
      if (block.type === 'code' || block.type === 'table' || block.type === 'divider')
        return block.levels.length > level + 1 ? 'block' : block.type;
      return ['paragraph', 'continuation'].includes(own.type) ? '' : 'block';
    }

    // A line that shows no text and no empty line. The caret passes it; an empty line that
    // shows as a line is a place to write.
    onlySpace(index) {
      if (this.lines[index]?.element.dataset.zenLead) return true;
      return this.spacing(index) && this.gapAt(index) !== 'line';
    }

    spacedBlock(index) {
      if (this.spacing(index)) return emptyLine;
      const block = this.lines[index]?.block;
      return block?.inner || block;
    }

    // The spacing of the blank line at `index`, from the blocks `blockAt` puts
    // around it. A run of blanks opens with the gap its neighbours name; each
    // further blank is an empty line, and a run of three or more closes with the
    // gap again, so an empty paragraph keeps the spacing it had holding the caret.
    gapAt(index, blockAt = (i) => this.spacedBlock(i)) {
      if (index === 0) return 'first';
      // Inside a run neither edge is needed; finding them would rescan the run per blank.
      if (blockAt(index - 1)?.type === 'blank' && blockAt(index + 1)?.type === 'blank')
        return 'line';
      let start = index;
      while (blockAt(start - 1)?.type === 'blank') start--;
      let end = index;
      while (blockAt(end + 1)?.type === 'blank') end++;
      const closes = index === end && end - start >= 2 && start > 0;
      if (index !== start && !closes) return 'line';
      return doc.blankGap(blockAt(start - 1), blockAt(end + 1));
    }

    // A blank line holding the caret is spaced as the paragraph it is about to
    // become; its blank neighbours carry that spacing until the caret leaves.
    syncCaretGaps() {
      for (const element of this.caretGaps || []) delete element.dataset.zenCaretGap;
      this.caretGaps = [];
      const active = this.lineAt(this.activeLine);
      if (!active || !this.spacing(active.index)) return;
      const block = (index) =>
        index === active.index ? pendingParagraph : this.spacedBlock(index);
      for (const index of [active.index - 1, active.index + 1]) {
        if (!this.spacing(index)) continue;
        const {element} = this.lines[index];
        const gap = this.gapAt(index, block);
        if (gap === element.dataset.zenGap) continue;
        element.dataset.zenCaretGap = gap;
        this.caretGaps.push(element);
      }
    }

    // A blank line, or in a quote an empty quoted one, next to line `beside`. A deeper
    // one is an empty quote in that quote.
    spacingRow(index, beside) {
      const block = this.lines[index]?.block;
      if (block?.type === 'blank') return this.lines[index].fence.kind === 'none';
      if (!this.sameBox(index, beside) || block.quotes > this.lines[beside].block.quotes)
        return false;
      return !block.inner && places.emptyRow(this.lines[index]);
    }

    // The one empty line between two blocks, which shows as the space between them.
    isGap(index) {
      return (
        this.spacingRow(index, index - 1) &&
        this.filled(index - 1, index) &&
        this.filled(index + 1, index)
      );
    }

    filled(index, beside) {
      return Boolean(this.lines[index]) && !this.spacingRow(index, beside);
    }

    // One blank line is the space between two blocks. Each further one is an empty
    // line of its own, which goes before anything beside it does.
    dropSpacing(index, direction, inputType) {
      const {block, fence} = this.lines[index];
      if (fence.kind !== 'none') return false;
      const kept = block.type === 'continuation' || this.sameQuote(index, index - 1);
      if (direction < 0 && bodyStart(block) && !kept) return false;
      const near = index + direction;
      const extra = this.spacingRow(near, index) && !this.filled(near + direction, index);
      if (extra) this.removeRow(near, inputType);
      return extra || (block.type === 'blank' && this.leaveEmptyLine(index, direction, inputType));
    }

    // An empty line beside a block that is not text goes, and the caret moves into
    // the block, or selects it when it holds no text.
    leaveEmptyLine(index, direction, inputType) {
      if (!this.structuralUnit(direction) && !this.imageLineBeside(index, direction)) return false;
      const before = this.selection();
      if (!navigation.moveHorizontal(this, direction, true)) return false;
      const node = this.nodeSelection;
      const {start} = this.selection();
      const edge = this.filled(index + direction, index)
        ? index + direction
        : index + 2 * direction;
      // Between two blocks one blank line stays.
      const stays = this.filled(index - direction, index) ? direction : 0;
      const from =
        direction < 0 ? this.lineEnd(Math.min(index, edge - stays)) : this.offsets.prefix(index);
      const to =
        direction < 0 ? this.lineEnd(index) : this.offsets.prefix(Math.max(index, edge - stays));
      if (from === to) return true;
      const rows = direction < 0 ? 0 : edge - stays - index;
      this.replaceRange(from, to, '', {inputType});
      if (node?.image) this.selectImage(this.imageLineBeside(edge - rows + 1, -1)?.frame);
      else if (node) this.selectNodeUnit({first: node.first - rows, last: node.last - rows});
      else this.setSelection(direction < 0 ? start : start - (to - from));
      this.amendLastStep(before);
      return true;
    }

    // Line `index` with the empty lines beside it in the same quote, which go when the
    // block asked for there goes next to that quote.
    emptyRows(index) {
      let [first, last] = [index, index];
      const empty = (row) => this.sameBox(row, index) && places.emptyRow(this.lines[row]);
      while (empty(first - 1)) first--;
      while (empty(last + 1)) last++;
      return {first, last};
    }

    // Whether the line below `index` has text right below what `frame` tells of, which a
    // paragraph there would take in. Neither the end of its quote nor an item beside or
    // around its item is.
    textBelow(index, frame) {
      const line = this.lines[index + 1];
      const depth = frame.split('>').length - 1;
      if (!line || line.block.levels.length <= depth) return false;
      const items = line.block.levels[depth];
      const starts = line.block.levels.length === depth + 1 && this.listItemAt(index + 1);
      if (starts && items.at(-1).indent < places.inset(frame)) return false;
      return Boolean(line.text.slice(places.quotePart(line.text, depth).length).trim());
    }

    // Whether the line above `index` has text in the quotes that `frame` tells of.
    textAbove(index, frame) {
      const line = this.lines[index - 1];
      const depth = frame.split('>').length - 1;
      if (!line || line.block.levels.length <= depth) return false;
      if (depth && line.block.callout?.header) return false;
      // What an item without text holds starts right below it.
      const item = this.listItemAt(index - 1);
      if (item && !item.body.trim() && item.items.at(-1).content <= places.inset(frame))
        return false;
      return Boolean(line.text.slice(places.quotePart(line.text, depth).length).trim());
    }

    // The last line of the text that line `index` is in, with its line breaks.
    textEnd(index) {
      const {type} = contentOf(this.lines[index]);
      const text = type === 'paragraph' ? type : 'continuation';
      if (text !== type && !places.isList(type)) return index;
      const {quotes} = this.lines[index].block;
      const joins = (line) =>
        line &&
        line.block.quotes === quotes &&
        contentOf(line).type === text &&
        line.block.body.trim();
      while (joins(this.lines[index + 1])) index++;
      return index;
    }

    // The blank lines that keep a paragraph in place of lines `first` to `last` apart: from
    // text, an item or a quote right above, which would take it as one more line, and from
    // a list, because only one starting at 1 can follow text directly.
    gapsAround(first, last, frame) {
      const above = this.lines[first - 1];
      const own = ['paragraph', 'continuation', 'bullet', 'ordered', 'todo'];
      // A line right below a table is one more row, and one below a section part of its HTML.
      own.push('table', 'details-close');
      const joins =
        this.textAbove(first, frame) &&
        (own.includes(contentOf(above).type) || doc.continuable(above.block));
      const beside = this.lines[last + 1]?.block.levels.length === frame.split('>').length;
      const list = beside && this.textBelow(last, frame) && this.listItemAt(last + 1);
      const row = frame.trimEnd();
      return {above: joins ? `${row}\n` : '', below: list ? `\n${row}` : ''};
    }

    // The line breaks that open an empty paragraph below line `index`, with a blank
    // line on both sides, and the caret's place in them. It goes in the quote or item that
    // `frame` tells of: the one around the block that ends there.
    paragraphBelow(index, frame = this.frameBelow(index)) {
      const blank = frame.trimEnd();
      const above = `\n${blank}\n${frame}`;
      const next = this.lines[index + 1];
      if (next && this.textBelow(index, frame))
        return {gap: `${above}\n${blank}`, caret: above.length};
      const last = !frame && next && !next.text.trim() && !this.lines[index + 2];
      return {gap: last ? '\n' : above, caret: above.length};
    }

    // What holds the block that starts at line `index`. A quote is one block.
    frameBelow(index) {
      const {block} = this.lines[index];
      const quote = ['quote', 'callout'].includes(block.type);
      return quote ? places.frame(block, 0) : places.holder(block);
    }

    removeRow(index, inputType) {
      const {start} = this.selection();
      const at = this.offsets.prefix(index);
      const last = index === this.lines.length - 1;
      const size = this.lines[index].text.length + 1;
      this.replaceRange(last ? at - 1 : at, last ? at + size - 1 : at + size, '', {inputType});
      this.setSelection(start > at ? start - size : start);
    }
  }

  global.VylkZenEditor.add(Spacing);
})(typeof window !== 'undefined' ? window : globalThis);
