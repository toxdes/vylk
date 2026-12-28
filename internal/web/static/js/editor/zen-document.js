(function (global) {
  'use strict';

  const heading = /^( {0,3})(#{1,6})[ \t]+/;
  // `>` alone is a quoted blank line; `>text` without a space stays text, as it
  // always has in this editor. Callout separator lines need the empty form.
  // One optional space belongs to the quote marker; further spaces are the
  // quoted content, so an indented list inside a callout keeps its indent.
  const quote = /^ {0,3}>(?:[ \t>]|$)/;
  const quoteMark = /^ {0,3}>(?=[ \t>]|$)[ \t]?/;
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
  const calloutMarker = /^([ \t]*>[ \t]?)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]([ \t]*)$/i;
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

  const noItems = [];
  const noLevels = [noItems];
  const textColumn = (items) => items.at(-1)?.content || 0;

  // What a line is in. `levels` holds the list items open around it, first in the note and
  // then in each quote it is in. `outer` is where the source starts behind the items of the
  // note, `marks` where it starts behind the last quote mark, and `start` where the line's
  // own source does.
  let lastPlace = {};
  function placeOf(source, context) {
    if (lastPlace.source === source && lastPlace.context === context) return lastPlace;
    let open = context?.levels || noLevels;
    const levels = [];
    let marks = 0;
    let outer = 0;
    for (;;) {
      const rest = source.slice(marks);
      const items = open[levels.length] || noItems;
      const held = rest.trim() ? openItems(items, indentation(rest)) : items;
      const start = marks + leadingColumns(rest, textColumn(held)).length;
      if (!levels.length) outer = start;
      levels.push(held);
      const mark = source.slice(start).match(quoteMark);
      if (!mark) return (lastPlace = {source, context, levels, outer, marks, start});
      // Another item holds another quote.
      if (held !== items) open = levels;
      marks = start + mark[0].length;
    }
  }

  // Where the source of a line starts behind the quotes and items that `columns` tell of,
  // the text columns of the innermost item of each level, or -1 for a line outside them.
  function startBehind(text, contents) {
    let start = 0;
    for (const [level, content] of contents.entries()) {
      if (level) {
        const mark = text.slice(start).match(quoteMark);
        if (!mark) return -1;
        start += mark[0].length;
      }
      const rest = text.slice(start);
      if (rest.trim() && indentation(rest) < content) return -1;
      start += leadingColumns(rest, content).length;
    }
    return start;
  }

  // What a new line starts with to be in those quotes and items.
  const frameOf = (contents) => contents.map((content) => ' '.repeat(content)).join('> ');

  // What a new line starts with to be where `block` is, `quotes` deep, and in the innermost
  // item there or, for a line that starts an item itself, beside it.
  function frame(block, quotes = block.levels.length - 1, inItem = true) {
    const contents = block.levels.slice(0, quotes + 1).map(textColumn);
    if (!inItem) contents[quotes] = 0;
    return frameOf(contents);
  }

  // What a line beside `block` starts with to be in the same quotes and in the item that
  // holds it: the one a line of text is in, or the one around an item. With `out`, a line
  // of text is taken out of its item as well.
  function holder(block, out = false) {
    const own = block.type === 'quote' ? block.inner : block;
    const contents = block.levels.map(textColumn);
    const items = itemsOf(block);
    const empty = block.type === 'blank' || (!own && !block.body.trim());
    if (out || isList(own?.type)) contents[contents.length - 1] = textColumn(items.slice(0, -1));
    else if (empty) contents[contents.length - 1] = block.details?.column || 0;
    return frameOf(contents);
  }

  // How far the text of the innermost item that `frame` tells of is set in.
  const inset = (frame) => frame.length - frame.lastIndexOf('>') - (frame.includes('>') ? 2 : 1);

  // Puts the lines of `source` in the quotes and item that `frame` tells of, and moves the
  // offset `at` in them along. The line of `at` can be empty, and is one to type on.
  function framed(source, at, frame) {
    const row = source.slice(0, at).split('\n').length - 1;
    const rows = source
      .split('\n')
      .map((text, index) => (text || index === row ? frame + text : frame.trimEnd()));
    const before = rows.slice(0, row).reduce((length, text) => length + text.length + 1, 0);
    const column = at - source.lastIndexOf('\n', at - 1) - 1;
    return {source: rows.join('\n'), caret: before + frame.length + column};
  }

  // The source of a line up to its quote mark number `count`.
  function quotePart(text, count) {
    let end = 0;
    for (; count; count--) end += text.slice(end).match(/^[ \t]*>[ \t]?/)?.[0].length || 0;
    return text.slice(0, end);
  }

  // Whether a line shows text that the line below could go on.
  function textLine(line) {
    const own = line.block.type === 'quote' ? line.block.inner || line.block : line.block;
    const text = ['paragraph', 'continuation', 'quote'].includes(own.type) || isList(own.type);
    const shown = own.type === 'todo' || Boolean(own.body.trim());
    return text && line.fence.kind === 'none' && shown;
  }

  // Whether a line has nothing in it but the marks that hold it.
  const emptyRow = ({text, fence, block}) =>
    fence.kind === 'none' && !text.slice(quotePart(text, block.levels.length - 1).length).trim();

  // The source of a line without that quote mark. What is inside keeps its place.
  function unquote(text, count) {
    const outer = quotePart(text, count - 1);
    return outer + text.slice(outer.length).replace(/^([ \t]*)>[ \t]?/, '$1');
  }

  // Fences stay open across lines until a matching closer in the same quotes and list
  // item, which also end them. A fence in neither holds every line until its closer, even
  // one that starts with a quote mark. `next` is the open fence handed to the following line.
  function fenceState(text, previous, context = null) {
    if (previous) {
      const {marker, language, depth, column, contents} = previous;
      const start = startBehind(text, contents);
      if (start >= 0) {
        const closing = text.slice(start).match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
        if (closing?.[0] === marker[0] && closing.length >= marker.length)
          return {kind: 'close', next: null, language, depth, column};
        return {kind: 'inside', next: previous, language, depth, column};
      }
    }
    if (!text.includes('```') && !text.includes('~~~')) return noFence;
    const {levels, start, marks} = placeOf(text, context);
    const contents = levels.map(textColumn);
    let match = text.slice(start).match(fence);
    // The marker of an item can stand on the same line. That line stays an item.
    const marker = !match && text.slice(marks).match(itemMarker)?.[0];
    if (marker) {
      contents[contents.length - 1] = columns(marker);
      match = text.slice(marks + marker.length).match(fence);
    }
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) return noFence;
    const language = match[2].trim() || 'Plaintext';
    const depth = contents.length - 1;
    const next = {marker: match[1], depth, language, column: contents[depth], contents};
    return {kind: 'open', language, next, item: Boolean(marker)};
  }

  const noFence = Object.freeze({kind: 'none', next: null});
  const itemMarker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?=[`~])/;

  // What keeps a line of code in its quote or list item. It is hidden, like the marker.
  const fencePrefix = (text, fence) =>
    text.slice(0, Math.max(0, startBehind(text, fence.next?.contents || [0])));

  // The same for a new line of that code.
  const codePrefix = ({contents}) => frameOf(contents);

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
    column: 0,
  });

  // `<details>` sections are structural only when a `<summary>` line follows the
  // opener (or shares its line). The next line is passed in because an opener
  // without a summary is ordinary text, never a half-built section.
  function detailsState(text, fence, previous, index = 0, nextText = null, context = null) {
    const stack = previous?.stack || [];
    if (!stack.length && !text.includes('<')) return noDetails;
    // In a list item the tags are set in to its text.
    const place = placeOf(text, context);
    const inset = place.marks ? '' : text.slice(0, place.start);
    text = text.slice(inset.length);
    if (inset && nextText)
      nextText = nextText.slice(leadingColumns(nextText, columns(inset)).length);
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
      column: section?.column || 0,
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
      const entry = {
        open,
        line: index,
        summary: combined ? index : -1,
        expectSummary: !combined,
        column: columns(inset),
      };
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
        prefix: combined ? inset + match[1] + match[2] + match[4] : '',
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
        prefix: inset + summary[1] + summary[2],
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
    const {levels, outer} = placeOf(text, previous);
    const together = levels[0] === (previous?.levels?.[0] || levels[0]);
    if (inherited) {
      if (together && levels.length > 1)
        return {anchor: inherited.anchor, kind: inherited.kind, header: false};
      const lazy = continuable(previous) && (!fence || fence.kind === 'none');
      if (
        lazy &&
        ['paragraph', 'continuation'].includes(describeBase(text, noFence, previous).type)
      )
        return {anchor: inherited.anchor, kind: inherited.kind, header: false};
      return null;
    }
    if (fence && fence.kind !== 'none') return null;
    // A marker later in the same quote block is body text, not a second callout.
    if (previous?.quotes && together) return null;
    const marker = calloutMarkerMatch(text.slice(outer));
    if (!marker) return null;
    const next = nextText ? startBehind(nextText, [textColumn(levels[0])]) : -1;
    if (next < 0 || !quote.test(nextText.slice(next))) return null;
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

  function listItem(type, tag, source, prefix, context, extra = null) {
    const own = itemColumns(source);
    const outer = openItems(context?.levels[0] || noItems, own.indent);
    return {
      type,
      tag,
      ...extra,
      indent: outer.length,
      levels: [[...outer, own]],
      prefix,
      body: source.slice(prefix.length),
    };
  }

  // The items open in the innermost quote after a line.
  const itemsOf = (block) => block?.levels?.at(-1) || noItems;

  // Whether an item has nothing on its line. The box of a task is text in Markdown.
  const bare = ({type, body, code}) => type !== 'todo' && !body && !code;

  // The items open after a line that is not itself an item.
  function levelsAfter(source, block, fence, context) {
    const levels = context?.levels || noLevels;
    if (block.type === 'continuation' || ['inside', 'close'].includes(fence.kind)) return levels;
    // The next line of a paragraph stays in its item, however it is indented.
    const text = context?.type === 'paragraph' && context.body.trim();
    if (block.type === 'paragraph' && text) return levels;
    const place = placeOf(source, context).levels;
    // An item without text ends at a blank line.
    return block.type === 'blank' && isList(context?.type) && bare(context)
      ? [itemsOf(context).slice(0, -1)]
      : place;
  }

  // The part of the open items a later line's block depends on.
  function itemsKey(block) {
    const key = (items) => items.map((item) => `${item.indent}:${item.content}`).join();
    return (block?.levels || noLevels).map(key).join('/');
  }

  // Whether two lines are in the same items of the note and of their first `quotes` quotes.
  const sameItems = (a, b, quotes) =>
    a.levels.slice(0, quotes).every((items, level) => {
      const other = b.levels[level];
      return (
        items.length === other?.length &&
        items.every((item, at) => item.content === other[at].content)
      );
    });

  // Whether a list marker is part of the text above it. As in Markdown, that is a number
  // other than 1 ("in" / "1986. A good year"), or any marker set in by four columns more.
  function markerInText(source, context) {
    if (!(context?.type === 'paragraph' && context.body.trim()) && !continuable(context))
      return false;
    // A list right below a quote is not in it.
    const quoted = (context.owner || context).type === 'quote';
    const items = quoted ? context.levels[0] : itemsOf(context);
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
    const place = placeOf(source, context);
    if (place.marks) return describeQuoted(source, context, place);
    const inset = source.slice(0, place.start);
    const own = source.slice(place.start);
    if (rule.test(own)) return {type: 'divider', tag: 'div', prefix: source, body: ''};
    const hashes = own.match(heading);
    if (hashes)
      return {
        type: 'heading',
        tag: `h${hashes[2].length}`,
        level: hashes[2].length,
        prefix: inset + hashes[0],
        body: own.slice(hashes[0].length),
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
    // Only a line just started in an item leaves exactly the item's indentation; it is
    // a line or a paragraph of the item, still empty.
    const pending = source && indentation(source) === itemsOf(context).at(-1)?.content;
    if (!source.trim() && !pending) return {type: 'blank', tag: 'p', prefix: '', body: source};
    // A plain line directly after a list item or quote is a lazy continuation,
    // as the preview renders it. Shift+Enter writes exactly this shape.
    if (
      continuable(context) ||
      (awaitsText(context) && indentation(source) >= textColumn(itemsOf(context)))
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
    const items = levelsAfter(source, {type: 'paragraph'}, fence, context).at(-1);
    const before = leadingColumns(source, textColumn(items));
    return {type: 'paragraph', tag: 'p', prefix: before, body: source.slice(before.length)};
  }

  // A line in quotes. What it is in the innermost one is its `inner` block.
  function describeQuoted(source, context, {levels, marks}) {
    const depth = levels.length - 1;
    const body = source.slice(marks);
    // A quoted list nests and continues by the lines before it in the quote.
    const above = context?.type === 'continuation' ? context.owner : context;
    const same =
      above?.quotes && levels.every((items, at) => at === depth || items === above.levels[at]);
    const before = same ? above : null;
    // What it is after a deeper quote goes on in the items around that quote.
    const inside = (level) => {
      if (!before?.levels[level]) return null;
      const levels = [before.levels[level]];
      if (before.quotes > level) return {type: 'blank', body: '', levels};
      const type = before.textOpen ? 'paragraph' : 'blank';
      return {type, body: before.body, ...before.inner, levels};
    };
    let level = depth;
    let inner = describe(body, noFence, inside(level));
    // Plain text right below the text of a deeper quote continues it.
    const plain = ({type}) => type === 'paragraph' || type === 'continuation';
    if (before?.quotes > depth && continuable(before) && plain(inner)) {
      const lazy = describe(body, noFence, inside(before.quotes));
      if (plain(lazy)) {
        level = before.quotes;
        inner = lazy;
      }
    }
    const outer = (level > depth ? before.levels : levels).slice(0, level);
    const held = {quotes: level, levels: [...outer, itemsOf(inner)]};
    if (inner.type === 'divider') return {...inner, ...held, prefix: source};
    const quoted = !['paragraph', 'blank'].includes(inner.type) || inner.prefix;
    return {
      type: 'quote',
      tag: 'blockquote',
      ...held,
      prefix: source.slice(0, marks),
      body,
      inner: quoted ? inner : null,
      textOpen: (plain(inner) || isList(inner.type)) && Boolean(inner.body.trim()),
    };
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
    // An item that starts with code has no text for a later line to continue.
    if (fence.item) block.code = true;
    block.levels ??= levelsAfter(source, block, fence, context);
    // Code, formulas and tables in a quote are drawn in it.
    const quotes = fence.depth ?? fence.next?.depth ?? (table && block.levels.length - 1);
    if (quotes) block.quotes = quotes;
    if (block.levels[0].length) block.items = block.levels[0];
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
  // outside it: such a row continues that text. In it, or in a quote of its own, it can.
  function tableState(text, fence, previous = null, index = 0, nextText = null, context = null) {
    const {levels, start} = placeOf(text, context);
    const contents = levels.map(textColumn);
    const held = context ? context.levels.map(textColumn) : [0];
    const together = contents.join() === held.join();
    const own = previous && together ? previous : null;
    const deeper = levels.length > held.length;
    const open = continuable(context) || (context?.type === 'paragraph' && context.body.trim());
    if (!own && !together && !deeper && open) return null;
    const next = nextText == null ? -1 : startBehind(nextText, contents);
    const state = tableModel.state(
      text.slice(start),
      fence,
      own,
      index,
      next < 0 ? null : nextText.slice(next),
    );
    if (state) state.inset = start;
    if (start)
      for (const cell of state?.cells || [])
        for (const edge of ['start', 'end', 'segmentStart', 'segmentEnd']) cell[edge] += start;
    return state;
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
    if (['heading', 'details-summary', 'callout'].includes(previous?.type)) return 'none';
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
    if (block.type === 'quote') {
      const inner = block.inner?.type === 'continuation' ? block.inner.owner : block.inner;
      if (!isList(inner?.type)) return frame(block, block.quotes, Boolean(inner));
      return frame(block, block.quotes, false) + continuation(inner);
    }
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
    if (block.type === 'blank') return '\n';
    const {quotes, inner} = block.owner || block;
    return `\n${frame(block, block.levels.length - 1, !quotes || Boolean(block.inner || inner))}`;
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

  // What a line is inside its quote.
  function contentOf(line) {
    const block = line?.block;
    return block?.type === 'quote' ? block.inner || {type: 'paragraph', prefix: ''} : block;
  }

  // Source length of the syntax before a line's inline body.
  function bodyStart(block) {
    return block.prefix.length + (block.inner?.prefix.length || 0);
  }

  global.VylkZenDocument = {
    changedRange,
    graphemeBoundary,
    isLanguage,
    FenwickTree,
    describe,
    contentOf,
    bodyStart,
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
    codePrefix,
    frame,
    holder,
    framed,
    inset,
    itemsOf,
    sameItems,
    placeOf,
    quotePart,
    unquote,
    bare,
    emptyRow,
    textLine,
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
