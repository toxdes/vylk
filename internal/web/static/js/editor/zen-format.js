(function (global) {
  'use strict';

  let helpers = null;
  // Wrapper marks come first: emphasis may wrap code, never the reverse.
  const pendingKinds = ['codespan', 'underline', 'strong', 'em', 'del'];
  // Marks written as literal wrappers rather than through the emphasis engine.
  const wrappers = {codespan: ['`', '`'], underline: ['<u>', '</u>']};
  // Emphasis that cannot close right after whitespace; code spans and <u> can.
  const closesOnText = ['strong', 'em', 'del'];

  // Literal characters typed inside a mark must not close or open syntax. A table
  // cell's own `\|` and `<br>` stay.
  function escapeMarkdown(text) {
    return text.replace(/\\(?!\|)|<(?!br>)|[`*_~[\]]/g, '\\$&');
  }

  // `text` as a code span: its opening, the text and its closing.
  function codeSpan(text) {
    if (!text) return ['', '', ''];
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const padding = /^`|`$/.test(text) || /^ .*\S.* $/.test(text) ? ' ' : '';
    return [fence + padding, text, padding + fence];
  }

  // Inline formatting: toolbar states, selection formatting, links and marks
  // pending at a caret. `attach` copies these onto the editor prototype.
  class FormatMethods {
    inlineFormatStates(start, end) {
      if (start !== end) return helpers.inline.formatStates(this.formatAreas(start, end));
      const pending = this.pendingFormats;
      if (pending?.caret === start)
        return Object.fromEntries([...pending.active].map((kind) => [kind, true]));
      return Object.fromEntries(
        this.inlineSpans(start)
          .filter((span) => start > span.contentStart && start < span.contentEnd)
          .map((span) => [span.kind, true]),
      );
    }

    // The text a format applies to in a range: each line's, or that of each cell in
    // a table. Code, formulas and pictures have none.
    formatAreas(start, end) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      return this.lines.slice(first, last + 1).flatMap((line) => {
        if (line.fence.kind !== 'none' || line.block.type === 'math') return [];
        const base = this.offsets.prefix(line.index);
        const from = Math.max(0, start - base);
        const to = Math.min(line.text.length, end - base);
        const {bodyStart, spans} = line.state;
        const last = line.state.end ?? line.text.length;
        const picture = ({kind, start, end}) =>
          kind === 'image' && start === bodyStart && end === last;
        if (spans.some(picture)) return [];
        if (!line.block.table) return [this.formatArea(line, from, to)];
        return (line.state.cells || [])
          .map((cell) => this.formatArea(line, Math.max(from, cell.start), Math.min(to, cell.end)))
          .filter((area) => area.start < area.end);
      });
    }

    canFormat(start, end) {
      return this.formatAreas(start, end).length > 0;
    }

    formatArea({index, element, text}, start, end) {
      return {index, element, source: text, start, end};
    }

    // The edit that turns `kind` on in all areas, or off when they all have it, and
    // where the selected text is after it.
    formatChange(areas, kind) {
      const parts = areas
        .map((area) => ({area, has: helpers.inline.formatStates([area])[kind]}))
        .filter(({has}) => has !== undefined);
      if (!parts.length) return null;
      const removing = parts.every(({has}) => has === true);
      const change = {start: 0, end: 0, inserted: '', from: 0, to: 0, grown: 0};
      for (const [position, {area, has}] of parts.entries()) {
        const base = this.offsets.prefix(area.index);
        let edit = {
          start: area.start,
          end: area.start,
          inserted: '',
          from: area.start,
          to: area.end,
        };
        if (removing || has !== true) {
          edit = kind === 'codespan' ? this.codeEdit(area, removing) : this.markEdit(area, kind);
          if (!edit) return {unsupported: true};
        }
        const start = base + edit.start;
        if (!position) Object.assign(change, {start, end: start, from: base + edit.from});
        change.inserted += this.textBetween(change.end, start) + edit.inserted;
        change.to = base + edit.to + change.grown;
        change.end = base + edit.end;
        change.grown += edit.inserted.length - (edit.end - edit.start);
      }
      return change;
    }

    markEdit(area, kind) {
      const result = helpers.inline.formatSelection([area], kind);
      if (!result || result.unsupported) return null;
      return {
        ...helpers.changedRange(area.source, result.value),
        from: result.start,
        to: result.end,
      };
    }

    // Turns a format on or off for the selection, or for the text typed next.
    applyFormat(kind) {
      const {start, end, direction} = this.selection();
      const range = this.selectedCellRange?.();
      if (start === end && !range) return this.togglePendingFormat(kind);
      const areas = range
        ? this.selectedCells().map(({line, cell}) => this.formatArea(line, cell.start, cell.end))
        : this.formatAreas(start, end);
      if (!areas.length) return this.refuseFormat('Code, formulas and images cannot be formatted.');
      const change = this.formatChange(areas, kind);
      if (!change) return;
      if (change.unsupported) return this.refuseFormat();
      const lineOf = (offset) => this.offsets.locate(offset).line;
      const above = lineOf(start) < lineOf(change.start);
      const below = lineOf(end) > lineOf(change.end);
      this.replaceRange(change.start, change.end, change.inserted, {
        inputType: 'insertReplacementText',
      });
      if (range) this.restoreCellRange(range);
      else
        this.setSelection(
          above ? start : change.from,
          below ? end + change.grown : change.to,
          direction,
        );
      this.settle();
    }

    refuseFormat(
      message = 'Markdown cannot represent this formatting exactly. Select complete words or spans.',
    ) {
      this.element.dispatchEvent(
        new CustomEvent('zenformatunsupported', {bubbles: true, detail: {message}}),
      );
    }

    // A link over the selected text: the source it replaces, its label, and what to write
    // before and after it. Marks around more than the selection stay around the link, those
    // on just that text go in the label, and marks the selection ends in are split.
    linkOver(from, to) {
      const read = (left, right) => this.textBetween(left, right);
      let {start, end} = this.visibleSourceRange(from, to);
      const spans = this.inlineSpans(start, end).filter(
        (span) => span.end > start && span.start < end,
      );
      for (const span of [...spans].reverse()) {
        const splits = ['strong', 'em', 'del', 'underline'].includes(span.kind);
        if (splits && (start > span.contentStart || end < span.contentEnd)) continue;
        start = Math.min(start, span.start);
        end = Math.max(end, span.end);
      }
      // Between other text and the link's bracket, a mark would show as text.
      const filled = (at) => /\S/.test(this.textBetween(at, at + 1));
      const around = (span) =>
        span.contentStart <= start &&
        span.contentEnd >= end &&
        !(span.contentStart === start && span.start > 0 && filled(span.start - 1)) &&
        !(span.contentEnd === end && filled(span.end));
      const split = spans.filter((span) => !around(span));
      const first = Math.min(start, ...split.map((span) => span.start));
      const last = Math.max(end, ...split.map((span) => span.end));
      const part = (left, right) => helpers.inline.fragment(read, split, left, right);
      return {
        start: first,
        end: last,
        before: part(first, start),
        label: part(start, end),
        after: part(end, last),
      };
    }

    // Inline code on or off. Taking it off part of a code span leaves the rest as code.
    codeEdit({element, source, start, end}, removing) {
      const chars = helpers.inline
        .charsOf(helpers.inline.state(element))
        .filter((char) => char.end > start && char.start < end);
      const blank = ({start, end}) => /\s/.test(source.slice(start, end));
      while (blank(chars[0])) chars.shift();
      while (blank(chars.at(-1))) chars.pop();
      const at = chars[0].start;
      const until = chars.at(-1).end;
      const spans = helpers.inline
        .spans(element)
        .filter(({kind, start, end}) => kind === 'codespan' && end >= at && start <= until);
      const from = Math.min(at, spans[0]?.start ?? at);
      const to = Math.max(until, spans.at(-1)?.end ?? until);
      // The text without the backticks in it, and what its first and last code hold beside it.
      let text = '';
      let cursor = at;
      for (const span of spans) {
        text += source.slice(cursor, Math.max(cursor, span.start));
        text += source.slice(Math.max(at, span.contentStart), Math.min(until, span.contentEnd));
        cursor = Math.min(until, span.end);
      }
      text += source.slice(cursor, until);
      const before =
        from < at ? source.slice(spans[0].contentStart, Math.min(at, spans[0].contentEnd)) : '';
      const after =
        to > until
          ? source.slice(Math.max(until, spans.at(-1).contentStart), spans.at(-1).contentEnd)
          : '';
      const [open, code, close] = codeSpan(before + text + after);
      const left = removing ? codeSpan(before).join('') : open + before;
      return {
        start: from,
        end: to,
        inserted: removing ? left + text + codeSpan(after).join('') : open + code + close,
        from: from + left.length,
        to: from + left.length + text.length,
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

    // The element that shows a link from `linkAt`.
    linkElement({start}) {
      const {line} = this.offsets.locate(start);
      const {element} = this.lines[line];
      const base = this.offsets.prefix(line);
      const index = helpers.inline.links(element).findIndex((link) => base + link.start === start);
      return element.querySelectorAll('.zen-md-link')[index] || null;
    }

    canLinkSelection(start, end) {
      const first = this.offsets.locate(start).line;
      if (first !== this.offsets.locate(end).line) return false;
      if (this.lines[first].fence.kind !== 'none') return false;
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
      const before = helpers.inline.charAt(state, visible - 1);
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
      // A cell's `start` is its first letter, past the marks before it.
      const {segmentStart = 0, segmentEnd} = cell?.cell || {};
      const base = this.offsets.prefix(location.line) + segmentStart;
      const area = line.text.slice(segmentStart, segmentEnd);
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
        let {offset} = pending;
        for (let span; (span = this.markEndingAt(offset));) offset = span.end;
        // A backtick right after code would open it again.
        const plain = pending.active.has('codespan') ? typed.replace(/`/g, '\\`') : typed;
        this.replaceRange(offset, offset, plain, {inputType, group});
        this.refuseFormat('Formatting ended.');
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

    // Writes the first text of an empty cell, in the marks turned on there. `write` gets
    // its source.
    fillCell(text, write) {
      const {active, caret} = this.pendingFormats || {};
      const marked = active?.size && /\S/.test(text) && caret === this.selection().start;
      const describe = () => ({...helpers.doc.describe('', {kind: 'none'}), type: 'paragraph'});
      const typed = !marked || active.has('codespan') ? text : escapeMarkdown(text);
      const result = marked && this.pendingSource({text: '', describe}, 0, typed, active);
      write(result?.source ?? text);
      if (!result) return;
      const {line, cell, visible} = this.currentCell();
      const offset =
        this.offsets.prefix(line.index) + helpers.inline.charAt(cell.state, visible - 1).end;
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
