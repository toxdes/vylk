(function (global) {
  'use strict';

  const inline = global.VylkZenInline;
  const marks = global.VylkZenMarks;
  const {changedRange} = global.VylkZenText;
  const {codeSpan} = global.VylkZenEscapes;

  // Bold, links and other formatting of the selected text.
  class Format {
    inlineSelections(start, end) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const selections = [];
      for (let index = first; index <= last; index++) {
        const base = this.offsets.prefix(index);
        selections.push({
          element: this.lines[index].element,
          source: this.lines[index].text,
          start: Math.max(0, start - base),
          end: Math.min(this.lines[index].text.length, end - base),
        });
      }
      return selections;
    }

    inlineSpans(start, end = start) {
      const first = this.offsets.locate(start).line;
      const last = this.offsets.locate(end).line;
      const entries = [];
      for (let index = first; index <= last; index++) {
        const base = this.offsets.prefix(index);
        for (const span of inline.spans(this.lines[index].element))
          entries.push({
            ...span,
            start: base + span.start,
            end: base + span.end,
            contentStart: base + span.contentStart,
            contentEnd: base + span.contentEnd,
          });
      }
      return entries;
    }

    inlineFormatStates(start, end) {
      if (start !== end) return marks.formatStates(this.formatAreas(start, end));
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
        .map((area) => ({area, has: marks.formatStates([area])[kind]}))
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
      const result = marks.formatSelection([area], kind);
      if (!result || result.unsupported) return null;
      return {
        ...changedRange(area.source, result.value),
        from: result.start,
        to: result.end,
      };
    }

    // Turns a format on or off for the selection, or for the text typed next.
    applyFormat(kind) {
      const {start, end, direction} = this.selection();
      const range = this.selectedCellRange();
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

    // Inline code on or off. Taking it off part of a code span leaves the rest as code.
    codeEdit({element, source, start, end}, removing) {
      const chars = inline
        .charsOf(inline.state(element))
        .filter((char) => char.end > start && char.start < end);
      const blank = ({start, end}) => /\s/.test(source.slice(start, end));
      while (blank(chars[0])) chars.shift();
      while (blank(chars.at(-1))) chars.pop();
      const at = chars[0].start;
      const until = chars.at(-1).end;
      const spans = inline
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
      const part = (left, right) => marks.fragment(read, split, left, right);
      return {
        start: first,
        end: last,
        before: part(first, start),
        label: part(start, end),
        after: part(end, last),
      };
    }

    // The link a caret or the whole of a selection is in.
    linkAt(start, end = start) {
      if (this.offsets.locate(end).line !== this.offsets.locate(start).line) return null;
      // The ends of a selected bold link can lie outside its marks.
      if (start !== end) ({start, end} = this.visibleSourceRange(start, end));
      const first = this.offsets.locate(start);
      const base = this.offsets.prefix(first.line);
      const link = inline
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
      const index = inline.links(element).findIndex((link) => base + link.start === start);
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
        (inline.links(this.lines[first].element) || []).every(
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
      const text = inline.visibleText(this.lines[index].element);
      const before = /[\p{L}\p{N}_'’-]*$/u.exec(text.slice(0, visible))[0].length;
      const after = /^[\p{L}\p{N}_'’-]*/u.exec(text.slice(visible))[0].length;
      const start = this.sourceForVisible(index, visible - before);
      const end = this.sourceForVisible(index, visible + after);
      return before + after && this.canAddLink(offset) && this.canLinkSelection(start, end)
        ? {start, end, direction: 'forward'}
        : {start: offset, end: offset, direction: 'forward'};
    }
  }

  global.VylkZenEditor.add(Format);
})(typeof window !== 'undefined' ? window : globalThis);
