(function (global) {
  'use strict';

  let helpers = null;

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Blocks a quote or callout cannot hold. They go next to it.
  const outside = new Set(['callout', 'collapsible']);

  // What a line is inside its quote or callout.
  function contentOf({block}) {
    return block.type === 'quote' ? block.inner || {type: 'paragraph', prefix: ''} : block;
  }

  // Source length of the syntax before a line's inline body.
  function bodyStart(block) {
    return block.prefix.length + (block.inner?.prefix.length || 0);
  }

  // Block-level editing: Enter, deletion at block edges, indentation, block
  // conversion and checkboxes. `attach` copies these onto the editor prototype.
  class BlockMethods {
    // Opener and closer of the code block holding line `index`. `close` is -1
    // while a fence is still open at the end of the note.
    codeBlock(index) {
      let open = index;
      while (open > 0 && this.lines[open].fence.kind !== 'open') open--;
      let close = index;
      while (close < this.lines.length && this.lines[close].fence.kind !== 'close') close++;
      return {open, close: close < this.lines.length ? close : -1};
    }

    // Removes both fences of a code block. Its lines become paragraphs.
    unwrapCode(index, inputType) {
      const {open, close} = this.codeBlock(index);
      const last = close < 0 ? this.lines.length - 1 : close;
      const body = this.lines.slice(open + 1, close < 0 ? last + 1 : close);
      const start = this.offsets.prefix(open);
      const end = this.lineEnd(last);
      const rows = body.map((line) => line.text);
      const {fence, block} = this.lines[open];
      const prefix = fence.item ? block.prefix : body[0]?.block.prefix || '';
      if (body.length) rows[0] = prefix + body[0].block.body;
      this.replaceRange(start, end, rows.join('\n'), {inputType});
      this.setSelection(start + (body.length ? prefix.length : 0));
    }

    // The opener and summary of a section. A hand-written section may run to
    // the end of the note without a closer, and its title still edits.
    titleRange(anchor) {
      const open = this.lines[anchor];
      const kind = open?.block.type;
      if (kind !== 'details-open' && kind !== 'details-summary') return null;
      const summary = kind === 'details-summary' ? anchor : anchor + 1;
      if (this.lines[summary]?.block.type !== 'details-summary') return null;
      return {anchor, summary};
    }

    // The opener, summary and closer of the section whose opener is `anchor`.
    // Recomputed on demand because line indices change with every edit. A
    // section without `</details>` runs to the end of the note, as Rich draws
    // it: `close` is then one past the last line and `closed` is false.
    detailsRange(anchor) {
      const range = this.titleRange(anchor);
      if (!range) return null;
      for (let index = range.summary + 1; index < this.lines.length; index++) {
        const block = this.lines[index].block;
        if (block.type === 'details-close' && block.details?.anchor === anchor)
          return {...range, close: index, closed: true};
      }
      return {...range, close: this.lines.length, closed: false};
    }

    // The offset just past the section's closer, or the end of the note.
    sectionEnd(range) {
      if (!range.closed) return this.length;
      return this.lineEnd(range.close);
    }

    // True when the line is blank and every body line after it is blank too:
    // Enter there leaves the section instead of adding another empty line.
    sectionTail(index) {
      const details = this.lines[index].block.details;
      if (!details || details.anchor < 0 || this.lines[index].text.trim()) return false;
      const range = this.detailsRange(details.anchor);
      if (!range || index >= range.close) return false;
      for (let cursor = index; cursor < range.close; cursor++)
        if (this.lines[cursor].text.trim()) return false;
      return true;
    }

    // Writes or removes the opener's bare `open` attribute without moving the
    // caret to the hidden opener row.
    setDetailsOpen(anchor, open, inputType = 'insertReplacementText') {
      const line = this.lines[anchor];
      const match = /^([ \t]*<details)([ \t]+open)?([ \t]*>.*)$/i.exec(line?.text || '');
      if (!match) return false;
      return this.rewriteLine(
        anchor,
        open ? `${match[1]} open${match[3]}` : match[1] + match[3],
        inputType,
      );
    }

    // Replaces a structural line's text in one undo step; the caret keeps its
    // place instead of moving onto the hidden line.
    rewriteLine(index, next, inputType) {
      const line = this.lines[index];
      if (next === line.text) return false;
      const selectionBefore = this.selection();
      const base = this.offsets.prefix(index);
      const shift = (offset) => (offset >= base ? offset + next.length - line.text.length : offset);
      this.replaceRange(base, base + line.text.length, next, {inputType});
      this.setSelection(shift(selectionBefore.start), shift(selectionBefore.end));
      this.amendLastStep(selectionBefore);
      return true;
    }

    // The offset just before a title's closing `</summary>`.
    titleEnd(summaryIndex) {
      return this.lineEnd(summaryIndex) - (this.lines[summaryIndex].block.suffix?.length || 0);
    }

    // The triangle is a button, so a click or Enter/Space on it toggles.
    toggleDetails(line) {
      const anchor = line.block.details?.anchor;
      if (anchor === undefined || anchor < 0) return;
      const range = this.detailsRange(anchor);
      if (!range) return;
      const open = !this.lines[range.summary].block.details.open;
      const selection = this.selection();
      const sectionStart = this.offsets.prefix(range.anchor);
      const inside = selection.start >= sectionStart && selection.end <= this.sectionEnd(range);
      this.setDetailsOpen(anchor, open);
      if (inside) this.setSelection(this.titleEnd(range.summary));
    }

    // Tab in a section title moves into its body, opening it; Shift+Tab in the
    // body returns to the end of the title.
    sectionTab(index, backward) {
      const line = this.lines[index];
      const anchor = line?.block.details?.anchor;
      if (anchor === undefined || anchor < 0) return false;
      const range = this.detailsRange(anchor);
      if (!range) return false;
      if (line.block.type !== 'details-summary') {
        if (!backward || index <= range.summary || index >= range.close) return false;
        this.setSelection(this.titleEnd(range.summary));
        return true;
      }
      if (backward) return false;
      const first = range.summary + 1;
      if (first >= range.close) {
        this.enterSummary(range.summary);
        return true;
      }
      if (!this.lines[range.summary].block.details.open) this.setDetailsOpen(range.anchor, true);
      let target = first;
      while (target < range.close - 1 && !this.lines[target].text.trim()) target++;
      if (!this.lines[target].text.trim()) target = first;
      this.setSelection(
        this.offsets.prefix(target) + (this.lines[target].block.prefix?.length || 0),
      );
      return true;
    }

    // Enter in the title starts the body: the caret moves into the first empty
    // body line, or a new body line opens above the existing ones.
    enterSummary(index) {
      const details = this.lines[index].block.details;
      const range = this.detailsRange(details.anchor);
      if (!range) return;
      if (!details.open) this.setDetailsOpen(range.anchor, true);
      // The canonical blank first body line is the new body: reuse it instead of
      // adding another blank, even when later body lines carry content.
      const first = this.lines[range.summary + 1];
      const frame = helpers.doc.frame(this.lines[index].block);
      if (range.summary + 1 < range.close && first && !first.text.trim()) {
        this.rewriteLine(range.summary + 1, frame, 'insertParagraph');
        this.setSelection(this.lineEnd(range.summary + 1));
        return;
      }
      const at = this.lineEnd(range.summary);
      this.replaceRange(at, at, `\n${frame}`, {inputType: 'insertParagraph'});
    }

    // Enter on a trailing empty body line leaves the section: the empty body
    // lines go away and the caret lands on a paragraph after the closer.
    exitSection(index) {
      const details = this.lines[index].block.details;
      const range = this.detailsRange(details.anchor);
      if (!range) return;
      let first = index;
      while (first > range.summary + 1 && !this.lines[first - 1].text.trim()) first--;
      // Leaving a section without a closer writes the closer it was missing.
      const frame = helpers.doc.frame(this.lines[range.summary].block);
      const closer = `\n\n${range.closed ? this.lines[range.close].text : `${frame}</details>`}`;
      const from = this.lineEnd(first - 1);
      const {gap, caret} = this.paragraphBelow(range.close, frame);
      this.replaceRange(from, this.sectionEnd(range), closer + gap, {inputType: 'insertParagraph'});
      this.setSelection(from + closer.length + caret);
    }

    // The header, body and last body line of the callout whose header is `anchor`.
    // Lines after the callout never carry its anchor.
    calloutRange(anchor) {
      if (this.lines[anchor]?.block.type !== 'callout') return null;
      let last = anchor;
      for (let index = anchor + 1; index < this.lines.length; index++) {
        if (this.lines[index].block.callout?.anchor !== anchor) break;
        last = index;
      }
      return {anchor, last};
    }

    // True when the line is an empty callout body line and every body line after
    // it is empty too: Enter there leaves the callout.
    calloutTail(index) {
      const callout = this.lines[index].block.callout;
      if (!callout || callout.header || !helpers.doc.emptyRow(this.lines[index])) return false;
      const range = this.calloutRange(callout.anchor);
      if (!range || index > range.last) return false;
      for (let cursor = index; cursor <= range.last; cursor++)
        if (!helpers.doc.emptyRow(this.lines[cursor])) return false;
      return true;
    }

    // Writes the selected alert kind into the marker line, preserving the quote
    // prefix, leading spaces and trailing spaces. Body lines never move.
    setCalloutKind(anchor, kind, inputType = 'insertReplacementText') {
      const line = this.lines[anchor];
      const marker = helpers.doc.calloutMarker(line?.text || '');
      if (!marker) return false;
      return this.rewriteLine(anchor, `${marker.prefix}[!${kind}]${marker.suffix}`, inputType);
    }

    // Enter on the trailing empty body lines leaves the callout. Empty trailing
    // lines go; a callout with no other content disappears entirely.
    exitCallout(index, inputType) {
      const callout = this.lines[index].block.callout;
      const range = this.calloutRange(callout?.anchor);
      if (!range) return;
      let first = index;
      while (first > range.anchor + 1 && helpers.doc.emptyRow(this.lines[first - 1])) first--;
      const content = this.lines
        .slice(range.anchor + 1, first)
        .some((line) => !helpers.doc.emptyRow(line));
      const from = content ? first : range.anchor;
      const last = this.lines[range.last];
      const start = this.offsets.prefix(from);
      const end = this.offsets.prefix(range.last) + last.text.length;
      // A line after a quote line would continue that quote, so the paragraph
      // gets a blank line above it and, when the callout is followed by text,
      // another below it. The caret sits on the empty line between them.
      const frame = helpers.doc.frame(this.lines[range.anchor].block, 0);
      const above = content ? `\n${frame}` : frame;
      const below = content && this.textBelow(range.last, frame) ? '\n' : '';
      this.replaceRange(start, end, above + below, {inputType});
      this.setSelection(start + above.length);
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
      if (starts && items.at(-1).indent < helpers.doc.inset(frame)) return false;
      return Boolean(line.text.slice(helpers.doc.quotePart(line.text, depth).length).trim());
    }

    // Whether the line above `index` has text in the quotes that `frame` tells of.
    textAbove(index, frame) {
      const line = this.lines[index - 1];
      const depth = frame.split('>').length - 1;
      if (!line || line.block.levels.length <= depth) return false;
      if (depth && line.block.callout?.header) return false;
      // What an item without text holds starts right below it.
      const item = this.listItemAt(index - 1);
      if (item && !item.body.trim() && item.items.at(-1).content <= helpers.doc.inset(frame))
        return false;
      return Boolean(line.text.slice(helpers.doc.quotePart(line.text, depth).length).trim());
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
        (own.includes(contentOf(above).type) || helpers.doc.continuable(above.block));
      const beside = this.lines[last + 1]?.block.levels.length === frame.split('>').length;
      const list = beside && this.textBelow(last, frame) && this.listItemAt(last + 1);
      const row = frame.trimEnd();
      return {above: joins ? `${row}\n` : '', below: list ? `\n${row}` : ''};
    }

    // Replaces line `index` with a paragraph, in the quotes and item that `frame` tells of.
    // `from` is an earlier line to replace along with it.
    replaceParagraph(index, text, caret, inputType, {from = index, frame = ''} = {}) {
      const base = this.offsets.prefix(from);
      const {above, below} = this.gapsAround(from, index, frame);
      const {block} = this.lines[index];
      const item = !text && helpers.doc.isList(contentOf(this.lines[index]).type);
      this.replaceRange(base, this.lineEnd(index), above + frame + text + below, {inputType});
      if (this.below) this.below.emptied = item ? block.levels.length - 1 : -1;
      this.setSelection(base + above.length + frame.length + caret);
    }

    // Enter in code keeps the indentation. A name typed right after the opening
    // backticks sets the language, and a second empty line at the end leaves the
    // block. Returns whether it did more than start a line.
    enterCode(index, selection, inputType) {
      const line = this.lines[index];
      const {open, close} = this.codeBlock(index);
      const base = this.offsets.prefix(index);
      const typed = this.typedFence?.open === open && this.typedFence.step === this.history.at(-1);
      const only = index === open + 1 && close === index + 1;
      const name = line.block.body.trim().toLowerCase();
      if (only && this.typedFence?.open === open && (typed || helpers.doc.isLanguage(name))) {
        this.typedFence = null;
        if (!name) return true;
        if (helpers.doc.isLanguage(name)) {
          const fence = this.lines[open].text + name;
          const start = this.offsets.prefix(open);
          this.replaceRange(start, this.lineEnd(index), `${fence}\n${line.block.prefix}`, {
            inputType,
          });
          return true;
        }
      }
      const spare = (row) => row > open && !this.lines[row].block.body.trim();
      const last = close < 0 ? this.lines.length : close;
      // A formula has no blank lines, so there the first one leaves.
      const math = line.block.type === 'math';
      if (spare(index) && (math || spare(index - 1)) && index === last - 1) {
        const marker =
          close < 0
            ? helpers.doc.codePrefix(line.fence.next) + line.fence.next.marker
            : this.lines[close].text;
        // An emptied block keeps one line to type on.
        const top = math ? index : index - 1;
        const kept = top === open + 1 ? '\n' : '';
        const from = this.lineEnd(top - 1);
        const to = close < 0 ? this.length : this.lineEnd(close);
        const {gap, caret} = this.belowCode(open, close < 0 ? this.lines.length : close);
        const closed = `${kept}\n${marker}`;
        this.replaceRange(from, to, closed + gap, {inputType});
        this.goOn(from + closed.length + caret);
        return true;
      }
      const quote = line.block.prefix;
      const indent =
        quote + /^[ \t]*/.exec(line.text.slice(quote.length, selection.start - base))[0];
      if (!indent) return false;
      this.replaceRange(selection.start, selection.start, `\n${indent}`, {inputType});
      return true;
    }

    // The closing backticks typed on their own line end the block there, with the caret in
    // a new paragraph below. Code after them stays in a block of its own.
    closeCode(index, inputType) {
      const {open, close} = this.codeBlock(index);
      const {next} = this.lines[open].fence;
      const frame = helpers.doc.codePrefix(next);
      const marker = frame + next.marker;
      const last = close < 0 ? this.lines.length : close;
      const rest = this.lines.slice(index + 1, last).map((line) => line.text);
      while (rest.length && !rest[0].trim()) rest.shift();
      const from = this.lineEnd(index - 1);
      const to = close < 0 ? this.length : this.lineEnd(close);
      // An emptied block keeps one line to type on.
      const closed = `${index === open + 1 ? '\n' : ''}\n${marker}`;
      const between = `\n${frame.trimEnd()}\n${frame}`;
      const {gap, caret} = rest.length
        ? {gap: between, caret: between.length}
        : this.belowCode(open, last);
      const after = rest.length ? ['\n', this.lines[open].text, ...rest, marker].join('\n') : '';
      this.replaceRange(from, to, closed + gap + after, {inputType});
      this.goOn(from + closed.length + caret);
      this.newLine = this.history.at(-1);
    }

    // Puts the caret on the line an edit opened, which can be an item to number.
    goOn(caret) {
      this.setSelection(caret);
      const {line} = this.offsets.locate(caret);
      this.listEdit = {first: line, last: line, step: this.history.at(-1)};
    }

    // What to insert to go on below a code block or a formula: a paragraph, in the quote or
    // item that holds it.
    belowCode(open, close) {
      const frame = helpers.doc.codePrefix(this.lines[open].fence.next);
      if (!frame) return this.paragraphBelow(close);
      const below = this.textBelow(close, frame) ? `\n${frame.trimEnd()}` : '';
      return {gap: `\n${frame}${below}`, caret: frame.length + 1};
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
      return quote ? helpers.doc.frame(block, 0) : helpers.doc.holder(block);
    }

    enter(selection, soft) {
      if (selection.start === selection.end) return this.breakLine(selection, soft);
      this.inOneStep(() => {
        this.replaceVisibleRange(selection.start, selection.end, '', {
          inputType: 'deleteContentBackward',
        });
        this.settleLists();
        this.breakLine(this.selection(), soft);
      });
    }

    // An image or a formula cannot be split: a new line in one goes below it.
    pastWhole(offset) {
      const {line, offset: at} = this.offsets.locate(offset);
      const {spans, formulas} = this.lines[line].state;
      const whole = [...spans, ...formulas].find(
        ({kind, contentStart, end}) =>
          ['image', 'math'].includes(kind) && at >= contentStart && at < end,
      );
      return whole ? offset - at + whole.end : offset;
    }

    breakLine(selection, soft) {
      // Enter right after closing backticks or a divider: the new line is there already.
      const opened = this.newLine;
      this.newLine = null;
      if (
        opened &&
        opened === this.history.at(-1) &&
        opened.selectionAfter.start === selection.start
      )
        return;
      const inputType = soft ? 'insertLineBreak' : 'insertParagraph';
      const start = this.pastWhole(selection.start);
      selection = {...selection, start, end: start};
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const {block, fence} = line;
      const base = this.offsets.prefix(index);
      if (!soft && this.enterTyped(index, location.visible)) return;
      // A summary is inline-only: Enter and Shift+Enter both start the body.
      if (block.type === 'details-summary') return this.enterSummary(index);
      if (block.type === 'table') return;
      if (
        block.type === 'details-open' ||
        block.type === 'details-close' ||
        block.type === 'callout' ||
        block.type === 'math-open' ||
        block.type === 'math-close'
      )
        return;
      if (block.details?.anchor >= 0 && this.sectionTail(index)) return this.exitSection(index);
      if (fence.item) {
        // The code goes on below its opening backticks.
        const end = this.lineEnd(index);
        this.replaceRange(end, end, `\n${helpers.doc.codePrefix(fence.next)}`, {inputType});
        return;
      }
      if (this.enterItem(index, location.visible, soft, inputType)) return;
      const empty = !block.body.trim();
      const own = contentOf(line);
      // An empty paragraph of an item becomes the next item.
      if (!own.body?.trim() && own.type === 'paragraph' && this.textInItem(line)) {
        const next = this.nextItem(index, this.itemAround(index));
        const top = this.spacingRow(index - 1, index) ? index - 1 : index;
        const from = this.offsets.prefix(top);
        this.replaceRange(from, this.lineEnd(index), next, {inputType});
        this.goOn(from + next.length);
        return;
      }
      // Enter on an empty heading makes it a paragraph, as on an empty list item.
      if (own.type === 'heading' && !own.body.trim()) {
        this.replaceParagraph(index, '', 0, inputType, {frame: helpers.doc.holder(block)});
        return;
      }
      // A line break keeps the next line in the same paragraph or quote.
      if (soft) {
        const lineBreak = helpers.doc.lineBreak(block);
        this.replaceVisibleRange(selection.start, selection.start, lineBreak, {inputType});
        this.lineBreak = this.history.at(-1);
        return;
      }
      const atEnd = location.visible === helpers.inline.visibleLength(line.element);
      if (empty && atEnd && block.callout && !block.callout.header && block.quotes === 1) {
        if (this.calloutTail(index)) return this.exitCallout(index, inputType);
        const next = `\n${helpers.doc.frame(block)}`;
        this.replaceVisibleRange(selection.start, selection.start, next, {inputType});
        return;
      }
      if (empty && atEnd && block.type === 'quote') {
        // Leaving a quote takes the empty quoted lines above along.
        const from = this.emptyFrom(index);
        const frame = helpers.doc.frame(block, block.quotes - 1);
        this.replaceParagraph(index, '', 0, inputType, {from, frame});
        return;
      }
      if (fence.kind === 'inside' && this.enterCode(index, selection, inputType)) return;
      // At the start of a heading, a new paragraph opens above it.
      if (!location.visible && !empty && own.type === 'heading') {
        const above = `${helpers.doc.holder(block)}\n`;
        this.replaceRange(base, base, above, {inputType});
        this.setSelection(base + above.length + bodyStart(block));
        return;
      }
      // A paragraph needs a blank line before the next one: a single newline
      // would be a soft break in the saved Markdown and in Preview. Lists,
      // quotes and code continue with their own prefix instead.
      const owner = block.type === 'continuation' ? block.owner : block;
      const prefix = helpers.doc.continuation(block);
      // After a line break the text is on a line of its own already.
      if (!location.visible && !empty && block.type === 'paragraph') {
        const broken = this.lines[index - 1]?.block.type === 'paragraph';
        if (broken) return this.replaceRange(base, base, '\n', {inputType});
      }
      const breakSource = prefix
        ? `\n${prefix}`
        : ['paragraph', 'heading'].includes(owner?.type) && !empty
          ? `\n\n${helpers.doc.holder(block)}`
          : '\n';
      this.replaceVisibleRange(selection.start, selection.start, breakSource, {
        inputType,
      });
    }

    // The first of the empty quoted lines that end at line `index`.
    emptyFrom(index) {
      let top = index;
      while (this.sameQuote(index, top - 1) && helpers.doc.emptyRow(this.lines[top - 1])) top--;
      return top;
    }

    // Enter after `$$` starts a formula, and after a row typed with its pipes a table.
    // Right after undo it is a plain Enter. Returns whether it did either.
    enterTyped(index, visible) {
      const {block, element, fence, text} = this.lines[index];
      const shown = helpers.inline.visibleText(element);
      if (fence.kind !== 'none' || visible < shown.trimEnd().length || this.future.length)
        return false;
      const {type} = contentOf(this.lines[index]);
      const plain = type === 'paragraph' || this.textInItem(this.lines[index]);
      if (shown.trim() === '$$' && (plain || this.listItemAt(index))) {
        this.setBlock('math', {line: index, body: ''});
        return true;
      }
      const cells = plain && helpers.table.typedRow(text.slice(bodyStart(block)));
      if (!cells) return false;
      const frame = helpers.doc.holder(block);
      const base = this.offsets.prefix(index);
      const before = this.textAbove(index, frame) ? '\n' : '';
      const after = this.lines[index + 1]?.text === '' ? '' : '\n';
      const table = before + helpers.table.canonicalTable([cells, []]) + after;
      const {source} = helpers.doc.framed(table, before.length, frame);
      this.replaceRange(base, this.lineEnd(index), source, {inputType: 'insertReplacementText'});
      return this.cellCaret(index + before.length + 2, 0);
    }

    // Puts a block below the text of a line, as Enter and then the menu would, and takes
    // out what was typed to ask for it, from `start` to `caret`.
    insertBelow(kind, {line, start, caret, selectionBefore}) {
      this.inOneStep(() => {
        this.replaceRange(start, caret, '', {inputType: 'insertReplacementText'});
        const end = this.lineEnd(this.textEnd(line));
        this.enter({start: end, end}, false);
        const {line: below} = this.visibleLocation(this.selection().start);
        this.setBlock(kind, {line: below, body: ''});
      });
      this.amendLastStep(selectionBefore);
    }

    // Line `index` with the empty lines beside it in the same quote, which go when the
    // block asked for there goes next to that quote.
    emptyRows(index) {
      let [first, last] = [index, index];
      const empty = (row) => this.sameBox(row, index) && helpers.doc.emptyRow(this.lines[row]);
      while (empty(first - 1)) first--;
      while (empty(last + 1)) last++;
      return {first, last};
    }

    // The last line of the text that line `index` is in, with its line breaks.
    textEnd(index) {
      const {type} = contentOf(this.lines[index]);
      const text = type === 'paragraph' ? type : 'continuation';
      if (text !== type && !helpers.doc.isList(type)) return index;
      const {quotes} = this.lines[index].block;
      const joins = (line) =>
        line &&
        line.block.quotes === quotes &&
        contentOf(line).type === text &&
        line.block.body.trim();
      while (joins(this.lines[index + 1])) index++;
      return index;
    }

    // A list item becomes a block other than an item: it leaves the list, as with Backspace
    // at its start, and an empty one is replaced.
    insertBlockFromListItem(kind, line, options) {
      if (options.body.trim()) return this.convertItem(kind, line, options);
      const block = helpers.doc.blockSource(kind, '');
      if (!block) return false;
      const selectionBefore = options.selectionBefore || this.selection();
      const start = this.offsets.prefix(line.index);
      const end = start + line.text.length;
      const frame = this.frameAround(kind, [line]);
      const parts = outside.has(kind) && this.lines[line.index + 1]?.block.quotes;
      // A numbered item right below a quote would be more of its text.
      const {below} = ['quote', 'callout'].includes(kind)
        ? this.gapsAround(line.index, line.index, frame)
        : {};
      const trailing = kind === 'table' || parts ? '\n' : below ? '\n' : '';
      const header = kind === 'divider' && this.lines[line.index - 1]?.block.callout?.header;
      const leading = header || this.textAbove(line.index, frame) ? '\n' : '';
      const {source, caret} = helpers.doc.framed(
        leading + block.source + trailing,
        leading.length + block.bodyStart,
        frame,
      );
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + caret);
      this.amendLastStep(selectionBefore);
      return true;
    }

    convertItem(kind, {index, block}, {body, selectionBefore}) {
      this.inOneStep(() => {
        const at = this.offsets.prefix(index) + bodyStart(block);
        this.replaceRange(at, this.lineEnd(index), body, {inputType: 'insertReplacementText'});
        this.remark(index, '', 'insertReplacementText');
        const {line} = this.visibleLocation(this.selection().start);
        this.setBlock(kind, {line, body});
      });
      this.amendLastStep(selectionBefore);
    }

    selectedLines(line) {
      const {start, end} = this.selection();
      const first = line ?? this.visibleLocation(start).line;
      const last = line ?? this.visibleLocation(end).line;
      return {first, last, lines: this.lines.slice(first, last + 1)};
    }

    inOneBox([first, ...rest]) {
      return (
        Boolean(first.block.quotes) && rest.every(({index}) => this.sameBox(first.index, index))
      );
    }

    // Whether `lines` are all in the same quote or callout.
    inOneQuote([first, ...rest]) {
      if (!first.block.quotes) return false;
      return rest.every((line) => this.sameQuote(first.index, line.index));
    }

    // The quotes and item that hold all of `lines`, as the source a line in them starts
    // with. A block of `kind` that they cannot hold goes next to the quote.
    frameAround(kind, lines) {
      const {holder, frame} = helpers.doc;
      const [{block}] = lines;
      const quoted = this.inOneQuote(lines);
      if (!quoted && lines.some((line) => line.block.quotes) && lines.length > 1) return '';
      if (quoted && outside.has(kind)) return frame(block, 0);
      const filled = lines.filter((line) => !helpers.doc.emptyRow(line));
      const frames = (filled.length ? filled : lines).map((line) => holder(line.block));
      // Items that hold each other are all in what holds the outermost.
      const outer = frames.reduce((a, b) => (b.length < a.length ? b : a));
      if (frames.every((own) => own.startsWith(outer))) return outer;
      return quoted ? frame(block, block.quotes, false) : '';
    }

    // Code, tables, dividers, sections and callouts are not per-line transforms:
    // converting their rows would strand a fence, a tag or a marker.
    canSetBlock({lines} = this.selectedLines()) {
      const together = this.inOneQuote(lines);
      return !lines.some(
        (line) =>
          line.fence.kind !== 'none' ||
          (line.block.callout && !together) ||
          [
            'table',
            'divider',
            'details-open',
            'details-summary',
            'details-close',
            'callout',
          ].includes(line.block.type),
      );
    }

    // `paragraph` or `heading-N` when every selected line with text has that style.
    textStyle() {
      const lines = this.selectedLines().lines.filter((line) => line.text.trim());
      const {type, level} = lines[0] ? contentOf(lines[0]) : {type: 'paragraph'};
      const style = type === 'heading' ? `heading-${level}` : type;
      return lines.every((line) => isBlock(contentOf(line), style)) ? style : null;
    }

    // Which block buttons of the toolbar would take the selected lines out of that block.
    blockStates() {
      const lines = this.selectedLines().lines.filter((line) => line.text.trim());
      if (!lines.length) return {};
      const {callout, quotes} = lines[0].block;
      const quoted = this.inOneQuote(lines) && !(callout && quotes === 1);
      const items = lines.filter((line) => contentOf(line).type !== 'continuation');
      const all = (kind) =>
        items.length > 0 && items.every((line) => contentOf(line).type === kind);
      return {quote: quoted, bullet: all('bullet'), ordered: all('ordered'), todo: all('todo')};
    }

    // Converts the selected lines into `kind` in place, keeping their inline
    // text. Applying a line's own kind turns it back into a paragraph. The
    // slash menu passes the line it edits and that line's text, and gets the caret
    // before that text.
    // In a quote or callout the block is made in it, if it can hold one.
    setBlock(kind, options = {}) {
      const selection = this.selection();
      const selected = this.selectedLines(options.line);
      const {lines} = selected;
      let {first, last} = selected;
      if (!this.canSetBlock(selected)) return;
      // The menu makes a list as its typed marker does.
      const typed = options.body !== undefined;
      if (typed && helpers.doc.isList(kind)) return this.setItem(kind, lines[0], options);
      if (outside.has(kind) && lines[0].block.callout)
        return this.setBelowCallout(kind, selected, options);
      if (typed && this.listItemAt(first))
        return this.insertBlockFromListItem(kind, lines[0], options);
      const frame = this.frameAround(kind, lines);
      // Several lines go into the quote as they are. One line becomes a quote, in a callout too.
      const {callout, quotes} = lines[0].block;
      const converts = first === last && (!quotes || (callout && quotes === 1));
      if (kind === 'quote' && !typed && !converts) return this.toggleQuote(selected);
      if (outside.has(kind) && first === last && !(options.body ?? lines[0].block.body).trim())
        ({first, last} = this.emptyRows(first));
      const start = this.offsets.prefix(first);
      const end = this.lineEnd(last);
      const header = kind === 'divider' && this.lines[first - 1]?.block.callout?.header;
      const above = header || this.textAbove(first, frame) ? '\n' : '';
      const put = (source, at) => {
        const placed = helpers.doc.framed(source, at, frame);
        this.replaceRange(start, end, placed.source, {inputType: 'insertReplacementText'});
        this.setSelection(start + placed.caret);
        this.amendLastStep(options.selectionBefore || selection);
      };
      // The lines as they are in what holds them.
      const texts = lines.map((line) => {
        if (helpers.doc.emptyRow(line)) return '';
        return line.text.startsWith(frame) ? line.text.slice(frame.length) : line.text.trimStart();
      });
      if (kind === 'table') {
        const after = (options.body ?? texts.join('\n')).trim();
        const table = helpers.doc.blockSource('table', '').source;
        put(`${above}${table}\n${after && `\n${after}`}`, above.length + 2);
        return;
      }
      if (['bullet', 'ordered', 'todo'].includes(kind) && options.body === undefined) {
        // The heading an item starts with becomes the item's text.
        if (first === last && first && /^h/.test(this.leads(first - 1))) {
          this.inOneStep(() => {
            this.setBlock('paragraph');
            this.fillItem();
            if (this.listItemAt(first - 1)?.type !== kind) this.setBlock(kind);
          });
          return this.amendLastStep(selection);
        }
        return this.convertToList(kind, selection, first, last);
      }
      if (kind === 'divider') {
        // The line goes below the text, with the caret on a new line after it, or above
        // the text it was typed in front of.
        if (options.body?.trim()) {
          const rule = `${above}---\n\n`;
          put(rule + options.body.trimStart(), rule.length);
          return;
        }
        const body = options.body ?? texts.join('\n');
        const text = body.trim() ? `${body.trimEnd()}\n\n` : '';
        const rule = `${text || above}---`;
        const {source} = helpers.doc.framed(rule, rule.length, frame);
        const below = this.paragraphBelow(last, frame);
        this.replaceRange(start, end, source + below.gap, {inputType: 'insertReplacementText'});
        this.setSelection(start + source.length + below.caret);
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      if (kind === 'callout') {
        const bodies = lines.map((line, position) =>
          position === 0 && options.body !== undefined
            ? options.body
            : line.text.slice(bodyStart(line.block)),
        );
        const start = helpers.doc.blockSource('callout', '').bodyStart;
        const source = `> [!NOTE]\n${bodies.map((body) => `> ${body}`).join('\n')}`;
        // Right below a quote it would be more of that quote, and so would a quote below it.
        const quoted = (line) => (line?.block.quotes ? '\n' : '');
        const gap = quoted(this.lines[first - 1]);
        const caret = gap.length + start + (typed ? 0 : bodies[0].length);
        const {below} = this.gapsAround(first, last, frame);
        put(gap + source + (quoted(this.lines[last + 1]) || (below && '\n')), caret);
        return;
      }
      if (kind === 'collapsible') {
        const single = lines.length === 1;
        const title = single
          ? options.body !== undefined
            ? options.body
            : lines[0].text.slice(bodyStart(lines[0].block))
          : '';
        const body = single ? [] : texts;
        const prefix = '<details open>\n<summary>';
        const separator = body.length && body[0].trim() ? '\n' : '';
        const source = single
          ? `${prefix}${title}</summary>\n\n</details>`
          : `${prefix}</summary>\n${separator}${body.join('\n')}\n</details>`;
        // A section is an HTML block; CommonMark cannot start one in the
        // middle of a paragraph, so keep a blank line from surrounding text.
        const below = this.textBelow(last, frame) ? '\n' : '';
        put(above + source + below, above.length + prefix.length + (typed ? 0 : title.length));
        return;
      }
      const bodies = lines.map((line, position) =>
        position === 0 && options.body !== undefined
          ? options.body
          : line.text.slice(bodyStart(line.block)),
      );
      if (!typed && lines.every((line) => isBlock(contentOf(line), kind))) kind = 'paragraph';
      let source;
      let caret;
      let kept = null;
      if (kind === 'code' || kind === 'math') {
        const block = helpers.doc.blockSource(kind, bodies.join('\n'));
        const at = typed ? 0 : bodies.join('\n').length;
        ({source, caret} = helpers.doc.framed(block.source, block.bodyStart + at, frame));
      } else {
        // An item becomes a paragraph of its own, as Backspace at its start makes it.
        const isItem = (line) => helpers.doc.isList(contentOf(line).type);
        const leaves = (line) =>
          !typed &&
          (isItem(line) || (kind === 'paragraph' && contentOf(line).type === 'continuation'));
        const gaps = this.gapsAround(first, last, frame);
        const row = frame.trimEnd();
        const converted = bodies.map((body, position) => {
          let gap = leaves(lines[0]) ? gaps.above : '';
          if (position) gap = isItem(lines[position]) && bodies[position - 1].trim() && `${row}\n`;
          // The empty line between two paragraphs does not become an empty heading.
          const empty = lines.length > 1 && !body.trim();
          const block = helpers.doc.blockSource(empty ? 'paragraph' : kind, body);
          const prefix = (gap || '') + (empty ? row : frame);
          return (
            block && {source: prefix + block.source, bodyStart: prefix.length + block.bodyStart}
          );
        });
        if (converted.some((block) => !block)) return;
        const below = leaves(lines.at(-1)) ? gaps.below : '';
        source = converted.map((block) => block.source).join('\n') + below;
        caret = typed ? converted[0].bodyStart : source.length;
        if (!typed) {
          // The selected text stays selected.
          const place = (offset) => {
            const at = this.offsets.locate(offset);
            const index = at.line - first;
            const before = converted
              .slice(0, index)
              .reduce((length, block) => length + block.source.length + 1, 0);
            const visible = Math.max(0, at.offset - bodyStart(lines[index].block));
            return start + before + converted[index].bodyStart + visible;
          };
          kept = {start: place(selection.start), end: place(selection.end)};
        }
      }
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      if (kept) this.setSelection(kept.start, kept.end, selection.direction);
      else this.setSelection(start + caret);
      this.amendLastStep(options.selectionBefore || selection);
    }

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

    // A block that a callout cannot hold goes below it.
    setBelowCallout(kind, {first, last}, {body, selectionBefore = this.selection()}) {
      const {anchor} = this.lines[first].block.callout;
      if (body === '') ({first} = this.emptyRows(first));
      this.inOneStep(() => {
        if (body !== undefined) {
          const from = this.offsets.prefix(first);
          const only = first === anchor + 1 && this.calloutRange(anchor).last === first;
          if (body.trim() || only)
            this.replaceRange(from + bodyStart(this.lines[first].block), this.lineEnd(first), body);
          else this.replaceRange(from - 1, this.lineEnd(last), '');
        }
        const end = this.calloutRange(anchor).last;
        const {gap, caret} = this.paragraphBelow(end, this.frameAround(kind, [this.lines[end]]));
        const at = this.lineEnd(end);
        this.replaceRange(at, at, gap, {inputType: 'insertReplacementText'});
        this.setSelection(at + caret);
        this.setBlock(kind);
      });
      this.amendLastStep(selectionBefore);
    }

    // Takes quoted lines out of their innermost quote. Puts others, and the body of a
    // callout, in a quote as they are. Blank lines keep text apart.
    toggleQuote({first, last, lines}) {
      const selection = this.selection();
      const {callout} = lines[0].block;
      const quotes = Math.min(...lines.map(({block}) => block.quotes || 0));
      const together = this.inOneBox(lines);
      const adds = !together || (callout && quotes === 1);
      const frame = adds
        ? this.frameAround('quote', lines)
        : helpers.doc.frame(lines[0].block, quotes - 1);
      const outer = frame.trimEnd();
      // What is right beside the lines would join them in the quote, or in the text.
      const joins = (index, ...types) =>
        adds
          ? !callout && types.includes(this.lines[index]?.block.type)
          : this.sameBox(first, index) && !helpers.doc.emptyRow(this.lines[index]);
      const above = joins(first - 1, 'quote') ? `${outer}\n` : '';
      const below = joins(last + 1, 'quote', 'paragraph', 'continuation') ? `\n${outer}` : '';
      // Items go in as far out as the first of them, or they would be read as code.
      let margin = Infinity;
      const mark = adds ? '> ' : '';
      const rows = lines.map((line) => {
        if (helpers.doc.emptyRow(line)) return (frame + mark).trimEnd();
        const text = adds ? line.text : helpers.doc.unquote(line.text, quotes);
        const own = text.startsWith(frame) ? text.slice(frame.length) : text.trimStart();
        const column = helpers.doc.indentation(own);
        margin = Math.min(margin, column);
        return `${frame}${mark}${' '.repeat(column - margin)}${own.trimStart()}`;
      });
      const place = (offset) => {
        const at = this.visibleLocation(offset);
        return {line: at.line + (above ? 1 : 0), visible: at.visible};
      };
      const [start, end] = [place(selection.start), place(selection.end)];
      this.replaceRange(
        this.offsets.prefix(first),
        this.lineEnd(last),
        above + rows.join('\n') + below,
        {inputType: 'insertReplacementText'},
      );
      const offset = ({line, visible}) => this.sourceForVisible(line, visible);
      this.setSelection(offset(start), offset(end), selection.direction);
      this.amendLastStep(selection);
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

  // Nested containers inherit their parent box's section, so a node reused
  // from a top-level box must drop that box's layout state.
  function clearDetails(box) {
    applyDetails(box, null);
  }

  // Each box is laid out at its section's nesting depth and hidden with the
  // section. A line inside a group never changes section without changing group.
  function applyDetails(box, line) {
    const details = line?.block?.details;
    const callout = line?.block?.callout;
    // A line element that left its section is morphed to the new block, so only
    // shared containers can keep stale layout state. Skipping fresh plain line
    // boxes keeps the ordinary-note path cheap.
    if (!details && !callout && box.hasAttribute('data-zen-line')) return;
    const depth = String(details?.depth || 0);
    // A new box has no style attribute. Reading the CSSOM for every box in an
    // ordinary note is a measurable cost, so only touched boxes are inspected.
    if (depth !== '0') {
      if (box.style.getPropertyValue('--zen-details-depth') !== depth)
        box.style.setProperty('--zen-details-depth', depth);
    } else if (
      box.hasAttribute('style') &&
      box.style.getPropertyValue('--zen-details-depth') !== ''
    ) {
      box.style.removeProperty('--zen-details-depth');
      if (!box.style.cssText) box.removeAttribute('style');
    }
    const hidden = Boolean(details?.hidden);
    if (box.classList.contains('zen-details-hidden') !== hidden)
      box.classList.toggle('zen-details-hidden', hidden);
    const kind = callout ? callout.kind.toLowerCase() : '';
    if (kind) {
      if (box.dataset.callout !== kind) box.dataset.callout = kind;
    } else if (box.dataset.callout !== undefined) {
      delete box.dataset.callout;
    }
  }

  global.VylkZenBlocks = {
    applyDetails,
    clearDetails,
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(BlockMethods.prototype))
        if (name !== 'constructor') prototype[name] = BlockMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
