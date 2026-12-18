(function (global) {
  'use strict';

  let helpers = null;
  // Wrapper marks come first: emphasis may wrap code, never the reverse.
  const pendingKinds = ['codespan', 'underline', 'strong', 'em', 'del'];
  // Marks written as literal wrappers rather than through the emphasis engine.
  const wrappers = {codespan: ['`', '`'], underline: ['<u>', '</u>']};
  // Emphasis that cannot close right after whitespace; code spans and <u> can.
  const closesOnText = ['strong', 'em', 'del'];

  // Literal characters typed inside a mark must not close or open syntax.
  function escapeMarkdown(text) {
    return text.replace(/[\\`*_~[\]<]/g, '\\$&');
  }

  // Inline formatting: toolbar states, selection formatting, links and marks
  // pending at a caret. `attach` copies these onto the editor prototype.
  class FormatMethods {
    inlineFormatStates(start, end) {
      if (start !== end) return helpers.inline.formatStates(this.inlineSelections(start, end));
      const pending = this.pendingFormats;
      if (pending?.caret === start)
        return Object.fromEntries([...pending.active].map((kind) => [kind, true]));
      return Object.fromEntries(
        this.inlineSpans(start)
          .filter((span) => start > span.contentStart && start < span.contentEnd)
          .map((span) => [span.kind, true]),
      );
    }

    // Formula source is plain text: a Markdown marker would change the LaTeX.
    inMathSource(start, end = start) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      return this.lines.slice(first, last + 1).some((line) => line.block.type === 'math');
    }

    inlineFormatChange(start, end, kind) {
      if (this.rangeBlockedForFormat?.({start, end})) return {unsupported: true};
      if (this.inMathSource(start, end)) return {unsupported: true};
      if (kind === 'underline' || kind === 'codespan')
        return this.wrapVisibleRange(
          start,
          end,
          kind === 'underline' ? '<u>' : '`',
          kind === 'underline' ? '</u>' : '`',
        );
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const result = helpers.inline.formatSelection(this.inlineSelections(start, end), kind);
      if (!result || result.unsupported) return result;
      const base = this.offsets.prefix(first);
      return {
        start: base,
        end: this.lineEnd(last),
        inserted: result.value,
        selection: {start: base + result.start, end: base + result.end},
      };
    }

    // The source range of a visible selection, expanded to include whole
    // format wrappers. Link creation needs the wrapper, not the visible text.
    expandVisibleRange(start, end) {
      const range = this.visibleSourceRange(start, end);
      const first = this.offsets.locate(range.start).line;
      const last = this.offsets.locate(range.end).line;
      let from = range.start;
      let to = range.end;
      for (let index = first; index <= last; index++) {
        const base = this.offsets.prefix(index);
        for (const span of helpers.inline.spans(this.lines[index].element)) {
          const spanStart = base + span.start;
          const spanEnd = base + span.end;
          if (spanEnd > from && spanStart < to) {
            from = Math.min(from, spanStart);
            to = Math.max(to, spanEnd);
          }
        }
      }
      return {start: from, end: to};
    }

    wrapVisibleRange(start, end, open, close) {
      const kind = open === '<u>' ? 'underline' : 'codespan';
      const range = this.visibleSourceRange(start, end);
      const location = this.offsets.locate(range.start);
      if (this.offsets.locate(range.end).line !== location.line) return {unsupported: true};
      const base = this.offsets.prefix(location.line);
      const wrapped = helpers.inline
        .spans(this.lines[location.line].element)
        .find(
          (span) =>
            span.kind === kind &&
            range.start - base >= span.contentStart &&
            range.end - base <= span.contentEnd,
        );
      if (wrapped) {
        const from = base + wrapped.start;
        const inserted = this.textBetween(base + wrapped.contentStart, base + wrapped.contentEnd);
        return {
          start: from,
          end: base + wrapped.end,
          inserted,
          selection: {start: from, end: from + inserted.length},
        };
      }
      const text = this.textBetween(range.start, range.end);
      let opening = open;
      let closing = close;
      if (kind === 'codespan') {
        const longest = (text.match(/`+/g) || []).reduce(
          (maximum, run) => Math.max(maximum, run.length),
          0,
        );
        if (longest) opening = closing = '`'.repeat(longest + 1);
        const padding = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
        opening += padding;
        closing = padding + closing;
      }
      const inserted = opening + text + closing;
      return {
        start: range.start,
        end: range.end,
        inserted,
        selection: {
          start: range.start + opening.length,
          end: range.start + opening.length + text.length,
        },
      };
    }

    linkAt(start, end = start) {
      const first = this.offsets.locate(start);
      if (this.offsets.locate(end).line !== first.line) return null;
      const base = this.offsets.prefix(first.line);
      const link = helpers.inline
        .links(this.lines[first.line].element)
        ?.find((entry) =>
          start === end
            ? first.offset > entry.start && first.offset < entry.end
            : first.offset >= entry.start && end - base <= entry.end,
        );
      return link
        ? {
            ...link,
            start: base + link.start,
            end: base + link.end,
            labelStart: base + link.labelStart,
            labelEnd: base + link.labelEnd,
          }
        : null;
    }

    canLinkSelection(start, end) {
      const first = this.offsets.locate(start).line;
      if (first !== this.offsets.locate(end).line) return false;
      if (this.linkAt(start, end)) return true;
      const base = this.offsets.prefix(first);
      return (
        start !== end &&
        (helpers.inline.links(this.lines[first].element) || []).every(
          (link) => !link.safeHref || end <= base + link.start || start >= base + link.end,
        )
      );
    }

    togglePendingFormat(kind) {
      this.typingGroup = false;
      const selection = this.selection();
      if (selection.start !== selection.end) return;
      if (this.inMathSource(selection.start)) return;
      const line = this.lines[this.offsets.locate(selection.start).line];
      if (line.fence.kind !== 'none') return;
      if (this.pendingFormats?.caret !== selection.start)
        this.pendingFormats = {
          caret: selection.start,
          offset: selection.start,
          active: this.marksAt(selection.start),
        };
      const {active} = this.pendingFormats;
      if (active.has(kind)) active.delete(kind);
      else active.add(kind);
    }

    // Marks at a caret include a run that ends there, so Ctrl+B at the end
    // of bold text turns bold off.
    marksAt(offset) {
      return new Set(
        this.inlineSpans(offset)
          .filter(
            (span) =>
              pendingKinds.includes(span.kind) &&
              offset > span.contentStart &&
              offset <= span.contentEnd,
          )
          .map((span) => span.kind),
      );
    }

    // Typing that ends at the end of a mark's text continues the mark, as
    // when it replaced a selection or completed the mark around it. The
    // caret there maps past the closing syntax, which would leave the mark.
    // Typed Markdown stays raw, as in plain typing. `caret` is the DOM caret's
    // source offset; `offset` is where typed text goes, inside the wrappers.
    keepMarks(offset) {
      const ends = this.inlineSpans(offset).some(
        (span) =>
          pendingKinds.includes(span.kind) &&
          span.contentEnd === offset &&
          span.contentStart < offset,
      );
      if (ends)
        this.pendingFormats = {
          caret: this.selection().start,
          offset,
          active: this.marksAt(offset),
          raw: true,
        };
    }

    // Typed text takes exactly the pending marks. The line is re-rendered
    // off-screen and the formatting engine adds or removes each mark, so runs
    // merge and split the same way as formatting a selection.
    insertWithPendingFormats(selection, text, inputType) {
      const pending = this.pendingFormats;
      if (
        !pending ||
        pending.caret !== selection.start ||
        selection.start !== selection.end ||
        text.includes('\n')
      )
        return false;
      const location = this.offsets.locate(pending.offset);
      const line = this.lines[location.line];
      const base = this.offsets.prefix(location.line);
      const typed = pending.raw || pending.active.has('codespan') ? text : escapeMarkdown(text);
      const result = this.pendingSource(line, location.offset, typed, pending.active);
      if (!result) {
        this.pendingFormats = null;
        this.replaceRange(pending.offset, pending.offset, typed, {inputType});
        this.element.dispatchEvent(new Event('zenformatunsupported', {bubbles: true}));
        return true;
      }
      const change = helpers.changedRange(line.text, result.source);
      this.replaceRange(base + change.start, base + change.end, change.inserted, {inputType});
      this.setSelection(base + result.end);
      if (this.history.length) this.history.at(-1).selectionAfter = this.selection();
      pending.offset = base + result.end;
      pending.caret = this.selection().start;
      return true;
    }

    // The line source with `typed` inserted at `offset` carrying exactly the
    // `active` marks, and the inserted text's end. Null when Markdown cannot
    // express it.
    pendingSource(line, offset, typed, active) {
      if (active.has('codespan') && typed.includes('`')) return null;
      const blank = !/\S/.test(typed);
      let source = line.text.slice(0, offset) + typed + line.text.slice(offset);
      let start = offset;
      let end = offset + typed.length;
      const element = document.createElement('div');
      const context = this.lines[line.index - 1]?.block;
      const spans = () => {
        helpers.inline.render(element, source, {
          block: helpers.doc.describe(source, line.fence, context),
        });
        return helpers.inline.spans(element);
      };
      // `**a **` is not bold: emphasis cannot close after whitespace. A blank
      // typed at the end of a continuing run goes past its closers, and the
      // next text pulls them back over it, so the run grows as one.
      const flanked = (span) => active.has(span.kind) && closesOnText.includes(span.kind);
      if (blank) {
        const source0 = source.slice(0, offset) + source.slice(end);
        source = source0;
        let after = offset;
        for (let span; (span = spans().find((s) => flanked(s) && s.contentEnd === after));)
          after = span.end;
        source = source0.slice(0, after) + typed + source0.slice(after);
        start = after;
        end = after + typed.length;
      } else {
        const gap = /\s+$/.exec(source.slice(0, start))?.[0].length ?? 0;
        for (let span; gap && (span = spans().find((s) => flanked(s) && s.end === start - gap));) {
          const closer = source.slice(span.contentEnd, span.end);
          source =
            source.slice(0, span.contentEnd) +
            source.slice(span.end, end) +
            closer +
            source.slice(end);
          start -= closer.length;
          end -= closer.length;
        }
      }
      for (const kind of pendingKinds) {
        const inside = spans().find(
          (span) => span.kind === kind && start >= span.contentStart && end <= span.contentEnd,
        );
        if (Boolean(inside) === active.has(kind)) continue;
        // Whitespace never opens a mark: `** hello**` would not be bold.
        if (!inside && blank) continue;
        const wrapper = wrappers[kind];
        if (inside && (blank || wrapper)) {
          // Only text at the end of a run can leave it, past its closing syntax.
          if (end !== inside.contentEnd) return null;
          source =
            source.slice(0, start) +
            source.slice(end, inside.end) +
            typed +
            source.slice(inside.end);
          start = inside.end - typed.length;
          end = inside.end;
        } else if (wrapper) {
          source = source.slice(0, start) + wrapper[0] + typed + wrapper[1] + source.slice(end);
          start += wrapper[0].length;
          end += wrapper[0].length;
        } else {
          const change = helpers.inline.formatSelection([{element, source, start, end}], kind);
          if (!change || change.unsupported) return null;
          ({value: source, start, end} = change);
        }
      }
      return {source, end};
    }
  }

  global.VylkZenFormat = {
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(FormatMethods.prototype))
        if (name !== 'constructor') prototype[name] = FormatMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
