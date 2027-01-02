(function (global) {
  'use strict';

  // Offsets in text: what an edit changed, characters as people count them, and the lines of a
  // note.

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

  // Every stretch that differs, in order: `start` to `end` in `previous` is `length` long in
  // `next`. Changes in the same line count as one, and so do all of a rewritten long note.
  function changedRanges(previous, next) {
    const {start, end, inserted} = changedRange(previous, next);
    const removed = previous.slice(start, end);
    const lines = [removed.split('\n'), inserted.split('\n')];
    const hunks =
      lines[0].length > 1 && lines[1].length > 1 && global.VylkMerge?.lineHunks(...lines);
    if (!hunks) return start === end && !inserted ? [] : [{start, end, length: inserted.length}];
    const [offsets, nextOffsets] = lines.map((list) => {
      let offset = 0;
      return list.map((line) => (offset += line.length + 1) - line.length - 1);
    });
    const changes = [];
    let [cursor, nextCursor] = [0, 0];
    // What lies between two runs of unchanged lines, with the line breaks around it.
    const add = (until, nextUntil) => {
      const change = changedRange(
        removed.slice(cursor, until),
        inserted.slice(nextCursor, nextUntil),
      );
      if (change.end > change.start || change.inserted)
        changes.push({
          start: start + cursor + change.start,
          end: start + cursor + change.end,
          length: change.inserted.length,
        });
    };
    let [row, column] = [0, 0];
    for (const hunk of [...hunks, {start: lines[0].length, from: lines[1].length}]) {
      if (hunk.start > row) {
        add(offsets[row], nextOffsets[column]);
        const last = hunk.start - 1;
        cursor = offsets[last] + lines[0][last].length;
        nextCursor = nextOffsets[hunk.from - 1] + lines[0][last].length;
      }
      row = hunk.end;
      column = hunk.to;
    }
    add(removed.length, inserted.length);
    return changes;
  }

  // The one edit that ended at `caret` in `next`, or null when it was not that. Where the same
  // text repeats, only the caret tells which of it was typed or deleted.
  function editAt(previous, next, caret) {
    const end = previous.length - (next.length - caret);
    if (end < 0 || previous.slice(end) !== next.slice(caret)) return null;
    let start = 0;
    while (start < end && start < caret && previous[start] === next[start]) start++;
    return {start, end, length: caret - start};
  }

  // Where places in `previous` are in `next`. `caret` is where an edit made here ended. `exact`
  // says whether that settled what changed.
  function moves(previous, next, caret = null) {
    const edit = caret === null ? null : editAt(previous, next, caret);
    const changes = edit ? [edit] : changedRanges(previous, next);
    return {
      exact: Boolean(edit),
      // An offset within changed text goes after it, or with `before` to where it begins.
      caret(offset, {before = false} = {}) {
        let moved = offset;
        for (const {start, end, length} of changes) {
          if (offset <= start) break;
          if (before && offset < end) return moved - offset + start;
          moved += length - Math.min(offset, end) + start;
        }
        return moved;
      },
      // The same text, or null when any of it changed. Text added right beside it is not in it.
      range({start, end}) {
        let shift = 0;
        for (const change of changes) {
          if (change.start >= end) break;
          if (change.end > start) return null;
          shift += change.length - (change.end - change.start);
        }
        return {start: start + shift, end: end + shift};
      },
    };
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

  global.VylkZenText = {FenwickTree, changedRange, graphemeBoundary, moves};
})(typeof window !== 'undefined' ? window : globalThis);
