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

  // Where an offset in `previous` is in `next`. One within the changed text goes after it.
  function movedOffset(previous, next) {
    const {start, end, inserted} = changedRange(previous, next);
    return (offset) => {
      if (offset <= start) return offset;
      return start + inserted.length + Math.max(0, offset - end);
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

  global.VylkZenText = {FenwickTree, changedRange, movedOffset, graphemeBoundary};
})(typeof window !== 'undefined' ? window : globalThis);
