(function (global) {
  'use strict';

  const links = global.VylkMarkdownLinks;
  const model = global.VylkZenTableModel;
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
  const keptSpace = {pre: 'all', 'pre-wrap': 'all', 'break-spaces': 'all', 'pre-line': 'lines'};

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
      const href = links.safeHref(node.getAttribute('href'));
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
    // Not a mark: whether line breaks and spaces in the text show as they are.
    const {whiteSpace} = node.style || {};
    if (whiteSpace) next.keeps = keptSpace[whiteSpace.trim().toLowerCase()] || null;
    return next;
  }

  // The text under a node as runs of one formatting each.
  function runsOf(node, marks, runs = []) {
    if (node.nodeType === 3) {
      for (const [index, line] of (marks.keeps
        ? node.data.split(/\r\n?|\n/)
        : [node.data]
      ).entries()) {
        if (index) runs.push({text: '\n', marks: {}});
        // Spaces that show are no-break ones until the text is written. Others join up.
        const text =
          marks.keeps === 'all'
            ? line.replace(/[^\S\t]/g, '\u00a0')
            : line.replace(/[^\S\u00a0]+/g, ' ');
        runs.push({text: text.replaceAll('\u200b', ''), marks});
      }
      return runs;
    }
    if (node.nodeType !== 1 || ignored.has(node.tagName.toUpperCase())) return runs;
    if (/mso-list:\s*ignore/i.test(node.getAttribute('style') || '')) return runs;
    if (node.tagName === 'BR') runs.push({text: '\n', marks: {}});
    else if (node.tagName === 'IMG') {
      const src = links.safeHref(node.getAttribute('src'));
      const alt = escapeText(node.getAttribute('alt') || '').replace(/[[\]\n]/g, ' ');
      if (/^https?:/i.test(src || ''))
        runs.push({raw: `![${alt}](${links.destination(src)})`, marks});
    } else {
      const inner = marksOf(node, marks);
      // The paragraphs of a cell stay apart.
      if (isBlock(node)) runs.push({text: '\n', marks: {}});
      for (const child of node.childNodes) runsOf(child, inner, runs);
      if (isBlock(node)) runs.push({text: '\n', marks: {}});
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
        written = `[${inner.replace(/(?<!\\)[[\]](?![(])/g, '\\$&')}](${links.destination(value)})`;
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
      const spaced = !last || /[ \n]$/.test(last.raw ?? last.text);
      if (run.text !== undefined && spaced) run.text = run.text.replace(/^ +/, '');
      if (run.text === '\n' && last?.text) last.text = last.text.replace(/ +$/, '');
      if (run.raw || run.text) runs.push(run);
    }
    return writeRuns(runs).replaceAll('\u00a0', ' ').trim();
  }

  const indent = (text, by) => text.replace(/\n(?=[^\n])/g, `\n${by}`);
  const quote = (text) => text.replace(/^/gm, '> ').replace(/^> $/gm, '>');

  // The text of a node with its line breaks.
  function linesOf(node) {
    if (node.nodeType !== 1) return node.textContent;
    if (node.tagName === 'BR') return '\n';
    const copy = node.cloneNode(true);
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    return copy.textContent;
  }

  function codeBlock(node) {
    const named = [node, ...node.querySelectorAll('code'), node.parentElement]
      .map((element) => element?.getAttribute('class') || '')
      .join(' ');
    const language = /(?:language-|lang-|highlight-source-)([\w+#-]+)/.exec(named)?.[1] || '';
    return fenced(linesOf(node), language);
  }

  function fenced(content, language = '') {
    const text = content.replace(/\u00a0/g, ' ').replace(/^\n|\n+$/g, '');
    const longest = Math.max(2, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${language}\n${text}\n${fence}`;
  }

  // Text whose spaces do not show, apart from the no-break ones that indent it.
  function unlaid(text) {
    const indent = /^\s*/.exec(text)[0].replace(/[^\S\u00a0]+/g, ' ');
    const shows = indent.length > 1 && indent.includes('\u00a0') && text.trim();
    return shows ? `${indent}x` : '\0';
  }

  // The text of nodes where their line breaks and spaces show as they are. A `<br>` is a form
  // feed, which text does not have.
  function laidOut(nodes, marks) {
    return nodes
      .map((node) => {
        if (node.nodeType === 3) return marks.keeps === 'all' ? node.data : unlaid(node.data);
        if (node.nodeType !== 1 || ignored.has(node.tagName.toUpperCase())) return '';
        if (node.tagName === 'BR') return '\f';
        return node.childNodes.length ? laidOut([...node.childNodes], marksOf(node, marks)) : '\0';
      })
      .join('')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ');
  }

  // Columns. Some people put two spaces after a sentence, which are none.
  const inColumns = (text) =>
    /[^\s\0](?: {3,}|(?<!\p{L}[.!?]["'”’)]?) {2}|\t+ *)[^\s\0]/u.test(text);

  // Lines that are indented or in columns, such as code. A paragraph would lose that. Prose
  // breaks its lines with `<br>` too, where one space more is no indentation.
  const hasLayout = (text) =>
    /[\n\f]/.test(text) &&
    (/(?:\n[ \t]|(?:^|\f)\0*(?: {2}|\t))[ \t]*[^\s\0]/.test(text) || inColumns(text));

  const cellMarkdown = (cell) =>
    writeInline([cell], {})
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\|/g, '\\|');

  function table(node) {
    const {rows} = model.gridOf(node, cellMarkdown);
    if (!rows.length) return '';
    // A table of one unnamed column holds a page's layout.
    if (rows[0].length < 2 && !node.querySelector('th'))
      return [...node.rows]
        .flatMap((row) => [...row.cells])
        .flatMap((cell) => blocks([...cell.childNodes]))
        .join('\n\n');
    return model.canonicalTable(rows, []);
  }

  function checkboxOf(item) {
    const box = item.querySelector('input[type=checkbox], [role=checkbox]');
    const own = box?.closest('li') === item ? box : item.matches('[role=checkbox]') ? item : null;
    if (!own) return '';
    const done = own.hasAttribute('checked') || own.getAttribute('aria-checked') === 'true';
    return done ? '[x] ' : '[ ] ';
  }

  // Markdown numbers items from 0 to 999999999.
  function numberIn(node, name) {
    const value = /^\s*(\d{1,9})\s*$/.exec(node.getAttribute(name) || '');
    return value && Number(value[1]);
  }

  function list(node, marks) {
    const ordered = node.tagName === 'OL';
    const step = node.hasAttribute('reversed') ? -1 : 1;
    const count = [...node.children].filter(({tagName}) => tagName === 'LI').length;
    let number = numberIn(node, 'start') ?? (step < 0 ? count : 1);
    // Markdown counts on from a list's first number, so a jump starts a list of its own, which
    // the other sign after the number does. The last one has the usual sign, to type on from.
    let run = 0;
    const items = [];
    for (const child of node.children) {
      // Some programs put a nested list beside its item, not in it.
      if (/^[OU]L$/.test(child.tagName)) {
        const nested = list(child, marks);
        if (items.length) items.at(-1).rest.push(nested);
        else items.push({number, run, lead: '', rest: [nested]});
        continue;
      }
      if (ignored.has(child.tagName)) continue;
      const parts = blocks([...child.childNodes], marksOf(child, marks));
      const next = numberIn(child, 'value') ?? number;
      if (items.length && (next !== number || step < 0)) run++;
      number = next;
      const text = /^(?:[-+*]|\d+[.)]) |^```/.test(parts[0] || '') ? '' : parts.shift() || '';
      items.push({
        number,
        run,
        lead: checkboxOf(child) + text,
        rest: parts,
      });
      number += step;
    }
    return items
      .map(({number: at, run: own, lead, rest}) => {
        const marker = ordered ? `${at}${(run - own) % 2 ? ')' : '.'} ` : '- ';
        const text = [lead, ...rest].filter(Boolean).join('\n');
        return indent(marker + text, ' '.repeat(marker.length));
      })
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
      const kept = laidOut(inline, marks);
      if (hasLayout(kept)) {
        result.push(fenced(inline.map(linesOf).join('')));
        inline = [];
        return;
      }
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

  const unwritable = (node) =>
    /^\s*-\s*0*[1-9]|^\s*\d{10}/.test(
      node.getAttribute(node.tagName === 'OL' ? 'start' : 'value') || '',
    );

  // Whether text that is marked up line by line, or as one piece, has a layout.
  function indented(body, first) {
    if (hasLayout(laidOut([...body.childNodes], {}))) return true;
    if (keptSpace[first?.style?.whiteSpace] !== 'all') return false;
    const lines = [...first.querySelectorAll('div, p')].map((line) =>
      line.textContent.replaceAll('\u00a0', ' '),
    );
    return lines.some((line) => /^(?: {2,}|\t)\s*\S/.test(line) || inColumns(line));
  }

  // Markdown for formatted text, or null when it says no more than its plain text:
  // the copy is Vylk's own, comes from a code editor, or has no formatting. Also null when the
  // plain text says more: it has the layout or the numbers that Markdown has no form for.
  // `always` is for a clipboard without plain text.
  function toMarkdown(document, html, always = false) {
    if (!html || html.includes(ownCopy)) return null;
    const {body} = new document.defaultView.DOMParser().parseFromString(html, 'text/html');
    const first = body.querySelector(':not(meta, style)');
    if (!always && (first?.style?.whiteSpace === 'pre' || first?.tagName === 'PRE')) return null;
    const structured = body.querySelector(
      'h1, h2, h3, h4, h5, h6, li, blockquote, pre, table, hr, img[src]',
    );
    const nodes = [...body.childNodes];
    if (!always && !structured && indented(body, first)) return null;
    if (!always && [...body.querySelectorAll('ol[start], ol > li[value]')].some(unwritable))
      return null;
    const result = blocks(nodes);
    const formatted =
      structured ||
      [...body.querySelectorAll('*')].some((node) => {
        const marks = marksOf(node, {});
        return nesting.some((key) => marks[key]);
      }) ||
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
  // the tags Rich draws.
  function toHTML(document, markdown, code) {
    if (code) return `<pre ${ownCopy}><code>${escapeHTML(markdown)}</code></pre>`;
    const {Marked} = global.marked || {};
    if (!Marked) return '';
    const allowed = /^<(\/?)(u|kbd|mark|sub|sup|details|summary)\b[^>]*>/i;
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
      if (!links.safeHref(link.getAttribute('href'))) link.removeAttribute('href');
    // A file of the note is not reachable from outside it.
    for (const image of body.querySelectorAll('img'))
      if (!/^https?:/i.test(image.getAttribute('src'))) image.replaceWith(image.alt);
    return `<div ${ownCopy}>${body.innerHTML.trim()}</div>`;
  }

  global.VylkZenClipboard = {
    cellMarkdown,
    toHTML,
    toMarkdown,
  };
})(typeof window !== 'undefined' ? window : globalThis);
