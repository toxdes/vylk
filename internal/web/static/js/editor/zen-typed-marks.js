(function (global) {
  'use strict';

  // Text typed with marks turned on or off, as source.

  const inline = global.VylkZenInline;
  const {formatSelection} = global.VylkZenMarks;

  // Wrapper marks come first: emphasis may wrap code, never the reverse.
  const pendingKinds = ['codespan', 'underline', 'strong', 'em', 'del'];

  // Marks written as literal wrappers rather than through the emphasis engine.
  const wrappers = {codespan: ['`', '`'], underline: ['<u>', '</u>']};

  // Emphasis that cannot close right after whitespace; code spans and <u> can.
  const closesOnText = ['strong', 'em', 'del'];

  // A line with text typed in it, from `start` to `end`, that is to be in exactly the marks
  // of `active`.
  class TypedText {
    constructor({text, describe}, offset, typed, active) {
      Object.assign(this, {describe, typed, active});
      this.blank = !/\S/.test(typed);
      this.element = document.createElement('div');
      this.source = text;
      this.insert(offset);
    }

    insert(offset, before = '', after = '') {
      const {source, typed} = this;
      this.source = source.slice(0, offset) + before + typed + after + source.slice(offset);
      this.start = offset + before.length;
      this.end = this.start + typed.length;
    }

    remove() {
      this.source = this.source.slice(0, this.start) + this.source.slice(this.end);
    }

    spans() {
      inline.render(this.element, this.source, {block: this.describe(this.source)});
      return inline.spans(this.element);
    }

    holds(span) {
      return this.start >= span.contentStart && this.end <= span.contentEnd;
    }

    // `**a **` is not bold: emphasis cannot close after whitespace.
    flanked(span) {
      return this.active.has(span.kind) && closesOnText.includes(span.kind);
    }

    // A blank typed at the end of a continuing run goes past its closers, and the next text
    // pulls them back over it, so the run grows as one.
    passClosers() {
      let {start} = this;
      this.remove();
      const ending = () => this.spans().find((s) => this.flanked(s) && s.contentEnd === start);
      for (let span; (span = ending());) start = span.end;
      this.insert(start);
    }

    pullClosers() {
      const gap = /\s+$/.exec(this.source.slice(0, this.start))?.[0].length ?? 0;
      const ended = () => this.spans().find((s) => this.flanked(s) && s.end === this.start - gap);
      for (let span; gap && (span = ended());) {
        const {source, end} = this;
        const closer = source.slice(span.contentEnd, span.end);
        this.source =
          source.slice(0, span.contentEnd) +
          source.slice(span.end, end) +
          closer +
          source.slice(end);
        this.start -= closer.length;
        this.end -= closer.length;
      }
    }

    // Text at the end of a run leaves it past its closing syntax, and past that
    // of the marks nested in it. In the middle a wrapper is split around it.
    leaveMarks() {
      const leaving = () =>
        this.spans().find(
          (span) =>
            pendingKinds.includes(span.kind) &&
            !this.active.has(span.kind) &&
            (this.blank || wrappers[span.kind]) &&
            this.holds(span),
        );
      for (let span; (span = leaving());) {
        const {source} = this;
        if (this.closesAfter(span)) {
          this.remove();
          this.insert(span.end - this.typed.length);
        } else if (this.blank) return;
        else {
          const {start} = this;
          this.remove();
          this.insert(
            start,
            source.slice(span.contentEnd, span.end),
            source.slice(span.start, span.contentStart),
          );
        }
      }
    }

    // Whether only the ends of other marks come between the text and the end of `span`.
    closesAfter(span) {
      let close = this.end;
      while (close < span.contentEnd) {
        const inner = this.spans().find(
          (entry) => entry.contentEnd === close && entry.end <= span.contentEnd,
        );
        if (!inner) return false;
        close = inner.end;
      }
      return close === span.contentEnd;
    }

    // Returns false when Markdown cannot express a mark.
    enterMarks() {
      // Whitespace never opens a mark: `** hello**` would not be bold.
      if (this.blank) return true;
      for (const kind of pendingKinds) {
        const inside = this.spans().some((span) => span.kind === kind && this.holds(span));
        if (inside === this.active.has(kind)) continue;
        if (wrappers[kind]) {
          const {start} = this;
          this.remove();
          this.insert(start, ...wrappers[kind]);
          continue;
        }
        const {element, source, start, end} = this;
        const change = formatSelection([{element, source, start, end}], kind);
        if (!change || change.unsupported) return false;
        this.source = change.value;
        this.start = change.start;
        this.end = change.end;
      }
      return true;
    }
  }

  // The source of `line` with `typed` inserted at `offset` carrying exactly the
  // `active` marks, and the inserted text's end. Null when Markdown cannot
  // express it.
  function withTyped(line, offset, typed, active) {
    if (active.has('codespan') && typed.includes('`')) return null;
    const text = new TypedText(line, offset, typed, active);
    if (text.blank) text.passClosers();
    else text.pullClosers();
    text.leaveMarks();
    return text.enterMarks() ? {source: text.source, end: text.end} : null;
  }

  global.VylkZenTypedMarks = {pendingKinds, withTyped};
})(typeof window !== 'undefined' ? window : globalThis);
