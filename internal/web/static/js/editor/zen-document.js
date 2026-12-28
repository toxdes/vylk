(function (global) {
  'use strict';

  const {
    columns,
    frameOf,
    indentation,
    isList,
    itemsOf,
    leadingColumns,
    noItems,
    noLevels,
    openItems,
    placeOf,
    startBehind,
    textColumn,
  } = global.VylkZenPlaces;

  const heading = /^( {0,3})(#{1,6})[ \t]+/;
  // `>` alone is a quoted blank line; `>text` without a space stays text, as it
  // always has in this editor. Callout separator lines need the empty form.
  // One optional space belongs to the quote marker; further spaces are the
  // quoted content, so an indented list inside a callout keeps its indent.
  const quote = /^ {0,3}>(?:[ \t>]|$)/;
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
  const calloutLine = /^([ \t]*>[ \t]?)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]([ \t]*)$/i;
  const tableModel = global.VylkZenTableModel;

  function calloutMarker(text) {
    if (!text.includes('[!')) return null;
    const match = calloutLine.exec(text);
    return match ? {prefix: match[1], kind: match[2].toUpperCase(), suffix: match[3]} : null;
  }

  // Whether a line shows text that the line below could go on.
  function textLine(line) {
    const own = line.block.type === 'quote' ? line.block.inner || line.block : line.block;
    const text = ['paragraph', 'continuation', 'quote'].includes(own.type) || isList(own.type);
    const shown = own.type === 'todo' || Boolean(own.body.trim());
    return text && line.fence.kind === 'none' && shown;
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
      return plain('close', trailing, {hidden: true});
    }
    const combined = detailsCombined.exec(text);
    const opener = combined ? null : detailsOpen.exec(text);
    // Only the line right below an opener can hold its title.
    const read = section?.expectSummary ? [...trailing, {...section, expectSummary: false}] : stack;
    if (opener && !(typeof nextText === 'string' && detailsSummary.test(nextText)))
      return plain('none', read);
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
      const next = [...trailing, {...section, summary: index, expectSummary: false}];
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
    return plain('none', read);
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
    const marker = calloutMarker(text.slice(outer));
    if (!marker) return null;
    const next = nextText ? startBehind(nextText, [textColumn(levels[0])]) : -1;
    if (next < 0 || !quote.test(nextText.slice(next))) return null;
    return {anchor: index, kind: marker.kind, header: true};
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

  // What a line is. `context` is the block of the line above it, and `state` what `readState`
  // tells of the line.
  function describe(source, fence, context = null, state = {}) {
    const {details, callout, table, math} = state;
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

  // The code, section, callout, table and formula a line is in, from the line above it and the
  // text of the one below.
  function readState(text, previous, index, next = null) {
    const context = previous?.block;
    const fence = fenceState(text, previous?.fence.next, context);
    return {
      fence,
      details: detailsState(text, fence, previous?.details, index, next, context),
      callout: calloutState(text, fence, context, index, next),
      table: tableState(text, fence, previous?.table, index, next, context),
      math: mathState(fence, previous?.math, index),
    };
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
    awaitsText,
    bare,
    blankGap,
    bodyStart,
    calloutMarker,
    calloutState,
    codePrefix,
    contentOf,
    continuable,
    describe,
    detailsState,
    fenceMarker,
    fenceState,
    lineShift,
    mathState,
    placesKey,
    readState,
    tableState,
    textLine,
  };
})(typeof window !== 'undefined' ? window : globalThis);
