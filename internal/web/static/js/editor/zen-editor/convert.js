(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const {bodyStart, contentOf} = doc;
  const {itemsAt, levelOf, listKinds, quoteOf, shift, writeItems} = global.VylkZenListModel;

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Blocks a quote or callout cannot hold. They go next to it.
  const outside = new Set(['callout', 'collapsible']);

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
    // slash menu passes the line it edits and that line's text, and gets the caret
    // before that text.
    // In a quote or callout the block is made in it, if it can hold one.
    setBlock(kind, options = {}) {
      const selection = this.selection();
      const selected = this.selectedLines(options.line);
      const {lines} = selected;
      let {first, last} = selected;
      if (!this.canSetBlock(selected)) return;
      // The menu makes a list as its typed marker does.
      const typed = options.body !== undefined;
      if (typed && doc.isList(kind)) return this.setItem(kind, lines[0], options);
      if (outside.has(kind) && lines[0].block.callout)
        return this.setBelowCallout(kind, selected, options);
      if (typed && this.listItemAt(first))
        return this.insertBlockFromListItem(kind, lines[0], options);
      const frame = this.frameAround(kind, lines);
      // Several lines go into the quote as they are. One line becomes a quote, in a callout too.
      const {callout, quotes} = lines[0].block;
      const converts = first === last && (!quotes || (callout && quotes === 1));
      if (kind === 'quote' && !typed && !converts) return this.toggleQuote(selected);
      if (outside.has(kind) && first === last && !(options.body ?? lines[0].block.body).trim())
        ({first, last} = this.emptyRows(first));
      const start = this.offsets.prefix(first);
      const end = this.lineEnd(last);
      const header = kind === 'divider' && this.lines[first - 1]?.block.callout?.header;
      const above = header || this.textAbove(first, frame) ? '\n' : '';
      const put = (source, at) => {
        const placed = doc.framed(source, at, frame);
        this.replaceRange(start, end, placed.source, {inputType: 'insertReplacementText'});
        this.setSelection(start + placed.caret);
        this.amendLastStep(options.selectionBefore || selection);
      };
      // The lines as they are in what holds them.
      const texts = lines.map((line) => {
        if (doc.emptyRow(line)) return '';
        return line.text.startsWith(frame) ? line.text.slice(frame.length) : line.text.trimStart();
      });
      if (kind === 'table') {
        const after = (options.body ?? texts.join('\n')).trim();
        const table = doc.blockSource('table', '').source;
        put(`${above}${table}\n${after && `\n${after}`}`, above.length + 2);
        return;
      }
      if (['bullet', 'ordered', 'todo'].includes(kind) && options.body === undefined) {
        // The heading an item starts with becomes the item's text.
        if (first === last && first && /^h/.test(this.leads(first - 1))) {
          this.inOneStep(() => {
            this.setBlock('paragraph');
            this.fillItem();
            if (this.listItemAt(first - 1)?.type !== kind) this.setBlock(kind);
          });
          return this.amendLastStep(selection);
        }
        return this.convertToList(kind, selection, first, last);
      }
      if (kind === 'divider') {
        // The line goes below the text, with the caret on a new line after it, or above
        // the text it was typed in front of.
        if (options.body?.trim()) {
          const rule = `${above}---\n\n`;
          put(rule + options.body.trimStart(), rule.length);
          return;
        }
        const body = options.body ?? texts.join('\n');
        const text = body.trim() ? `${body.trimEnd()}\n\n` : '';
        const rule = `${text || above}---`;
        const {source} = doc.framed(rule, rule.length, frame);
        const below = this.paragraphBelow(last, frame);
        this.replaceRange(start, end, source + below.gap, {inputType: 'insertReplacementText'});
        this.setSelection(start + source.length + below.caret);
        this.amendLastStep(options.selectionBefore || selection);
        return;
      }
      if (kind === 'callout') {
        const bodies = lines.map((line, position) =>
          position === 0 && options.body !== undefined
            ? options.body
            : line.text.slice(bodyStart(line.block)),
        );
        const start = doc.blockSource('callout', '').bodyStart;
        const source = `> [!NOTE]\n${bodies.map((body) => `> ${body}`).join('\n')}`;
        // Right below a quote it would be more of that quote, and so would a quote below it.
        const quoted = (line) => (line?.block.quotes ? '\n' : '');
        const gap = quoted(this.lines[first - 1]);
        const caret = gap.length + start + (typed ? 0 : bodies[0].length);
        const {below} = this.gapsAround(first, last, frame);
        put(gap + source + (quoted(this.lines[last + 1]) || (below && '\n')), caret);
        return;
      }
      if (kind === 'collapsible') {
        const single = lines.length === 1;
        const title = single
          ? options.body !== undefined
            ? options.body
            : lines[0].text.slice(bodyStart(lines[0].block))
          : '';
        const body = single ? [] : texts;
        const prefix = '<details open>\n<summary>';
        const separator = body.length && body[0].trim() ? '\n' : '';
        const source = single
          ? `${prefix}${title}</summary>\n\n</details>`
          : `${prefix}</summary>\n${separator}${body.join('\n')}\n</details>`;
        // A section is an HTML block; CommonMark cannot start one in the
        // middle of a paragraph, so keep a blank line from surrounding text.
        const below = this.textBelow(last, frame) ? '\n' : '';
        put(above + source + below, above.length + prefix.length + (typed ? 0 : title.length));
        return;
      }
      const bodies = lines.map((line, position) =>
        position === 0 && options.body !== undefined
          ? options.body
          : line.text.slice(bodyStart(line.block)),
      );
      if (!typed && lines.every((line) => isBlock(contentOf(line), kind))) kind = 'paragraph';
      let source;
      let caret;
      let kept = null;
      if (kind === 'code' || kind === 'math') {
        const block = doc.blockSource(kind, bodies.join('\n'));
        const at = typed ? 0 : bodies.join('\n').length;
        ({source, caret} = doc.framed(block.source, block.bodyStart + at, frame));
      } else {
        // An item becomes a paragraph of its own, as Backspace at its start makes it.
        const isItem = (line) => doc.isList(contentOf(line).type);
        const leaves = (line) =>
          !typed &&
          (isItem(line) || (kind === 'paragraph' && contentOf(line).type === 'continuation'));
        const gaps = this.gapsAround(first, last, frame);
        const row = frame.trimEnd();
        const converted = bodies.map((body, position) => {
          let gap = leaves(lines[0]) ? gaps.above : '';
          if (position) gap = isItem(lines[position]) && bodies[position - 1].trim() && `${row}\n`;
          // The empty line between two paragraphs does not become an empty heading.
          const empty = lines.length > 1 && !body.trim();
          const block = doc.blockSource(empty ? 'paragraph' : kind, body);
          const prefix = (gap || '') + (empty ? row : frame);
          return (
            block && {source: prefix + block.source, bodyStart: prefix.length + block.bodyStart}
          );
        });
        if (converted.some((block) => !block)) return;
        const below = leaves(lines.at(-1)) ? gaps.below : '';
        source = converted.map((block) => block.source).join('\n') + below;
        caret = typed ? converted[0].bodyStart : source.length;
        if (!typed) {
          // The selected text stays selected.
          const place = (offset) => {
            const at = this.offsets.locate(offset);
            const index = at.line - first;
            const before = converted
              .slice(0, index)
              .reduce((length, block) => length + block.source.length + 1, 0);
            const visible = Math.max(0, at.offset - bodyStart(lines[index].block));
            return start + before + converted[index].bodyStart + visible;
          };
          kept = {start: place(selection.start), end: place(selection.end)};
        }
      }
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      if (kept) this.setSelection(kept.start, kept.end, selection.direction);
      else this.setSelection(start + caret);
      this.amendLastStep(options.selectionBefore || selection);
    }

    // The quotes and item that hold all of `lines`, as the source a line in them starts
    // with. A block of `kind` that they cannot hold goes next to the quote.
    frameAround(kind, lines) {
      const {holder, frame} = doc;
      const [{block}] = lines;
      const quoted = this.inOneQuote(lines);
      if (!quoted && lines.some((line) => line.block.quotes) && lines.length > 1) return '';
      if (quoted && outside.has(kind)) return frame(block, 0);
      const filled = lines.filter((line) => !doc.emptyRow(line));
      const frames = (filled.length ? filled : lines).map((line) => holder(line.block));
      // Items that hold each other are all in what holds the outermost.
      const outer = frames.reduce((a, b) => (b.length < a.length ? b : a));
      if (frames.every((own) => own.startsWith(outer))) return outer;
      return quoted ? frame(block, block.quotes, false) : '';
    }

    // Makes the line the item that `kind` typed at its start would make.
    setItem(kind, line, options) {
      const at = this.offsets.prefix(line.index) + bodyStart(line.block);
      this.inOneStep(() => {
        this.replaceRange(at, this.lineEnd(line.index), options.body, {
          inputType: 'insertReplacementText',
        });
        this.setSelection(at);
        if (contentOf(line).type !== kind)
          this.convertToList(kind, this.selection(), line.index, line.index);
      });
      this.amendLastStep(options.selectionBefore);
    }

    convertItem(kind, {index, block}, {body, selectionBefore}) {
      this.inOneStep(() => {
        const at = this.offsets.prefix(index) + bodyStart(block);
        this.replaceRange(at, this.lineEnd(index), body, {inputType: 'insertReplacementText'});
        this.remark(index, '', 'insertReplacementText');
        const {line} = this.visibleLocation(this.selection().start);
        this.setBlock(kind, {line, body});
      });
      this.amendLastStep(selectionBefore);
    }

    // Turns lines into items of `kind`, or list items back into paragraphs when
    // they all are that kind. Blank lines between them go, nesting stays, and
    // the caret keeps its place in the text.
    convertToList(kind, selection, first, last) {
      const chosen = this.lines.slice(first, last + 1).filter((line) => line.text.trim());
      // A caret on an empty line starts the list there.
      if (!chosen.length) chosen.push(this.lines[first]);
      const point = (location) => ({
        line: chosen.findLast((line) => line.index <= location.line) || chosen[0],
        visible: location.visible,
      });
      const [start, end] = [selection.start, selection.end].map((offset) =>
        point(this.visibleLocation(offset)),
      );
      // In a quote or callout the list is made in it.
      const quoted = this.inOneQuote(chosen);
      const quote = quoted ? doc.frame(chosen[0].block, undefined, false) : '';
      const own = (line) => (quoted ? contentOf(line) : line.block);
      const textOf = (line) => line.text.slice(quoted ? quoteOf(line).length : 0);
      let items = chosen.filter((line) => own(line).type !== 'continuation');
      if (!items.length) items = chosen;
      const undo = items.length && items.every((line) => own(line).type === kind);
      const top = chosen[0].index;
      let bottom = chosen.at(-1).index;
      const rows = [];
      const at = new Map();
      const gap = (index) =>
        this.lines[index] &&
        (!quoted || this.sameBox(top, index)) &&
        textOf(this.lines[index]).trim();
      if (undo) {
        // Out of a nested list, they are text of the item around it.
        const around = items.map((line) => own(line).items.at(-2)?.content || 0);
        const inset = ' '.repeat(Math.min(...around));
        for (const line of chosen) {
          const {type, prefix} = own(line);
          if (rows.length && type !== 'continuation') rows.push('');
          at.set(line, rows.length);
          rows.push(inset + textOf(line).slice(prefix.length));
        }
        if (gap(top - 1)) {
          rows.unshift('');
          for (const [line, row] of at) at.set(line, row + 1);
        }
        if (gap(bottom + 1)) rows.push('');
      } else {
        // In the text of an item, the list is made in it.
        const depth = ({indent, items}) => indent ?? (items?.length || 0);
        const outer = itemsAt(chosen[0]).slice(0, depth(own(chosen[0])));
        const written = writeItems(
          items.map((line) => {
            const {prefix, inner, checked} = own(line);
            return {
              kind,
              depth: depth(own(line)),
              body: textOf(line).slice(prefix.length + (inner?.prefix.length || 0)),
              checked: checked || inner?.checked,
            };
          }),
          outer.map((item) => item.content),
        );
        let item = null;
        for (const line of chosen) {
          const first = items.includes(line);
          if (first) item = written[items.indexOf(line)];
          at.set(line, rows.length);
          if (first) rows.push(item.text);
          else rows.push(item ? ' '.repeat(item.content) + own(line).body : textOf(line));
        }
        // What is nested in the last item follows its text.
        const tail = items.at(-1);
        if (tail && listKinds.has(own(tail).type)) {
          const delta = written.at(-1).content - own(tail).items.at(-1).content;
          const nested = this.itemEnd(tail.index);
          const level = quoted ? levelOf(tail) : 0;
          for (const line of this.lines.slice(bottom + 1, nested + 1))
            rows.push(shift(line, delta, level).slice(quoteOf(line, level).length));
          bottom = Math.max(bottom, nested);
        }
        // Text right below would be more of the last item.
        const joins = (line) => ['paragraph', 'continuation'].includes(own(line).type);
        if (gap(bottom + 1) && joins(this.lines[bottom + 1])) rows.push('');
      }
      const before = chosen.map((line) => ({...line}));
      const source = rows.map((row) => (row ? quote + row : quote.trimEnd())).join('\n');
      this.replaceRange(this.offsets.prefix(top), this.lineEnd(bottom), source, {
        inputType: 'insertReplacementText',
      });
      const offset = ({line, visible}) => this.sourceForVisible(top + at.get(line), visible);
      this.setSelection(offset(start), offset(end), selection.direction);
      this.amendLastStep(selection);
      this.noteListEdit(top, top + rows.length - 1, before);
    }

    // A list item becomes a block other than an item: it leaves the list, as with Backspace
    // at its start, and an empty one is replaced.
    insertBlockFromListItem(kind, line, options) {
      if (options.body.trim()) return this.convertItem(kind, line, options);
      const block = doc.blockSource(kind, '');
      if (!block) return false;
      const selectionBefore = options.selectionBefore || this.selection();
      const start = this.offsets.prefix(line.index);
      const end = start + line.text.length;
      const frame = this.frameAround(kind, [line]);
      const parts = outside.has(kind) && this.lines[line.index + 1]?.block.quotes;
      // A numbered item right below a quote would be more of its text.
      const {below} = ['quote', 'callout'].includes(kind)
        ? this.gapsAround(line.index, line.index, frame)
        : {};
      const trailing = kind === 'table' || parts ? '\n' : below ? '\n' : '';
      const header = kind === 'divider' && this.lines[line.index - 1]?.block.callout?.header;
      const leading = header || this.textAbove(line.index, frame) ? '\n' : '';
      const {source, caret} = doc.framed(
        leading + block.source + trailing,
        leading.length + block.bodyStart,
        frame,
      );
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + caret);
      this.amendLastStep(selectionBefore);
      return true;
    }
  }

  global.VylkZenEditor.add(Convert);
})(typeof window !== 'undefined' ? window : globalThis);
