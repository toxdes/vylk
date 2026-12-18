(function (global) {
  'use strict';

  let helpers = null;

  // Chords that convert the caret's lines, matched on the physical key so
  // Shift does not change the digit. These are the shortcuts the slash menu lists.
  const blockKeys = [
    {
      mod: true,
      alt: true,
      shift: false,
      codes: {Digit1: 'heading-1', Digit2: 'heading-2', Digit3: 'heading-3'},
    },
    {
      mod: true,
      alt: false,
      shift: true,
      codes: {
        Digit7: 'todo',
        Digit8: 'bullet',
        Digit9: 'ordered',
        Digit6: 'collapsible',
        Backslash: 'code',
        Minus: 'divider',
      },
    },
    {mod: false, alt: true, shift: true, codes: {Period: 'quote'}},
  ];

  function blockShortcut(event) {
    // AltGr layouts report Ctrl+Alt for ordinary characters.
    if (event.getModifierState?.('AltGraph')) return null;
    const mod = event.ctrlKey || event.metaKey;
    const keys = blockKeys.find(
      (entry) => entry.mod === mod && entry.alt === event.altKey && entry.shift === event.shiftKey,
    );
    return keys?.codes[event.code] || null;
  }

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Source length of the syntax before a line's inline body.
  function bodyStart(block) {
    return block.prefix.length + (block.inner?.prefix.length || 0);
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
      const start = this.offsets.prefix(first);
      // Leaving a section without a closer writes the closer it was missing.
      if (!range.closed) {
        this.replaceRange(start, this.length, '</details>\n', {inputType: 'insertParagraph'});
        this.setSelection(start + '</details>'.length + 1);
        return;
      }
      const close = this.lines[range.close];
      const closeStart = this.offsets.prefix(range.close);
      const next = this.lines[range.close + 1];
      if (next && !next.text.trim())
        this.replaceRange(start, closeStart, '', {inputType: 'insertParagraph'});
      else
        this.replaceRange(start, closeStart + close.text.length, `${close.text}\n`, {
          inputType: 'insertParagraph',
        });
      this.setSelection(start + close.text.length + 1);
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

    // Text after the quote prefix; a header owns no body text.
    calloutBody(line) {
      if (line.block.callout?.header) return '';
      if (line.block.type === 'quote') return line.text.slice(line.block.prefix.length);
      return line.text;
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

    // Backspace on the first body line removes the marker and every quote prefix.
    // The body becomes plain paragraphs; an empty body leaves an empty line.
    unwrapCallout(index, inputType) {
      const callout = this.lines[index].block.callout;
      const range = this.calloutRange(callout?.anchor);
      if (!range) return;
      const body = [];
      for (let cursor = range.anchor + 1; cursor <= range.last; cursor++)
        body.push(this.calloutBody(this.lines[cursor]));
      const start = this.offsets.prefix(range.anchor);
      const last = this.lines[range.last];
      const end = this.offsets.prefix(range.last) + last.text.length;
      this.replaceRange(start, end, body.join('\n'), {inputType});
      this.setSelection(start);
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
      const gap = content ? (range.last === this.lines.length - 1 ? '\n' : '\n\n') : '';
      this.replaceRange(start, end, gap, {inputType});
      this.setSelection(start + (content ? 1 : 0));
    }

    // Backspace at the start of the title unwraps the section into plain
    // paragraphs; an empty body disappears with its blank lines.
    unwrapDetails(index, inputType) {
      const details = this.lines[index].block.details;
      const range = this.detailsRange(details.anchor);
      if (!range) return;
      const summary = this.lines[range.summary];
      const suffix = summary.block.suffix?.length || 0;
      const title = summary.text.slice(summary.block.prefix.length, summary.text.length - suffix);
      const body = this.lines.slice(range.summary + 1, range.close);
      const content = body.some((line) => line.text.trim());
      const start = this.offsets.prefix(range.anchor);
      const end = this.sectionEnd(range);
      const replacement = content ? `${title}\n${body.map((line) => line.text).join('\n')}` : title;
      this.replaceRange(start, end, replacement, {inputType});
      this.setSelection(start + title.length);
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
      // Merging the only body line leaves the canonical blank body line so the
      // section keeps a place to type into.
      const tail = this.lines[line.index + 1]?.block.type === 'details-close' ? '\n' : '';
      this.replaceRange(start, lineBase + line.text.length, merged + tail, {inputType});
      this.setSelection(start + end + body.length);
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

    // Delete at the end of the title moves the first paragraph body line into it.
    deleteIntoSummary(index, inputType) {
      const details = this.lines[index].block.details;
      const range = this.titleRange(details.anchor);
      if (!range) return;
      const next = this.lines[range.summary + 1];
      if (!next || next.block.type === 'details-close') return;
      if (!next.text.trim()) {
        const base = this.offsets.prefix(next.index);
        this.replaceRange(base - 1, base, '', {inputType});
        return this.setSelection(this.titleEnd(range.summary));
      }
      if (next.block.type !== 'paragraph') return;
      this.mergeIntoSummary(range, next, inputType);
    }

    // Backspace at the start of the paragraph after a section pulls it inside.
    // One blank line between the closer and the paragraph is kept as a spacer
    // by the model, not as a guard against the join.
    pullIntoTail(index, inputType) {
      const closeIndex =
        this.lines[index - 1]?.block.type === 'details-close'
          ? index - 1
          : this.lines[index - 2]?.block.type === 'details-close'
            ? index - 2
            : -1;
      if (closeIndex < 0) return;
      const close = this.lines[closeIndex];
      const range = this.detailsRange(close.block.details?.anchor);
      if (!range || range.close !== closeIndex) return;
      const line = this.lines[index];
      if (line.block.type !== 'paragraph') return;
      const last = this.lines[range.close - 1];
      if (!last || (last.text.trim() && last.block.type !== 'paragraph')) return;
      const merged = last.text + line.text;
      const start = this.offsets.prefix(last.index);
      const end = this.offsets.prefix(index) + line.text.length;
      this.replaceRange(start, end, `${merged}\n${close.text}`, {inputType});
      this.setSelection(start + merged.length);
    }

    // Replaces line `index` with a paragraph. After a list item or quote, a
    // blank line keeps it from becoming that block's lazy continuation.
    replaceParagraph(index, text, caret, inputType) {
      const base = this.offsets.prefix(index);
      const gap = helpers.doc.continuable(this.lines[index - 1]?.block) ? '\n' : '';
      this.replaceRange(base, base + this.lines[index].text.length, gap + text, {inputType});
      this.setSelection(base + gap.length + caret);
    }

    // Deletes the visible text before the caret. At a block start it demotes
    // the block, preserving its text, and never deletes hidden syntax.
    deleteBackward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordBackward' : 'deleteContentBackward';
      if (
        this.selectionTouchesTable?.(selection) &&
        this.beforeInputTable(inputType, selection, null)
      )
        return;
      if (this.nodeSelection) return this.deleteNodeSelection();
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const base = this.offsets.prefix(index);
      if (location.visible > 0) {
        const text = helpers.inline.visibleText(line.element);
        const word = text.slice(0, location.visible).match(/\S+\s*$/);
        const from = byWord
          ? location.visible - (word?.[0].length ?? location.visible)
          : helpers.graphemeBoundary(text, location.visible, true);
        this.replaceVisibleRange(
          this.sourceForVisible(index, Math.max(0, from)),
          this.sourceForVisible(index, location.visible),
          '',
          {inputType},
        );
        return;
      }
      const {block, fence} = line;
      const previous = this.lines[index - 1];
      if (fence.kind === 'close') return;
      if (fence.kind === 'open' || (fence.kind === 'inside' && previous?.fence.kind === 'open'))
        return this.unwrapCode(index, inputType);
      if (block.type === 'details-summary') return this.unwrapDetails(index, inputType);
      if (block.type === 'details-open' || block.type === 'details-close') return;
      if (block.type === 'math-open' || block.type === 'math-close') return;
      if (block.callout?.header) return;
      if (block.callout) {
        if (index === block.callout.anchor + 1) return this.unwrapCallout(index, inputType);
        // A later body line joins the one before it like any other line; the
        // quote prefix stays and the callout is not split.
        if (!block.inner) return this.joinLines(index, inputType);
      }
      if (block.details?.anchor >= 0) {
        // The canonical body has blank lines before its first content line;
        // Backspace on the first content line merges it in one press.
        const range = this.detailsRange(block.details.anchor);
        let firstBody = block.details.summaryLine + 1;
        while (
          firstBody < (range?.close ?? firstBody) &&
          this.lines[firstBody]?.block.type === 'blank'
        )
          firstBody++;
        if (
          index === firstBody ||
          (index === block.details.summaryLine + 1 && this.lines[index]?.block.type === 'blank')
        )
          return this.joinIntoSummary(index, inputType);
      }
      // A structural block before the caret is selected first, then removed by
      // the next press. A section is not: pulling the paragraph after it into
      // the section's tail is the one-press behaviour the spec names.
      const structural = this.structuralUnit(-1);
      if (this.lines[structural?.unit.first]?.block.type === 'table')
        return this.stepIntoTable(structural.unit, index, -1, inputType);
      if (structural && structural.unit.label !== 'section')
        return this.selectNodeUnit(structural.unit);
      if (
        previous?.block.type === 'details-close' ||
        (previous?.block.type === 'blank' && this.lines[index - 2]?.block.type === 'details-close')
      )
        return this.pullIntoTail(index, inputType);
      if (block.callout && !block.body.trim()) {
        this.joinLines(index, inputType);
        return;
      }
      // An empty list item leaves the list as Enter does: a nested item
      // outdents, a top-level one becomes an empty paragraph kept apart from
      // the list so text typed there is not a lazy continuation of the item.
      if (helpers.doc.isList(block.type) && !block.body.trim()) {
        if (block.indent) return this.indent(selection, -1);
        return this.replaceParagraph(index, '', 0, inputType);
      }
      // A paragraph just after a list, such as an item Backspace turned into
      // one, joins the end of the last item in one press, separator and all.
      const item = this.lines[index - 2];
      const owner = item?.block.type === 'continuation' ? item.block.owner : item?.block;
      if (
        (!line.text || block.type === 'paragraph') &&
        previous?.block.type === 'blank' &&
        helpers.doc.isList(owner?.type)
      ) {
        const end = this.offsets.prefix(index - 2) + item.text.length;
        this.replaceRange(end, base, '', {inputType});
        this.setSelection(end);
        return;
      }
      if (block.inner) {
        this.replaceRange(base + block.prefix.length, base + bodyStart(block), '', {inputType});
        this.setSelection(base + block.prefix.length);
        return;
      }
      if (fence.kind === 'none' && block.type !== 'continuation' && bodyStart(block)) {
        this.replaceParagraph(index, line.text.slice(bodyStart(block)), 0, inputType);
        return;
      }
      if (!previous) return;
      // A blank line after a table keeps the table from swallowing the next
      // paragraph; Backspace never removes that guard or joins a row.
      if (
        previous.block.type === 'table' ||
        (previous.block.type === 'blank' && this.lines[index - 2]?.block.type === 'table')
      )
        return;
      // Text after a code block cannot join its closing fence. An empty line
      // is removed; otherwise the caret moves into the code.
      if (previous.fence.kind === 'close') {
        const code = this.lines[index - 2];
        const end = this.offsets.prefix(index - 2) + code.text.length;
        if (!line.text) this.replaceRange(base - 1, base, '', {inputType});
        this.setSelection(end);
        return;
      }
      if (previous.block.type === 'divider') {
        const start = this.offsets.prefix(index - 1);
        this.replaceRange(start, base, '', {inputType});
        this.setSelection(start);
        return;
      }
      this.joinLines(index, inputType);
    }

    deleteForward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordForward' : 'deleteContentForward';
      if (
        this.selectionTouchesTable?.(selection) &&
        this.beforeInputTable(inputType, selection, null)
      )
        return;
      if (this.nodeSelection) return this.deleteNodeSelection();
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const total = helpers.inline.visibleLength(line.element);
      if (location.visible < total) {
        const text = helpers.inline.visibleText(line.element);
        const to = byWord
          ? location.visible + (text.slice(location.visible).match(/^\s*\S+/)?.[0].length || 1)
          : helpers.graphemeBoundary(text, location.visible, false);
        this.replaceVisibleRange(
          this.sourceForVisible(index, location.visible),
          this.sourceForVisible(index, Math.min(total, to)),
          '',
          {inputType},
        );
        return;
      }
      const next = this.lines[index + 1];
      if (line.block.type === 'details-summary') return this.deleteIntoSummary(index, inputType);
      // Delete at the end of a block selects the structural block that follows
      // it; the next Delete removes that block in one undo step.
      const structural = this.structuralUnit(1);
      if (this.lines[structural?.unit.first]?.block.type === 'table')
        return this.stepIntoTable(structural.unit, index, 1, inputType);
      if (structural) return this.selectNodeUnit(structural.unit);
      // Fences never join a neighbouring line.
      if (!next || ['open', 'close'].includes(line.fence.kind) || next.fence.kind === 'close')
        return;
      // The closer is structure; pulling the next block in is Backspace's job.
      if (next.block.type === 'details-close' || next.block.type === 'math-close') return;
      // A callout or math header is structure too: joining it would corrupt it.
      if (next.block.type === 'callout' || next.block.type === 'math-open') return;
      // Joining a table into the line before it would turn the row into prose;
      // the blank line between a table and a paragraph is also a guard.
      if (
        next.block.type === 'table' ||
        (next.block.type === 'blank' && this.lines[index + 2]?.block.type === 'table')
      )
        return;
      const nextBase = this.offsets.prefix(index + 1);
      // An empty line before a code block or divider is removed. A divider
      // after text is removed instead; code after text stays as it is.
      if (next.fence.kind === 'open' || next.block.type === 'divider') {
        if (!line.text) this.replaceRange(nextBase - 1, nextBase, '', {inputType});
        else if (next.block.type === 'divider')
          this.replaceRange(nextBase - 1, nextBase + next.text.length, '', {inputType});
        return;
      }
      this.joinLines(index + 1, inputType);
    }

    // Joins line `index` onto the previous line, dropping its block syntax.
    // Matching wrappers merge, so `**a**` + `**b**` becomes `**ab**` rather
    // than showing a closing and an opening delimiter mid-line.
    joinLines(index, inputType) {
      const left = this.lines[index - 1];
      const right = this.lines[index];
      const leftSpans = helpers.inline.spans(left.element);
      const rightSpans = helpers.inline.spans(right.element);
      let cut = left.text.length;
      let resume = bodyStart(right.block);
      for (;;) {
        const closing = leftSpans.find(
          (span) => span.end === cut && span.kind !== 'link' && span.kind !== 'codespan',
        );
        const opening = rightSpans.find(
          (span) => span.start === resume && span.kind === closing?.kind,
        );
        if (
          !closing ||
          !opening ||
          left.text.slice(closing.contentEnd, closing.end) !==
            right.text.slice(opening.start, opening.contentStart)
        )
          break;
        cut = closing.contentEnd;
        resume = opening.contentStart;
      }
      const start = this.offsets.prefix(index - 1);
      const end = this.offsets.prefix(index) + right.text.length;
      this.replaceRange(start, end, left.text.slice(0, cut) + right.text.slice(resume), {
        inputType,
      });
      this.setSelection(start + cut);
    }

    enter(selection, soft) {
      const hadRange = selection.start !== selection.end;
      if (hadRange) {
        this.replaceVisibleRange(selection.start, selection.end, '', {
          inputType: 'deleteContentBackward',
        });
        selection = this.selection();
      }
      const inputType = soft ? 'insertLineBreak' : 'insertParagraph';
      // A range is replaced by a single break. When the source at the seam
      // already holds the blank line, the break is there; otherwise insert the
      // one or two newlines the seam needs. This keeps one blank line between
      // paragraphs and never leaves the old block syntax behind.
      if (hadRange) {
        const after = this.value.slice(selection.start, selection.start + 2);
        if (soft) {
          if (!after.startsWith('\n')) {
            this.replaceVisibleRange(selection.start, selection.start, '\n', {inputType});
          }
          this.setSelection(selection.start + (after.startsWith('\n') ? 0 : 1));
          return;
        }
        if (after.startsWith('\n\n')) {
          this.setSelection(selection.start + 2);
          return;
        }
        if (after.startsWith('\n')) {
          this.replaceVisibleRange(selection.start, selection.start, '\n', {inputType});
          this.setSelection(selection.start + 1);
          return;
        }
        this.replaceVisibleRange(selection.start, selection.start, '\n\n', {inputType});
        this.setSelection(selection.start + 2);
        return;
      }
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const {block, fence} = line;
      const base = this.offsets.prefix(index);
      // `$$` is a complete start of a math block; Enter turns it into the fence
      // instead of leaving two literals that cannot hold a formula.
      if (!soft && fence.kind === 'none' && /^ {0,3}\$\$[ \t]*$/.test(line.text)) {
        const source = helpers.doc.blockSource('math', '');
        this.replaceRange(base, base + line.text.length, source.source, {inputType});
        this.setSelection(base + source.bodyStart);
        return;
      }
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
      // A line break is a plain newline; the next line continues the block.
      if (soft) {
        this.replaceVisibleRange(selection.start, selection.start, '\n', {inputType});
        return;
      }
      const empty = !block.body.trim();
      const atEnd = location.visible === helpers.inline.visibleLength(line.element);
      if (empty && atEnd && block.callout && !block.callout.header) {
        if (this.calloutTail(index)) return this.exitCallout(index, inputType);
        this.replaceVisibleRange(selection.start, selection.start, '\n> ', {inputType});
        return;
      }
      if (empty && atEnd && (helpers.doc.isList(block.type) || block.type === 'quote')) {
        if (block.indent) return this.indent(selection, -1);
        this.replaceParagraph(index, '', 0, inputType);
        return;
      }
      // Enter on a trailing empty code line leaves the block.
      if (empty && fence.kind === 'inside') {
        const {open, close} = this.codeBlock(index);
        if (close < 0 && index === this.lines.length - 1) {
          this.replaceRange(base, base + line.text.length, `${fence.next.marker}\n`, {inputType});
          return;
        }
        if (close === index + 1 && index > open + 1) {
          const marker = this.lines[close].text;
          const after = close + 1 < this.lines.length ? '' : '\n';
          this.replaceRange(
            base - 1,
            base + line.text.length + 1 + marker.length,
            `\n${marker}${after}`,
            {
              inputType,
            },
          );
          this.setSelection(base + marker.length + 1);
          return;
        }
      }
      // At the start of a heading, a new paragraph opens above it.
      if (location.visible === 0 && !empty && block.type === 'heading') {
        this.replaceRange(base, base, '\n', {inputType});
        this.setSelection(base + 1 + block.prefix.length);
        return;
      }
      // A paragraph needs a blank line before the next one: a single newline
      // would be a soft break in the saved Markdown and in Preview. Lists,
      // quotes and code continue with their own prefix instead.
      const owner = block.type === 'continuation' ? block.owner : block;
      const prefix = helpers.doc.continuation(block);
      const breakSource = prefix
        ? `\n${prefix}`
        : owner?.type === 'paragraph' && !empty
          ? '\n\n'
          : '\n';
      this.replaceVisibleRange(selection.start, selection.start, breakSource, {
        inputType,
      });
    }

    // Indents or outdents every list line the selection touches, keeping the
    // caret on the same visible characters.
    indent(selection, direction) {
      const first = this.visibleLocation(selection.start);
      const last = this.visibleLocation(selection.end);
      const texts = [];
      let changed = false;
      for (let index = first.line; index <= last.line; index++) {
        const line = this.lines[index];
        const next = helpers.doc.indentSource(line.text, line.block, direction);
        texts.push(next ?? line.text);
        changed ||= next !== null;
      }
      if (!changed) return false;
      const start = this.offsets.prefix(first.line);
      const end = this.lineEnd(last.line);
      this.replaceRange(start, end, texts.join('\n'), {inputType: 'insertReplacementText'});
      this.setSelection(
        this.sourceForVisible(first.line, first.visible),
        this.sourceForVisible(last.line, last.visible),
        selection.direction,
      );
      if (this.history.length) this.history.at(-1).selectionAfter = this.selection();
      return true;
    }

    // Converts the selected lines into `kind` in place, keeping their inline
    // text. Applying a line's own kind turns it back into a paragraph. The
    // slash menu passes `line`, `body` and `caret` for the line it edits.
    // A slash block inserted on a list item follows one rule: an empty item is
    // replaced by the block, a non-empty item keeps its marker and text and the
    // block is inserted after it. The list ends either way, so the block is
    // top-level and never leaves a stray bullet.
    insertBlockFromListItem(kind, line, options) {
      const block = helpers.doc.blockSource(kind, '');
      if (!block) return false;
      const selectionBefore = options.selectionBefore || this.selection();
      const start = this.offsets.prefix(line.index);
      const end = start + line.text.length;
      const body = options.body ?? '';
      const marker = line.text.slice(0, bodyStart(line.block));
      const trailing = kind === 'table' ? '\n' : '';
      let source;
      let caret;
      if (body.trim()) {
        const kept = marker + body;
        source = `${kept}\n\n${block.source}${trailing}`;
        caret = start + kept.length + 2 + block.bodyStart;
      } else {
        const leading = this.lines[line.index - 1]?.text.trim() ? '\n' : '';
        source = `${leading}${block.source}${trailing}`;
        caret = start + leading.length + block.bodyStart;
      }
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(caret);
      this.amendLastStep(selectionBefore);
      return true;
    }

    setBlock(kind, options = {}) {
      const selection = this.selection();
      const first = options.line ?? this.visibleLocation(selection.start).line;
      const last = options.line ?? this.visibleLocation(selection.end).line;
      const lines = this.lines.slice(first, last + 1);
      if (first === last && options.body !== undefined && helpers.doc.isList(lines[0].block.type))
        return this.insertBlockFromListItem(kind, lines[0], options);
      if (lines.some((line) => line.fence.kind !== 'none')) return;
      if (lines.some((line) => line.block.type === 'table')) return;
      // Section and callout structure is not a per-line transform, and converting
      // its own rows would strand the tags or the marker.
      if (
        lines.some(
          (line) =>
            line.block.callout ||
            ['details-open', 'details-summary', 'details-close', 'callout'].includes(
              line.block.type,
            ),
        )
      )
        return;
      if (kind === 'table') {
        const body = options.body ?? lines[0].text.slice(bodyStart(lines[0].block));
        const caret = options.caret ?? body.length;
        const before = body.slice(0, caret).trimEnd();
        const after = body.slice(caret).trimStart();
        const gap = this.lines[first - 1]?.text.trim() ? '\n' : '';
        const table = helpers.doc.blockSource('table', '').source;
        const source =
          gap + (before ? `${before}\n\n` : '') + table + '\n' + (after ? `\n${after}` : '');
        const start = this.offsets.prefix(first);
        const end = this.lineEnd(last);
        this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
        this.setSelection(start + gap.length + (before ? before.length + 2 : 0) + 2);
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      const start = this.offsets.prefix(first);
      const end = this.lineEnd(last);
      if (kind === 'callout') {
        const bodies = lines.map((line, position) =>
          position === 0 && options.body !== undefined
            ? options.body
            : line.text.slice(bodyStart(line.block)),
        );
        const header = helpers.doc.blockSource('callout', '').bodyStart;
        const source = `> [!NOTE]\n${bodies.map((body) => `> ${body}`).join('\n')}`;
        const caret = header + (options.caret ?? bodies[0].length);
        this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
        this.setSelection(start + caret);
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
        this.setSelection(
          start + leading.length + prefix.length + (single ? (options.caret ?? title.length) : 0),
        );
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      const bodies = lines.map((line, position) =>
        position === 0 && options.body !== undefined
          ? options.body
          : line.text.slice(bodyStart(line.block)),
      );
      if (options.body === undefined && lines.every((line) => isBlock(line.block, kind)))
        kind = 'paragraph';
      let source;
      let caret;
      if (kind === 'code' || kind === 'divider' || kind === 'math') {
        const block = helpers.doc.blockSource(kind, bodies.join('\n'));
        source = block.source;
        caret = block.bodyStart + (options.caret ?? bodies.join('\n').length);
      } else {
        const converted = bodies.map((body) => helpers.doc.blockSource(kind, body));
        if (converted.some((block) => !block)) return;
        source = converted.map((block) => block.source).join('\n');
        caret =
          options.caret === undefined ? source.length : converted[0].bodyStart + options.caret;
      }
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + caret);
      this.amendLastStep(options.selectionBefore || selection);
    }

    toggleTodo(line) {
      const block = line.block.type === 'todo' ? line.block : line.block.inner;
      if (block?.type !== 'todo') return;
      const base = this.offsets.prefix(line.index);
      const next = line.text.replace(
        /\[([ xX]?)\]/,
        (_, mark) => `[${/[xX]/.test(mark) ? ' ' : 'x'}]`,
      );
      this.replaceRange(base, base + line.text.length, next, {inputType: 'insertReplacementText'});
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
    blockShortcut,
    applyDetails,
    clearDetails,
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(BlockMethods.prototype))
        if (name !== 'constructor') prototype[name] = BlockMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
