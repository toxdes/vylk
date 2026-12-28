(function (global) {
  'use strict';

  const heading = /^( {0,3})(#{1,6})[ \t]+/;
  // `>` alone is a quoted blank line; `>text` without a space stays text, as it
  // always has in this editor. Callout separator lines need the empty form.
  // One optional space belongs to the quote marker; further spaces are the
  // quoted content, so an indented list inside a callout keeps its indent.
  const quote = /^ {0,3}>(?:[ \t>]|$)/;
  const quotePrefix = /^(?: {0,3}>(?=[ \t>]|$)[ \t]?)+/;
  const bullet = /^([ \t]*)([-+*])[ \t]+/;
  const ordered = /^([ \t]*)(\d{1,9})[.)][ \t]+/;
  const todo = /^([ \t]*)(?:[-+*][ \t]+)?\[([ xX]?)\](?:[ \t]+|$)/;
  const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
  const fenceMarker = (line) => line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1] || null;
  const rule = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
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
    if (backward ? offset <= 0 : offset >= text.length) return backward ? 0 : text.length;
    const {index, segment} = graphemes.segment(text).containing(backward ? offset - 1 : offset);
    return backward ? index : index + segment.length;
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
  // quote does. In a list item a fence is set in to the item's text, at `column`, and ends
  // with the item. `next` is the open-fence state handed to the following line.
  function fenceState(text, previous, context = null) {
    const depth = quoteDepth(text);
    const left = previous?.column && text.trim() && indentation(text) < previous.column;
    if (previous && !left && (previous.depth === 0 || depth >= previous.depth)) {
      const {language, column} = previous;
      const body = text.slice(fencePrefix(text, previous).length);
      const closing = body.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
      if (
        closing?.[0] === previous.marker[0] &&
        closing.length >= previous.marker.length &&
        depth === previous.depth
      )
        return {kind: 'close', next: null, language, depth, column};
      return {kind: 'inside', next: previous, language, depth: previous.depth, column};
    }
    if (!text.includes('```') && !text.includes('~~~')) return noFence;
    const items = depth ? noItems : openItems(context?.items || noItems, indentation(text));
    let column = items.at(-1)?.content || 0;
    let match = text.slice(fencePrefix(text, {depth, column}).length).match(fence);
    // The marker of an item can stand on the same line. That line stays an item.
    const marker = !match && !depth && text.match(itemMarker)?.[0];
    if (marker) {
      column = columns(marker);
      match = text.slice(marker.length).match(fence);
    }
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) return noFence;
    const language = match[2].trim() || 'Plaintext';
    const next = {marker: match[1], depth, language, column};
    return {kind: 'open', language, next, item: Boolean(marker)};
  }

  const noFence = Object.freeze({kind: 'none', next: null});
  const itemMarker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?=[`~])/;

  // What keeps a line of code in its quote or list item. It is hidden, like the marker.
  function fencePrefix(text, {depth, column}) {
    if (depth) return quotePrefixAtDepth(text, depth);
    return column ? leadingColumns(text, column) : '';
  }

  // The same for a new line of that code.
  const codePrefix = ({depth, column}) => '> '.repeat(depth) || ' '.repeat(column);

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
    if (previous?.quotes) return null;
    const marker = calloutMarkerMatch(text);
    if (!marker) return null;
    if (!(typeof nextText === 'string' && quote.test(nextText))) return null;
    return {anchor: index, kind: marker.kind, header: true};
  }

  // The width of a line's indentation, or of any text from `from`, with
  // Markdown's tab stops of four.
  function columns(text, from = 0) {
    let column = from;
    for (const character of text) column += character === '\t' ? 4 - (column % 4) : 1;
    return column;
  }

  const indentation = (text) => columns(text.match(/^[ \t]*/)[0]);

  // The indentation of `text`, up to `width` columns.
  function leadingColumns(text, width) {
    let end = 0;
    while (/[ \t]/.test(text[end] || '') && columns(text.slice(0, end + 1)) <= width) end++;
    return text.slice(0, end);
  }

  // Where a list item's marker and text start. A box belongs to the text, and a
  // `[ ]` without a dash counts as if it had one.
  function itemColumns(source) {
    const marker = source.match(/^([ \t]*)(?:([-+*]|\d{1,9}[.)])([ \t]*))?/);
    const indent = columns(marker[1]);
    if (!marker[2]) return {indent, content: indent + 2};
    const after = indent + marker[2].length;
    const content = columns(marker[3], after);
    const empty = !source.slice(marker[0].length).trim();
    return {indent, content: empty || content - after > 4 ? after + 1 : content};
  }

  // The list items, outermost first, that still hold a line starting at `column`.
  // As in Markdown, a line belongs to an item when it reaches the item's text.
  function openItems(items, column) {
    let count = items.length;
    while (count && items[count - 1].content > column) count--;
    return count === items.length ? items : items.slice(0, count);
  }

  const noItems = [];

  function listItem(type, tag, source, prefix, context, extra = null) {
    const own = itemColumns(source);
    const outer = openItems(context?.items || noItems, own.indent);
    return {
      type,
      tag,
      ...extra,
      indent: outer.length,
      items: [...outer, own],
      prefix,
      body: source.slice(prefix.length),
    };
  }

  // The items open after a line that is not itself an item.
  function itemsAfter(source, block, fence, context) {
    const items = context?.items || noItems;
    if (!items.length || block.type === 'blank' || block.type === 'continuation') return items;
    if (fence.kind === 'inside' || fence.kind === 'close') return items;
    // The next line of a paragraph stays in its item, however it is indented.
    if (block.type === 'paragraph' && context.type === 'paragraph') return items;
    return openItems(items, indentation(source));
  }

  // The part of the open items a later line's block depends on.
  function itemsKey(block) {
    const key = (items) =>
      items ? items.map((item) => `${item.indent}:${item.content}`).join() : '';
    return `${key(block?.items)}/${key(block?.innerItems)}`;
  }

  // Whether a list marker is part of the text above it. As in Markdown, that is a number
  // other than 1 ("in" / "1986. A good year"), or any marker set in by four columns more.
  function markerInText(source, context) {
    if (context?.type !== 'paragraph' && !continuable(context)) return false;
    // A list right below a quote is not in it.
    const quoted = (context.owner || context).type === 'quote';
    const items = context.items || noItems;
    const column = indentation(source);
    if (openItems(items, column) !== items) return false;
    const number = quoted ? null : source.match(ordered)?.[2];
    return (number && Number(number) !== 1) || column - (items.at(-1)?.content || 0) > 3;
  }

  // `context` is the previous line's block; it decides lazy continuations and
  // how deep a list item nests.
  function describeBase(source, fence, context = null) {
    if (fence.kind === 'open' && !fence.item)
      return {
        type: 'code',
        tag: 'pre',
        prefix: source,
        body: '',
        language: fence.language,
        opener: true,
      };
    if (fence.kind === 'inside') {
      const prefix = fencePrefix(source, fence);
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
    const dash = check ? null : source.match(bullet);
    const number = check || dash ? null : source.match(ordered);
    const marker = check || dash || number;
    if (marker && !markerInText(source, context)) {
      const type = check ? 'todo' : dash ? 'bullet' : 'ordered';
      const extra = check && {checked: /[xX]/.test(check[2])};
      return listItem(type, 'li', source, marker[0], context, extra);
    }
    const prefix = source.match(quotePrefix)?.[0];
    if (prefix) {
      const depth = quoteDepth(prefix);
      const body = source.slice(prefix.length);
      // A quoted list nests and continues by the lines before it in the quote.
      const above = context?.type === 'continuation' ? context.owner : context;
      const before = above?.type === 'quote' ? above : null;
      const inside = (level) =>
        before?.quotes === level
          ? {
              type: before.textOpen ? 'paragraph' : 'blank',
              ...before.inner,
              items: before.innerItems,
            }
          : null;
      let level = depth;
      let inner = describe(body, {kind: 'none'}, inside(level));
      // Plain text right below the text of a deeper quote continues it.
      const plain = ({type}) => type === 'paragraph' || type === 'continuation';
      if (before?.quotes > depth && continuable(before) && plain(inner)) {
        const lazy = describe(body, {kind: 'none'}, inside(before.quotes));
        if (plain(lazy)) {
          level = before.quotes;
          inner = lazy;
        }
      }
      const quoted = isList(inner.type) || ['continuation', 'heading'].includes(inner.type);
      const block = {type: 'quote', tag: 'blockquote', quotes: level, prefix, body};
      block.inner = quoted ? inner : null;
      block.textOpen = (plain(inner) || isList(inner.type)) && Boolean(inner.body.trim());
      if (inner.items) block.innerItems = inner.items;
      return block;
    }
    // Only a line break just typed in an item leaves exactly the item's
    // indentation; it is the item's next line, still empty.
    const pending =
      source && continuable(context) && indentation(source) === context.items?.at(-1).content;
    if (!source.trim() && !pending) return {type: 'blank', tag: 'p', prefix: '', body: source};
    // A plain line directly after a list item or quote is a lazy continuation,
    // as the preview renders it. Shift+Enter writes exactly this shape.
    if (
      continuable(context) ||
      (awaitsText(context) && indentation(source) >= context.items.at(-1).content)
    ) {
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
    // After a blank line, text set in to an item is one more paragraph of that item.
    const items = context?.items || noItems;
    const within = (
      context?.type === 'paragraph' ? items : openItems(items, indentation(source))
    ).at(-1);
    const inset = within ? leadingColumns(source, within.content) : '';
    return {type: 'paragraph', tag: 'p', prefix: inset, body: source.slice(inset.length)};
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
      const prefix = fencePrefix(source, fence);
      block = {type: 'math', tag: 'div', prefix, body: source.slice(prefix.length), math};
    } else if (math?.role === 'close')
      block = {type: 'math-close', tag: 'div', prefix: source, body: '', math};
    else block = describeBase(source, fence, context);
    // Ordinary lines keep the shared state out of the block shape; only lines
    // that actually sit in a section or callout carry the extra property.
    if (details && (details.depth || details.hidden || details.anchor >= 0 || details.firstBody))
      block.details = details;
    if (callout && !callout.header) block.callout = callout;
    // Code and formulas in a quote are drawn in it.
    const quotes = fence.depth || fence.next?.depth;
    if (quotes) block.quotes = quotes;
    // An item that starts with code has no text for a later line to continue.
    if (fence.item) block.code = true;
    if (!isList(block.type)) {
      const items = itemsAfter(source, block, fence, context);
      if (items.length) block.items = items;
    }
    return block;
  }

  // The lines that a line's sections, callout, table and formula start at.
  function placesKey({details, callout, table, math}) {
    let key = `${callout?.anchor ?? ''}/${table?.anchor ?? ''}/${math?.anchor ?? ''}`;
    if (!details || details === noDetails) return key;
    key += `/${details.anchor}:${details.summaryLine}`;
    for (const {line, summary, open} of details.stack) key += `/${line}:${summary}:${open}`;
    return key;
  }

  // Moves the line numbers a line holds, for lines that moved by `by` from line
  // `from` on. Lines of one group share their state, so each is moved once.
  function lineShift(from, by) {
    const done = new Set();
    const shift = (state, keys) => {
      if (!state || done.has(state)) return;
      done.add(state);
      for (const key of keys) if (state[key] >= from) state[key] += by;
    };
    return ({details, callout, table, math}) => {
      shift(callout, ['anchor']);
      shift(table, ['anchor']);
      shift(math, ['anchor']);
      shift(details, ['anchor', 'summaryLine', 'collapsedSummary']);
      for (const entry of details?.stack || []) shift(entry, ['line', 'summary']);
    };
  }

  // As in GFM, a table cannot interrupt the text of a list item or quote from
  // outside it: such a row continues that text. Indented into the item, it can.
  function tableState(text, fence, previous = null, index = 0, nextText = null, context = null) {
    const state = tableModel.state(text, fence, previous, index, nextText);
    if (!state || previous || !continuable(context)) return state;
    const owner = context.type === 'continuation' ? context.owner : context;
    if (owner.type === 'quote') return null;
    const marker = owner.prefix.match(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/)?.[0].length ?? 0;
    return text.match(/^ */)[0].length < marker ? null : state;
  }

  // A fence whose info string is `math` is a math block: the opener, every body
  // line and the closer carry the same anchor so grouping can rebuild one box.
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

  function isList(type) {
    return type === 'bullet' || type === 'ordered' || type === 'todo';
  }

  // The height a blank source line takes in the Rich view, following Preview's
  // rhythm: one block gap between blocks and a wider one before a top-level
  // heading. A heading's own line box is its gap after. Every later blank in a
  // run is an empty line of its own.
  function blankGap(previous, next) {
    if (next?.type === 'heading') return next.level <= 2 ? 'heading' : 'block';
    if (previous?.type === 'heading' || previous?.type === 'details-summary') return 'none';
    if (next?.type === 'details-close' || next?.type === 'details-summary') return 'none';
    return 'block';
  }

  // Whether a plain line after `block` continues it. A paragraph must be
  // separated from a list or quote by a blank line to stand on its own.
  function continuable(block) {
    const owner = block?.type === 'continuation' ? block.owner : block;
    if (block?.type === 'quote') return block.textOpen;
    const holds = owner && !block.code && (isList(owner.type) || owner.type === 'quote');
    return Boolean(holds && block.body.trim());
  }

  // Whether `block` is an item, or a line of one, that is still empty. Text at
  // the item's indentation below it is the item's text.
  function awaitsText(block) {
    const owner = block?.type === 'continuation' ? block.owner : block;
    return Boolean(isList(owner?.type) && !block.body.trim());
  }

  const leading = (prefix) => prefix.match(/^[ \t]*/)[0];

  // The marks of the quotes a line is in, set in as they are there.
  const quoteMarks = ({quotes, prefix}) => (quotes ? leading(prefix) + '> '.repeat(quotes) : '');

  // The syntax of an item like `block` with nothing in it: same place, same
  // marker, and an open box.
  function emptyItem(block) {
    if (block.type === 'todo')
      return `${leading(block.prefix)}${block.prefix.trim()[0] === '[' ? '-' : block.prefix.trim()[0]} [ ] `;
    return `${leading(block.prefix)}${block.prefix.trim()} `;
  }

  // Enter continues a list, quote, or code block by inserting the same prefix
  // into the new source line. Headings, dividers, and plain lines end.
  function continuation(block) {
    if (block.type === 'continuation') return continuation(block.owner);
    if (block.type === 'code') return '';
    if (block.type === 'quote')
      return quoteMarks(block) + (block.inner ? continuation(block.inner) : '');
    if (!isList(block.type)) return '';
    const prefix = emptyItem(block);
    return block.type === 'ordered'
      ? prefix.replace(/\d+/, (number) => Number.parseInt(number, 10) + 1)
      : prefix;
  }

  // The source of a line break inside a block: the next line starts with what
  // keeps it in the same item or quote.
  function lineBreak(block) {
    if (block.type === 'paragraph') return `\n${block.prefix}`;
    const quoted = block.type === 'quote';
    const items = quoted ? block.inner && block.innerItems : block.items;
    const inItem = quoted || isList((block.owner || block).type);
    const indent = inItem && items?.length ? ' '.repeat(items.at(-1).content) : '';
    return `\n${quoteMarks(block.owner || block)}${indent}`;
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
      if (inserted === '-') return {source: `---\n\n${after}`, caret: 5, divider: true};
      const block = blockSource('code', after);
      return {source: block.source, caret: block.bodyStart, fence: true};
    }
    if (inserted === '-' && /^ {0,3}\|--$/.test(next)) {
      const table = tableInsertion('', after);
      return {source: table.source, caret: table.caret, table: true};
    }
    if (inserted === '$' && !after.trim()) {
      const formatted = /^ {0,3}\$\$(.+)\$\$[ \t]*$/.exec(next);
      if (formatted) {
        const block = blockSource('math', formatted[1].trim());
        return {source: block.source, caret: block.bodyStart};
      }
    }
    return null;
  }

  // The kind of block a marker typed at the start of one asks for, with the key that ends
  // it: `]` for a box and a space for the rest.
  function typedKind(typed, key) {
    if (key === ']') return /^\[[ xX]?\]$/.test(typed) ? 'todo' : null;
    if (key !== ' ') return null;
    if (/^#{1,6}$/.test(typed)) return 'heading';
    if (/^\d{1,9}[.)]$/.test(typed)) return 'ordered';
    return {'-': 'bullet', '*': 'bullet', '+': 'bullet', '>': 'quote'}[typed] || null;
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

  // Names that set a code block's language when typed after its backticks.
  const languages = new Set(
    (
      'bash c c# c++ clojure cmake cpp cs csharp css csv dart diff dockerfile elixir elm erlang ' +
      'fish go golang graphql groovy haskell hcl html ini java javascript js json jsonc jsx julia ' +
      'kotlin kt latex less lua makefile markdown md nginx nix objc ocaml perl php plaintext ' +
      'powershell proto ps1 py python r rb rs ruby rust sass scala scss sh shell sql svelte swift ' +
      'tex toml ts tsx txt typescript vim vue xml yaml yml zig zsh'
    ).split(' '),
  );
  const isLanguage = (name) => languages.has(name);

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

  // Listed A to Z. Commands without a Zen DOM model stay visible but disabled,
  // marked Soon; placeholder Markdown would falsely present them as working
  // insertions. `hidden` rows appear only in search results.
  const slashItemList = [
    {
      label: 'Heading 1',
      match: 'heading h1',
      icon: 'h1',
      block: 'heading-1',
    },
    {
      label: 'Heading 2',
      match: 'heading h2',
      icon: 'h2',
      block: 'heading-2',
    },
    {
      label: 'Heading 3',
      match: 'heading h3',
      icon: 'h3',
      block: 'heading-3',
    },
    {
      label: 'Heading 4',
      match: 'heading h4',
      icon: 'h4',
      block: 'heading-4',
      hidden: true,
    },
    {
      label: 'Bulleted list',
      match: 'bulleted list unordered ul bullets',
      icon: 'list',
      block: 'bullet',
    },
    {
      label: 'Numbered list',
      match: 'numbered list ordered ol',
      icon: 'list-ordered',
      block: 'ordered',
    },
    {
      label: 'Checklist',
      match: 'todo check checklist task list',
      icon: 'check-square',
      block: 'todo',
    },
    {label: 'Insert media…', match: 'insert media', icon: 'image'},
    {
      label: 'Attach files…',
      match: 'attach files upload image photo picture video audio',
      icon: 'cloud-upload',
      action: 'attach-files',
    },
    {
      label: 'Quote',
      match: 'quote blockquote',
      icon: 'quote',
      block: 'quote',
    },
    {
      label: 'Callout',
      match: 'callout note tip important warning caution',
      icon: 'info-circle',
      block: 'callout',
    },
    {
      label: 'Collapsible section',
      match: 'collapsible section toggle collapse',
      icon: 'chevron-right',
      block: 'collapsible',
    },
    {
      label: 'Code block',
      match: 'code block pre',
      icon: 'code-block',
      block: 'code',
    },
    {label: 'Table', match: 'table grid', icon: 'table', block: 'table'},
    {
      label: 'Divider',
      match: 'divider hr rule horizontal line',
      icon: 'minus',
      block: 'divider',
    },
    {label: 'Date', match: 'date time', icon: 'tag'},
    {label: 'Diagram', match: 'diagram media mermaid', icon: 'image'},
    {
      label: 'LaTeX math block',
      match: 'latex math block quote formula equation',
      icon: 'code',
      block: 'math',
    },
    {label: 'Page', match: 'page table', icon: 'layout-grid', hidden: true},
  ].sort((a, b) => a.label.localeCompare(b.label));

  global.VylkZenDocument = {
    changedRange,
    graphemeBoundary,
    isLanguage,
    FenwickTree,
    describe,
    detailsState,
    calloutState,
    calloutMarker: calloutMarkerMatch,
    calloutTypes,
    calloutType,
    lineShift,
    placesKey,
    tableState,
    mathState,
    fenceState,
    stripQuotePrefixes,
    codePrefix,
    isList,
    blankGap,
    continuable,
    awaitsText,
    continuation,
    emptyItem,
    lineBreak,
    indentation,
    itemsKey,
    inputRule,
    typedKind,
    calloutMarkerMatch,
    blockSource,
    expandCollapsibleFences,
    expandMathFences,
    normalizePastedBlocks,
    slashItems: () => slashItemList,
  };
})(typeof window !== 'undefined' ? window : globalThis);
