(function (global) {
  'use strict';

  const heading = /^( {0,3})(#{1,6})[ \t]+/;
  // `>` alone is a quoted blank line; `>text` without a space stays text, as it
  // always has in this editor. Callout separator lines need the empty form.
  // One optional space belongs to the quote marker; further spaces are the
  // quoted content, so an indented list inside a callout keeps its indent.
  const quote = /^ {0,3}>(?:[ \t]|$)/;
  const bullet = /^([ \t]*)([-+*])[ \t]+/;
  const ordered = /^([ \t]*)(\d{1,9})[.)][ \t]+/;
  const todo = /^([ \t]*)(?:[-+*][ \t]+)?\[([ xX]?)\](?:[ \t]+|$)/;
  const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
  const fenceMarker = (line) => line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1] || null;
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
  const detailsOpen = /^( {0,3})(<details([ \t]+open)?[ \t]*>)[ \t]*$/i;
  const detailsCombined =
    /^( {0,3})(<details([ \t]+open)?[ \t]*>)([ \t]*<summary[ \t]*>)(.*)(<\/summary[ \t]*>[ \t]*)$/i;
  const detailsSummary = /^( {0,3})(<summary[ \t]*>)(.*)(<\/summary[ \t]*>[ \t]*)$/i;
  const detailsClose = /^ {0,3}<\/details[ \t]*>[ \t]*$/i;

  // GitHub alert keywords carry the callout type. The list is exhaustive: vylk
  // has no custom icons or colours, so an unknown keyword stays quote text.
  const {types: calloutTypes, type: calloutType} = global.VylkCalloutTypes;
  const calloutMarker = /^( {0,3}>[ \t]?)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]([ \t]*)$/i;
  const tableModel = global.VylkZenTableModel;

  function calloutMarkerMatch(text) {
    if (!text.includes('[!')) return null;
    const match = calloutMarker.exec(text);
    return match ? {prefix: match[1], kind: match[2].toUpperCase(), suffix: match[3]} : null;
  }

  // Created on first use: constructing a segmenter loads ICU data, which costs launch time.
  let graphemes;
  function changedRange(previous, next) {
    let start = 0;
    while (start < previous.length && start < next.length && previous[start] === next[start])
      start++;
    let end = previous.length;
    let nextEnd = next.length;
    while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
    return {start, end, inserted: next.slice(start, nextEnd)};
  }

  // Visible offsets are UTF-16 units. Grapheme clusters move as one character.
  function graphemeBoundary(text, offset, backward) {
    graphemes ??= global.Intl?.Segmenter
      ? new global.Intl.Segmenter(undefined, {granularity: 'grapheme'})
      : null;
    if (!graphemes) return backward ? Math.max(0, offset - 1) : offset + 1;
    const entries = [...graphemes.segment(text)];
    let result = backward ? 0 : text.length;
    for (const entry of entries) {
      const end = entry.index + entry.segment.length;
      if (backward ? end >= offset : end > offset) {
        result = backward ? entry.index : end;
        break;
      }
    }
    return result;
  }

  class FenwickTree {
    constructor(values) {
      this.values = values.slice();
      this.tree = new Array(values.length + 1).fill(0);
      for (let i = 1; i < this.tree.length; i++) {
        this.tree[i] += values[i - 1];
        const parent = i + (i & -i);
        if (parent < this.tree.length) this.tree[parent] += this.tree[i];
      }
    }

    add(index, delta) {
      this.values[index] = (this.values[index] || 0) + delta;
      for (let cursor = index + 1; cursor < this.tree.length; cursor += cursor & -cursor)
        this.tree[cursor] += delta;
    }

    set(index, value) {
      this.add(index, value - this.values[index]);
    }

    prefix(index) {
      let total = 0;
      for (let cursor = index; cursor > 0; cursor -= cursor & -cursor) total += this.tree[cursor];
      return total;
    }

    locate(offset) {
      let index = 0;
      let total = 0;
      let bit = 1;
      while (bit * 2 < this.tree.length) bit *= 2;
      for (; bit; bit >>= 1) {
        const next = index + bit;
        if (next < this.tree.length && total + this.tree[next] <= offset) {
          index = next;
          total += this.tree[next];
        }
      }
      const line = Math.min(index, this.values.length - 1);
      return {line, offset: offset - total};
    }
  }

  function quoteDepth(text) {
    return (text.match(/^(?: {0,3}>[ \t]?)+/)?.[0].match(/>/g) || []).length;
  }

  function stripQuotePrefixes(text, count = Infinity) {
    let result = text;
    for (let index = 0; index < count; index++) {
      const match = /^ {0,3}>[ \t]?/.exec(result);
      if (!match) break;
      result = result.slice(match[0].length);
    }
    return result;
  }

  function quotePrefixAtDepth(text, depth) {
    return text.slice(0, text.length - stripQuotePrefixes(text, depth).length);
  }

  // Fences stay open across lines until a matching closer at the same quote
  // depth. A top-level fence contains every line until its closer, even one
  // that starts with a quote marker; only a fence inside a quote ends when its
  // quote does. `next` is the open-fence state handed to the following line.
  function fenceState(text, previous) {
    const depth = quoteDepth(text);
    if (previous && (previous.depth === 0 || depth >= previous.depth)) {
      const body = previous.depth ? stripQuotePrefixes(text, previous.depth) : text;
      const closing = body.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
      if (
        closing?.[0] === previous.marker[0] &&
        closing.length >= previous.marker.length &&
        depth === previous.depth
      )
        return {kind: 'close', next: null, language: previous.language, depth};
      return {kind: 'inside', next: previous, language: previous.language, depth: previous.depth};
    }
    const body = stripQuotePrefixes(text);
    const match = body.match(fence);
    if (!match || (match[1][0] === '`' && match[2].includes('`')))
      return {kind: 'none', next: null};
    const language = match[2].trim() || 'Plaintext';
    return {kind: 'open', language, next: {marker: match[1], depth, language}};
  }

  // Most lines carry no section markup. Returning one shared state keeps the
  // hot refresh path free of regex work and allocations.
  const noDetails = Object.freeze({
    stack: [],
    kind: 'none',
    open: false,
    depth: 0,
    hidden: false,
    anchor: -1,
    summaryLine: -1,
    collapsedSummary: -1,
    firstBody: false,
  });

  // `<details>` sections are structural only when a `<summary>` line follows the
  // opener (or shares its line). The next line is passed in because an opener
  // without a summary is ordinary text, never a half-built section.
  function detailsState(text, fence, previous, index = 0, nextText = null) {
    const stack = previous?.stack || [];
    if (!stack.length && !text.includes('<')) return noDetails;
    const section = stack.at(-1) || null;
    const trailing = stack.slice(0, -1);
    const hidden = (entries) => entries.some((entry) => !entry.open);
    const collapsed = (entries) => entries.find((entry) => !entry.open)?.summary ?? -1;
    const plain = (kind, entries, values = {}) => ({
      stack: entries,
      kind,
      open: section?.open ?? false,
      depth: entries.length,
      hidden: hidden(entries),
      anchor: section?.line ?? -1,
      summaryLine: section?.summary ?? -1,
      collapsedSummary: collapsed(entries),
      firstBody: kind === 'none' && section?.summary >= 0 && index === section.summary + 1,
      ...values,
    });
    if (fence && fence.kind !== 'none') return plain('none', stack);
    if (detailsClose.test(text) && stack.length) {
      const entry = stack.at(-1);
      return {
        ...plain('close', trailing, {hidden: true}),
        open: entry.open,
        anchor: entry.line,
        summaryLine: entry.summary,
      };
    }
    const combined = detailsCombined.exec(text);
    const opener = combined ? null : detailsOpen.exec(text);
    if (opener && !(typeof nextText === 'string' && detailsSummary.test(nextText))) {
      const rest = section?.expectSummary
        ? [...stack.slice(0, -1), {...section, expectSummary: false}]
        : stack;
      return plain('none', rest);
    }
    if (combined || opener) {
      const match = combined || opener;
      const open = Boolean(match[3]);
      const entry = {open, line: index, summary: combined ? index : -1, expectSummary: !combined};
      const next = [...stack, entry];
      return {
        stack: next,
        kind: combined ? 'summary' : 'open',
        open,
        depth: stack.length,
        hidden: hidden(stack),
        anchor: index,
        summaryLine: combined ? index : -1,
        collapsedSummary: collapsed(stack),
        combined: Boolean(combined),
        prefix: combined ? match[1] + match[2] + match[4] : '',
        suffix: combined ? match[6] : '',
        title: combined ? match[5] : '',
      };
    }
    const summary = detailsSummary.exec(text);
    if (summary && section?.expectSummary) {
      const next = [...stack.slice(0, -1), {...section, summary: index, expectSummary: false}];
      return {
        ...plain('summary', next, {hidden: hidden(trailing)}),
        open: section.open,
        depth: stack.length - 1,
        anchor: section.line,
        summaryLine: index,
        collapsedSummary: collapsed(trailing),
        prefix: summary[1] + summary[2],
        suffix: summary[4],
        title: summary[3],
        combined: false,
      };
    }
    const next = section?.expectSummary
      ? [...stack.slice(0, -1), {...section, expectSummary: false}]
      : stack;
    return plain('none', next);
  }

  // A callout is a quote block whose first line is an alert marker and whose next
  // line is quoted. The next line is required so a lone marker keeps its text
  // visible and typed markers only become structural once a body line exists.
  function calloutState(text, fence, previous = null, index = 0, nextText = null) {
    const inherited = previous?.callout;
    if (inherited) {
      if (quote.test(text)) return {anchor: inherited.anchor, kind: inherited.kind, header: false};
      if (text.trim() && continuable(previous))
        return {anchor: inherited.anchor, kind: inherited.kind, header: false};
      return null;
    }
    if (fence && fence.kind !== 'none') return null;
    // A marker later in the same quote block is body text, not a second callout.
    if (previous?.type === 'quote' || previous?.type === 'callout') return null;
    const marker = calloutMarkerMatch(text);
    if (!marker) return null;
    if (!(typeof nextText === 'string' && quote.test(nextText))) return null;
    return {anchor: index, kind: marker.kind, header: true};
  }

  // `context` is the previous line's block; it decides lazy continuations.
  function describeBase(source, fence, context = null) {
    if (fence.kind === 'open')
      return {
        type: 'code',
        tag: 'pre',
        prefix: source,
        body: '',
        language: fence.language,
        opener: true,
      };
    if (fence.kind === 'inside') {
      // A fence inside a quote keeps its `> ` prefixes in the source but hides
      // them, like every other quoted line, so the code reads as code.
      const prefix = fence.depth ? quotePrefixAtDepth(source, fence.depth) : '';
      return {
        type: 'code',
        tag: 'pre',
        prefix,
        body: source.slice(prefix.length),
        language: fence.language,
      };
    }
    if (fence.kind === 'close')
      return {
        type: 'code',
        tag: 'pre',
        prefix: source,
        body: '',
        language: fence.language,
        closer: true,
      };
    if (rule.test(source)) return {type: 'divider', tag: 'div', prefix: source, body: ''};
    const hashes = source.match(heading);
    if (hashes)
      return {
        type: 'heading',
        tag: `h${hashes[2].length}`,
        level: hashes[2].length,
        prefix: hashes[0],
        body: source.slice(hashes[0].length),
      };
    const check = source.match(todo);
    if (check)
      return {
        type: 'todo',
        tag: 'li',
        checked: /[xX]/.test(check[2]),
        indent: Math.floor(check[1].replace(/\t/g, '  ').length / 2),
        prefix: check[0],
        body: source.slice(check[0].length),
      };
    const dash = source.match(bullet);
    if (dash)
      return {
        type: 'bullet',
        tag: 'li',
        indent: Math.floor(dash[1].replace(/\t/g, '  ').length / 2),
        prefix: dash[0],
        body: source.slice(dash[0].length),
      };
    const number = source.match(ordered);
    if (number)
      return {
        type: 'ordered',
        tag: 'li',
        indent: Math.floor(number[1].replace(/\t/g, '  ').length / 2),
        prefix: number[0],
        body: source.slice(number[0].length),
      };
    const bar = source.match(quote);
    if (bar) {
      const body = source.slice(bar[0].length);
      const nested = bullet.test(body) || ordered.test(body) || todo.test(body);
      return {
        type: 'quote',
        tag: 'blockquote',
        prefix: bar[0],
        body,
        inner: nested ? describe(body, {kind: 'none'}) : null,
      };
    }
    if (!source.trim()) return {type: 'blank', tag: 'p', prefix: '', body: source};
    // A plain line directly after a list item or quote is a lazy continuation,
    // as the preview renders it. Shift+Enter writes exactly this shape.
    if (continuable(context)) {
      const owner = context.type === 'continuation' ? context.owner : context;
      const indent = source.match(/^[ \t]*/)[0];
      return {
        type: 'continuation',
        tag: 'span',
        prefix: indent,
        body: source.slice(indent.length),
        owner,
      };
    }
    return {type: 'paragraph', tag: 'p', prefix: '', body: source};
  }

  function describe(
    source,
    fence,
    context = null,
    details = null,
    callout = null,
    table = null,
    math = null,
  ) {
    let block;
    if (details?.kind === 'open')
      block = {type: 'details-open', tag: 'div', prefix: source, body: '', open: details.open};
    else if (details?.kind === 'close')
      block = {type: 'details-close', tag: 'div', prefix: source, body: ''};
    else if (details?.kind === 'summary')
      block = {
        type: 'details-summary',
        tag: 'div',
        prefix: details.prefix,
        suffix: details.suffix,
        body: details.title,
        open: details.open,
        combined: details.combined,
      };
    else if (callout?.header)
      block = {type: 'callout', tag: 'div', prefix: source, body: '', callout};
    else if (table) block = {type: 'table', tag: 'tr', prefix: '', body: '', table};
    else if (math?.role === 'open')
      block = {type: 'math-open', tag: 'div', prefix: source, body: '', math};
    else if (math?.role === 'body') {
      const prefix = math.depth ? quotePrefixAtDepth(source, math.depth) : '';
      block = {type: 'math', tag: 'div', prefix, body: source.slice(prefix.length), math};
    } else if (math?.role === 'close')
      block = {type: 'math-close', tag: 'div', prefix: source, body: '', math};
    else block = describeBase(source, fence, context);
    // Ordinary lines keep the shared state out of the block shape; only lines
    // that actually sit in a section or callout carry the extra property.
    if (details && (details.depth || details.hidden || details.anchor >= 0 || details.firstBody))
      block.details = details;
    if (callout && !callout.header) block.callout = callout;
    return block;
  }

  // A line that may start a section; `refresh` has to revisit it when the line
  // after it changes, because that line decides whether the summary exists.
  function isDetailsOpener(text) {
    return detailsOpen.test(text) || detailsCombined.test(text);
  }

  // An alert marker becomes structural only when the line after it is quoted, so
  // editing that line has to revisit the marker too.
  function isCalloutOpener(text) {
    return calloutMarkerMatch(text) !== null;
  }

  function tableState(text, fence, previous = null, index = 0, nextText = null) {
    return tableModel.state(text, fence, previous, index, nextText);
  }

  // A fence whose info string is `math` is a math block: the opener, every body
  // line and the closer carry the same anchor so grouping can rebuild one box.
  // `depth` is the quote depth, whose prefix stays hidden in the Rich source.
  function isMathFence(language) {
    return /^math$/i.test(String(language ?? '').trim());
  }

  function mathState(fence, previous = null, index = 0) {
    if (fence.kind === 'open')
      return isMathFence(fence.language)
        ? {anchor: index, role: 'open', depth: fence.next?.depth || 0}
        : null;
    if (!previous) return null;
    if (fence.kind === 'inside') return {...previous, role: 'body'};
    if (fence.kind === 'close') return {...previous, role: 'close'};
    return null;
  }

  // A header's validity depends on the line after it (the delimiter row), so
  // `refresh` revisits it when that line changes.
  function isTableHeaderCandidate(text) {
    return tableModel.isHeaderCandidate(text);
  }

  function isList(type) {
    return type === 'bullet' || type === 'ordered' || type === 'todo';
  }

  // The height a blank source line takes in the Rich view, following Preview's
  // rhythm: one block gap between blocks and a wider one before a top-level
  // heading. A heading's own line box is its gap after, and later blanks in a
  // run or a section's tags add nothing.
  function blankGap(previous, next, {first = false, afterBlank = false} = {}) {
    if (first) return 'first';
    if (next?.type === 'heading') return next.level <= 2 ? 'heading' : 'block';
    if (afterBlank || previous?.type === 'heading' || previous?.type === 'details-summary')
      return 'none';
    if (next?.type === 'details-close' || next?.type === 'details-summary') return 'none';
    return 'block';
  }

  // Whether a plain line after `block` continues it. A paragraph must be
  // separated from a list or quote by a blank line to stand on its own.
  function continuable(block) {
    const owner = block?.type === 'continuation' ? block.owner : block;
    return Boolean(owner && (isList(owner.type) || owner.type === 'quote') && block.body.trim());
  }

  // Enter continues a list, quote, or code block by inserting the same prefix
  // into the new source line. Headings, dividers, and plain lines end.
  function continuation(block) {
    if (block.type === 'continuation') return continuation(block.owner);
    if (block.type === 'code') return '';
    if (block.type === 'quote') return `> ${block.inner?.prefix || ''}`;
    if (block.type === 'todo') return `${'  '.repeat(block.indent)}- [ ] `;
    if (block.type === 'bullet') return `${'  '.repeat(block.indent)}${block.prefix.trim()} `;
    if (block.type === 'ordered') {
      const start = Number.parseInt(block.prefix, 10) || 1;
      return `${'  '.repeat(block.indent)}${start + 1}. `;
    }
    return '';
  }

  // Indents the list item after `prefixLength`, which is 0 for a plain item and
  // the quote prefix length for an item inside a callout or quote.
  function indentItem(source, prefixLength, item, direction) {
    if (direction < 0 && item.indent === 0) return null;
    const spaces = '  '.repeat(item.indent + direction);
    const rest = source.slice(prefixLength + item.prefix.length);
    const prefix = source.slice(0, prefixLength);
    if (item.type === 'todo') return `${prefix}${spaces}- [${item.checked ? 'x' : ' '}] ${rest}`;
    if (item.type === 'ordered')
      return `${prefix}${spaces}${Number.parseInt(item.prefix, 10) || 1}. ${rest}`;
    return `${prefix}${spaces}${item.prefix.trim()} ${rest}`;
  }

  function indentSource(source, block, direction) {
    if (isList(block.type)) return indentItem(source, 0, block, direction);
    if (isList(block.inner?.type))
      return indentItem(source, block.prefix.length, block.inner, direction);
    return null;
  }

  // Prefix transforms are handled by the renderer. Only rules, fences and
  // checklist canonicalization edit the source. `before` and `after` are the
  // line's text around the caret; a fenced line stays literal.
  function inputRule(before, inserted, after, fenced = false) {
    if (fenced) return null;
    const next = before + inserted;
    if (
      (inserted === '-' && /^ {0,3}-{3}[ \t]*$/.test(next)) ||
      (inserted === '`' && next === '```')
    ) {
      const block = blockSource(inserted === '-' ? 'divider' : 'code', after);
      return {source: block.source, caret: block.bodyStart};
    }
    if (inserted === '-' && /^ {0,3}\|--$/.test(next)) {
      const table = tableInsertion('', after);
      return {source: table.source, caret: table.caret, undo: next + after, table: true};
    }
    if (inserted === '$' && !after.trim()) {
      const formatted = /^ {0,3}\$\$(.+)\$\$[ \t]*$/.exec(next);
      if (formatted) {
        const block = blockSource('math', formatted[1].trim());
        return {source: block.source, caret: block.bodyStart, undo: next + after};
      }
    }
    if (inserted === ']') {
      const check = next.match(/^([ \t]*)(?:[-+*][ \t]+)?\[([ xX]?)\]$/);
      if (check) {
        const source = `${check[1]}- [${/[xX]/.test(check[2]) ? 'x' : ' '}] `;
        return {source: source + after.replace(/^[ \t]+/, ''), caret: source.length};
      }
    }
    return null;
  }

  // A table is a block, so text around the insertion becomes a paragraph on
  // each side. The table always keeps one blank line after it; a leading blank
  // line is the caller's business because it depends on the previous line.
  function tableInsertion(before, after) {
    const body = before.trimEnd();
    const rest = after.trimStart();
    const table = blockSource('table', '').source;
    const prefix = body ? `${body}\n\n` : '';
    const suffix = `\n${rest ? `\n${rest}` : ''}`;
    return {source: prefix + table + suffix, caret: prefix.length + 2};
  }

  // The Markdown for converting a line's body into a block, and where the body
  // starts in it. Code fences are always closed so following lines stay
  // outside the block, and a divider keeps the body on the line below it.
  function blockSource(kind, body) {
    if (kind === 'code') return {source: `\`\`\`\n${body}\n\`\`\``, bodyStart: 4};
    if (kind === 'divider') return {source: `---\n${body}`, bodyStart: 4};
    if (kind === 'collapsible') {
      const prefix = '<details open>\n<summary>';
      return {
        source: `${prefix}${body}</summary>\n\n</details>`,
        bodyStart: prefix.length,
      };
    }
    if (kind === 'callout') {
      const prefix = '> [!NOTE]\n> ';
      return {source: prefix + body, bodyStart: prefix.length};
    }
    if (kind === 'table') {
      const source = tableModel.canonicalTable([
        [body, ''],
        ['', ''],
        ['', ''],
      ]);
      return {source, bodyStart: 2};
    }
    if (kind === 'math') {
      const prefix = '```math\n';
      return {source: `${prefix}${body}\n\`\`\``, bodyStart: prefix.length};
    }
    const prefix = blockPrefixes[kind];
    return prefix === undefined ? null : {source: prefix + body, bodyStart: prefix.length};
  }

  const blockPrefixes = {
    paragraph: '',
    'heading-1': '# ',
    'heading-2': '## ',
    'heading-3': '### ',
    'heading-4': '#### ',
    bullet: '- ',
    ordered: '1. ',
    todo: '- [ ] ',
    quote: '> ',
  };

  // Some editors copy a section as `+++ Title` … `+++`. Converting before insertion
  // keeps the pasted body editable. Fences inside the pasted text stay literal.
  function expandCollapsibleFences(text) {
    if (!text.includes('+++')) return text;
    const output = [];
    let fence = null;
    let depth = 0;
    for (const line of text.split('\n')) {
      const marker = fenceMarker(line);
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
        output.push(line);
        continue;
      }
      if (marker) {
        fence = marker;
        output.push(line);
        continue;
      }
      const opener = line.match(/^ {0,3}\+\+\+[ \t]+(.*?)[ \t]*$/);
      if (opener) {
        output.push('<details open>', `<summary>${opener[1]}</summary>`);
        depth++;
        continue;
      }
      if (depth && /^ {0,3}\+\+\+[ \t]*$/.test(line)) {
        output.push('</details>');
        depth--;
        continue;
      }
      output.push(line);
    }
    while (depth--) output.push('</details>');
    return output.join('\n');
  }

  // Pasted blocks Preview renders but Rich has no line form for take the form
  // Rich shows: a setext heading becomes a `#` heading and indented code a
  // fenced block. Only top-level blocks change, and only when the lexer's
  // tokens rebuild the text exactly.
  function normalizePastedBlocks(text) {
    const lexer = global.marked?.lexer;
    if (typeof lexer !== 'function' || !/\n(?:[=-]+[ \t]*(?:\n|$)| {4}|\t)|^(?: {4}|\t)/.test(text))
      return text;
    const tokens = lexer(text, {gfm: true});
    if (tokens.map((token) => token.raw).join('') !== text) return text;
    return tokens
      .map((token) => {
        const tail = token.raw.match(/\n*$/)[0];
        if (token.type === 'heading' && !/^ {0,3}#/.test(token.raw))
          return `${'#'.repeat(token.depth)} ${token.text.replace(/\s*\n\s*/g, ' ')}${tail}`;
        if (token.type === 'code' && token.codeBlockStyle === 'indented') {
          const fence = '`'.repeat(
            Math.max(3, ...(token.text.match(/`+/g) || []).map((run) => run.length + 1)),
          );
          return `${fence}\n${token.text}\n${fence}${tail}`;
        }
        return token.raw;
      })
      .join('');
  }

  // `$$ … $$` is a second spelling for the same block, accepted only on paste
  // and on typing. Only whole lines convert, so no inline math appears. Code
  // fences are opaque and an unclosed `$$` stays literal text.
  function expandMathFences(text) {
    if (!text.includes('$$')) return text;
    const lines = text.split('\n');
    const output = [];
    let fence = null;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const marker = fenceMarker(line);
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
        output.push(line);
        continue;
      }
      if (marker) {
        fence = marker;
        output.push(line);
        continue;
      }
      const single = /^ {0,3}\$\$(.+)\$\$[ \t]*$/.exec(line);
      if (single) {
        output.push('```math', single[1].trim(), '```');
        continue;
      }
      if (!/^ {0,3}\$\$[ \t]*$/.test(line)) {
        output.push(line);
        continue;
      }
      let end = index + 1;
      while (end < lines.length && !/^ {0,3}\$\$[ \t]*$/.test(lines[end])) {
        if (/^ {0,3}(`{3,}|~{3,})/.test(lines[end])) break;
        end++;
      }
      if (end >= lines.length || !/^ {0,3}\$\$[ \t]*$/.test(lines[end])) {
        output.push(line);
        continue;
      }
      const body = lines.slice(index + 1, end);
      while (body.length && !body[0].trim()) body.shift();
      while (body.length && !body.at(-1).trim()) body.pop();
      output.push('```math', ...body, '```');
      index = end;
    }
    return output.join('\n');
  }

  // Commands without a Zen DOM model stay visible but disabled; placeholder
  // Markdown would falsely present them as working insertions. `hidden` rows
  // appear only in search results.
  const slashItemList = [
    {
      label: 'Heading 1',
      shortcut: 'Ctrl Alt 1',
      group: 'headings',
      match: 'heading h1',
      icon: 'h1',
      block: 'heading-1',
    },
    {
      label: 'Heading 2',
      shortcut: 'Ctrl Alt 2',
      group: 'headings',
      match: 'heading h2',
      icon: 'h2',
      block: 'heading-2',
    },
    {
      label: 'Heading 3',
      shortcut: 'Ctrl Alt 3',
      group: 'headings',
      match: 'heading h3',
      icon: 'h3',
      block: 'heading-3',
    },
    {
      label: 'Heading 4',
      group: 'headings',
      match: 'heading h4',
      icon: 'h4',
      block: 'heading-4',
      hidden: true,
    },
    {
      label: 'Bulleted list',
      shortcut: 'Ctrl Shift 8',
      group: 'lists',
      match: 'bulleted list unordered',
      icon: 'list',
      block: 'bullet',
    },
    {
      label: 'Numbered list',
      shortcut: 'Ctrl Shift 9',
      group: 'lists',
      match: 'numbered list ordered',
      icon: 'list-ordered',
      block: 'ordered',
    },
    {
      label: 'Checklist',
      shortcut: 'Ctrl Shift 7',
      group: 'lists',
      match: 'todo check checklist task list',
      icon: 'check-square',
      block: 'todo',
    },
    {label: 'Insert media…', group: 'media', match: 'insert media image video', icon: 'image'},
    {label: 'Attach files…', group: 'media', match: 'attach files upload', icon: 'cloud-upload'},
    {
      label: 'Blockquote',
      shortcut: 'Alt Shift .',
      group: 'blocks',
      match: 'quote blockquote',
      icon: 'quote',
      block: 'quote',
    },
    {
      label: 'Callout',
      group: 'blocks',
      match: 'callout note',
      icon: 'info-circle',
      block: 'callout',
    },
    {
      label: 'Collapsible section',
      shortcut: 'Ctrl Shift 6',
      group: 'blocks',
      match: 'collapsible section toggle collapse',
      icon: 'chevron-right',
      block: 'collapsible',
    },
    {
      label: 'Code block',
      shortcut: 'Ctrl Shift \\',
      group: 'blocks',
      match: 'code block pre',
      icon: 'code-block',
      block: 'code',
    },
    {label: 'Table', group: 'blocks', match: 'table grid', icon: 'table', block: 'table'},
    {
      label: 'Divider',
      shortcut: 'Ctrl Shift -',
      group: 'blocks',
      match: 'divider hr rule horizontal',
      icon: 'minus',
      block: 'divider',
    },
    {label: 'Date', group: 'inline', match: 'date time', icon: 'tag'},
    {label: 'Diagram', group: 'blocks', match: 'diagram media mermaid', icon: 'image'},
    {
      label: 'LaTeX math block',
      group: 'blocks',
      match: 'latex math block quote formula equation',
      icon: 'code',
      block: 'math',
    },
    {label: 'Page', group: 'blocks', match: 'page table', icon: 'layout-grid', hidden: true},
  ];

  global.VylkZenDocument = {
    changedRange,
    graphemeBoundary,
    FenwickTree,
    describe,
    detailsState,
    calloutState,
    calloutMarker: calloutMarkerMatch,
    calloutTypes,
    calloutType,
    isDetailsOpener,
    isCalloutOpener,
    tableState,
    isTableHeaderCandidate,
    tableInsertion,
    mathState,
    isMathFence,
    fenceState,
    isList,
    blankGap,
    continuable,
    continuation,
    indentSource,
    inputRule,
    blockSource,
    expandCollapsibleFences,
    expandMathFences,
    normalizePastedBlocks,
    slashItems: () => slashItemList,
  };
})(typeof window !== 'undefined' ? window : globalThis);
