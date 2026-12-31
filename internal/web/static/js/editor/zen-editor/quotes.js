(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const {bodyStart} = doc;

  // Quotes and callouts.
  class Quotes {
    // Whether two lines are rows of one quote or callout, below its header. A quote in a
    // quote is one of its own, but both are in the same box.
    sameQuote(index, other) {
      return (
        this.sameBox(index, other) &&
        this.lines[index].block.quotes === this.lines[other].block.quotes
      );
    }

    sameBox(index, other) {
      const [block, near] = [this.lines[index]?.block, this.lines[other]?.block];
      return Boolean(
        block?.quotes &&
        near?.quotes &&
        near.callout?.anchor === block.callout?.anchor &&
        places.sameItems(block, near, 1),
      );
    }

    // Whether `lines` are all in the same quote or callout.
    inOneQuote([first, ...rest]) {
      if (!first.block.quotes) return false;
      return rest.every((line) => this.sameQuote(first.index, line.index));
    }

    inOneBox([first, ...rest]) {
      return (
        Boolean(first.block.quotes) && rest.every(({index}) => this.sameBox(first.index, index))
      );
    }

    inQuote(index) {
      const {type, callout} = this.lines[index].block;
      return type === 'quote' || Boolean(callout && !callout.header);
    }

    // The first of the empty quoted lines that end at line `index`.
    emptyFrom(index) {
      let top = index;
      while (this.sameQuote(index, top - 1) && places.emptyRow(this.lines[top - 1])) top--;
      return top;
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
      if (!callout || callout.header || !places.emptyRow(this.lines[index])) return false;
      const range = this.calloutRange(callout.anchor);
      if (!range || index > range.last) return false;
      for (let cursor = index; cursor <= range.last; cursor++)
        if (!places.emptyRow(this.lines[cursor])) return false;
      return true;
    }

    // Writes the selected alert kind into the marker line, preserving the quote
    // prefix, leading spaces and trailing spaces. Body lines never move.
    setCalloutKind(anchor, kind, inputType = 'insertReplacementText') {
      const line = this.lines[anchor];
      const marker = doc.calloutMarker(line?.text || '');
      if (!marker) return false;
      return this.rewriteLine(anchor, `${marker.prefix}[!${kind}]${marker.suffix}`, inputType);
    }

    // A block that a callout cannot hold goes below it.
    setBelowCallout(kind, {first, last}, {body, selectionBefore = this.selection()}) {
      const {anchor} = this.lines[first].block.callout;
      if (body === '') ({first} = this.emptyRows(first));
      this.inOneStep(() => {
        if (body !== undefined) {
          const from = this.offsets.prefix(first);
          const only = first === anchor + 1 && this.calloutRange(anchor).last === last;
          if (body.trim() || only)
            this.replaceRange(from + bodyStart(this.lines[first].block), this.lineEnd(last), body);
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

    // Enter on the trailing empty body lines leaves the callout. Empty trailing
    // lines go; a callout with no other content disappears entirely.
    exitCallout(index, inputType) {
      const callout = this.lines[index].block.callout;
      const range = this.calloutRange(callout?.anchor);
      if (!range) return;
      let first = index;
      while (first > range.anchor + 1 && places.emptyRow(this.lines[first - 1])) first--;
      const content = this.lines
        .slice(range.anchor + 1, first)
        .some((line) => !places.emptyRow(line));
      const from = content ? first : range.anchor;
      const last = this.lines[range.last];
      const start = this.offsets.prefix(from);
      const end = this.offsets.prefix(range.last) + last.text.length;
      // A line after a quote line would continue that quote, so the paragraph
      // gets a blank line above it and, when the callout is followed by text,
      // another below it. The caret sits on the empty line between them.
      const frame = places.frame(this.lines[range.anchor].block, 0);
      const above = content ? `\n${frame}` : frame;
      const below = content && this.textBelow(range.last, frame) ? '\n' : '';
      this.replaceRange(start, end, above + below, {inputType});
      this.setSelection(start + above.length);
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
        : places.frame(lines[0].block, quotes - 1);
      const outer = frame.trimEnd();
      // What is right beside the lines would join them in the quote, or in the text.
      const joins = (index, ...types) =>
        adds
          ? !callout && types.includes(this.lines[index]?.block.type)
          : this.sameBox(first, index) && !places.emptyRow(this.lines[index]);
      const above = joins(first - 1, 'quote') ? `${outer}\n` : '';
      const below = joins(last + 1, 'quote', 'paragraph', 'continuation') ? `\n${outer}` : '';
      // Items go in as far out as the first of them, or they would be read as code.
      let margin = Infinity;
      const mark = adds ? '> ' : '';
      const rows = lines.map((line) => {
        if (places.emptyRow(line)) return (frame + mark).trimEnd();
        const text = adds ? line.text : places.unquote(line.text, quotes);
        const own = text.startsWith(frame) ? text.slice(frame.length) : text.trimStart();
        const column = places.indentation(own);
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

    // Takes every line of the quote or callout at `index` out of it, to text or to the
    // quote around it.
    unwrapQuote(index, inputType) {
      const {block, text} = this.lines[index];
      const header = this.lines[index - 1]?.block.callout?.header && block.quotes === 1 ? 1 : 0;
      const inside = (line) =>
        line?.block.quotes >= block.quotes && line.block.callout?.anchor === block.callout?.anchor;
      let last = index;
      while (inside(this.lines[last + 1])) last++;
      const rows = this.lines
        .slice(index, last + 1)
        .map((line) => places.unquote(line.text, block.quotes));
      const frame = places.frame(block, block.quotes - 1);
      const gap = this.textAbove(index - header, frame) ? `${frame.trimEnd()}\n` : '';
      const start = this.offsets.prefix(index - header);
      const caret = this.selection().start - this.offsets.prefix(index);
      this.replaceRange(start, this.lineEnd(last), gap + rows.join('\n'), {inputType});
      this.setSelection(start + gap.length + Math.max(0, caret - text.length + rows[0].length));
    }
  }

  global.VylkZenEditor.add(Quotes);
})(typeof window !== 'undefined' ? window : globalThis);
