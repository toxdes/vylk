(function () {
  'use strict';

  // Markdown remains the source of truth. These helpers only calculate small,
  // reversible source replacements; rendering and persistence stay in app.js.
  function listItemRanges(source, offset = 0, scope = '') {
    const matches = [];
    const pattern = /^([ \t]*)([-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm;
    let match;
    while ((match = pattern.exec(source))) {
      matches.push({
        start: offset + match.index,
        marker: match[2],
        indent: match[1].replace(/\t/g, '    ').length,
        ordered: /^\d/.test(match[2]),
        kind: 'list-item',
        scope,
      });
    }
    const parents = [];
    return matches.map((item, index) => {
      while (parents.length && parents[parents.length - 1].indent >= item.indent) parents.pop();
      const parent = parents[parents.length - 1];
      let end = offset + source.length;
      for (let next = index + 1; next < matches.length; next++) {
        if (matches[next].indent <= item.indent) {
          end = matches[next].start;
          break;
        }
      }
      const range = {...item, end, parent: parent ? parent.start : null};
      parents.push(range);
      return range;
    });
  }

  function listSiblings(entries, entry) {
    return entries
      .filter(
        (candidate) =>
          candidate.scope === entry.scope &&
          candidate.parent === entry.parent &&
          candidate.indent === entry.indent &&
          candidate.ordered === entry.ordered,
      )
      .sort((a, b) => a.start - b.start);
  }

  function leadingIndentWidth(line) {
    let width = 0;
    for (const character of line.match(/^[ \t]*/)?.[0] || '') {
      width += character === '\t' ? 4 - (width % 4) : 1;
    }
    return width;
  }

  function renumberOrderedChunk(chunk, number) {
    const lines = chunk.split('\n');
    const marker = lines[0].match(/^([ \t]*)(\d+)([.)])([ \t]+)/);
    if (!marker) return chunk;
    const difference = String(number).length - marker[2].length;
    lines[0] = lines[0].replace(/^([ \t]*)\d+([.)])/, `$1${number}$2`);
    if (!difference) return lines.join('\n');
    for (let index = 1; index < lines.length; index++) {
      if (!lines[index].trim()) continue;
      const indentation = lines[index].match(/^[ \t]*/)?.[0] || '';
      if (!indentation && difference < 0) continue;
      const width = Math.max(0, leadingIndentWidth(lines[index]) + difference);
      lines[index] = `${' '.repeat(width)}${lines[index].slice(indentation.length)}`;
    }
    return lines.join('\n');
  }

  // The blank lines at the end of a block. The space after an empty item's marker is its own.
  const blankEnd = /(?:\r?\n[ \t]*)+$/;

  function reorderListItems(source, entries, movingStart, targetStart, placement = 'before') {
    const moving = entries.find((entry) => entry.start === movingStart);
    const target = entries.find((entry) => entry.start === targetStart);
    if (!moving || !target || moving === target) return null;
    const siblings = listSiblings(entries, moving);
    if (!siblings.some((entry) => entry.start === target.start)) return null;
    const movingIndex = siblings.findIndex((entry) => entry.start === moving.start);
    const targetIndex = siblings.findIndex((entry) => entry.start === target.start);
    let insertionIndex = targetIndex + (placement === 'after' ? 1 : 0);
    if (movingIndex < insertionIndex) insertionIndex--;
    if (insertionIndex === movingIndex) return null;

    // The space between the items stays where it is.
    const start = siblings[0].start;
    const end = siblings[siblings.length - 1].end;
    const gaps = [];
    const chunks = siblings.map((entry, index) => {
      const chunk = source.slice(entry.start, siblings[index + 1]?.start ?? end);
      const text = chunk.replace(blankEnd, '');
      gaps.push(chunk.slice(text.length));
      return text;
    });
    const [chunk] = chunks.splice(movingIndex, 1);
    chunks.splice(insertionIndex, 0, chunk);
    const firstNumber = Number((siblings[0].marker.match(/^\d+/) || ['1'])[0]);
    for (let index = 0; index < chunks.length; index++) {
      if (moving.ordered) chunks[index] = renumberOrderedChunk(chunks[index], firstNumber + index);
      chunks[index] += gaps[index];
    }
    const inserted = chunks.join('');
    if (source.slice(start, end) === inserted) return null;
    return {
      source: source.slice(0, start) + inserted + source.slice(end),
      start,
      end,
      inserted,
      destination: start + chunks.slice(0, insertionIndex).join('').length,
    };
  }

  function markdownJoin(left, right) {
    const before = left.replace(/[ \t]*(?:\r?\n)+$/, '');
    const after = right.replace(/^(?:[ \t]*\r?\n)+/, '');
    if (!before) return after;
    if (!after) return before;
    return `${before}\n\n${after}`;
  }

  // Joins two pieces where a list item was cut out or dropped in, keeping the larger
  // separation the source had there: one newline inside a list, a blank line at its edge.
  function listJoin(left, right) {
    const before = left.replace(/(?:\r?\n)+$/, '');
    const after = right.replace(/^(?:\r?\n)+/, '');
    if (!before) return after;
    if (!after) return before;
    const count = (gap) => gap.split('\n').length - 1;
    const breaks = Math.max(
      count(left.slice(before.length)),
      count(right.slice(0, right.length - after.length)),
    );
    return `${before}${'\n'.repeat(Math.max(1, Math.min(2, breaks)))}${after}`;
  }

  function reindentListChunk(chunk, fromIndent, toIndent) {
    const difference = toIndent - fromIndent;
    if (!difference) return chunk;
    return chunk
      .split('\n')
      .map((line) => {
        if (!line.trim()) return line;
        if (difference > 0) return `${' '.repeat(difference)}${line}`;
        let remaining = -difference;
        let index = 0;
        while (index < line.length && remaining > 0) {
          if (line[index] === ' ') {
            index++;
            remaining--;
          } else if (line[index] === '\t') {
            index++;
            remaining -= Math.min(4, remaining);
          } else {
            break;
          }
        }
        return line.slice(index);
      })
      .join('\n');
  }

  // `destination` is where the moved chunk starts in the new source, so the caller can put
  // the caret back in the block it moved.
  function moveMarkdownUnit(
    source,
    entries,
    movingStart,
    movingScope,
    targetStart,
    targetScope,
    placement = 'before',
  ) {
    const moving = entries.find(
      (entry) => entry.start === movingStart && entry.scope === movingScope,
    );
    const target = entries.find(
      (entry) => entry.start === targetStart && entry.scope === targetScope,
    );
    if (!moving || !target || moving === target) return null;
    if (moving.start < target.end && target.start < moving.end) return null;

    const siblings = moving.kind === 'list-item' ? listSiblings(entries, moving) : [];
    if (siblings.includes(target))
      return reorderListItems(source, entries, movingStart, targetStart, placement);

    const textEnd = (entry) =>
      entry.start + source.slice(entry.start, entry.end).replace(blankEnd, '').length;
    const movingEnd = textEnd(moving);
    // What is moved goes as deep as what it lands beside.
    let chunk = reindentListChunk(
      source.slice(moving.start, movingEnd).replace(/^(?:\r?\n)+/, ''),
      moving.indent || 0,
      target.indent || 0,
    );
    if (!chunk) return null;
    const number = target.ordered ? Number.parseInt(target.marker, 10) : 0;
    if (moving.ordered)
      chunk = renumberOrderedChunk(chunk, placement === 'before' && number ? number : number + 1);

    const marker = `\u0000vylk-preview-drop-${Date.now()}-${Math.random()}\u0000`;
    const insertion = placement === 'after' ? textEnd(target) : target.start;
    if (moving.start <= insertion && insertion <= movingEnd) return null;
    const marked = source.slice(0, insertion) + marker + source.slice(insertion);
    const markerLength = marker.length;
    const adjustedStart = moving.start + (insertion <= moving.start ? markerLength : 0);
    const adjustedEnd = movingEnd + (insertion <= moving.start ? markerLength : 0);
    const item = moving.kind === 'list-item';
    const join = item && target.kind === 'list-item' ? listJoin : markdownJoin;
    // The second item of a numbered list takes the number of the first.
    const first = moving.ordered && siblings.length > 1 && siblings[0] === moving;
    const rest = marked.slice(adjustedEnd);
    // In an item, a list or code follows text without a blank line.
    const tight = moving.parent != null && /^\s*(?:[-+*] |1[.)] |```|~~~)/.test(rest);
    const cut = item || tight ? listJoin : markdownJoin;
    const withoutMoving = cut(
      marked.slice(0, adjustedStart),
      first ? rest.replace(/^(\s*)\d+(?=[.)])/, `$1${Number.parseInt(moving.marker, 10)}`) : rest,
    );
    const markerIndex = withoutMoving.indexOf(marker);
    if (markerIndex < 0) return null;
    const before = join(withoutMoving.slice(0, markerIndex), chunk);
    const after = withoutMoving.slice(markerIndex + markerLength);
    // An item right below the item a block lands in stays there.
    const itemNext =
      target.kind !== 'list-item' &&
      target.parent != null &&
      /^\r?\n[ \t]*(?:[-+*]|\d+[.)])[ \t]/.test(after);
    const inserted = (itemNext ? listJoin : join)(before, after);
    const normalized =
      source.endsWith('\n') && inserted ? `${inserted.replace(/\n+$/, '')}\n` : inserted;
    if (!normalized || normalized === source) return null;
    return {
      source: normalized,
      start: 0,
      end: source.length,
      inserted: normalized,
      destination: before.length - chunk.length,
      length: chunk.length,
    };
  }

  function toggleTask(source, entry) {
    if (!entry) return null;
    const lineEnd = source.indexOf('\n', entry.start);
    const end = lineEnd < 0 ? entry.end : Math.min(entry.end, lineEnd);
    const line = source.slice(entry.start, end);
    const match = /\[([ xX])\]/.exec(line);
    if (!match) return null;
    const wasChecked = match[1].toLowerCase() === 'x';
    const markerStart = entry.start + match.index;
    const inserted = wasChecked ? '[ ]' : '[x]';
    return {
      source: source.slice(0, markerStart) + inserted + source.slice(markerStart + match[0].length),
      start: markerStart,
      end: markerStart + match[0].length,
      inserted,
      checked: !wasChecked,
    };
  }

  globalThis.VylkInteractive = {
    listItemRanges,
    listSiblings,
    renumberOrderedChunk,
    reorderListItems,
    moveMarkdownUnit,
    toggleTask,
  };
})();
