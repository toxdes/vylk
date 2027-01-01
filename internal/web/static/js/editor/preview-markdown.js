(function (root) {
  'use strict';

  // Block shapes that need more than marked's built-ins: collapsible sections
  // (`<details>` whose body is still Markdown), GitHub alert callouts (a blockquote
  // whose first line is an alert marker), and math fences (`math` info string,
  // rendered by Temml into MathML). Each matches exactly the shapes the Rich
  // editor writes; anything else stays ordinary Markdown.

  const opener = /^( {0,3})<details([ \t]+open)?[ \t]*>[ \t]*(.*)$/i;
  const summaryLine = /^ {0,3}<summary[ \t]*>([\s\S]*?)<\/summary[ \t]*>[ \t]*$/i;
  const summaryInline = /^<summary[ \t]*>([\s\S]*?)<\/summary[ \t]*>[ \t]*$/i;
  const closeLine = /^ {0,3}<\/details[ \t]*>[ \t]*$/i;
  const fenceLine = /^ {0,3}(`{3,}|~{3,})/;

  // A callout is the same GitHub alert shape the Rich editor writes: a quote
  // block whose first line is a keyword marker and whose next line is quoted.
  // The quote prefix follows the editor's rule: `>` or `>` plus whitespace.
  const quoteLine = /^ {0,3}>(?:[ \t]|$)/;
  const alertMarker = /^( {0,3})>[ \t]?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
  // A one-line HTML comment directly above an alert belongs to the callout.
  const alertComment = /^ {0,3}<!--[^\n]*-->[ \t]*$/;

  function lineAt(source, start) {
    const end = source.indexOf('\n', start);
    return {text: source.slice(start, end < 0 ? source.length : end), end};
  }

  function tokenize(source) {
    const first = lineAt(source, 0);
    const head = opener.exec(first.text);
    if (!head) return null;
    const inline = summaryInline.exec(head[3]);
    let summary = inline?.[1] ?? null;
    let index = first.end < 0 ? source.length : first.end + 1;
    if (summary === null) {
      // A section needs its summary on the opener line or the line right after.
      if (head[3].trim()) return null;
      const next = lineAt(source, index);
      const match = summaryLine.exec(next.text);
      if (!match) return null;
      summary = match[1];
      index = next.end < 0 ? source.length : next.end + 1;
    }
    let depth = 1;
    let fence = null;
    for (let cursor = index; cursor <= source.length;) {
      const line = lineAt(source, cursor);
      const marker = fenceLine.exec(line.text)?.[1];
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
      } else if (marker) {
        fence = marker;
      } else if (opener.test(line.text)) {
        depth++;
      } else if (closeLine.test(line.text)) {
        depth--;
        if (!depth) {
          const token = {
            type: 'details',
            raw: source.slice(0, line.end < 0 ? source.length : line.end + 1),
            open: Boolean(head[2]),
            summaryTokens: [],
            tokens: [],
          };
          this.lexer.inlineTokens(summary, token.summaryTokens);
          blockTokens(this.lexer, source.slice(index, cursor), token.tokens);
          return token;
        }
      }
      if (line.end < 0) break;
      cursor = line.end + 1;
    }
    return null;
  }

  // Text in a block is paragraphs, also where the block is in a list item.
  function blockTokens(lexer, source, tokens) {
    const {top} = lexer.state;
    lexer.state.top = true;
    lexer.blockTokens(source, tokens);
    lexer.state.top = top;
  }

  function renderer(token) {
    const summary = this.parser.parseInline(token.summaryTokens);
    const body = this.parser.parse(token.tokens);
    return `<details${token.open ? ' open' : ''}><summary>${summary}</summary>\n${body}</details>\n`;
  }

  function calloutTokenizer(source) {
    const first = lineAt(source, 0);
    const commented = alertComment.test(first.text);
    const headerStart = commented ? (first.end < 0 ? source.length : first.end + 1) : 0;
    const header = lineAt(source, headerStart);
    const marker = alertMarker.exec(header.text);
    if (!marker) return null;
    const bodyStart = header.end < 0 ? source.length : header.end + 1;
    if (!quoteLine.test(lineAt(source, bodyStart).text)) return null;
    const lines = [];
    let position = bodyStart;
    let end = header.end < 0 ? source.length : header.end;
    while (position <= source.length) {
      const line = lineAt(source, position);
      if (!quoteLine.test(line.text)) break;
      lines.push(line.text.replace(quoteLine, ''));
      end = line.end < 0 ? source.length : line.end;
      if (line.end < 0) break;
      position = line.end + 1;
    }
    const token = {
      type: 'callout',
      raw: source.slice(0, end),
      kind: marker[2].toUpperCase(),
      tokens: [],
    };
    blockTokens(this.lexer, lines.join('\n'), token.tokens);
    return token;
  }

  function calloutRenderer(token) {
    const type = globalThis.VylkCalloutTypes?.type(token.kind);
    const label = type?.label || token.kind;
    const icon = type?.icon || 'info-circle';
    const body = this.parser.parse(token.tokens);
    return `<blockquote class="preview-callout preview-callout-${token.kind.toLowerCase()}"><p class="preview-callout-title"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#icon-${icon}"></use></svg>${label}</p>\n${body}</blockquote>\n`;
  }

  // marked asks at every paragraph, past its first character, where the next such block
  // starts. Only a later line of the paragraph matters, and searching the whole rest of the
  // note each time is quadratic.
  function startOf(pattern) {
    return (source) => {
      const line = source.indexOf('\n') + 1;
      const end = source.search(/\n *\n/);
      const index = line
        ? source.slice(line, end < 0 ? source.length : end + 1).search(pattern)
        : -1;
      return index < 0 ? undefined : line + index;
    };
  }

  const start = startOf(/^ {0,3}<details[ \t>]/im);
  const calloutStart = startOf(
    /^ {0,3}(?:<!--[^\n]*-->[ \t]*\n {0,3})?>[ \t]?\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/im,
  );

  // `$$` around a formula on lines of its own is another form of a `math` fence.
  const mathStart = startOf(/^ {0,3}\$\$/m);

  function mathTokenizer(source) {
    const open = /^ {0,3}\$\$/.exec(source)?.[0].length;
    const end = open ? source.indexOf('$$', open) : -1;
    const close = end < 0 ? null : /^\$\$[ \t]*(?:\n|$)/.exec(source.slice(end));
    const text = close ? source.slice(open, end) : '';
    if (!text.trim()) return undefined;
    const raw = source.slice(0, end + close[0].length);
    return {
      type: 'code',
      raw,
      lang: 'math',
      text: text.replace(/^[ \t]*(?:\n|(?=\S))/, '').trimEnd(),
    };
  }

  // `<br>` is the GFM spelling for a line break inside a table cell. With the plain
  // pairs below it is the only raw HTML vylk renders; other HTML stays escaped.
  function brTokenizer(source) {
    const match = /^<br\s*\/?>/i.exec(source);
    if (!match) return undefined;
    return {type: 'br', raw: match[0], text: match[0]};
  }

  function brRenderer() {
    return '<br>';
  }

  // Text marks that Markdown has no sign for. Rich writes `<u>`; the others are
  // common in notes from elsewhere. A tag with attributes stays text.
  function pairTokenizer(source) {
    const match = /^<(u|kbd|mark|sub|sup)>([^]{0,5000}?)<\/\1>/i.exec(source);
    if (!match) return undefined;
    return {
      type: 'pair',
      raw: match[0],
      tag: match[1].toLowerCase(),
      tokens: this.lexer.inlineTokens(match[2], []),
    };
  }

  function pairRenderer(token) {
    return `<${token.tag}>${this.parser.parseInline(token.tokens)}</${token.tag}>`;
  }

  // A comment is a note to whoever reads the source.
  function commentTokenizer(source) {
    const match = /^<!--[^]*?-->/.exec(source);
    return match ? {type: 'comment', raw: match[0]} : undefined;
  }

  function escapeText(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  let defaultRenderer = null;

  // Wide tables scroll inside their own box instead of squeezing every cell.
  // marked's table renderer reads sibling renderer methods from `this`, which an
  // extension renderer does not expose, so the cell markup is built here.
  function tableRenderer(token) {
    const cell = (entry, tag) =>
      `${entry.align ? `<${tag} align="${entry.align}">` : `<${tag}>`}${this.parser.parseInline(entry.tokens)}</${tag}>\n`;
    let head = '';
    for (const entry of token.header) head += cell(entry, 'th');
    let body = '';
    for (const row of token.rows) {
      body += '<tr>\n';
      for (const entry of row) body += cell(entry, 'td');
      body += '</tr>\n';
    }
    const tbody = body ? `<tbody>${body}</tbody>` : '';
    const widths = token.widths ? ` data-widths="${token.widths.join(' ')}"` : '';
    return `<div class="preview-table-scroll"><table${widths}>\n<thead>\n<tr>\n${head}</tr>\n</thead>\n${tbody}</table></div>\n`;
  }

  // A fence whose info string is `math` is one block of rendered MathML; every
  // other fence keeps marked's own output.
  function codeRenderer(token) {
    if (!root.VylkMath?.isFence(token.lang)) {
      defaultRenderer ??= new root.marked.Renderer();
      return defaultRenderer.code(token);
    }
    const source = `<div class="preview-math-source">${escapeText(token.text)}</div>`;
    const result = root.VylkMath.render(token.text);
    if (result.error)
      return `<div class="preview-math preview-math-error">${source}<p class="preview-math-message">${escapeText(result.error)}</p></div>\n`;
    if (result.pending)
      return `<div class="preview-math preview-math-pending" aria-busy="true">${source}<p class="preview-math-message">Rendering math…</p></div>\n`;
    if (result.empty) return '<div class="preview-math preview-math-empty"></div>\n';
    return `<div class="preview-math">${result.html}</div>\n`;
  }

  // A formula within text. Its source shows while the renderer loads or cannot read it.
  function mathRenderer(token) {
    const result = root.VylkMath.render(token.text, {inline: true});
    if (result.html) return `<span class="preview-math-inline">${result.html}</span>`;
    const state = result.pending ? 'pending' : 'error';
    const title = result.error ? ` title="${escapeText(result.error)}"` : '';
    return `<span class="preview-math-inline preview-math-${state}"${title}>${escapeText(token.raw)}</span>`;
  }

  function tokenTag(token) {
    if (token.type === 'blockquote') return 'BLOCKQUOTE';
    if (token.type === 'callout') return 'BLOCKQUOTE';
    if (token.type === 'code') return root.VylkMath?.isFence(token.lang) ? 'DIV' : 'PRE';
    if (token.type === 'details') return 'DETAILS';
    if (token.type === 'hr') return 'HR';
    if (token.type === 'list') return token.ordered ? 'OL' : 'UL';
    if (token.type === 'paragraph') return 'P';
    if (token.type === 'table') return 'DIV';
    if (token.type !== 'heading') return null;
    const match = (token.raw || '').match(/^\s*(#+)/);
    if (match) return `H${match[1].length}`;
    return Number.isInteger(token.depth) && token.depth >= 1 && token.depth <= 6
      ? `H${token.depth}`
      : null;
  }

  const columnsComment = /^ {0,3}<!--[ \t]*vylk:columns(?:[ \t]+\d{1,3})+[ \t]*-->\s*$/;

  function onlyComments(raw) {
    let rest = raw.trimStart();
    do {
      const end = rest.startsWith('<!--') ? rest.indexOf('-->', 4) : -1;
      if (end < 0) return false;
      rest = rest.slice(end + 3).trimStart();
    } while (rest);
    return true;
  }

  // Markdown folds a run of blank lines into one gap. As in Rich, each blank line past the
  // first is kept as an empty line and a run of three or more closes with the gap again,
  // recorded on the block after the run. No gap opens at the top of the note or under a heading.
  // Also hands a table the column widths stored in the comment after it.
  function annotate(tokens) {
    let newlines = 0;
    let previous = null;
    for (const token of tokens) {
      const raw = typeof token.raw === 'string' ? token.raw : '';
      if (previous?.type === 'table' && token.type === 'html' && columnsComment.test(raw)) {
        const widths = raw.match(/\d+/g).map(Number);
        if (widths.length === previous.header.length) previous.widths = widths;
      }
      if (token.type === 'space') {
        newlines += raw.split('\n').length - 1;
        continue;
      }
      // Blank lines in the run; a run of three or more closes with a second gap.
      const blanks = previous ? newlines - 1 : newlines;
      if (blanks > 1) {
        const closed = Boolean(previous) && blanks > 2;
        token.emptyLines = closed ? blanks - 2 : blanks - 1;
        token.emptyClosed = closed;
        token.emptyFlush = !previous || (previous.type === 'heading' && token.type !== 'heading');
      }
      previous = token;
      newlines = raw.match(/\n*$/)[0].length;
    }
    return tokens;
  }

  function withEmptyLines(render) {
    return function (token) {
      const html = render.call(this, token);
      if (!token?.emptyLines || typeof html !== 'string') return html;
      const flush =
        (token.emptyFlush ? ' data-empty-flush=""' : '') +
        (token.emptyClosed ? ' data-empty-closed=""' : '');
      return html.replace(/^<[a-z][a-z0-9]*/i, `$& data-empty-lines="${token.emptyLines}"${flush}`);
    };
  }

  let tokenizer = null;

  // One dash below text is an item, a table or a smiley being typed, not a line under a
  // heading or the header of a table.
  function textTokenizer(marked) {
    if (!tokenizer && typeof marked?.Tokenizer === 'function') {
      tokenizer = new marked.Tokenizer();
      const {lheading, table} = marked.Tokenizer.prototype;
      tokenizer.lheading = function (source) {
        const token = lheading.call(this, source);
        return token && !/\n[ \t]*-[ \t]*\n*$/.test(token.raw) ? token : undefined;
      };
      tokenizer.table = function (source) {
        const token = table.call(this, source);
        const line = token?.raw.split('\n', 2)[1];
        return token && !/^ *(?:(?:\| *)?:?-:?|:?-:? *\|)[ \t]*$/.test(line) ? token : undefined;
      };
    }
    return tokenizer;
  }

  let gappedExtensions = null;

  function optionsFor(marked, escapeHTML) {
    const base = root.VylkPreviewMarkdown?.extensions();
    gappedExtensions ??= base && {
      ...base,
      renderers: Object.fromEntries(
        Object.entries(base.renderers).map(([name, render]) => [name, withEmptyLines(render)]),
      ),
    };
    const options = {breaks: true, gfm: true, extensions: gappedExtensions};
    if (textTokenizer(marked)) options.tokenizer = tokenizer;
    if (typeof marked?.Renderer === 'function') {
      const renderer = new marked.Renderer();
      renderer.html = (token) =>
        onlyComments(token.raw ?? '') ? '' : escapeHTML(token.text ?? token.raw ?? '');
      for (const name of ['blockquote', 'heading', 'hr', 'list', 'paragraph'])
        renderer[name] = withEmptyLines(renderer[name]);
      options.renderer = renderer;
    }
    if (typeof marked?.Hooks === 'function') {
      options.hooks = new marked.Hooks();
      options.hooks.processAllTokens = annotate;
    }
    return options;
  }

  function describe(source, parser, options, tokens, listItemRanges, render) {
    const gap = (text) =>
      !text || parser.lexer(text, options).every((token) => token.type === 'space');
    const blocks = [];
    let offset = 0;
    for (const token of tokens) {
      const raw = typeof token.raw === 'string' ? token.raw : '';
      if (!raw) continue;
      const start = source.indexOf(raw, offset);
      if (start < offset || !gap(source.slice(offset, start))) return null;
      offset = start + raw.length;
      const tagName = tokenTag(token);
      const html = render?.(token, tagName);
      if (!tagName) continue;
      const block = {
        start,
        end: start + raw.trimEnd().length,
        tagName,
        type: token.type,
        listItems:
          token.type === 'list' && listItemRanges
            ? listItemRanges(raw, start, `list:${start}`)
            : [],
      };
      if (render) block.html = html;
      blocks.push(block);
    }
    return gap(source.slice(offset)) ? blocks : null;
  }

  let extensions = null;

  // What Preview reads in a note or in a part of it.
  function lexer() {
    const {tokenizer, extensions} = root.VylkPreviewMarkdown;
    const options = {gfm: true, breaks: true, extensions: extensions(), tokenizer: tokenizer()};
    return new root.marked.Lexer(options);
  }

  // Tokens that show their text as it is written, or not at all.
  const literalTypes = new Set(['code', 'codespan', 'comment', 'def', 'html', 'math']);

  // For each offset, in order, whether the text there is code or otherwise not read as Markdown.
  // The parser itself says so: a mark at each offset ends up in one of its tokens.
  function literalAt(source, offsets) {
    if (!offsets.length) return [];
    let mark = 0xe000;
    while (source.includes(String.fromCharCode(mark))) mark++;
    const sign = String.fromCharCode(mark);
    let marked = '';
    let cursor = 0;
    for (const [index, offset] of offsets.entries()) {
      marked += `${source.slice(cursor, offset)}${sign}${index}${sign}`;
      cursor = offset;
    }
    const literal = offsets.map(() => false);
    const pattern = new RegExp(`${sign}(\\d+)${sign}`, 'g');
    const read = (value) => {
      if (!value || typeof value !== 'object') return;
      if (literalTypes.has(value.type))
        for (const [, index] of value.raw.matchAll(pattern)) literal[index] = true;
      else Object.values(value).forEach(read);
    };
    read([...lexer().lex(marked + source.slice(cursor))]);
    return literal;
  }

  // The links and images that Preview draws for a note, as the parser reads them and in order.
  function linksIn(source) {
    const found = [];
    const seen = new Set();
    const read = (value) => {
      if (!value || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (value.type === 'link' || value.type === 'image') found.push(value);
      Object.values(value).forEach(read);
    };
    read([...lexer().lex(source)]);
    return found;
  }

  root.VylkPreviewMarkdown = {
    lexer,
    linksIn,
    literalAt,
    tokenizer: () => textTokenizer(root.marked),
    describe,
    annotate,
    optionsFor,
    pairTokenizer,
    // marked only reads extensions in the normalised shape `use()` builds.
    extensions() {
      extensions ??= Object.freeze({
        block: [tokenize, calloutTokenizer, mathTokenizer],
        inline: [brTokenizer, pairTokenizer, commentTokenizer, root.VylkMath.tokenizeInline],
        renderers: {
          details: renderer,
          callout: calloutRenderer,
          br: brRenderer,
          pair: pairRenderer,
          comment: () => '',
          code: codeRenderer,
          table: tableRenderer,
          math: mathRenderer,
        },
        startBlock: [start, calloutStart, mathStart],
        startInline: [root.VylkMath.startInline],
        childTokens: {},
      });
      return extensions;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
