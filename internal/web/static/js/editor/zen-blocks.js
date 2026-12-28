(function (global) {
  'use strict';

  let helpers = null;

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Blocks a quote or callout cannot hold. They go next to it.
  const outside = new Set(['table', 'divider', 'callout', 'collapsible']);

  // What a line is inside its quote or callout.
  function contentOf({block}) {
    return block.type === 'quote' ? block.inner || {type: 'paragraph', prefix: ''} : block;
  }

  // Source length of the syntax before a line's inline body.
  function bodyStart(block) {
    return block.prefix.length + (block.inner?.prefix.length || 0);
  }

  // Where the body of a block starts once each of its lines has the prefix `quote`.
  function quotedAt({source, bodyStart: at}, quote) {
    return at + quote.length * source.slice(0, at).split('\n').length;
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
      this.replaceRange(start, end, body.map((line) => line.text).join('\n'), {inputType});
      this.setSelection(start);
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
      const match = /^( {0,3}<details)([ \t]+open)?([ \t]*>.*)$/i.exec(line?.text || '');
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
      if (range.summary + 1 < range.close && first && !first.text.trim()) {
        this.setSelection(this.offsets.prefix(range.summary + 1));
        return;
      }
      const at = this.lineEnd(range.summary);
      this.replaceRange(at, at, '\n', {inputType: 'insertParagraph'});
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
      const closer = `\n\n${range.closed ? this.lines[range.close].text : '</details>'}`;
      const from = this.lineEnd(first - 1);
      const {gap, caret} = this.paragraphBelow(range.close);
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
      if (!callout || callout.header || this.lines[index].block.body?.trim()) return false;
      const range = this.calloutRange(callout.anchor);
      if (!range || index > range.last) return false;
      for (let cursor = index; cursor <= range.last; cursor++)
        if (this.lines[cursor].block.body?.trim()) return false;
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
      while (first > range.anchor + 1 && !this.lines[first - 1].block.body?.trim()) first--;
      const content = this.lines
        .slice(range.anchor + 1, first)
        .some((line) => line.block.body?.trim());
      const from = content ? first : range.anchor;
      const last = this.lines[range.last];
      const start = this.offsets.prefix(from);
      const end = this.offsets.prefix(range.last) + last.text.length;
      // A line after a quote line would continue that quote, so the paragraph
      // gets a blank line above it and, when the callout is followed by text,
      // another below it. The caret sits on the empty line between them.
      const apart = this.lines[range.last + 1]?.text.trim() ? '\n\n' : '\n';
      const gap = content ? apart : '';
      this.replaceRange(start, end, gap, {inputType});
      this.setSelection(start + (content ? 1 : 0));
    }

    // The blank lines that keep a paragraph in place of lines `first` to `last` apart: from
    // text, an item or a quote right above, which would take it as one more line, and from
    // a list, because only one starting at 1 can follow text directly.
    gapsAround(first, last, quote) {
      const depth = quote.split('>').length - 1;
      const [above, below] = [this.lines[first - 1]?.block, this.lines[last + 1]?.block];
      const own = ['paragraph', 'continuation', 'bullet', 'ordered', 'todo'];
      const joins =
        (!depth && own.includes(above?.type)) ||
        ((above?.quotes || 0) >= depth && helpers.doc.continuable(above));
      const list = (below?.quotes || 0) === depth && (depth ? below?.inner : below);
      const row = quote.trimEnd();
      return {
        above: joins ? `${row}\n` : '',
        below: helpers.doc.isList(list?.type) ? `\n${row}` : '',
      };
    }

    // Replaces line `index` with a paragraph, in `quote`. `from` is an earlier line to
    // replace along with it.
    replaceParagraph(index, text, caret, inputType, {from = index, quote = ''} = {}) {
      const base = this.offsets.prefix(from);
      const {above, below} = this.gapsAround(from, index, quote);
      const emptied = !text && helpers.doc.isList(contentOf(this.lines[index]).type);
      this.replaceRange(base, this.lineEnd(index), above + quote + text + below, {inputType});
      if (this.below) this.below.emptied = emptied;
      this.setSelection(base + above.length + quote.length + caret);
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
          close < 0 ? line.block.prefix + line.fence.next.marker : this.lines[close].text;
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
      const marker = this.lines[index].block.prefix + this.lines[index].fence.next.marker;
      const last = close < 0 ? this.lines.length : close;
      const rest = this.lines.slice(index + 1, last).map((line) => line.text);
      while (rest.length && !rest[0].trim()) rest.shift();
      const from = this.lineEnd(index - 1);
      const to = close < 0 ? this.length : this.lineEnd(close);
      // An emptied block keeps one line to type on.
      const closed = `${index === open + 1 ? '\n' : ''}\n${marker}`;
      const {gap, caret} = rest.length ? {gap: '\n\n', caret: 2} : this.belowCode(open, last);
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

    // What to insert to go on below a code block or a formula: a paragraph, or the next item
    // of the list or line of the quote that holds it.
    belowCode(open, close) {
      const {next, item} = this.lines[open].fence;
      let gap = next.depth ? `\n${this.lines[open].text.match(/^[ \t>]*/)[0]}` : '';
      if (next.column) {
        let owner = open;
        while (!item && this.listItemAt(owner)?.items.at(-1).content !== next.column) owner--;
        gap = `\n${this.nextItem(close, owner)}`;
      }
      return gap ? {gap, caret: gap.length} : this.paragraphBelow(close);
    }

    // The line breaks that open an empty paragraph below line `index`, with a blank
    // line on both sides, and the caret's place in them.
    paragraphBelow(index) {
      const blank = (row) => this.lines[row] && !this.lines[row].text.trim();
      if (!this.lines[index + 1]) return {gap: '\n\n', caret: 2};
      if (!blank(index + 1)) return {gap: '\n\n\n', caret: 2};
      return {gap: this.lines[index + 2] ? '\n\n' : '\n', caret: 2};
    }

    enter(selection, soft) {
      if (selection.start === selection.end) return this.breakLine(selection, soft);
      this.inOneStep(() => {
        this.replaceVisibleRange(selection.start, selection.end, '', {
          inputType: 'deleteContentBackward',
        });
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
      // Enter on an empty heading makes it a paragraph, as on an empty list item.
      if (empty && block.type === 'heading') {
        this.replaceParagraph(index, '', 0, inputType);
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
      if (empty && atEnd && block.type === 'quote' && block.quotes > 1) {
        // Out of a quote in a quote, to a line of the outer one.
        const top = this.emptyFrom(index);
        const outer = '> '.repeat(block.quotes - 1);
        const gap = this.lines[top - 1]?.block.quotes ? `${outer.trimEnd()}\n` : '';
        const from = this.offsets.prefix(top);
        this.replaceRange(from, this.lineEnd(index), gap + outer, {inputType});
        this.setSelection(from + gap.length + outer.length);
        return;
      }
      if (empty && atEnd && block.callout && !block.callout.header) {
        if (this.calloutTail(index)) return this.exitCallout(index, inputType);
        this.replaceVisibleRange(selection.start, selection.start, '\n> ', {inputType});
        return;
      }
      if (empty && atEnd && block.type === 'quote') {
        // Leaving a quote takes the empty quoted lines above along.
        const top = this.emptyFrom(index);
        this.replaceParagraph(index, '', 0, inputType, {from: top});
        return;
      }
      if (fence.kind === 'inside' && this.enterCode(index, selection, inputType)) return;
      // At the start of a heading, a new paragraph opens above it.
      if (!location.visible && !empty && (block.inner || block).type === 'heading') {
        const above = `${block.inner ? block.prefix : ''}\n`;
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
          ? `\n\n${owner.type === 'paragraph' ? owner.prefix : ''}`
          : '\n';
      this.replaceVisibleRange(selection.start, selection.start, breakSource, {
        inputType,
      });
    }

    // The first of the empty quoted lines that end at line `index`.
    emptyFrom(index) {
      let top = index;
      while (this.sameQuote(index, top - 1) && !this.lines[top - 1].block.body.trim()) top--;
      return top;
    }

    // Enter after `$$` starts a formula, and after a row typed with its pipes a table.
    // Right after undo it is a plain Enter. Returns whether it did either.
    enterTyped(index, visible) {
      const {block, element, fence, text} = this.lines[index];
      const shown = helpers.inline.visibleText(element);
      if (fence.kind !== 'none' || visible < shown.trimEnd().length || this.future.length)
        return false;
      const plain = block.type === 'paragraph' || (block.type === 'quote' && !block.inner);
      if (shown.trim() === '$$' && (plain || this.listItemAt(index))) {
        this.setBlock('math', {line: index, body: ''});
        return true;
      }
      const cells = plain && helpers.table.typedRow(text);
      if (!cells) return false;
      const base = this.offsets.prefix(index);
      const before = this.lines[index - 1]?.text.trim() ? '\n' : '';
      const after = this.lines[index + 1]?.text === '' ? '' : '\n';
      const table = helpers.table.canonicalTable([cells, []]);
      this.replaceRange(base, this.lineEnd(index), before + table + after, {
        inputType: 'insertReplacementText',
      });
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
      const quote = outside.has(kind) ? '' : this.quoteAround([line]);
      const rows = block.source.replace(/^/gm, quote);
      const parts = outside.has(kind) && this.lines[line.index + 1]?.block.quotes;
      // A numbered item right below a quote would be more of its text.
      const {below} = kind === 'quote' ? this.gapsAround(line.index, line.index, quote) : {};
      const trailing = kind === 'table' || parts ? '\n' : below || '';
      const above = this.lines[line.index - 1]?.text.replace(/^[ \t>]+$/, '');
      const leading = above ? `${quote.trimEnd()}\n` : '';
      const source = `${leading}${rows}${trailing}`;
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + leading.length + quotedAt(block, quote));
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

    // The prefix of the quote or callout that holds all of `lines`, or nothing.
    quoteAround(lines) {
      const [{index, block}] = lines;
      const together = lines.every((line) => this.sameQuote(index, line.index));
      return together ? '> '.repeat(block.quotes) : '';
    }

    // Code, tables, dividers, sections and callouts are not per-line transforms:
    // converting their rows would strand a fence, a tag or a marker.
    canSetBlock({lines} = this.selectedLines()) {
      const together = Boolean(this.quoteAround(lines));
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
      const quoted = Boolean(this.quoteAround(lines)) && !(callout && quotes === 1);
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
      const {first, last, lines} = selected;
      if (!this.canSetBlock(selected)) return;
      // The menu makes a list as its typed marker does.
      const typed = options.body !== undefined;
      if (typed && helpers.doc.isList(kind)) return this.setItem(kind, lines[0], options);
      if (outside.has(kind) && lines[0].block.callout)
        return this.setBelowCallout(kind, selected, options);
      if (typed && this.listItemAt(first))
        return this.insertBlockFromListItem(kind, lines[0], options);
      const quote = outside.has(kind) ? '' : this.quoteAround(lines);
      // Several lines go into the quote as they are. One line becomes a quote, in a callout too.
      const {callout, quotes} = lines[0].block;
      const converts = first === last && (!quote || (callout && quotes === 1));
      if (kind === 'quote' && !typed && !converts) return this.toggleQuote(selected);
      if (kind === 'table') {
        const after = (options.body ?? lines.map((line) => line.text).join('\n')).trim();
        const gap = this.lines[first - 1]?.text.trim() ? '\n' : '';
        const table = helpers.doc.blockSource('table', '').source;
        const source = `${gap}${table}\n${after && `\n${after}`}`;
        const start = this.offsets.prefix(first);
        const end = this.lineEnd(last);
        this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
        this.setSelection(start + gap.length + 2);
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      if (['bullet', 'ordered', 'todo'].includes(kind) && options.body === undefined)
        return this.convertToList(kind, selection, first, last);
      const start = this.offsets.prefix(first);
      const end = this.lineEnd(last);
      if (kind === 'divider') {
        // The line goes below the text, with the caret on a new line after it, or above
        // the text it was typed in front of.
        if (options.body?.trim()) {
          const above = this.lines[first - 1]?.text.trim() ? '\n---\n\n' : '---\n\n';
          this.replaceRange(start, end, above + options.body.trimStart(), {
            inputType: 'insertReplacementText',
          });
          this.setSelection(start + above.length);
          this.amendLastStep(options.selectionBefore || selection);
          return;
        }
        const body = options.body ?? lines.map((line) => line.text).join('\n');
        const text = body.trim() ? `${body.trimEnd()}\n\n` : '';
        const gap = !text && this.lines[first - 1]?.text.trim() ? '\n' : '';
        const source = `${gap}${text}---`;
        const below = this.paragraphBelow(last);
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
        const header = helpers.doc.blockSource('callout', '').bodyStart;
        const source = `> [!NOTE]\n${bodies.map((body) => `> ${body}`).join('\n')}`;
        const caret = header + (typed ? 0 : bodies[0].length);
        // Right below a quote it would be more of that quote, and so would a quote below it.
        const quoted = (line) => (line?.block.quotes ? '\n' : '');
        const above = quoted(this.lines[first - 1]);
        this.replaceRange(start, end, above + source + quoted(this.lines[last + 1]), {
          inputType: 'insertReplacementText',
        });
        this.setSelection(start + above.length + caret);
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      if (kind === 'collapsible') {
        const single = first === last;
        const title = single
          ? options.body !== undefined
            ? options.body
            : lines[0].text.slice(bodyStart(lines[0].block))
          : '';
        const body = single ? [] : lines.map((line) => line.text);
        const prefix = '<details open>\n<summary>';
        const separator = body.length && body[0].trim() ? '\n' : '';
        const source = single
          ? `${prefix}${title}</summary>\n\n</details>`
          : `${prefix}</summary>\n${separator}${body.join('\n')}\n</details>`;
        // A section is an HTML block; CommonMark cannot start one in the
        // middle of a paragraph, so keep a blank line from surrounding text.
        const leading = this.lines[first - 1]?.text.trim() ? '\n' : '';
        const trailing = this.lines[last + 1]?.text.trim() ? '\n' : '';
        this.replaceRange(start, end, leading + source + trailing, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(start + leading.length + prefix.length + (typed ? 0 : title.length));
        this.amendLastStep(options.selectionBefore || selection);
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
        const around = lines.every((line) => this.textInItem(line)) ? lines[0].block.prefix : quote;
        source = block.source.replace(/^/gm, around);
        caret = quotedAt({...block, bodyStart: block.bodyStart + at}, around);
      } else {
        // An item becomes a paragraph of its own, as Backspace at its start makes it.
        const isItem = (line) => helpers.doc.isList(contentOf(line).type);
        const leaves = (line) => !typed && (isItem(line) || this.textInItem(line));
        const gaps = this.gapsAround(first, last, quote);
        const row = quote.trimEnd();
        const converted = bodies.map((body, position) => {
          let gap = leaves(lines[0]) ? gaps.above : '';
          if (position) gap = isItem(lines[position]) && bodies[position - 1].trim() && `${row}\n`;
          // The empty line between two paragraphs does not become an empty heading.
          const empty = lines.length > 1 && !body.trim();
          const block = helpers.doc.blockSource(empty ? 'paragraph' : kind, body);
          const prefix = (gap || '') + (empty ? row : quote);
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
      this.inOneStep(() => {
        if (body !== undefined) {
          const from = this.offsets.prefix(first);
          const only = first === anchor + 1 && this.calloutRange(anchor).last === first;
          if (body.trim() || only)
            this.replaceRange(from + bodyStart(this.lines[first].block), this.lineEnd(first), body);
          else this.replaceRange(from - 1, this.lineEnd(last), '');
        }
        const end = this.calloutRange(anchor).last;
        const {gap, caret} = this.paragraphBelow(end);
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
      const together = lines.every(({index}) => this.sameBox(first, index));
      const adds = !together || (callout && quotes === 1);
      const outer = adds ? '' : '>'.repeat(quotes - 1);
      // What is right beside the lines would join them in the quote, or in the text.
      const joins = (index, ...types) =>
        adds
          ? !callout && types.includes(this.lines[index]?.block.type)
          : this.sameBox(first, index) && this.lines[index].block.body.trim();
      const above = joins(first - 1, 'quote') ? `${outer}\n` : '';
      const below = joins(last + 1, 'quote', 'paragraph', 'continuation') ? `\n${outer}` : '';
      const body = ({text}) => (adds && !together ? text : helpers.doc.stripQuotePrefixes(text, 1));
      // Items go in as far out as the first of them, or they would be read as code.
      let margin = Infinity;
      const rows = lines.map(body).map((text) => {
        if (!adds) return text;
        const mark = together ? '> >' : '>';
        if (!text.trim()) return mark;
        const column = helpers.doc.indentation(text);
        margin = Math.min(margin, column);
        return `${mark} ${' '.repeat(column - margin)}${text.trimStart()}`;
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
