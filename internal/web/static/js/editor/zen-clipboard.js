(function (global) {
  'use strict';

  // The clipboard. Copying puts Markdown and formatted text on it. Pasting turns
  // formatted text from other programs into Markdown, and Vylk's own copies paste
  // from their Markdown.
  let helpers = null;
  const ownCopy = 'data-vylk-copy';

  const ignored = new Set(
    'HEAD IFRAME LINK META NOSCRIPT OBJECT SCRIPT STYLE SVG TEMPLATE TITLE'.split(' '),
  );
  const blockTags = new Set(
    `ADDRESS ARTICLE ASIDE BLOCKQUOTE CENTER DD DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER FORM
     H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE UL`.split(/\s+/),
  );
  const tagMarks = {
    STRONG: 'strong',
    B: 'strong',
    EM: 'em',
    I: 'em',
    DEL: 'strike',
    S: 'strike',
    STRIKE: 'strike',
    U: 'underline',
    INS: 'underline',
    CODE: 'code',
    KBD: 'code',
    SAMP: 'code',
    TT: 'code',
  };
  const wrappers = {
    strong: ['**', '**'],
    em: ['*', '*'],
    strike: ['~~', '~~'],
    underline: ['<u>', '</u>'],
  };
  const nesting = ['href', 'strong', 'em', 'strike', 'underline', 'code'];

  const isBlock = (node) => blockTags.has(node.tagName);
  const holdsBlock = (node) =>
    node.nodeType === 1 && [...node.querySelectorAll('*')].some((child) => isBlock(child));

  // Text that would read as Markdown gets a backslash; other signs stay as they are.
  function escapeText(text) {
    return text
      .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/\*(?=\S)|(?<=\S)\*/g, '\\*')
      .replace(/(?<![\p{L}\p{N}])_(?=\S)|(?<=\S)_(?![\p{L}\p{N}])/gu, '\\_')
      .replace(/~~/g, '\\~~')
      .replace(/<(?=[a-z/!?])/gi, '\\<')
      .replace(/\[(?=[^\]]*\][([])/g, '\\[')
      .replace(/&(?=#?\w+;)/g, '\\&');
  }

  function escapeLineStart(line) {
    return line
      .replace(
        /^(?=(?:#{1,6}|[-+])(?:\s|$)|>|\||~~~|(?:=+|-{2,}|(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})\s*$)/,
        '\\',
      )
      .replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\');
  }

  // The marks an element adds to or takes from those around it. Word processors
  // write them as styles, and wrap a copy in a `<b>` that is not bold.
  function marksOf(node, marks) {
    const next = {...marks};
    if (tagMarks[node.tagName]) next[tagMarks[node.tagName]] = true;
    if (node.tagName === 'A') {
      const href = helpers.links.safeHref(node.getAttribute('href'));
      if (href && !href.startsWith('#')) next.href = href;
    }
    const {fontWeight, fontStyle, textDecoration, textDecorationLine} = node.style || {};
    if (fontWeight) next.strong = fontWeight === 'bold' || Number(fontWeight) >= 600;
    if (fontStyle) next.em = fontStyle === 'italic';
    const line = `${textDecoration || ''} ${textDecorationLine || ''}`;
    if (line.includes('line-through')) next.strike = true;
    if (line.includes('underline')) next.underline = true;
    // Links show an underline without being underlined text.
    if (next.href) next.underline = false;
    return next;
  }

  // The text under a node as runs of one formatting each.
  function runsOf(node, marks, runs = []) {
    if (node.nodeType === 3) {
      runs.push({text: node.data.replace(/[\s\u00a0]+/g, ' ').replaceAll('\u200b', ''), marks});
      return runs;
    }
    if (node.nodeType !== 1 || ignored.has(node.tagName.toUpperCase())) return runs;
    if (/mso-list:\s*ignore/i.test(node.getAttribute('style') || '')) return runs;
    if (node.tagName === 'BR') runs.push({text: '\n', marks: {}});
    else if (node.tagName === 'IMG') {
      const src = helpers.links.safeHref(node.getAttribute('src'));
      const alt = escapeText(node.getAttribute('alt') || '').replace(/[[\]\n]/g, ' ');
      if (/^https?:/i.test(src || ''))
        runs.push({raw: `![${alt}](${helpers.links.destination(src)})`, marks});
    } else {
      const inner = marksOf(node, marks);
      for (const child of node.childNodes) runsOf(child, inner, runs);
    }
    return runs;
  }

  function writeCode(text) {
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const pad = /^`|`$/.test(text) ? ' ' : '';
    return fence + pad + text + pad + fence;
  }

  function writeRuns(runs, keys = nesting) {
    const [key, ...rest] = keys;
    if (!key) return runs.map((run) => run.raw ?? escapeText(run.text)).join('');
    let result = '';
    for (let index = 0; index < runs.length;) {
      const value = runs[index].marks[key] || null;
      const from = index;
      while (index < runs.length && (runs[index].marks[key] || null) === value) index++;
      const group = runs.slice(from, index);
      const text = group.map((run) => run.raw ?? run.text).join('');
      if (!value || !text.trim()) {
        result += writeRuns(group, rest);
        continue;
      }
      // Spaces at the edge of a mark go outside it, where Markdown wants them.
      const [, before, after] = /^(\s*)[^]*?(\s*)$/.exec(text);
      const inner = key === 'code' ? writeCode(text.trim()) : writeRuns(group, rest).trim();
      let written = inner;
      if (key === 'href' && !(inner === value && /^https?:/i.test(value)))
        written = `[${inner.replace(/(?<!\\)[[\]](?![(])/g, '\\$&')}](${helpers.links.destination(value)})`;
      else if (wrappers[key]) written = wrappers[key].join(inner);
      result += before + written + after;
    }
    return result;
  }

  // Joins neighbouring runs with the same marks and drops doubled spaces.
  function writeInline(nodes, marks) {
    const runs = [];
    for (const run of nodes.flatMap((node) => runsOf(node, marks))) {
      const last = runs.at(-1);
      const spaced = !last || /\s$/.test(last.raw ?? last.text);
      if (run.text !== undefined && spaced) run.text = run.text.replace(/^ +/, '');
      if (run.text === '\n' && last?.text) last.text = last.text.replace(/ +$/, '');
      if (run.raw || run.text) runs.push(run);
    }
    return writeRuns(runs).trim();
  }

  const indent = (text, by) => text.replace(/\n(?=[^\n])/g, `\n${by}`);
  const quote = (text) => text.replace(/^/gm, '> ').replace(/^> $/gm, '>');

  function codeBlock(node) {
    const copy = node.cloneNode(true);
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    const text = copy.textContent.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
    const named = [node, ...node.querySelectorAll('code'), node.parentElement]
      .map((element) => element?.getAttribute('class') || '')
      .join(' ');
    const language = /(?:language-|lang-|highlight-source-)([\w+#-]+)/.exec(named)?.[1] || '';
    const longest = Math.max(2, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${language}\n${text}\n${fence}`;
  }

  const cellMarkdown = (cell) =>
    writeInline([cell], {})
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\|/g, '\\|');

  function table(node) {
    const rows = [...node.rows].map((row) => [...row.cells].map(cellMarkdown));
    if (!rows.length) return '';
    // A table of one unnamed column holds a page's layout.
    if (rows.every((row) => row.length < 2) && !node.querySelector('th'))
      return [...node.rows]
        .flatMap((row) => [...row.cells])
        .flatMap((cell) => blocks([...cell.childNodes]))
        .join('\n\n');
    const width = Math.max(...rows.map((row) => row.length));
    for (const row of rows) while (row.length < width) row.push('');
    return helpers.table.canonicalTable(rows, []);
  }

  function checkboxOf(item) {
    const box = item.querySelector('input[type=checkbox], [role=checkbox]');
    const own = box?.closest('li') === item ? box : item.matches('[role=checkbox]') ? item : null;
    if (!own) return '';
    const done = own.hasAttribute('checked') || own.getAttribute('aria-checked') === 'true';
    return done ? '[x] ' : '[ ] ';
  }

  function list(node, marks) {
    const ordered = node.tagName === 'OL';
    let number = Number(node.getAttribute('start')) || 1;
    const items = [];
    for (const child of node.children) {
      // Some programs put a nested list beside its item, not in it.
      if (/^[OU]L$/.test(child.tagName)) {
        const nested = list(child, marks);
        if (items.length) items.at(-1).rest.push(nested);
        else items.push({marker: ordered ? `${number}. ` : '- ', lead: '', rest: [nested]});
        continue;
      }
      if (ignored.has(child.tagName)) continue;
      const parts = blocks([...child.childNodes], marksOf(child, marks));
      const text = /^(?:[-+*]|\d+[.)]) |^```/.test(parts[0] || '') ? '' : parts.shift() || '';
      items.push({
        marker: ordered ? `${number++}. ` : '- ',
        lead: (ordered ? '' : checkboxOf(child)) + text,
        rest: parts,
      });
    }
    return items
      .map(({marker, lead, rest}) =>
        indent(`${marker}${[lead, ...rest].filter(Boolean).join('\n')}`, ' '.repeat(marker.length)),
      )
      .join('\n');
  }

  // Word writes a list as paragraphs that name their level.
  function wordItem(node) {
    const level = /mso-list:[^;]*level(\d+)/i.exec(node.getAttribute?.('style') || '');
    if (!level) return null;
    const marker = [...node.querySelectorAll('[style]')].find((span) =>
      /mso-list:\s*ignore/i.test(span.getAttribute('style')),
    );
    const number = /^\s*(\d+)[.)]/.exec(marker?.textContent || '');
    return {
      level: Number(level[1]) - 1,
      marker: number ? `${number[1]}. ` : '- ',
      text: writeInline([node], {}),
    };
  }

  function wordList(items) {
    const widths = [];
    return items
      .map(({level, marker, text}) => {
        widths.length = Math.min(level, widths.length);
        const by = widths.reduce((sum, width) => sum + width, 0);
        widths.push(marker.length);
        return ' '.repeat(by) + marker + text;
      })
      .join('\n');
  }

  function blockOf(node, marks) {
    const tag = node.tagName;
    if (/^H[1-6]$/.test(tag)) {
      // A heading is bold by itself.
      const runs = writeInline([node], marks).replace(/\s*\n\s*/g, ' ');
      const text = runs.replace(/^\*\*([^*]*)\*\*$/, '$1');
      return text ? [`${'#'.repeat(Number(tag[1]))} ${text}`] : [];
    }
    if (tag === 'HR') return ['---'];
    if (tag === 'PRE') return [codeBlock(node)];
    if (tag === 'UL' || tag === 'OL') return [list(node, marks)].filter(Boolean);
    if (tag === 'TABLE') return [table(node)].filter(Boolean);
    const inner = blocks([...node.childNodes], marksOf(node, marks));
    if (tag !== 'BLOCKQUOTE' || !inner.length) return inner;
    return [quote(inner.join('\n\n'))];
  }

  // The blocks of Markdown that sibling nodes make.
  function blocks(nodes, marks = {}) {
    const result = [];
    let inline = [];
    let word = [];
    const flush = () => {
      const text = writeInline(inline, marks);
      inline = [];
      // Two line breaks in a row are how some pages part their paragraphs.
      for (const part of text.split(/\n\s*\n/)) {
        const lines = part.split('\n').map((line) => escapeLineStart(line.trim()));
        if (part.trim()) result.push(lines.join('\n'));
      }
    };
    const flushWord = () => {
      if (word.length) result.push(wordList(word));
      word = [];
    };
    for (const node of nodes) {
      if (node.nodeType === 1 && ignored.has(node.tagName.toUpperCase())) continue;
      const item = node.nodeType === 1 && wordItem(node);
      if (item) {
        flush();
        word.push(item);
      } else if (isBlock(node) || holdsBlock(node)) {
        flush();
        flushWord();
        result.push(...blockOf(node, marks));
      } else if (node.nodeType === 1 || node.data?.trim() || inline.length) {
        if (node.nodeType !== 3 || node.data.trim()) flushWord();
        inline.push(node);
      }
    }
    flush();
    flushWord();
    return result;
  }

  // Markdown for formatted text, or null when it says no more than its plain text:
  // the copy is Vylk's own, comes from a code editor, or has no formatting.
  // `always` is for a clipboard without plain text.
  function toMarkdown(document, html, always = false) {
    if (!html || html.includes(ownCopy)) return null;
    const {body} = new document.defaultView.DOMParser().parseFromString(html, 'text/html');
    const first = body.querySelector(':not(meta, style)');
    if (!always && (first?.style?.whiteSpace === 'pre' || first?.tagName === 'PRE')) return null;
    const result = blocks([...body.childNodes]);
    const formatted =
      body.querySelector('h1, h2, h3, h4, h5, h6, li, blockquote, pre, table, hr, img[src]') ||
      [...body.querySelectorAll('*')].some((node) =>
        Object.values(marksOf(node, {})).some(Boolean),
      ) ||
      result.some((block, index) => index && block);
    const text = result.join('\n\n');
    return (always || formatted) && text ? text : null;
  }

  const escapeHTML = (text) =>
    text.replace(
      /[&<>"]/g,
      (sign) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[sign],
    );

  // Formatted text for other programs. Raw HTML in the note stays text, apart from
  // the tags Rich writes itself.
  function toHTML(document, markdown, code) {
    if (code) return `<pre ${ownCopy}><code>${escapeHTML(markdown)}</code></pre>`;
    const {Marked} = global.marked || {};
    if (!Marked) return '';
    const allowed = /^<(\/?)(u|details|summary)\b[^>]*>/i;
    const renderer = {
      html: ({text}) =>
        text
          .split(/(?=<)/)
          .map((part) =>
            allowed.test(part)
              ? part
                  .replace(allowed, '<$1$2>')
                  .replace(/>([^]*)$/, (_, rest) => `>${escapeHTML(rest)}`)
              : escapeHTML(part),
          )
          .join(''),
    };
    const html = new Marked({gfm: true, renderer}).parse(markdown);
    const {body} = new document.defaultView.DOMParser().parseFromString(html, 'text/html');
    for (const link of body.querySelectorAll('a[href]'))
      if (!helpers.links.safeHref(link.getAttribute('href'))) link.removeAttribute('href');
    // A file of the note is not reachable from outside it.
    for (const image of body.querySelectorAll('img'))
      if (!/^https?:/i.test(image.getAttribute('src'))) image.replaceWith(image.alt);
    return `<div ${ownCopy}>${body.innerHTML.trim()}</div>`;
  }

  class ClipboardMethods {
    onPaste(event) {
      if (!this.active) return;
      this.selectionGoalX = null;
      if (this.pasteTable?.(event)) return;
      const {clipboardData} = event;
      if (!clipboardData) return;
      event.preventDefault();
      if (this.nodeSelection) this.leaveNodeSelection();
      const types = Array.from(clipboardData.types || []);
      const text = types.includes('text/plain') ? clipboardData.getData('text/plain') : '';
      const html = types.includes('text/html') ? clipboardData.getData('text/html') : '';
      const selection = this.selection();
      const plain = this.pastePlain;
      this.pastePlain = false;
      if (!plain && this.pasteLink(selection, text)) return;
      const line = this.lines[this.visibleLocation(selection.start).line];
      const inCode = line.fence.kind !== 'none';
      const converted =
        plain || inCode ? null : toMarkdown(this.element.ownerDocument, html, !text);
      if (inCode) return this.pasteMarkdown(selection, text.replace(/\r\n?/g, '\n'));
      const markdown = converted ?? this.pastedText(text);
      const block = markdown.includes('\n') || !helpers.inline.visibleText(line.element);
      const form = block && global.VylkZenForms.toRich(markdown);
      this.pasteMarkdown(selection, form ? form.text : markdown);
    }

    // A cell is one line, so only formatted text of one line keeps its formatting.
    cellPaste({clipboardData}) {
      const text = clipboardData?.getData('text/plain') ?? '';
      const html = this.pastePlain ? '' : clipboardData?.getData('text/html');
      this.pastePlain = false;
      const converted = toMarkdown(this.element.ownerDocument, html);
      return converted && !converted.includes('\n') ? converted : text.replace(/\n+$/, '');
    }

    // An address pasted over text links that text.
    pasteLink(selection, text) {
      const href = helpers.links.inputHref(text);
      const {start: from, end: to} = selection;
      if (!href || from === to || !this.canLinkSelection(from, to) || this.linkAt(from, to))
        return false;
      const inCode = this.inlineSpans(from, to).some(
        (span) => span.kind === 'codespan' && from < span.contentEnd && to > span.contentStart,
      );
      if (inCode) return false;
      const {start, end, before, label, after} = this.linkOver(from, to);
      const link = `${before}[${label}](${helpers.links.destination(href)})`;
      this.replaceRange(start, end, link + after, {inputType: 'insertFromPaste'});
      this.setSelection(start + link.length);
      return true;
    }

    pastedText(text) {
      const {doc} = helpers;
      const normalized = doc.normalizePastedBlocks(text.replace(/\r\n?/g, '\n'));
      return doc.expandMathFences(doc.expandCollapsibleFences(normalized));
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
      const shown = helpers.inline.visibleText(row.element).length;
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
      const prefix = inCode ? helpers.doc.codePrefix(fence.next) : helpers.doc.holder(block);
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
      const visible = ({line}) => helpers.inline.visibleText(this.lines[line].element);
      if (before || !visible(from).slice(0, from.visible).trim())
        text = text.replace(/^(?:[ \t]*\n)+/, '');
      if (after || !visible(to).slice(to.visible).trim()) text = text.replace(/(?:\n[ \t]*)+$/, '');
      return text;
    }

    inCode(index) {
      return this.lines[index].fence.kind === 'inside';
    }

    inQuote(index) {
      const {type, callout} = this.lines[index].block;
      return type === 'quote' || Boolean(callout && !callout.header);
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
      const visible = (location) => helpers.inline.visibleText(this.lines[location.line].element);
      const gaps = {...none};
      if (!joins(tokens[0])) {
        const listed = tokens[0].type === 'list' && this.listItemAt(from.line);
        if (visible(from).slice(0, from.visible).trim()) gaps.before = listed ? '\n' : '\n\n';
        else if (this.lines[from.line - 1]?.text.replace(/^[ \t>]+$/, '')) gaps.before = '\n';
      }
      if (!joins(tokens.at(-1)) && visible(to).slice(to.visible).trim()) gaps.after = '\n\n';
      return gaps;
    }

    // Part of a link or of an image's caption copies as its text.
    copyRange(start, end) {
      const spans = this.inlineSpans(start, end).map((span) => ({
        ...span,
        bare:
          ['image', 'link'].includes(span.kind) &&
          (start > span.contentStart || end < span.contentEnd),
      }));
      return helpers.inline.fragment((from, to) => this.textBetween(from, to), spans, start, end);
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
      const range = this.tableRangeSelection || this.rangeFromNative?.();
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

  global.VylkZenClipboard = {
    cellMarkdown,
    toHTML,
    toMarkdown,
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(ClipboardMethods.prototype))
        if (name !== 'constructor') prototype[name] = ClipboardMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
