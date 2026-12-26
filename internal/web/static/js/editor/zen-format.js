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

    // Turns a format on or off for the selection, or for the text typed next.
    applyFormat(kind) {
      const {start, end, direction} = this.selection();
      const range = this.selectedCellRange?.();
      if (start === end && !range) return this.togglePendingFormat(kind);
      const change = this.inlineFormatChange(start, end, kind);
      if (!change) return;
      if (change.unsupported) {
        this.refuseFormat(change.unsupported);
        return;
      }
      this.replaceRange(change.start, change.end, change.inserted, {
        inputType: 'insertReplacementText',
      });
      if (range) this.restoreCellRange(range);
      else this.setSelection(change.selection.start, change.selection.end, direction);
      this.settle();
    }

    refuseFormat(reason) {
      const message =
        typeof reason === 'string'
          ? reason
          : 'Markdown cannot represent this formatting exactly. Select complete words or spans.';
      this.element.dispatchEvent(
        new CustomEvent('zenformatunsupported', {bubbles: true, detail: {message}}),
      );
    }

    inlineFormatChange(start, end, kind) {
      const cells = this.selectedCells?.();
      if (cells) return this.cellFormatChange(cells, kind);
      if (this.crossesTable?.({start, end}))
        return {unsupported: 'Select table cells, or text outside the table.'};
      if (this.inMathSource(start, end)) return {unsupported: 'A formula cannot be formatted.'};
      if (kind === 'codespan') return this.codeChange(start, end);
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

    // Formats the text of each selected table cell, and keeps the cells selected.
    cellFormatChange(cells, kind) {
      const filled = cells.filter(({cell}) => cell.state?.visible);
      if (!filled.length) return null;
      const area = ({line, cell}) => ({
        element: line.element,
        source: line.text,
        start: cell.start,
        end: cell.end,
      });
      const has = (entry) => helpers.inline.formatStates([area(entry)])[kind] === true;
      const removing = filled.every(has);
      const texts = new Map(filled.map(({line}) => [line, line.text]));
      // Last cell first, so a change does not move the cells still to do.
      for (const entry of [...filled].reverse()) {
        if (!removing && has(entry)) continue;
        const {line, cell} = entry;
        let change;
        if (kind === 'codespan') {
          const {start, end, inserted} = this.codeChange(
            this.offsets.prefix(line.index) + cell.start,
            this.offsets.prefix(line.index) + cell.end,
          );
          const base = this.offsets.prefix(line.index);
          change = {start: start - base, end: end - base, inserted};
        } else {
          const result = helpers.inline.formatSelection([area(entry)], kind);
          if (!result || result.unsupported) return {unsupported: true};
          change = helpers.changedRange(line.text, result.value);
        }
        const text = texts.get(line);
        texts.set(line, text.slice(0, change.start) + change.inserted + text.slice(change.end));
      }
      const first = filled[0].line.index;
      const last = filled.at(-1).line.index;
      const rows = this.lines.slice(first, last + 1).map((line) => texts.get(line) ?? line.text);
      return {
        start: this.offsets.prefix(first),
        end: this.lineEnd(last),
        inserted: rows.join('\n'),
      };
    }

    // Inline code on or off, on each line of the range.
    codeChange(start, end) {
      const first = this.offsets.locate(start).line;
      const parts = this.inlineSelections(start, end).flatMap(({element, ...part}, index) => {
        const base = this.offsets.prefix(first + index);
        const chars = helpers.inline
          .charsOf(helpers.inline.state(element))
          .filter((char) => char.end > part.start && char.start < part.end);
        while (chars.length && /\s/.test(part.source.slice(chars[0].start, chars[0].end)))
          chars.shift();
        while (chars.length && /\s/.test(part.source.slice(chars.at(-1).start, chars.at(-1).end)))
          chars.pop();
        if (!chars.length) return [];
        const at = base + chars[0].start;
        const until = base + chars.at(-1).end;
        const code = this.inlineSpans(at, until).find(
          (span) => span.kind === 'codespan' && at >= span.contentStart && until <= span.contentEnd,
        );
        return [{at, until, code}];
      });
      if (!parts.length) return null;
      const removing = parts.every(({code}) => code);
      const edits = parts
        .filter(({code}) => removing || !code)
        .map(({at, until, code}) => {
          if (removing)
            return {
              start: code.start,
              end: code.end,
              open: '',
              text: this.textBetween(code.contentStart, code.contentEnd),
              close: '',
            };
          const text = this.textBetween(at, until);
          const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
          const fence = '`'.repeat(longest + 1);
          const padding = /^`|`$/.test(text) ? ' ' : '';
          return {start: at, end: until, open: fence + padding, text, close: padding + fence};
        });
      let inserted = '';
      let cursor = edits[0].start;
      const selection = {start: cursor + edits[0].open.length, end: 0};
      for (const edit of edits) {
        inserted += this.textBetween(cursor, edit.start) + edit.open + edit.text;
        selection.end = edits[0].start + inserted.length;
        inserted += edit.close;
        cursor = edit.end;
      }
      return {start: edits[0].start, end: cursor, inserted, selection};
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

    // Whether a link can be written at a caret.
    canAddLink(offset) {
      const line = this.lines[this.offsets.locate(offset).line];
      return (
        line.fence.kind === 'none' &&
        !this.inlineSpans(offset).some(
          (span) =>
            ['codespan', 'image'].includes(span.kind) &&
            offset > span.contentStart &&
            offset < span.contentEnd,
        )
      );
    }

    // The word around a caret, or the caret where there is none to link.
    wordAt(offset) {
      const {line: index, visible} = this.visibleLocation(offset);
      const text = helpers.inline.visibleText(this.lines[index].element);
      const before = /[\p{L}\p{N}_'’-]*$/u.exec(text.slice(0, visible))[0].length;
      const after = /^[\p{L}\p{N}_'’-]*/u.exec(text.slice(visible))[0].length;
      const start = this.sourceForVisible(index, visible - before);
      const end = this.sourceForVisible(index, visible + after);
      return before + after && this.canAddLink(offset) && this.canLinkSelection(start, end)
        ? {start, end, direction: 'forward'}
        : {start: offset, end: offset, direction: 'forward'};
    }

    togglePendingFormat(kind) {
      this.typingGroup = null;
      const selection = this.selection();
      if (selection.start !== selection.end) return;
      if (this.inMathSource(selection.start)) return;
      const line = this.lines[this.offsets.locate(selection.start).line];
      if (line.fence.kind !== 'none') return;
      if (this.pendingFormats?.caret !== selection.start)
        this.pendingFormats = {
          caret: selection.start,
          offset: this.typingPlace(selection.start),
          active: this.marksAt(this.typingPlace(selection.start)),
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
      const before = helpers.inline.charAt(state, visible - 1);
      if (!before) return offset;
      let place = before.end;
      let end = place;
      // Past other hidden text, such as an image's address or a cell's `<br>`.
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
      this.pendingFormats = this.endsMark(offset)
        ? {caret: start, offset, active, raw: true}
        : null;
      return this.pendingFormats ? selection : {...selection, start: offset, end: offset};
    }

    endsMark(offset) {
      return this.inlineSpans(offset).some(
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
          !helpers.inline.charsOf(state).some((char) => char.start >= from && char.end <= to));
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
      const base = this.offsets.prefix(location.line) + (cell ? cell.cell.start : 0);
      const area = cell ? line.text.slice(cell.cell.start, cell.cell.end) : line.text;
      const typed = pending.raw || pending.active.has('codespan') ? text : escapeMarkdown(text);
      const group = inputType === 'insertText' ? 'type' : null;
      const describe = (source) =>
        cell
          ? {...helpers.doc.describe('', {kind: 'none'}), type: 'paragraph'}
          : helpers.doc.describe(source, line.fence, this.lines[line.index - 1]?.block);
      const result = this.pendingSource(
        {text: area, describe},
        pending.offset - base,
        typed,
        pending.active,
      );
      if (!result) {
        this.pendingFormats = null;
        this.replaceRange(pending.offset, pending.offset, typed, {inputType, group});
        this.refuseFormat('Formatting ended here. The typed text was kept.');
        return true;
      }
      const change = helpers.changedRange(area, result.source);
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
        helpers.inline.render(element, source, {
          block: line.describe(source),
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
