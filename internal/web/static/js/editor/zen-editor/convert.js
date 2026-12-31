(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const markdown = global.VylkZenMarkdown;
  const {bodyStart, contentOf} = doc;

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Blocks a quote or callout cannot hold. They go next to it.
  const outside = new Set(['callout', 'collapsible']);

  // What writes each kind of block, as `{source, caret}` for the lines it takes the place of.
  const writers = {
    table: 'tableBlock',
    divider: 'dividerBlock',
    callout: 'calloutBlock',
    collapsible: 'sectionBlock',
    code: 'fencedBlock',
    math: 'fencedBlock',
  };

  // Turning lines into another kind of block, from the menus and the toolbar.
  class Convert {
    // Code, tables, dividers, sections and callouts are not per-line transforms:
    // converting their rows would strand a fence, a tag or a marker.
    canSetBlock({lines} = this.selectedLines()) {
      const together = this.inOneQuote(lines);
      return !lines.some(
        (line) =>
          line.fence.kind !== 'none' ||
          (line.block.callout && !together) ||
          [
            'table',
            'divider',
            'details-open',
            'details-summary',
            'details-close',
            'callout',
          ].includes(line.block.type),
      );
    }

    // `paragraph` or `heading-N` when every selected line with text has that style.
    textStyle() {
      const lines = this.selectedLines().lines.filter((line) => line.text.trim());
      const {type, level} = lines[0] ? contentOf(lines[0]) : {type: 'paragraph'};
      const style = type === 'heading' ? `heading-${level}` : type;
      return lines.every((line) => isBlock(contentOf(line), style)) ? style : null;
    }

    // Which block buttons of the toolbar would take the selected lines out of that block.
    blockStates() {
      const lines = this.selectedLines().lines.filter((line) => line.text.trim());
      if (!lines.length) return {};
      const {callout, quotes} = lines[0].block;
      const quoted = this.inOneQuote(lines) && !(callout && quotes === 1);
      const items = lines.filter((line) => contentOf(line).type !== 'continuation');
      const all = (kind) =>
        items.length > 0 && items.every((line) => contentOf(line).type === kind);
      return {quote: quoted, bullet: all('bullet'), ordered: all('ordered'), todo: all('todo')};
    }

    // Converts the selected lines into `kind` in place, keeping their inline
    // text. Applying a line's own kind turns it back into a paragraph. The
    // slash menu passes the line it edits and that line's text (`body`), and gets the caret
    // before that text.
    // In a quote or callout the block is made in it, if it can hold one.
    setBlock(kind, options = {}) {
      const selection = this.selection();
      const selected = this.selectedLines(options.line);
      const {lines, first, last} = selected;
      if (!this.canSetBlock(selected)) return;
      const {body} = options;
      const typed = body !== undefined;
      // The menu makes a list as its typed marker does.
      if (typed && places.isList(kind)) return this.setItem(kind, lines[0], options);
      if (outside.has(kind) && lines[0].block.callout)
        return this.setBelowCallout(kind, selected, options);
      if (typed && this.listItemAt(first))
        return this.insertBlockFromListItem(kind, lines[0], options);
      if (places.isList(kind)) return this.makeList(kind, selection, first, last);
      // Several lines go into the quote as they are. One line becomes a quote, in a callout too.
      const {callout, quotes} = lines[0].block;
      const converts = first === last && (!quotes || (callout && quotes === 1));
      if (kind === 'quote' && !typed && !converts) return this.toggleQuote(selected);
      const empty = outside.has(kind) && first === last && !(body ?? lines[0].block.body).trim();
      const target = {
        ...selected,
        ...(empty && this.emptyRows(first)),
        kind,
        body,
        typed,
        frame: this.frameAround(kind, lines),
        selection,
      };
      const writer = writers[kind] || 'textBlocks';
      const made = this[writer](target);
      if (!made) return;
      const start = this.offsets.prefix(target.first);
      this.replaceRange(start, this.lineEnd(target.last), made.source, {
        inputType: 'insertReplacementText',
      });
      if (made.kept)
        this.setSelection(start + made.kept.start, start + made.kept.end, selection.direction);
      else this.setSelection(start + made.caret);
      this.amendLastStep(options.selectionBefore || selection);
    }

    // The text of each line without its marks. The menu's `body` is the first one's.
    bodies({lines, body}) {
      const bodies = lines.map((line) => line.text.slice(bodyStart(line.block)));
      if (body !== undefined) bodies[0] = body;
      return bodies;
    }

    // The lines as they are in what holds them.
    texts({lines, frame}) {
      return lines.map((line) => {
        if (places.emptyRow(line)) return '';
        return line.text.startsWith(frame) ? line.text.slice(frame.length) : line.text.trimStart();
      });
    }

    // What keeps a block apart from the text above it.
    breakAbove({kind, first, frame}) {
      const header = kind === 'divider' && this.lines[first - 1]?.block.callout?.header;
      return header || this.textAbove(first, frame) ? '\n' : '';
    }

    tableBlock(target) {
      const after = (target.body ?? this.texts(target).join('\n')).trim();
      const table = markdown.blockSource('table', '').source;
      const above = this.breakAbove(target);
      return places.framed(
        `${above}${table}\n${after && `\n${after}`}`,
        above.length + 2,
        target.frame,
      );
    }

    // The line goes below the text, with the caret on a new line after it, or above
    // the text it was typed in front of.
    dividerBlock(target) {
      const {body, last, frame} = target;
      const above = this.breakAbove(target);
      if (body?.trim()) {
        const rule = `${above}---\n\n`;
        return places.framed(rule + body.trimStart(), rule.length, frame);
      }
      const own = body ?? this.texts(target).join('\n');
      const rule = `${own.trim() ? `${own.trimEnd()}\n\n` : above}---`;
      const {source} = places.framed(rule, rule.length, frame);
      const {gap, caret} = this.paragraphBelow(last, frame);
      return {source: source + gap, caret: source.length + caret};
    }

    calloutBlock(target) {
      const {first, last, frame, typed} = target;
      const bodies = this.bodies(target);
      // Right below a quote it would be more of that quote, and so would a quote below it.
      const quoted = (line) => (line?.block.quotes ? '\n' : '');
      const gap = quoted(this.lines[first - 1]);
      const {below} = this.gapsAround(first, last, frame);
      const source = `${gap}> [!NOTE]\n${bodies.map((body) => `> ${body}`).join('\n')}`;
      const start = gap.length + markdown.blockSource('callout', '').bodyStart;
      return places.framed(
        source + (quoted(this.lines[last + 1]) || (below && '\n')),
        start + (typed ? 0 : bodies[0].length),
        frame,
      );
    }

    // One line is the title of the section, and several are what is in it.
    sectionBlock(target) {
      const {lines, last, frame, typed} = target;
      const title = lines.length === 1 ? this.bodies(target)[0] : '';
      const body = lines.length === 1 ? [''] : this.texts(target);
      if (body[0].trim()) body.unshift('');
      const above = this.breakAbove(target);
      const prefix = `${above}<details open>\n<summary>`;
      // A section is an HTML block; CommonMark cannot start one in the
      // middle of a paragraph, so keep a blank line from surrounding text.
      const below = this.textBelow(last, frame) ? '\n' : '';
      return places.framed(
        `${prefix}${title}</summary>\n${body.join('\n')}\n</details>${below}`,
        prefix.length + (typed ? 0 : title.length),
        frame,
      );
    }

    fencedBlock(target) {
      const text = this.bodies(target).join('\n');
      const {source, bodyStart: start} = markdown.blockSource(target.kind, text);
      return places.framed(source, start + (target.typed ? 0 : text.length), target.frame);
    }

    // Paragraphs, headings and a quote: each line on its own.
    textBlocks(target) {
      const {lines, first, last, frame, typed, selection} = target;
      const own = !typed && lines.every((line) => isBlock(contentOf(line), target.kind));
      const kind = own ? 'paragraph' : target.kind;
      const bodies = this.bodies(target);
      // An item becomes a paragraph of its own, as Backspace at its start makes it.
      const isItem = (line) => places.isList(contentOf(line).type);
      const leaves = (line) =>
        !typed &&
        (isItem(line) || (kind === 'paragraph' && contentOf(line).type === 'continuation'));
      const gaps = this.gapsAround(first, last, frame);
      const row = frame.trimEnd();
      const blocks = bodies.map((body, position) => {
        let gap = leaves(lines[0]) ? gaps.above : '';
        if (position) gap = isItem(lines[position]) && bodies[position - 1].trim() && `${row}\n`;
        // The empty line between two paragraphs does not become an empty heading.
        const empty = lines.length > 1 && !body.trim();
        const block = markdown.blockSource(empty ? 'paragraph' : kind, body);
        const prefix = (gap || '') + (empty ? row : frame);
        return block && {source: prefix + block.source, start: prefix.length + block.bodyStart};
      });
      if (blocks.some((block) => !block)) return null;
      const source = blocks.map((block) => block.source).join('\n');
      const below = leaves(lines.at(-1)) ? gaps.below : '';
      if (typed) return {source: source + below, caret: blocks[0].start};
      // The selected text stays selected.
      const place = (offset) => {
        const at = this.offsets.locate(offset);
        const index = at.line - first;
        const before = blocks
          .slice(0, index)
          .reduce((length, block) => length + block.source.length + 1, 0);
        return (
          before + blocks[index].start + Math.max(0, at.offset - bodyStart(lines[index].block))
        );
      };
      const kept = {start: place(selection.start), end: place(selection.end)};
      return {source: source + below, kept};
    }

    // The quotes and item that hold all of `lines`, as the source a line in them starts
    // with. A block of `kind` that they cannot hold goes next to the quote.
    frameAround(kind, lines) {
      const {holder, frame} = places;
      const [{block}] = lines;
      const quoted = this.inOneQuote(lines);
      if (!quoted && lines.some((line) => line.block.quotes) && lines.length > 1) return '';
      if (quoted && outside.has(kind)) return frame(block, 0);
      const filled = lines.filter((line) => !places.emptyRow(line));
      const frames = (filled.length ? filled : lines).map((line) => holder(line.block));
      // Items that hold each other are all in what holds the outermost.
      const outer = frames.reduce((a, b) => (b.length < a.length ? b : a));
      if (frames.every((own) => own.startsWith(outer))) return outer;
      return quoted ? frame(block, block.quotes, false) : '';
    }
  }

  global.VylkZenEditor.add(Convert);
})(typeof window !== 'undefined' ? window : globalThis);
