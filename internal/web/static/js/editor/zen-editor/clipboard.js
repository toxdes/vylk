(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const markdown = global.VylkZenMarkdown;
  const inline = global.VylkZenInline;
  const marks = global.VylkZenMarks;
  const links = global.VylkMarkdownLinks;
  const forms = global.VylkZenForms;
  const {toHTML, toMarkdown} = global.VylkZenClipboard;
  const {contentOf} = doc;
  const {isTask} = places;
  const {itemOf, quoteOf, writeItems} = global.VylkZenListModel;

  // Copy, cut and paste.
  class Clipboard {
    onPaste(event) {
      if (!this.active) return;
      this.selectionGoalX = null;
      if (!this.takesText() && this.pasteTable(event)) return;
      const {clipboardData} = event;
      if (!clipboardData) return;
      event.preventDefault();
      if (this.nodeSelection) this.leaveNodeSelection();
      const types = Array.from(clipboardData.types || []);
      const plainText = types.includes('text/plain') ? clipboardData.getData('text/plain') : '';
      const text = plainText.replace(/\r\n?/g, '\n');
      const html = types.includes('text/html') ? clipboardData.getData('text/html') : '';
      const selection = this.selection();
      const plain = this.pastePlain;
      this.pastePlain = false;
      if (!plain && this.pasteLink(selection, text)) return;
      const line = this.lines[this.visibleLocation(selection.start).line];
      const inCode = line.fence.kind !== 'none';
      const literal =
        plain ||
        inCode ||
        (text && this.inLiteral(this.visibleSourceRange(selection.start, selection.end)));
      const converted = literal ? null : toMarkdown(this.element.ownerDocument, html, !text);
      if (inCode) return this.pasteMarkdown(selection, text);
      const pasted = converted ?? markdown.expandCollapsibleFences(text);
      const block = /\n|^ *\$\$.+\$\$ *$/.test(pasted) || !inline.visibleText(line.element);
      const form = block && forms.toRich(pasted);
      this.pasteMarkdown(selection, form ? form.text : pasted);
    }

    // Whether the caret is in code, where a table is text like any other.
    takesText() {
      const selection = this.selection();
      if (this.coversNote(selection)) return false;
      const {line} = this.visibleLocation(selection.start);
      return this.inCode(line) || this.inCodeSpan(selection.start, selection.end);
    }

    inCodeSpan(from, to) {
      return this.inlineSpans(from, to).some(
        (span) => span.kind === 'codespan' && from < span.contentEnd && to > span.contentStart,
      );
    }

    // Whether a source range is within inline code or a formula, which show Markdown as typed.
    inLiteral({start, end}) {
      const {line} = this.offsets.locate(start);
      const base = this.offsets.prefix(line);
      const {spans = [], formulas = []} = this.lines[line].state || {};
      return [...spans.filter(({kind}) => kind === 'codespan'), ...formulas].some(
        (span) => start >= base + span.contentStart && end <= base + span.contentEnd,
      );
    }

    // A cell is one line, so only formatted text of one line keeps its formatting.
    cellPaste({clipboardData}) {
      const text = clipboardData?.getData('text/plain') ?? '';
      const {start, end} = this.selection();
      const at = start === end ? this.typingPlace(start) : start;
      const literal = this.pastePlain || this.inLiteral({start: at, end: Math.max(at, end)});
      const html = literal ? '' : clipboardData?.getData('text/html');
      this.pastePlain = false;
      const converted = toMarkdown(this.element.ownerDocument, html);
      return converted && !converted.includes('\n') ? converted : text.replace(/\n+$/, '');
    }

    // An address pasted over text links that text.
    pasteLink(selection, text) {
      const href = links.inputHref(text);
      const {start: from, end: to} = selection;
      if (!href || from === to || !this.canLinkSelection(from, to) || this.linkAt(from, to))
        return false;
      if (this.inCodeSpan(from, to)) return false;
      const {start, end, before, label, after} = this.linkOver(from, to);
      const link = `${before}[${label}](${links.destination(href)})`;
      this.replaceRange(start, end, link + after, {inputType: 'insertFromPaste'});
      this.setSelection(start + link.length);
      return true;
    }

    pasteMarkdown(selection, text) {
      if (!text) return;
      const inputType = 'insertFromPaste';
      const {line} = this.visibleLocation(selection.start);
      // Quoted text joins the quote it is put in.
      if (
        this.inQuote(line) &&
        !this.coversNote(selection) &&
        /^(?:[^\n]*)(?:\n>[^\n]*)+\n*$/.test(text)
      )
        text = text.replace(/^> ?/gm, '');
      if (this.pasteOver(selection, text)) return;
      const {before, after} = this.pastedGaps(selection, text);
      const from = selection;
      const row = this.lines[line];
      const empty = this.textInItem(row) && !(row.block.inner || row.block).body.trim();
      // Items pasted on the empty next line of an item come after that item.
      if (empty && before && /^\s*(?:[-+*]|\d+[.)])[ \t]/.test(text))
        return this.inOneStep(() => {
          this.replaceRange(this.lineEnd(line - 1), selection.end, '', {inputType});
          this.pasteMarkdown(this.selection(), text);
        });
      const shown = inline.visibleText(row.element).length;
      const to = this.visibleLocation(selection.end);
      const whole = !this.visibleLocation(selection.start).visible && to.visible === shown;
      const items = text.includes('\n') || (whole && to.line === line);
      text = this.withoutOuterBlanks(selection, text, before, after);
      const inserted = this.held(selection, before + text + after);
      const tail = after && this.held(from, after).length;
      // The empty line of an item it is put on becomes the blank line above a block.
      if (before && empty) {
        const start = this.offsets.prefix(line) + row.text.trimEnd().length;
        this.replaceRange(start, selection.end, inserted, {inputType});
        this.setSelection(start + inserted.length);
        return this.amendLastStep(from);
      }
      if (this.insertOwnParagraph(selection, inserted, inputType)) return;
      if (items && this.pasteItems(from, text)) return;
      const change = this.replaceVisibleRange(selection.start, selection.end, inserted, {
        inputType,
      });
      if (after) this.setSelection(change.caret - tail);
    }

    // Text as the block it goes into writes it: its lines keep the `> ` or the
    // indentation that holds them there.
    held(selection, text) {
      const {line} = this.visibleLocation(selection.start);
      const {block, fence} = this.lines[line];
      const inCode = this.inCode(line);
      if (this.coversNote(selection) || (!inCode && !text.includes('\n'))) return text;
      const prefix = inCode ? doc.codePrefix(fence.next) : places.holder(block);
      if (!prefix) return text;
      const rows = text.replace(/\n(?=(\n?))/g, (_, blank) =>
        blank ? `\n${prefix.trimEnd()}` : `\n${prefix}`,
      );
      return (inCode ? prefix.slice(block.prefix.length) : '') + rows;
    }

    // The blank lines a copy starts or ends with, such as the rest of the line it began on,
    // mean nothing on an empty line or around a block.
    withoutOuterBlanks(selection, text, before, after) {
      const from = this.visibleLocation(selection.start);
      const to = this.visibleLocation(selection.end);
      if (!text.trim() || this.inCode(from.line)) return text;
      const visible = ({line}) => inline.visibleText(this.lines[line].element);
      if (before || !visible(from).slice(0, from.visible).trim())
        text = text.replace(/^(?:[ \t]*\n)+/, '');
      if (after || !visible(to).slice(to.visible).trim()) text = text.replace(/(?:\n[ \t]*)+$/, '');
      return text;
    }

    // The blank lines that keep a pasted block apart from the text around it. A
    // paragraph joins that text instead.
    pastedGaps(selection, text) {
      const none = {before: '', after: ''};
      const from = this.visibleLocation(selection.start);
      const to = this.visibleLocation(selection.end);
      const line = this.lines[from.line];
      if (!text.includes('\n') && !/^#{1,6} /.test(text)) return none;
      if (line.fence.kind !== 'none') return none;
      const tokens = (global.marked?.lexer?.(text, {gfm: true}) || []).filter(
        (token) => token.type !== 'space',
      );
      const joins = (token) => !token || token.type === 'paragraph' || token.type === 'text';
      const visible = (location) => inline.visibleText(this.lines[location.line].element);
      const gaps = {...none};
      if (!joins(tokens[0])) {
        const listed = tokens[0].type === 'list' && this.listItemAt(from.line);
        if (visible(from).slice(0, from.visible).trim()) gaps.before = listed ? '\n' : '\n\n';
        else if (this.lines[from.line - 1]?.text.replace(/^[ \t>]+$/, '')) gaps.before = '\n';
      }
      if (!joins(tokens.at(-1)) && visible(to).slice(to.visible).trim()) gaps.after = '\n\n';
      return gaps;
    }

    // A block pasted on an empty item or heading takes its place, as one from the menu
    // does, and one pasted in front of its text goes above it. Returns whether it did.
    pasteOver(selection, text) {
      const {line: index, visible} = this.visibleLocation(selection.start);
      const line = this.lines[index];
      const own = contentOf(line);
      const item = itemOf(line);
      if (!(item || own?.type === 'heading') || visible) return false;
      const first = global.marked?.lexer?.(text, {gfm: true}).find(({type}) => type !== 'space');
      if (!first || ['paragraph', 'text'].includes(first.type)) return false;
      const items = item && first.type === 'list';
      if (items && this.simpleItems(text)) return false;
      if (selection.start !== selection.end) {
        this.inOneStep(() => {
          this.replaceVisibleRange(selection.start, selection.end, '', {
            inputType: 'insertFromPaste',
          });
          this.pasteMarkdown(this.selection(), text);
        });
        this.amendLastStep(selection);
        return true;
      }
      const above = own.body.trim() !== '';
      // An item that holds others keeps them and starts with the block.
      const holds = item && !items && !above && this.itemEnd(index) > index;
      const frame = holds ? places.frame(line.block) : places.holder(line.block);
      const blank = frame.trimEnd();
      const rows = text
        .trimEnd()
        .split('\n')
        .map((row) => (row ? frame + row : blank));
      if (holds) rows.unshift(`${line.text.trimEnd()} `);
      else if (!items && this.textAbove(index, frame)) rows.unshift(blank);
      const source = rows.join('\n');
      const below = [];
      if (above) below.push(...(items ? [] : [blank]), line.text);
      else if (!holds && !items && this.textBelow(index, frame)) below.push(blank);
      const start = this.offsets.prefix(index);
      this.replaceRange(start, this.lineEnd(index), [source, ...below].join('\n'), {
        inputType: 'insertFromPaste',
      });
      this.setSelection(start + source.length);
      this.amendLastStep(selection);
      return true;
    }

    // The lines of text that holds nothing but text and list items, or null.
    simpleItems(text) {
      if (/^\s*(?:`{3}|~{3}|\$\$)/m.test(text)) return null;
      const rows = [];
      let context = null;
      for (const row of text.split('\n')) {
        context = doc.describe(row, {kind: 'none'}, context);
        if (context.type !== 'blank') rows.push({...context, row});
      }
      const simple = ['paragraph', 'continuation', 'bullet', 'ordered', 'todo'];
      return rows.length && rows.every((block) => simple.includes(block.type)) ? rows : null;
    }

    // Several pasted lines in a list item become items. Returns whether it did;
    // text with other blocks in it is pasted as it is.
    pasteItems(selection, text) {
      const start = this.visibleLocation(selection.start);
      const end = this.visibleLocation(selection.end);
      const line = this.lines[start.line];
      const item = itemOf(line);
      if (!item || start.line !== end.line) return false;
      const pasted = this.simpleItems(text);
      if (!pasted) return false;
      const quote = quoteOf(line);
      const skip = quote.length + item.prefix.length;
      const base = this.offsets.prefix(start.line);
      const head = line.text.slice(skip, this.sourceForVisible(start.line, start.visible) - base);
      const tail = line.text.slice(this.sourceForVisible(end.line, end.visible) - base);
      const own = {
        kind: item.type,
        marker: item.type === 'bullet' ? item.prefix.trim() : null,
        checked: item.checked,
      };
      const rows = pasted.map((block) =>
        places.isList(block.type)
          ? {
              kind: block.type,
              depth: item.indent + block.indent,
              body: block.body,
              checked: block.checked,
            }
          : {
              ...own,
              ...(isTask(item) && {checked: false}),
              depth: item.indent,
              body: block.row.trim(),
            },
      );
      // The first line goes on the caret's item, unless it is an item itself.
      if (head.trim() && places.isList(pasted[0].type))
        rows.unshift({...own, depth: item.indent, body: head.trimEnd()});
      else if (head.trim()) rows[0] = {...own, depth: item.indent, body: head + rows[0].body};
      const outer = item.items.slice(0, -1).map((entry) => entry.content);
      const written = writeItems(rows, outer).map((row) => quote + row.text);
      const source = written.join('\n');
      this.replaceRange(base, base + line.text.length, source + tail, {
        inputType: 'insertFromPaste',
      });
      this.setSelection(base + source.length);
      this.amendLastStep(selection);
      return true;
    }

    // Part of a link or of an image's caption copies as its text.
    copyRange(start, end) {
      const spans = this.inlineSpans(start, end).map((span) => ({
        ...span,
        bare:
          ['image', 'link'].includes(span.kind) &&
          (start > span.contentStart || end < span.contentEnd),
      }));
      return marks.fragment((from, to) => this.textBetween(from, to), spans, start, end);
    }

    // The Markdown of a selection. One that goes on past its first line takes that
    // line whole, with the marker that makes it an item, a heading or a quote.
    copySource({start, end}) {
      if (this.coversNote({start, end})) return this.source;
      const range = this.visibleSourceRange(start, end);
      const first = this.visibleLocation(start);
      const {block} = this.lines[first.line];
      // Code and nested items leave the quote or the item around them behind.
      if (this.inCode(first.line) && this.inCode(this.visibleLocation(end).line)) {
        const {prefix} = block;
        return this.copyRange(range.start, range.end).replace(/\n[^\n]*/g, (row) =>
          row.startsWith(prefix, 1) ? `\n${row.slice(1 + prefix.length)}` : row,
        );
      }
      const marker = block.prefix.length + (block.inner?.prefix.length || 0);
      const whole =
        marker && !first.visible && block.type !== 'table' && this.lineEnd(first.line) < range.end;
      const lead = whole ? this.lines[first.line].text.slice(0, marker) : '';
      const text = lead + this.copyRange(range.start, range.end);
      const outer = block.items ? lead.match(/^ */)[0].length : 0;
      return outer ? text.replace(new RegExp(`^ {1,${outer}}`, 'gm'), '') : text;
    }

    selectedTable() {
      const range = this.tableRangeSelection || this.rangeFromNative();
      const several =
        this.tableRangeSelection ||
        range?.anchorRow !== range?.headRow ||
        range?.anchorCol !== range?.headCol;
      return range && several ? range : null;
    }

    onCopy(event) {
      if (!this.active) return;
      const cells = this.selectedTable();
      if (cells && this.copyTable(event, cells)) return event.preventDefault();
      const selection = this.selection();
      if (selection.start === selection.end) return;
      event.preventDefault();
      const text = this.copySource(selection);
      const inside = (offset) => this.inCode(this.visibleLocation(offset).line);
      const code =
        inside(selection.start) && inside(selection.end) && !/^(?:`{3,}|~{3,})/m.test(text);
      event.clipboardData?.setData('text/plain', text);
      const html = toHTML(this.element.ownerDocument, text, code);
      if (html) event.clipboardData?.setData('text/html', html);
    }

    onCut(event) {
      if (!this.active) return;
      const cells = this.selectedTable();
      if (cells) {
        this.copyTable(event, cells);
        event.preventDefault();
        this.clearSelectedCells(cells);
        return;
      }
      const selection = this.selection();
      if (selection.start === selection.end) return;
      this.onCopy(event);
      this.replaceVisibleRange(selection.start, selection.end, '', {inputType: 'deleteByCut'});
    }
  }

  global.VylkZenEditor.add(Clipboard);
})(typeof window !== 'undefined' ? window : globalThis);
