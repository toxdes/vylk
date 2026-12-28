(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const inline = global.VylkZenInline;
  const {escapeMarkdown} = global.VylkZenEscapes;
  const {changedRange} = doc;

  // Wrapper marks come first: emphasis may wrap code, never the reverse.
  const pendingKinds = ['codespan', 'underline', 'strong', 'em', 'del'];

  // Marks written as literal wrappers rather than through the emphasis engine.
  const wrappers = {codespan: ['`', '`'], underline: ['<u>', '</u>']};

  // Emphasis that cannot close right after whitespace; code spans and <u> can.
  const closesOnText = ['strong', 'em', 'del'];

  // Formatting turned on at the caret, for the text typed next.
  class TypingMarks {
    togglePendingFormat(kind) {
      this.typingGroup = null;
      const selection = this.selection();
      if (selection.start !== selection.end) return;
      const caret = selection.start;
      const line = this.lines[this.offsets.locate(caret).line];
      if (line.fence.kind !== 'none' || line.block.type === 'math') return;
      const place = this.typingPlace(caret);
      const active =
        this.pendingFormats?.caret === caret ? this.pendingFormats.active : this.marksAt(place);
      if (active.has(kind)) active.delete(kind);
      else active.add(kind);
      // Turned off at the end of its text, a mark is left behind, and typing goes on as
      // usual past it.
      let offset = place;
      const extra = () => [...this.marksAt(offset)].some((mark) => !active.has(mark));
      for (let span; extra() && (span = this.markEndingAt(offset));) offset = span.end;
      const marks = this.marksAt(offset);
      const raw = marks.size === active.size && !extra();
      this.pendingFormats = {caret, offset: raw ? offset : place, active, raw};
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

    // Where text typed at a caret goes. It continues the marks of the character
    // before it, as in a word processor. Links and inline code end where their
    // text ends, so text beside them is plain, and so is text at a line's start.
    typingPlace(offset) {
      const {line: index, visible: at} = this.visibleLocation(offset);
      const line = this.lines[index];
      const base = this.offsets.prefix(index);
      const cell = line.block.table && this.currentCell?.();
      const state = cell ? cell.cell.state : line.state;
      const visible = cell ? cell.visible : at;
      if (!state?.runs) return offset;
      if (!visible) return base + state.bodyStart;
      const before = inline.charAt(state, visible - 1);
      // The start of a caption is within its picture.
      if (!before || base + before.end > offset) return offset;
      let place = before.end;
      let end = place;
      // Past other hidden text, such as an image's address.
      const beside = (span) => span.start === place || span.contentEnd === place;
      if (offset > base + place && !state.spans.some(beside)) return offset;
      // Innermost first: the ends of nested marks follow each other.
      for (const span of [...state.spans].reverse())
        if (span.contentEnd === end && span.contentStart < end) {
          // Text at the end of a caption goes on with it.
          if (span.kind === 'image' && offset <= base + end) break;
          end = span.end;
          if (['link', 'image', 'codespan'].includes(span.kind)) place = end;
        }
      return base + place;
    }

    // Moves a caret to where typing goes. At the end of a mark the text is typed
    // as pending text, because `**bold **` is not bold.
    placeTyping(selection) {
      const {start, end} = selection;
      if (start !== end || this.pendingFormats?.caret === start) return selection;
      const offset = this.typingPlace(start);
      const active = this.marksAt(offset);
      this.pendingFormats = this.markEndingAt(offset)
        ? {caret: start, offset, active, raw: true}
        : null;
      return this.pendingFormats ? selection : {...selection, start: offset, end: offset};
    }

    // The innermost mark whose text ends at `offset`.
    markEndingAt(offset) {
      return this.inlineSpans(offset).findLast(
        (span) =>
          pendingKinds.includes(span.kind) &&
          span.contentEnd === offset &&
          span.contentStart < offset,
      );
    }

    // After an edit the next text goes on at `offset`, also where a caret put
    // there later would type elsewhere: past a mark just closed by hand, or in a
    // link whose last letter was just changed.
    keepPlace(offset) {
      const caret = this.selection().start;
      const {line: index} = this.offsets.locate(offset);
      const base = this.offsets.prefix(index);
      const [from, to] = [Math.min(caret, offset) - base, Math.max(caret, offset) - base];
      const {state} = this.lines[index];
      const {syntax} = state;
      const same =
        !syntax.some((run) => offset - base > run.from && offset - base < run.to) &&
        from >= 0 &&
        to <= this.lines[index].text.length &&
        (from === to ||
          !inline.charsOf(state).some((char) => char.start >= from && char.end <= to));
      this.pendingFormats =
        same && this.typingPlace(caret) !== offset
          ? {caret, offset, active: this.marksAt(offset), raw: true}
          : null;
    }

    // Typed text takes exactly the pending marks. The line is re-rendered
    // off-screen and the formatting engine adds or removes each mark, so runs
    // merge and split the same way as formatting a selection.
    insertWithPendingFormats(selection, text, inputType, visibleTyped = text.length) {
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
      const cell = line.block.table && this.currentCell?.();
      // A cell's `start` is its first letter, past the marks before it.
      const {segmentStart = 0, segmentEnd} = cell?.cell || {};
      const base = this.offsets.prefix(location.line) + segmentStart;
      const area = line.text.slice(segmentStart, segmentEnd);
      const typed = pending.raw || pending.active.has('codespan') ? text : escapeMarkdown(text);
      const group = inputType === 'insertText' ? 'type' : null;
      const describe = (source) =>
        cell
          ? {...doc.describe('', {kind: 'none'}), type: 'paragraph'}
          : doc.describe(source, line.fence, this.lines[line.index - 1]?.block);
      const result = this.pendingSource(
        {text: area, describe},
        pending.offset - base,
        typed,
        pending.active,
      );
      if (!result) {
        this.pendingFormats = null;
        let {offset} = pending;
        for (let span; (span = this.markEndingAt(offset));) offset = span.end;
        // A backtick right after code would open it again.
        const plain = pending.active.has('codespan') ? typed.replace(/`/g, '\\`') : typed;
        this.replaceRange(offset, offset, plain, {inputType, group});
        this.refuseFormat('Formatting ended.');
        return true;
      }
      const change = changedRange(area, result.source);
      const run = this.typingRun();
      const old = line.text;
      this.replaceRange(base + change.start, base + change.end, change.inserted, {
        inputType,
        group,
      });
      if (cell) this.cellCaret(location.line, cell.column, cell.visible + visibleTyped);
      else this.setSelection(base + result.end);
      pending.offset = base + result.end;
      pending.caret = this.selection().start;
      if (pending.raw && group)
        this.checkTyped(
          run,
          location.line,
          old,
          pending.offset - 1 - this.offsets.prefix(location.line),
        );
      return true;
    }

    // Writes the first text of an empty cell, in the marks turned on there. `write` gets
    // its source.
    fillCell(text, write) {
      const {active, caret} = this.pendingFormats || {};
      const marked = active?.size && /\S/.test(text) && caret === this.selection().start;
      const describe = () => ({...doc.describe('', {kind: 'none'}), type: 'paragraph'});
      const typed = !marked || active.has('codespan') ? text : escapeMarkdown(text);
      const result = marked && this.pendingSource({text: '', describe}, 0, typed, active);
      write(result?.source ?? text);
      if (!result) return;
      const {line, cell, visible} = this.currentCell();
      const offset = this.offsets.prefix(line.index) + inline.charAt(cell.state, visible - 1).end;
      this.pendingFormats = {caret: this.selection().start, offset, active, raw: false};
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
      const spans = () => {
        inline.render(element, source, {
          block: line.describe(source),
        });
        return inline.spans(element);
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
      // Text at the end of a run leaves it past its closing syntax, and past that
      // of the marks nested in it. In the middle a wrapper is split around it.
      const leaving = () =>
        spans().find((span) => {
          const wrapper = wrappers[span.kind];
          if (active.has(span.kind) || !(blank || wrapper)) return false;
          return (
            pendingKinds.includes(span.kind) && start >= span.contentStart && end <= span.contentEnd
          );
        });
      for (let span; (span = leaving());) {
        let close = end;
        for (let inner; close < span.contentEnd;) {
          inner = spans().find(
            (entry) => entry.contentEnd === close && entry.end <= span.contentEnd,
          );
          if (!inner) break;
          close = inner.end;
        }
        if (close === span.contentEnd) {
          source =
            source.slice(0, start) + source.slice(end, span.end) + typed + source.slice(span.end);
          start = span.end - typed.length;
          end = span.end;
        } else if (blank) break;
        else {
          const [open, shut] = [
            source.slice(span.start, span.contentStart),
            source.slice(span.contentEnd, span.end),
          ];
          source = source.slice(0, start) + shut + typed + open + source.slice(end);
          start += shut.length;
          end += shut.length;
        }
      }
      for (const kind of pendingKinds) {
        const inside = spans().some(
          (span) => span.kind === kind && start >= span.contentStart && end <= span.contentEnd,
        );
        // Whitespace never opens a mark: `** hello**` would not be bold.
        if (inside === active.has(kind) || blank) continue;
        const wrapper = wrappers[kind];
        if (wrapper) {
          source = source.slice(0, start) + wrapper[0] + typed + wrapper[1] + source.slice(end);
          start += wrapper[0].length;
          end += wrapper[0].length;
        } else {
          const change = inline.formatSelection([{element, source, start, end}], kind);
          if (!change || change.unsupported) return null;
          ({value: source, start, end} = change);
        }
      }
      return {source, end};
    }
  }

  global.VylkZenEditor.add(TypingMarks);
})(typeof window !== 'undefined' ? window : globalThis);
