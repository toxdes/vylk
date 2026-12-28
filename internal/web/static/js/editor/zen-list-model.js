(function (global) {
  'use strict';

  // Lists as text: markers, margins and the items a line is in.

  const doc = global.VylkZenDocument;
  const {contentOf} = doc;

  const listKinds = new Set(['bullet', 'ordered', 'todo']);

  function itemOf(line) {
    const block = contentOf(line);
    return block && listKinds.has(block.type) ? block : null;
  }

  // How many quotes a line is in. Lists in different quotes are different lists.
  const levelOf = (line) => line.block.levels.length - 1;

  // The items still open after a line, in the innermost of the first `level` quotes.
  const itemsAt = (line, level = levelOf(line)) => line.block.levels[level] || [];

  // The source of a line before what it holds in those quotes.
  const quoteOf = (line, level = levelOf(line)) => doc.quotePart(line.text, level);

  // The dash or number of an item. `[ ]` without a dash counts as if it had one.
  const markerOf = (item) => item.prefix.match(/^\s*([-+*]|\d+[.)])/)?.[1] || '-';

  // The item at the start of `text` with the dash or number of `like`, the item it now
  // follows. A box is content: only an empty item gains or loses one.
  function joinList(text, item, like) {
    const box = item.type === 'todo';
    const own = text.trimStart();
    if (box && item.body.trim() && like.type === 'ordered') return own;
    const marker = markerOf(like);
    const rest = own.replace(/^(?:[-+*]|\d+[.)])[ \t]*/, '');
    if (item.body.trim()) return `${marker} ${rest}`;
    return `${marker} ${like.type === 'todo' ? '[ ] ' : ''}`;
  }

  // A list right below text counts from 1: with any other number it would be that text.
  const fromOne = (text) => text.replace(/^([\s>]*)\d+(?=[.)])/, (_, before) => `${before}1`);

  // From the start of a marker to the item's text.
  const markerWidth = (text) => text.match(/^(?:[-+*]|\d+[.)])/)[0].length + 1;

  // Moves a line sideways by `delta` columns, behind its first `level` quote marks.
  function shift(line, delta, level = levelOf(line)) {
    const prefix = quoteOf(line, level);
    const text = line.text.slice(prefix.length);
    if (!delta || !text.trim()) return line.text;
    const indent = Math.max(0, doc.indentation(text) + delta);
    return prefix + ' '.repeat(indent) + text.trimStart();
  }

  // Writes items as Markdown. A nested item starts at its parent's text, so it
  // nests in every reader: two spaces under `- `, three under `1. `. `outer`
  // holds the text columns of the items around the first one.
  function writeItems(items, outer = []) {
    const contents = [...outer];
    const numbers = [];
    return items.map(({kind, depth, body, checked, marker}) => {
      const level = Math.min(depth, contents.length);
      contents.length = level;
      numbers.length = Math.min(numbers.length, level + 1);
      const number = kind === 'ordered' ? (numbers[level] || 0) + 1 : 0;
      numbers[level] = number;
      const bullet = kind === 'ordered' ? `${number}.` : marker || '-';
      const indent = contents[level - 1] || 0;
      contents.push(indent + bullet.length + 1);
      const box = kind === 'todo' ? `[${checked ? 'x' : ' '}] ` : '';
      const prefix = `${' '.repeat(indent)}${bullet} ${box}`;
      return {text: prefix + body, prefix, content: contents.at(-1)};
    });
  }

  global.VylkZenListModel = {
    fromOne,
    itemOf,
    itemsAt,
    joinList,
    levelOf,
    listKinds,
    markerOf,
    markerWidth,
    quoteOf,
    shift,
    writeItems,
  };
})(typeof window !== 'undefined' ? window : globalThis);
