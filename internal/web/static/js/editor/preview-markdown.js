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
  const quoteLine = /^ {0,3}>(?:[ \t]+|$)/;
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
          this.lexer.blockTokens(source.slice(index, cursor), token.tokens);
          return token;
        }
      }
      if (line.end < 0) break;
      cursor = line.end + 1;
    }
    return null;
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
    this.lexer.blockTokens(lines.join('\n'), token.tokens);
    return token;
  }

  function calloutRenderer(token) {
    const type = globalThis.VylkCalloutTypes?.type(token.kind);
    const label = type?.label || token.kind;
    const icon = type?.icon || 'info-circle';
    const body = this.parser.parse(token.tokens);
    return `<blockquote class="preview-callout preview-callout-${token.kind.toLowerCase()}"><p class="preview-callout-title"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#icon-${icon}"></use></svg>${label}</p>\n${body}</blockquote>\n`;
  }

  function start(source) {
    const index = source.search(/^ {0,3}<details[ \t>]/im);
    return index < 0 ? undefined : index;
  }

  function calloutStart(source) {
    const index = source.search(
      /^ {0,3}(?:<!--[^\n]*-->[ \t]*\n {0,3})?>[ \t]?\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/im,
    );
    return index < 0 ? undefined : index;
  }

  // `<br>` is the only raw HTML vylk renders. It is the GFM spelling for a line
  // break inside a table cell, and allowing just this tag keeps other HTML
  // escaped.
  function brTokenizer(source) {
    const match = /^<br\s*\/?>/i.exec(source);
    if (!match) return undefined;
    return {type: 'br', raw: match[0], text: match[0]};
  }

  function brRenderer() {
    return '<br>';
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
    return `<div class="preview-table-scroll"><table>\n<thead>\n<tr>\n${head}</tr>\n</thead>\n${tbody}</table></div>\n`;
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

  function optionsFor(marked, escapeHTML) {
    const options = {
      breaks: true,
      gfm: true,
      extensions: root.VylkPreviewMarkdown?.extensions(),
    };
    if (typeof marked?.Renderer === 'function') {
      const renderer = new marked.Renderer();
      renderer.html = (token) => escapeHTML(token.text ?? token.raw ?? '');
      options.renderer = renderer;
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

  root.VylkPreviewMarkdown = {
    describe,
    optionsFor,
    tokenTag,
    // marked only reads extensions in the normalised shape `use()` builds.
    extensions() {
      extensions ??= Object.freeze({
        block: [tokenize, calloutTokenizer],
        inline: [brTokenizer],
        renderers: {
          details: renderer,
          callout: calloutRenderer,
          br: brRenderer,
          code: codeRenderer,
          table: tableRenderer,
        },
        startBlock: [start, calloutStart],
        childTokens: {},
      });
      return extensions;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
