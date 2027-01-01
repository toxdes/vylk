(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;
  const inline = global.VylkZenInline;
  const groups = global.VylkZenGroups;

  // What `groupLines` reads from a line. While it is unchanged, a
  // re-rendered line can take the old element's place in its container.
  const groupKey = (block) =>
    `${block.type}\u0000${places.itemsKey(block)}\u0000${block.details?.depth || 0}\u0000${
      block.details?.hidden ? 1 : 0
    }\u0000${block.callout?.anchor ?? ''}\u0000${block.callout?.kind || ''}\u0000${
      block.callout?.header ? 1 : 0
    }\u0000${block.table?.anchor ?? ''}\u0000${block.table?.row || ''}\u0000${
      block.table?.columns ?? ''
    }\u0000${block.math?.anchor ?? ''}\u0000${block.math?.role || ''}\u0000${
      block.type === 'ordered' ? block.prefix : ''
    }${block.inner ? `\u0000${groupKey(block.inner)}` : ''}`;

  // Whether the line below `block` goes on with its text, is the text its item waits for, or
  // is a line of the same paragraph.
  function takes(block) {
    if (doc.continuable(block)) return 1;
    if (doc.awaitsText(block)) return 2;
    return block?.type === 'paragraph' && block.body.trim() ? 3 : 0;
  }

  // A CRLF note keeps its `\r` bytes; block grammar sees the line without it.
  function lineSource(text) {
    return text?.endsWith('\r') ? text.slice(0, -1) : text;
  }

  // Lines: what each one is, its element, and which of them show.
  class Lines {
    // A line re-renders when its text, fence state, continuation context or
    // section/callout state changes. The fence state includes the marker and
    // quote depth it passes on, which decide where the fence closes. The details
    // state carries open/hidden/depth, which decide grouping and layout. The
    // callout state carries its kind and header row. Which lines these belong to is
    // compared apart (`doc.placesKey`), because those numbers move with the lines.
    lineSignature(text, {fence, details, callout, table, math}, context) {
      const next = fence.next ? `${fence.next.marker}\u0000${fence.next.contents}` : '';
      const section =
        details && (details.depth || details.hidden || details.anchor >= 0 || details.firstBody)
          ? `${details.kind}\u0000${details.open ? 1 : 0}\u0000${details.depth}\u0000${
              details.hidden ? 1 : 0
            }\u0000${details.firstBody ? 1 : 0}`
          : '';
      const alert = callout ? `${callout.kind}\u0000${callout.header ? 1 : 0}` : '';
      const cells = table
        ? `${table.row}\u0000${table.visualRow}\u0000${table.columns}\u0000${table.aligns.join(
            ',',
          )}\u0000${table.cells.length}`
        : '';
      const above = context?.inner || context;
      const bare = places.isList(above?.type) && doc.bare(above) ? 1 : 0;
      const formula = math ? `${math.role}\u0000${math.depth}` : '';
      return `${text}\u0000${fence.kind}\u0000${fence.language || ''}\u0000${next}\u0000${takes(
        context,
      )}${takes(context?.inner)}${bare}${places.itemsKey(context)}\u0000${section}\u0000${alert}\u0000${cells}\u0000${formula}`;
    }

    // Each source line owns one editable element. Containers that group
    // consecutive lines are assembled separately by `refresh`.
    createLine(text, index, previous, nextText) {
      const source = lineSource(text);
      const state = doc.readState(source, previous, index, lineSource(nextText));
      const block = doc.describe(source, state.fence, previous?.block, state);
      const built = inline.build(text, block);
      const signature = this.lineSignature(text, state, previous?.block);
      const line = {text, index, ...built, block, ...state, signature};
      this.lineOf.set(built.element, line);
      return line;
    }

    renderLine(line, block) {
      const old = line.element;
      const built = inline.build(line.text, block, old);
      if (built.element !== old) old.parentNode?.replaceChild(built.element, old);
      line.element = built.element;
      line.state = built.state;
      line.block = block;
      this.lineOf.set(built.element, line);
    }

    lineAt(node) {
      const element = inline.closest(node, '[data-zen-line]');
      return element && this.element.contains(element) ? this.lineOf.get(element) || null : null;
    }

    // Re-renders lines from `from` until, past `through`, one's signature is
    // unchanged: from there on fence and continuation state agree again.
    // Containers are regrouped around `regroup`, a [first, last] line range,
    // and around each line whose grouping changed.
    refresh({from = 0, through = from, force = false, regroup = null} = {}) {
      // What a line opens (a section, a callout or a table) depends on the line
      // after it, so the line before a change is checked again.
      if (!force && from > 0) from--;
      let [low, high] = force ? [0, this.lines.length - 1] : regroup || [Infinity, -Infinity];
      let previous = this.lines[from - 1] || null;
      let visited = Math.min(from, this.lines.length - 1);
      for (let index = from; index < this.lines.length; index++) {
        visited = index;
        const line = this.lines[index];
        const source = lineSource(line.text);
        const context = previous?.block;
        const state = doc.readState(
          source,
          previous,
          index,
          lineSource(this.lines[index + 1]?.text),
        );
        const signature = this.lineSignature(line.text, state, context);
        previous = line;
        line.fence = state.fence;
        const same = line.signature === signature && doc.placesKey(line) === doc.placesKey(state);
        if (!force && same) {
          if (index >= through) break;
          continue;
        }
        const block = doc.describe(source, state.fence, context, state);
        if (groupKey(block) !== groupKey(line.block)) {
          low = Math.min(low, index);
          high = Math.max(high, index);
        }
        const oldElement = line.element;
        this.renderLine(line, block);
        if (line.element !== oldElement) this.structureVersion++;
        Object.assign(line, state, {signature});
      }
      if (low <= high) groups.regroup(this.element, this.lines, low, high);
      // A changed line can change the gap of the blank line before or after it.
      const gapFrom = Math.max(0, Math.min(from, regroup?.[0] ?? from) - 1);
      const gapTo = Math.min(this.lines.length - 1, Math.max(visited, regroup?.[1] ?? through) + 1);
      if (low <= high) this.structureVersion++;
      this.applyGaps(gapFrom, gapTo);
      // The first and last line of a blank run take their gap from the blocks at
      // both of its ends.
      const blank = (index) => this.spacing(index);
      let top = gapFrom;
      while (blank(top) && blank(top - 1)) top--;
      if (top < gapFrom) this.applyGaps(top, top);
      let bottom = gapTo;
      while (blank(bottom) && blank(bottom + 1)) bottom++;
      if (bottom > gapTo) this.applyGaps(bottom, bottom);
      this.syncSectionPlaceholders();
      this.syncComments();
      // A changed formula body repaints its opener's preview, so the sync window
      // backs up to the opener from any source or closer line in the walk.
      let syncFrom = Math.min(from, regroup?.[0] ?? from);
      while (syncFrom > 0) {
        const type = this.lines[syncFrom]?.block.type;
        if (type !== 'math' && type !== 'math-close') break;
        syncFrom--;
      }
      this.math?.sync(syncFrom, Math.max(visited, regroup?.[1] ?? visited));
      this.chrome?.sync();
    }

    // The first body line of a section names its placeholder while the body is
    // still empty. It is derived state, so it is recomputed from the lines, not
    // stored on the block.
    syncSectionPlaceholders() {
      for (const line of this.lines) {
        if (line.block.type !== 'details-summary') continue;
        const range = this.detailsRange(line.block.details?.anchor);
        if (!range) continue;
        const first = this.lines[range.summary + 1];
        if (!first || first.index >= range.close) continue;
        const empty = this.lines
          .slice(range.summary + 1, range.close)
          .every((entry) => !entry.text.trim());
        if (empty && first.block.type === 'blank') first.element.dataset.empty = 'true';
        else delete first.element.dataset.empty;
      }
    }

    // Dims the lines of a comment that takes several. Each stays the line it is without the
    // comment, so this too comes from the lines. One that never closes is text.
    syncComments() {
      const dimmed = new Set();
      let open = -1;
      for (const {index, text, fence} of this.lines) {
        if (open < 0) {
          const opens = text.includes('<!--') && !text.includes('-->') && fence.kind === 'none';
          if (opens && /^[\s>]*<!--/.test(text)) open = index;
        } else if (text.includes('-->')) {
          // Text after the comment shows in Preview.
          if (/-->\s*$/.test(text))
            for (const {element} of this.lines.slice(open, index + 1)) dimmed.add(element);
          open = -1;
        }
      }
      for (const element of this.dimmed || [])
        if (!dimmed.has(element)) element.classList.remove('zen-comment-line');
      for (const element of dimmed) element.classList.add('zen-comment-line');
      this.dimmed = dimmed;
    }

    // Offset just past line `index`'s text.
    lineEnd(index) {
      return this.offsets.prefix(index) + this.lines[index].text.length;
    }

    // A code block's opening fence, when the block has a line to type on.
    codeOpenerRow(index) {
      return (
        Boolean(this.lines[index]?.block.opener) && this.lines[index + 1]?.fence.kind === 'inside'
      );
    }

    hiddenLine(index) {
      const block = this.lines[index]?.block;
      return (
        !block ||
        this.codeOpenerRow(index) ||
        block.type === 'details-open' ||
        block.type === 'details-close' ||
        block.type === 'callout' ||
        block.type === 'math-open' ||
        block.type === 'math-close' ||
        (block.table && ['delimiter', 'widths'].includes(block.table.row)) ||
        Boolean(block.details?.hidden)
      );
    }

    nearestVisibleLine(index, direction) {
      for (let cursor = index; cursor >= 0 && cursor < this.lines.length; cursor += direction)
        if (!this.hiddenLine(cursor)) return cursor;
      return -1;
    }
  }

  global.VylkZenEditor.add(Lines);
})(typeof window !== 'undefined' ? window : globalThis);
