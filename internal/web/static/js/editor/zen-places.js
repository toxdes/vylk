(function (global) {
  'use strict';

  // Where a line is: the quotes and list items around it, and the source that keeps a line in
  // them.

  const quoteMark = /^ {0,3}>(?=[ \t>]|$)[ \t]?/;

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

  // Whether a line has nothing in it but the marks that hold it.
  const emptyRow = ({text, fence, block}) =>
    fence.kind === 'none' && !text.slice(quotePart(text, block.levels.length - 1).length).trim();

  // The source of a line without that quote mark. What is inside keeps its place.
  function unquote(text, count) {
    const outer = quotePart(text, count - 1);
    return outer + text.slice(outer.length).replace(/^([ \t]*)>[ \t]?/, '$1');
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

  // The list items, outermost first, that still hold a line starting at `column`.
  // As in Markdown, a line belongs to an item when it reaches the item's text.
  function openItems(items, column) {
    let count = items.length;
    while (count && items[count - 1].content > column) count--;
    return count === items.length ? items : items.slice(0, count);
  }

  // The items open in the innermost quote after a line.
  const itemsOf = (block) => block?.levels?.at(-1) || noItems;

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

  function isList(type) {
    return type === 'bullet' || type === 'ordered' || type === 'todo';
  }

  // Whether an item has a box. One with a number stays `ordered`, so it is numbered.
  const isTask = (block) => typeof block?.checked === 'boolean';

  // The dash or number of an item. `[ ]` without a dash counts as if it had one.
  const markerOf = ({prefix}) => prefix.match(/^\s*([-+*]|\d+[.)])/)?.[1] || '-';

  global.VylkZenPlaces = {
    columns,
    emptyRow,
    frame,
    frameOf,
    framed,
    holder,
    indentation,
    inset,
    isList,
    isTask,
    itemsKey,
    itemsOf,
    leadingColumns,
    markerOf,
    noItems,
    noLevels,
    openItems,
    placeOf,
    quotePart,
    sameItems,
    startBehind,
    textColumn,
    unquote,
  };
})(typeof window !== 'undefined' ? window : globalThis);
