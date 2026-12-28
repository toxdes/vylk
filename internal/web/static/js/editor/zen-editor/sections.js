(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const {bodyStart} = doc;

  const sectionRow = (line) =>
    ['details-open', 'details-summary', 'details-close'].includes(line?.block.type);

  // Collapsible sections.
  class Sections {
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

    // The offset just before a title's closing `</summary>`.
    titleEnd(summaryIndex) {
      return this.lineEnd(summaryIndex) - (this.lines[summaryIndex].block.suffix?.length || 0);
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

    // The first line with text in a section's body, or the empty line there.
    firstInSection(index) {
      const {details, type} = this.lines[index].block;
      if (!(details?.anchor >= 0) || sectionRow(this.lines[index])) return false;
      const {summaryLine} = details;
      if (type === 'blank') return index === summaryLine + 1;
      for (let row = summaryLine + 1; row < index; row++)
        if (this.lines[row].text.trim()) return false;
      return index > summaryLine;
    }

    // Where a range starts once it takes the whole of a section it covers from the
    // start of the title to past the end.
    wholeSection({start, end}) {
      const {line, offset} = this.offsets.locate(start);
      const {block} = this.lines[line];
      if (block.type !== 'details-summary' || offset > block.prefix.length) return start;
      const range = this.detailsRange(block.details.anchor);
      const covered = range?.closed && end > this.sectionEnd(range);
      return covered ? this.offsets.prefix(range.anchor) : start;
    }

    opensWithin(close, first) {
      const range = this.detailsRange(this.lines[close].block.details?.anchor);
      return Boolean(range) && range.anchor >= first;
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
      const frame = places.frame(this.lines[index].block);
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
      const frame = places.frame(this.lines[range.summary].block);
      const closer = `\n\n${range.closed ? this.lines[range.close].text : `${frame}</details>`}`;
      const from = this.lineEnd(first - 1);
      const {gap, caret} = this.paragraphBelow(range.close, frame);
      this.replaceRange(from, this.sectionEnd(range), closer + gap, {inputType: 'insertParagraph'});
      this.setSelection(from + closer.length + caret);
    }

    // Turns a section into its title and its body, as text.
    unwrapDetails(index, inputType) {
      const range = this.detailsRange(this.lines[index].block.details.anchor);
      if (!range) return;
      const {text, block} = this.lines[range.summary];
      const title = text.slice(block.prefix.length, text.length - (block.suffix?.length || 0));
      const body = this.lines
        .slice(range.summary + 1, range.close)
        .map((line) => line.text)
        .join('\n')
        .replace(/^\n+|\n+$/g, '');
      const start = this.offsets.prefix(range.anchor);
      const inset = title.trim() ? /^ */.exec(block.prefix)[0] : '';
      const source = [inset + title, body].filter((part) => part.trim()).join('\n\n');
      this.replaceRange(start, this.sectionEnd(range), source, {inputType});
      this.setSelection(start + inset.length);
    }

    // Appends a paragraph body line to the title, keeping the summary tags.
    mergeIntoSummary(range, line, inputType) {
      const summary = this.lines[range.summary];
      const suffix = summary.block.suffix?.length || 0;
      const end = summary.text.length - suffix;
      const body = line.text.slice(bodyStart(line.block));
      const merged = `${summary.text.slice(0, end)}${body}${summary.text.slice(end)}`;
      const start = this.offsets.prefix(range.summary);
      const lineBase = this.offsets.prefix(line.index);
      // A blank line stays below the title, also when its only body line moved up.
      const tail = this.lines[line.index + 1]?.text.trim() ? '\n' : '';
      this.replaceRange(start, lineBase + line.text.length, merged + tail, {inputType});
      this.setSelection(start + end);
    }

    // Backspace at the start of the first body line joins it into the title.
    joinIntoSummary(index, inputType) {
      const details = this.lines[index].block.details;
      const range = this.titleRange(details.anchor);
      if (!range || index <= range.summary) return;
      // Only the first content line merges; a later line is ordinary text.
      for (let cursor = range.summary + 1; cursor < index; cursor++)
        if (this.lines[cursor].text.trim()) return;
      const line = this.lines[index];
      if (!line.text.trim()) {
        if (index !== range.summary + 1) return;
        const base = this.offsets.prefix(index);
        this.replaceRange(base - 1, base, '', {inputType});
        return this.setSelection(this.titleEnd(range.summary));
      }
      if (line.block.type !== 'paragraph') return;
      this.mergeIntoSummary(range, line, inputType);
    }

    // Delete at the end of the title moves the first text of the body into it, and
    // selects a block that is not text. It leaves the hidden body of a closed section.
    deleteIntoSummary(index, inputType) {
      const {anchor, open} = this.lines[index].block.details;
      const range = open && this.detailsRange(anchor);
      if (!range) return;
      let row = range.summary + 1;
      while (row < range.close && !this.lines[row].text.trim()) row++;
      if (row >= range.close) return;
      const line = this.lines[row];
      const text =
        ['paragraph', 'heading'].includes(line.block.type) || places.isList(line.block.type);
      if (text) return this.mergeIntoSummary(range, line, inputType);
      this.selectNodeUnit(this.blockUnitAt(row));
    }

    // What a deletion over a section's tags leaves to put right: the tags to write
    // after the text that stays, and the closing tags left without a section.
    cutSections(range) {
      const first = this.offsets.locate(range.start).line;
      const last = this.offsets.locate(range.end).line;
      if (!this.lines.slice(first, last + 1).some(sectionRow)) return null;
      const opened = [];
      const closers = [];
      for (let index = first; index <= last; index++) {
        const {type, details} = this.lines[index].block;
        if (type === 'details-open') opened.push(details.anchor);
        else if (type === 'details-close' && !opened.pop() && !this.opensWithin(index, first))
          closers.push(this.lines[index].text);
      }
      const {block, text} = this.lines[first];
      const title =
        first !== last &&
        block.type === 'details-summary' &&
        range.start <= this.lineEnd(first) - block.suffix.length
          ? text.slice(-block.suffix.length)
          : '';
      const orphans = opened
        .map((anchor) => this.detailsRange(anchor))
        .filter((section) => section?.closed)
        .map((section) => section.close);
      if (!closers.length && !title && !orphans.length) return null;
      if (closers.length) closers.unshift('', '');
      return {last, orphans, tags: title + closers.join('\n')};
    }

    replaceAcrossSections(change, {last, orphans, tags}, options) {
      const {block} = this.lines[last];
      const suffix = block.type === 'details-summary' ? block.suffix.length : 0;
      const rest = this.textBetween(change.end, Math.max(change.end, this.lineEnd(last) - suffix));
      const end = orphans.length ? Math.max(...orphans) : last;
      const kept = this.lines.slice(last + 1, end + 1).filter(
        ({index, text}) =>
          !orphans.includes(index) &&
          // Of the blank lines around a closing tag that goes, one stays.
          (text.trim() || !orphans.includes(index + 1) || this.lines[index + 2]?.text.trim()),
      );
      const next = kept.findIndex(({text}) => text.trim());
      const below = next >= 0 && this.rowBelow(kept[next].index - 1);
      const inserted = change.inserted + rest + tags;
      const rows = kept.map((line) => `\n${line.text}`).join('');
      this.replaceRange(change.start, this.lineEnd(end), inserted + rows, options);
      if (!below) return;
      const {line} = this.offsets.locate(change.start + inserted.length);
      this.below = {...below, line: this.lines[line + 1 + next]};
    }
  }

  global.VylkZenEditor.add(Sections);
})(typeof window !== 'undefined' ? window : globalThis);
