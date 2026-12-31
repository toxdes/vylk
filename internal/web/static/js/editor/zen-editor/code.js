(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const markdown = global.VylkZenMarkdown;

  // Code blocks.
  class Code {
    // Opener and closer of the code block holding line `index`. `close` is -1
    // while a fence is still open at the end of the note.
    codeBlock(index) {
      let open = index;
      while (open > 0 && this.lines[open].fence.kind !== 'open') open--;
      let close = index;
      while (close < this.lines.length && this.lines[close].fence.kind !== 'close') close++;
      return {open, close: close < this.lines.length ? close : -1};
    }

    inCode(index) {
      return this.lines[index].fence.kind === 'inside';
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
      if (only && this.typedFence?.open === open && (typed || markdown.isLanguage(name))) {
        this.typedFence = null;
        if (!name) return true;
        if (markdown.isLanguage(name)) {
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
            ? doc.codePrefix(line.fence.next) + line.fence.next.marker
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
      const frame = doc.codePrefix(next);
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

    // What to insert to go on below a code block or a formula: a paragraph, in the quote or
    // item that holds it.
    belowCode(open, close) {
      const frame = doc.codePrefix(this.lines[open].fence.next);
      if (!frame) return this.paragraphBelow(close);
      const below = this.textBelow(close, frame) ? `\n${frame.trimEnd()}` : '';
      return {gap: `\n${frame}${below}`, caret: frame.length + 1};
    }

    shiftCode(selection, direction) {
      const from = this.visibleLocation(selection.start);
      const to = this.visibleLocation(selection.end);
      const moved = new Map();
      for (let index = from.line; index <= to.line; index++) {
        const {block, fence, text} = this.lines[index];
        const code = text.slice(block.prefix.length);
        if (fence.kind !== 'inside' || !code.trim()) continue;
        const next = direction > 0 ? `  ${code}` : code.replace(/^ {1,2}/, '');
        if (next !== code) moved.set(index, next.length - code.length);
      }
      if (!moved.size) return false;
      const rows = this.lines.slice(from.line, to.line + 1).map(({block, text, index}) => {
        const by = moved.get(index) || 0;
        const {length} = block.prefix;
        return (
          text.slice(0, length) + ' '.repeat(Math.max(0, by)) + text.slice(length - Math.min(0, by))
        );
      });
      this.replaceRange(this.offsets.prefix(from.line), this.lineEnd(to.line), rows.join('\n'), {
        inputType: 'insertReplacementText',
      });
      const place = ({line, visible}) =>
        this.sourceForVisible(line, visible && Math.max(0, visible + (moved.get(line) || 0)));
      this.setSelection(place(from), place(to), selection.direction);
      return true;
    }

    // Backticks were typed above the caret, so a name typed next is their language.
    typeFence() {
      const {line} = this.offsets.locate(this.selection().start);
      this.typedFence = {open: line - 1, step: this.history.at(-1)};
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
  }

  global.VylkZenEditor.add(Code);
})(typeof window !== 'undefined' ? window : globalThis);
