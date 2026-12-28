(function (global) {
  'use strict';

  // A unit is one visible block: a single line, or the lines grouped into a
  // list, quote, code fence, table, formula or section. Units are read from the
  // editor's grouped boxes, so they follow what the person sees rather than the
  // raw line count.
  function units(editor) {
    const version = editor.structureVersion;
    if (editor.unitCache?.version === version) return editor.unitCache.units;
    const list = [];
    for (const box of editor.element.querySelectorAll(':scope > .zen-page > *')) {
      const nodes = box.matches?.('[data-zen-line]')
        ? [box]
        : box.querySelectorAll?.('[data-zen-line]') || [];
      let first = -1;
      let last = -1;
      for (const node of nodes) {
        const line = editor.lineOf.get(node);
        if (!line) continue;
        if (first < 0 || line.index < first) first = line.index;
        if (line.index > last) last = line.index;
      }
      if (first >= 0) list.push({first, last, element: box});
    }
    list.sort((left, right) => left.first - right.first);
    editor.unitCache = {version, units: list};
    return list;
  }

  // Where Up and Down go from one block to the next: the units, with the blocks in a quote
  // or callout on their own.
  function stops(editor) {
    const version = editor.structureVersion;
    if (editor.stopCache?.version === version) return editor.stopCache.stops;
    const list = units(editor).flatMap((unit) => {
      const rows = editor.lines.slice(unit.first, unit.last + 1);
      if (!rows[0].block.quotes && !rows[0].block.callout) return [unit];
      return rows.some(({block}) => ownStop.has(block.type)) ? innerStops(editor, unit) : [unit];
    });
    editor.stopCache = {version, stops: list};
    return list;
  }

  const ownStop = new Set(['table', 'divider', 'code', 'math-open']);

  function innerStops(editor, {first, last}) {
    const result = [];
    for (let index = first; index <= last; index++) {
      const {block} = editor.lines[index];
      const same = ({block: next}) => {
        if (block.type === 'table') return next.table?.anchor === block.table.anchor;
        if (block.math) return next.math?.anchor === block.math.anchor;
        if (block.type === 'code') return next.type === 'code' && !next.opener;
        return block.type !== 'divider' && !ownStop.has(next.type);
      };
      let [top, end] = [index, index];
      while (end < last && same(editor.lines[end + 1])) end++;
      index = end;
      while (top <= end && editor.isGap(top)) top++;
      while (end > top && editor.isGap(end)) end--;
      if (top <= end) result.push({first: top, last: end, element: boxOf(editor, top, end)});
    }
    return result;
  }

  // The outermost element that shows no more than these lines.
  function boxOf(editor, first, last) {
    let {element} = editor.lines[first];
    const within = (box) => {
      const lines = box.querySelectorAll('[data-zen-line]');
      const [top, end] = [lines[0], lines[lines.length - 1]].map((node) => editor.lineOf.get(node));
      return top?.index >= first && end?.index <= last;
    };
    while (element.parentElement !== editor.element && within(element.parentElement))
      element = element.parentElement;
    return element;
  }

  const stopForLine = (editor, index) => unitForLine(editor, index, stops(editor));

  function unitForLine(editor, index, list = units(editor)) {
    let low = 0;
    let high = list.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const unit = list[middle];
      if (index < unit.first) high = middle - 1;
      else if (index > unit.last) low = middle + 1;
      else return unit;
    }
    return null;
  }

  function sourceRange(editor, first, last) {
    return {
      start: editor.offsets.prefix(first),
      end: editor.lineEnd(last),
    };
  }

  function editableLines(editor, unit) {
    const result = [];
    for (let index = unit.first; index <= unit.last; index++) {
      const block = editor.lines[index].block;
      // A fence's opening and closing rows carry no text of their own; the
      // code body lines are the caret stops.
      if (block.type === 'code' && (block.opener || block.closer)) continue;
      if (editor.hiddenLine(index) || (block.type !== 'blank' && editor.onlySpace(index))) continue;
      result.push(index);
    }
    return result;
  }

  const unitLabels = {
    callout: 'callout',
    'math-open': 'formula',
    table: 'table',
    code: 'code',
    divider: 'divider',
    quote: 'quote',
    bullet: 'list',
    ordered: 'list',
    todo: 'list',
    heading: 'heading',
  };
  const unlisted = new Set(['details-open', 'details-close', 'blank', 'callout-open']);

  const listTypes = new Set(['bullet', 'ordered', 'todo']);
  const isItem = (line) => listTypes.has(line?.block.type);
  const openItems = (line) => line?.block.items?.length || 0;

  // The last line with text in the item at `index`, with everything in it.
  function itemLast(editor, index) {
    const {indent} = editor.lines[index].block;
    let last = index;
    for (let next = index + 1; editor.lines[next]; next++) {
      const line = editor.lines[next];
      if (isItem(line) ? line.block.indent <= indent : openItems(line) <= indent) break;
      if (line.block.type !== 'blank') last = next;
    }
    return last;
  }

  // Another marker starts another list.
  const listMark = ({block}) => block.prefix.match(/[-+*.)]/)?.[0] || '-';

  // The whole list that holds line `index`, with everything in its items.
  function listUnit(editor, index) {
    const top = (row) => isItem(editor.lines[row]) && !editor.lines[row].block.indent;
    let first = index;
    while (!top(first)) first--;
    const mark = listMark(editor.lines[first]);
    for (let row = first - 1; openItems(editor.lines[row]); row--) {
      if (!top(row)) continue;
      if (listMark(editor.lines[row]) !== mark) break;
      first = row;
    }
    let last = first;
    for (let next = first; top(next) && listMark(editor.lines[next]) === mark;) {
      last = itemLast(editor, next);
      next = last + 1;
      while (editor.lines[next]?.block.type === 'blank') next++;
    }
    return {first, last, element: unitForLine(editor, first).element, label: 'list', list: true};
  }

  // A picture on a line of its own is a block, also between lines of text.
  const isText = (editor, box) =>
    editor.lines[box?.first]?.block.type === 'paragraph' && !editor.isPicture(box.first);

  // A block in the page: a box, or the lines of one paragraph.
  function boxUnit(editor, box) {
    const label = unitLabels[editor.lines[box.first].block.type] || 'paragraph';
    if (!isText(editor, box)) return {...box, label};
    const depth = openItems(editor.lines[box.first]);
    const joins = (index) =>
      openItems(editor.lines[index]) === depth && isText(editor, unitForLine(editor, index));
    let {first, last} = box;
    while (joins(first - 1)) first--;
    while (joins(last + 1)) last++;
    return {first, last, element: unitForLine(editor, first).element, label};
  }

  // Moveable blocks. A section's title row stands for the whole section, so the
  // tags never move on their own; its body blocks stay individually moveable.
  function blockUnits(editor) {
    const version = editor.structureVersion;
    if (editor.blockUnitCache?.version === version) return editor.blockUnitCache.units;
    const result = [];
    let covered = -1;
    for (const box of units(editor)) {
      const line = editor.lines[box.first];
      const type = line?.block.type;
      if (unlisted.has(type) || box.first <= covered) continue;
      if (type === 'details-summary') {
        const section = sectionUnit(editor, line.block.details?.anchor);
        if (section) result.push(section);
        continue;
      }
      const unit = openItems(line) ? listUnit(editor, box.first) : boxUnit(editor, box);
      covered = unit.last;
      result.push(unit);
    }
    editor.blockUnitCache = {version, units: result};
    return result;
  }

  // The smallest moveable block that owns a line, so a table inside a section
  // moves on its own and a section title moves the section.
  function blockUnitForLine(editor, index) {
    const {type: own, details} = editor.lines[index].block;
    if (own.startsWith('details-')) return sectionUnit(editor, details.anchor);
    const box = unitForLine(editor, index);
    const type = editor.lines[box?.first]?.block.type;
    if (box && !unlisted.has(type))
      return isItem(editor.lines[box.first]) ? listUnit(editor, index) : boxUnit(editor, box);
    let found = null;
    for (const unit of blockUnits(editor)) {
      if (unit.list || index < unit.first || index > unit.last) continue;
      if (!found || unit.last - unit.first <= found.last - found.first) found = unit;
    }
    return found;
  }

  // The innermost item that holds a line, with everything in it. Each item drags and takes
  // block actions on its own, as a list is a run of independent items.
  function itemUnit(editor, index) {
    const depth = openItems(editor.lines[index]);
    if (!depth || editor.lines[index].block.type === 'blank') return null;
    let first = index;
    while (!isItem(editor.lines[first]) || editor.lines[first].block.indent !== depth - 1) first--;
    const {type} = editor.lines[first].block;
    const last = itemLast(editor, first);
    const label = type === 'todo' ? 'task' : 'list item';
    return {first, last, element: editor.lines[first].element, label, item: true};
  }

  // The item whose own text a line is, not a block below that text.
  function listItemUnit(editor, index) {
    const box = unitForLine(editor, index);
    return isItem(editor.lines[box?.first]) ? itemUnit(editor, index) : null;
  }

  function editableType(editor, unit) {
    const index = editableLines(editor, unit)[0];
    return index === undefined ? null : editor.lines[index].block.type;
  }

  // The label a node selection announces. Only structural blocks are selected
  // as nodes; ordinary text keeps its caret.
  function selectableLabel(editor, unit) {
    if (!unit) return null;
    const first = editor.lines[unit.first]?.block;
    const last = editor.lines[unit.last]?.block;
    if (last?.type === 'details-close') return 'Section';
    if (first?.type === 'table') return 'Table';
    if (first?.type === 'callout') return 'Callout';
    if (first?.type === 'math-open') return 'Formula';
    if (first?.type === 'divider') return 'Divider';
    if (first?.type === 'code') return 'Code block';
    return null;
  }

  function sectionUnit(editor, anchor) {
    const range = editor.detailsRange(anchor);
    if (!range) return null;
    const last = Math.min(range.close, editor.lines.length - 1);
    const element = editor.lines[range.summary]?.element || null;
    const body = {first: range.summary + 1, last: range.close - 1};
    return {first: range.anchor, last, element, label: 'section', body};
  }

  // A caret in the first or last visual line of `element`. The caret box is shorter
  // than its line box, so half a line is the tolerance; geometry is unavailable
  // in tests and before layout, and there is nothing below or above to reach then.
  function atVisualEdge(editor, element, direction, rect = element?.getBoundingClientRect?.()) {
    const caret = editor.caretRect();
    if (!caret || !rect || !rect.height) return true;
    const lineHeight =
      Number.parseFloat(global.getComputedStyle?.(element).lineHeight) ||
      caret.height ||
      rect.height;
    return direction < 0
      ? caret.top <= rect.top + lineHeight / 2
      : caret.bottom >= rect.bottom - lineHeight / 2;
  }

  function caretColumn(editor) {
    return Math.round(editor.caretRect()?.left ?? NaN);
  }

  // The same in a table cell, whose text can be shorter than its row.
  function atCellEdge(editor, cell, direction) {
    const contents = cell.ownerDocument.createRange();
    contents.selectNodeContents(cell);
    return atVisualEdge(editor, cell, direction, contents.getBoundingClientRect?.());
  }

  // The place in the first or last visual line of `element` that is nearest to `x`.
  function pointAt(element, x, direction) {
    if (!Number.isFinite(x)) return null;
    const doc = element.ownerDocument;
    // The caret must be placed on the block's text line, not on padding or
    // line-height around it: a tall heading's element box can put a point
    // below its own text and collapse the goal column to the line's end.
    const contents = doc.createRange();
    contents.selectNodeContents(element);
    const rects = [...(contents.getClientRects?.() || [])].filter((rect) => rect.height);
    const rect = direction < 0 ? rects.at(-1) : rects[0];
    if (!rect) return null;
    const y = rect.top + rect.height / 2;
    const point = doc.caretPositionFromPoint?.(x, y);
    const range = point ? null : doc.caretRangeFromPoint?.(x, y);
    let node = point?.offsetNode || range?.startContainer || null;
    let offset = point?.offset ?? range?.startOffset ?? 0;
    // A popover over the line (the selection toolbar) hides it from hit
    // testing; measure the line's own text instead.
    if (node && !element.contains(node)) ({node, offset} = nearestTextPoint(element, x, y));
    return node && {node, offset};
  }

  function visibleAt(editor, lineIndex, x, direction) {
    const {element} = editor.lines[lineIndex];
    const point = pointAt(element, x, direction);
    if (!point) return null;
    const source = editor.pointOffset(point.node, point.offset);
    const local = source - editor.offsets.prefix(lineIndex);
    const visible = global.VylkZenInline.visibleFromSource(element, Math.max(0, local));
    return Math.max(0, Math.min(global.VylkZenInline.visibleLength(element), visible));
  }

  function nearestTextPoint(element, x, y) {
    const doc = element.ownerDocument;
    const walker = doc.createTreeWalker(element, global.NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let best = {node: null, offset: 0, distance: Infinity};
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let offset = 0; offset <= node.length; offset += 1) {
        range.setStart(node, offset);
        range.collapse(true);
        const rect = range.getClientRects()[0];
        if (!rect || y < rect.top || y > rect.bottom) continue;
        const distance = Math.abs(rect.left - x);
        if (distance < best.distance) best = {node, offset, distance};
      }
    }
    return best;
  }

  function columnAtX(editor, lineIndex, x) {
    if (!Number.isFinite(x)) return null;
    const cells = editor.lines[lineIndex]?.element.querySelectorAll('.zen-table-cell') || [];
    let best = null;
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect?.();
      if (!rect || (!rect.width && !rect.height)) continue;
      const column = Number(cell.dataset.column);
      if (x >= rect.left && x <= rect.right) return column;
      const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
      if (!best || distance < best.distance) best = {column, distance};
    }
    return best?.column ?? null;
  }

  function nextUnit(editor, start, direction) {
    const list = stops(editor);
    let position = list.indexOf(start);
    if (position < 0) position = list.findIndex((unit) => unit.first === start.first);
    for (let index = position + direction; index >= 0 && index < list.length; index += direction) {
      const unit = list[index];
      if (!editableLines(editor, unit).length) continue;
      if (editableType(editor, unit) === 'blank' && editor.onlySpace(unit.first)) continue;
      return unit;
    }
    return null;
  }

  function visibleLength(editor, index) {
    return global.VylkZenInline?.visibleLength(editor.lines[index].element) || 0;
  }

  // A visible text line: not a spacing line, a hidden structural row or a divider.
  function textLine(editor, index) {
    const block = editor.lines[index]?.block;
    return (
      Boolean(block) &&
      block.type !== 'blank' &&
      !editor.hiddenLine(index) &&
      visibleLength(editor, index) > 0
    );
  }

  // The next visible text line in `direction`, crossing spacing, hidden rows,
  // whole math blocks and dividers. Tables stay text lines: a table is entered
  // and left through its cells.
  function nextTextLine(editor, from, direction) {
    for (let index = from; editor.lines[index]; index += direction) {
      const math = editor.lines[index].block.math;
      if (math) {
        while (editor.lines[index + direction]?.block.math?.anchor === math.anchor)
          index += direction;
      } else if (editor.lines[index].block.type !== 'divider' && textLine(editor, index))
        return index;
    }
    return null;
  }

  function selectionEdges(selection) {
    return selection.direction === 'backward'
      ? {anchor: selection.end, focus: selection.start}
      : {anchor: selection.start, focus: selection.end};
  }

  function goalColumn(editor) {
    if (Number.isFinite(editor.selectionGoalX)) return editor.selectionGoalX;
    const x = caretColumn(editor);
    editor.selectionGoalX = x;
    return x;
  }

  function applyFocus(editor, selection, offset) {
    editor.clearNodeSelection();
    const {anchor} = selectionEdges(selection);
    const target = Math.max(0, Math.min(editor.length, offset));
    editor.setSelection(
      Math.min(anchor, target),
      Math.max(anchor, target),
      target < anchor ? 'backward' : 'forward',
    );
    revealFocus(editor, target);
  }

  // Programmatic selection writes do not scroll the browser's caret into view,
  // unlike native arrow movement.
  function revealFocus(editor, offset) {
    const line = editor.lines[editor.visibleLocation(offset).line];
    const element = line?.element;
    const box = editor.element.getBoundingClientRect?.();
    const rect = element?.getBoundingClientRect?.();
    if (!element?.scrollIntoView || !box || !rect) return;
    if (rect.top < box.top + 1 || rect.bottom > box.bottom - 1)
      element.scrollIntoView({block: 'nearest'});
  }

  // The focus offset when a block is entered from above or below: a table is covered whole,
  // and every other block goes to the nearest visible character. Without layout (tests) the
  // block edge is the fallback.
  function offsetInUnit(editor, unit, direction, x) {
    const lines = editableLines(editor, unit);
    if (!lines.length) return null;
    const index = direction < 0 ? lines[lines.length - 1] : lines[0];
    if (editor.lines[index].block.type === 'table')
      return direction < 0 ? editor.offsets.prefix(lines[0]) : editor.lineEnd(lines.at(-1));
    const visible = visibleAt(editor, index, x, direction);
    return editor.sourceForVisible(
      index,
      visible ?? (direction < 0 ? visibleLength(editor, index) : 0),
    );
  }

  // The closest of `lines` past line `index`, which need not be one of them.
  function nextLine(lines, index, direction) {
    return direction < 0
      ? lines.findLast((line) => line < index)
      : lines.find((line) => line > index);
  }

  // The next block a range can end in; dividers and formulas are crossed whole.
  function nextRangeUnit(editor, unit, direction) {
    let target = unit && nextUnit(editor, unit, direction);
    while (target && ['divider', 'math'].includes(editableType(editor, target)))
      target = nextUnit(editor, target, direction);
    return target;
  }

  // Shift+ArrowUp/Down extends the focus edge one visible block. Native line
  // movement handles the inside of a wrapped line, list, quote or code block.
  function extendVertical(editor, direction) {
    const selection = editor.selection();
    const {focus, anchor} = selectionEdges(selection);
    const location = editor.visibleLocation(focus);
    const line = editor.lines[location.line];
    // From a table covered from outside, the next press lands in the next visible block.
    if (selection.start !== selection.end && line?.block.type === 'table') {
      const anchorLine = editor.lines[editor.visibleLocation(anchor).line];
      if (anchorLine?.block.table?.anchor !== line.block.table.anchor) {
        const target = nextRangeUnit(editor, stopForLine(editor, location.line), direction);
        if (!target) return true;
        const offset = offsetInUnit(editor, target, direction, goalColumn(editor));
        if (offset === null) return false;
        applyFocus(editor, selection, offset);
        return true;
      }
    }
    const current = stopForLine(editor, location.line);
    if (!current) return false;
    const editable = editableLines(editor, current);
    if (!editable.length) return false;
    const inside = nextLine(editable, location.line, direction) !== undefined;
    if (inside && !editor.onlySpace(location.line + direction)) return false;
    if (!atVisualEdge(editor, editor.lines[location.line].element, direction)) return false;
    const next = nextLine(editable, location.line, direction);
    const target = inside ? {first: next, last: next} : nextRangeUnit(editor, current, direction);
    // No visible block past this edge: clamp instead of letting native
    // movement put the focus on a trailing/leading spacing line.
    if (!target) return true;
    const offset = offsetInUnit(editor, target, direction, goalColumn(editor));
    if (offset === null) return false;
    applyFocus(editor, selection, offset);
    return true;
  }

  // Shift+ArrowLeft/Right extends the focus edge across spacing, hidden rows,
  // math and dividers. Adjacent text lines stay native so lists, quotes and
  // code move one line per press.
  function extendHorizontal(editor, direction) {
    const selection = editor.selection();
    const {focus} = selectionEdges(selection);
    const location = editor.visibleLocation(focus);
    const total = visibleLength(editor, location.line);
    if (direction < 0 ? location.visible > 0 : location.visible < total) return false;
    const immediate = location.line + direction;
    const currentMath = editor.lines[location.line].block.math?.anchor;
    if (
      currentMath !== undefined &&
      editor.lines[immediate]?.block.math?.anchor === currentMath &&
      editor.lines[immediate].block.type === 'math'
    )
      return false;
    const index = nextTextLine(editor, immediate, direction);
    if (index === null) return true;
    if (index === immediate && !editor.lines[index].block.math) return false;
    let target = index;
    const {block} = editor.lines[target];
    const table = block.type === 'table' && block.table;
    // A table is one object for a range that crosses it from outside: cover the
    // whole table so the outline and the Markdown copy include every row.
    if (table) {
      while (editor.lines[target + direction]?.block.table?.anchor === table.anchor)
        target += direction;
      applyFocus(
        editor,
        selection,
        direction < 0 ? editor.offsets.prefix(target) : editor.lineEnd(target),
      );
      return true;
    }
    applyFocus(
      editor,
      selection,
      editor.sourceForVisible(target, direction < 0 ? visibleLength(editor, target) : 0),
    );
    return true;
  }

  // Ctrl+Shift+Up/Down: the browser's paragraph selection with spacing and
  // hidden rows skipped. Up keeps the goal x; down reaches the block end.
  function extendParagraph(editor, direction) {
    if (editor.currentCell?.()) return false;
    const selection = editor.selection();
    const {focus} = selectionEdges(selection);
    const location = editor.visibleLocation(focus);
    const index = nextTextLine(editor, location.line + direction, direction);
    if (index === null) return false;
    const offset =
      direction > 0
        ? editor.sourceForVisible(index, visibleLength(editor, index))
        : editor.sourceForVisible(index, visibleAt(editor, index, goalColumn(editor), -1) ?? 0);
    applyFocus(editor, selection, offset);
    return true;
  }

  function extendToBound(editor, edge) {
    const selection = editor.selection();
    const bounds = editor.visibleBounds();
    if (bounds.start === bounds.end) return false;
    applyFocus(editor, selection, edge === 'start' ? bounds.start : bounds.end);
    return true;
  }

  function snapFocus(editor, direction) {
    const selection = editor.selection();
    if (selection.start === selection.end) return false;
    const {focus} = selectionEdges(selection);
    const location = editor.visibleLocation(focus);
    if (textLine(editor, location.line)) return false;
    const index =
      nextTextLine(editor, location.line, direction) ??
      nextTextLine(editor, location.line, -direction);
    if (index === null) return false;
    applyFocus(
      editor,
      selection,
      editor.sourceForVisible(index, direction < 0 ? visibleLength(editor, index) : 0),
    );
    return true;
  }

  // Where an end of a selection belongs when it is on a divider, in the space between two
  // blocks, or below a section's title: at the text it was dragged over. None of those is
  // text, and an edit would join what they keep apart. An end in the space beyond a divider
  // or formula stays, as the selection has no other way to take that block.
  function withoutGap(editor, offset, direction) {
    const {line, visible} = editor.visibleLocation(offset);
    const above = editor.lines[editor.spacingRow(line - 1, line) ? line - 2 : line - 1];
    const belowTitle = !visible && above?.block.type === 'details-summary';
    const divider = editor.lines[line].block.type === 'divider';
    if (!divider && !editor.isGap(line) && !(belowTitle && direction < 0)) return offset;
    const near = editor.lines[line + direction]?.block;
    if (!divider && (near.type === 'divider' || near.math)) return offset;
    const index = nextTextLine(editor, line + direction, direction);
    if (index === null) return offset;
    return editor.sourceForVisible(index, direction < 0 ? visibleLength(editor, index) : 0);
  }

  function trimRange(editor, start, end) {
    if (editor.offsets.locate(start).line === editor.offsets.locate(end).line) return {start, end};
    const from = withoutGap(editor, start, 1);
    return {start: from, end: Math.max(from, withoutGap(editor, end, -1))};
  }

  function leaveGaps(editor) {
    const selection = editor.selection();
    const {start, end} = trimRange(editor, selection.start, selection.end);
    if (start !== selection.start || end !== selection.end)
      editor.setSelection(start, end, selection.direction);
  }

  function extendSelection(editor, key) {
    if (editor.composing) return false;
    if (key === 'ArrowUp') return extendVertical(editor, -1);
    if (key === 'ArrowDown') return extendVertical(editor, 1);
    if (key === 'ArrowLeft') return extendHorizontal(editor, -1);
    if (key === 'ArrowRight') return extendHorizontal(editor, 1);
    return false;
  }

  function placeInTable(editor, unit, direction, x) {
    const lines = editableLines(editor, unit);
    if (!lines.length) return false;
    const table = editor.lines[lines[0]].block.table;
    const memory = editor.tableColumnMemory;
    const remembered = memory?.anchor === table.anchor ? memory.column : 0;
    const column =
      columnAtX(editor, lines[0], x) ?? Math.max(0, Math.min(table.columns - 1, remembered));
    return placeInCell(editor, direction < 0 ? lines.at(-1) : lines[0], column, direction, x);
  }

  function placeInCell(editor, index, column, direction, x) {
    const element = editor.lines[index].state.cells?.[column]?.element;
    const point = element && pointAt(element, x, direction);
    const hit = point && editor.cellAtPoint(point.node, point.offset);
    const edge = direction < 0 ? Number.MAX_SAFE_INTEGER : 0;
    return editor.cellCaret(index, column, hit?.visible ?? edge);
  }

  function placeInLine(editor, unit, direction, x) {
    const lines = editableLines(editor, unit);
    if (!lines.length) return false;
    const index = direction < 0 ? lines.at(-1) : lines[0];
    const visible = visibleAt(editor, index, x, direction);
    editor.setSelection(
      editor.sourceForVisible(index, visible ?? (direction < 0 ? visibleLength(editor, index) : 0)),
    );
    return true;
  }

  // Moves from a selected image to the text or image right beside it on its line.
  function stepOffPicture(editor, {start, body, line}, direction) {
    const offset = direction < 0 ? start : body;
    const {visible} = editor.visibleLocation(offset);
    const text = global.VylkZenInline.visibleText(editor.lines[line].element);
    const beside = editor.imageBeside(offset, direction);
    if (beside) return editor.selectImage(beside.frame);
    if (!text[direction < 0 ? visible - 1 : visible]) return false;
    editor.setSelection(offset);
    return true;
  }

  // Moves the caret one block up or down, skipping blank source lines and the
  // hidden rows of a closed section. Returns false when native line movement
  // should handle the key.
  function moveVertical(editor, direction, options = {}) {
    if (editor.composing) return false;
    // A selected image steps down into the text after it, or up into the text before
    // it; without any, past its line.
    const selected = editor.nodeSelection?.image;
    if (selected && !options.force) {
      if (stepOffPicture(editor, selected, direction)) return true;
      moveVertical(editor, direction, {...options, force: true});
      return true;
    }
    const selection = editor.selection();
    if (selection.start !== selection.end) return false;
    const location = editor.visibleLocation(selection.start);
    const current = stopForLine(editor, location.line);
    if (!current) return false;
    const editable = editableLines(editor, current);
    if (!editable.length) return false;
    // The column is that of the first press, also when the browser makes the first moves.
    const goal = options.edge ? null : goalColumn(editor);
    const beside = !options.force && editor.imageAcross(location.line, direction);
    if (beside) return editor.selectImage(beside.frame);
    const inside = nextLine(editable, location.line, direction) !== undefined;
    // The browser moves within a block, but would stop at the space between two of a quote.
    if (inside && !options.force && !editor.onlySpace(location.line + direction)) return false;
    const {element} = editor.lines[location.line];
    if (!options.force && !atVisualEdge(editor, element, direction)) return false;
    const x = options.x ?? goal;
    const next = nextLine(editable, location.line, direction);
    let target = inside ? {first: next, last: next} : nextUnit(editor, current, direction);
    // A divider is a stop by itself: the next press steps past it.
    while (target && selectableLabel(editor, target) === 'Divider') {
      if (editor.nodeSelection?.first === target.first) {
        editor.clearNodeSelection();
        target = nextUnit(editor, target, direction);
        continue;
      }
      editor.selectNodeUnit(target);
      return true;
    }
    if (!target) return leaveNote(editor, direction);
    editor.clearNodeSelection();
    const image = direction > 0 && editor.leadingImage(editableLines(editor, target)[0]);
    if (image) return editor.selectImage(image.frame);
    const place = editableType(editor, target) === 'table' ? placeInTable : placeInLine;
    return place(editor, target, direction, x);
  }

  // The block a line belongs to has no line to type on beside it, so the caret
  // could not get past it at the top or bottom of a note.
  function closedBlock(editor, index) {
    const type = editor.lines[index]?.block.type;
    return editor.hiddenLine(index) || ['table', 'code', 'quote', 'divider', 'math'].includes(type);
  }

  // The first line from `index` on that is not blank.
  function filledLine(editor, index, direction) {
    while (editor.lines[index]?.block.type === 'blank') index += direction;
    return index;
  }

  // Up from the first block or Down from the last. A block that text cannot be
  // typed beside gets an empty paragraph there. Down also reaches an empty last line.
  function leaveNote(editor, direction) {
    const edge = direction < 0 ? 0 : editor.lines.length - 1;
    if (closedBlock(editor, filledLine(editor, edge, -direction))) {
      editor.startParagraph(direction);
      return true;
    }
    if (direction < 0 || editor.lines[edge].block.type !== 'blank') return false;
    editor.setSelection(editor.length);
    return true;
  }

  // Left at a line's start and Right at its end go to the text beside it. The
  // blank line and the hidden rows between two blocks are not stops.
  // Within one block the browser moves the caret, unless `always` is set.
  function moveHorizontal(editor, direction, always = false) {
    const selection = editor.selection();
    if (selection.start !== selection.end || editor.composing) return false;
    const selected = editor.nodeSelection?.image;
    if (selected && stepOffPicture(editor, selected, direction)) return true;
    const {line, visible} = editor.visibleLocation(
      selected && direction < 0 ? selected.start : selection.start,
    );
    // A selected divider or table is left on its other side.
    const node = !selected && editor.nodeSelection;
    if (!node) {
      if (editor.lines[line].block.type === 'table') return false;
      const picture = !selected && editor.imageBeside(selection.start, direction);
      if (picture) return editor.selectImage(picture.frame);
      if (visible !== (direction < 0 ? 0 : visibleLength(editor, line))) return false;
    }
    const from = node ? (direction < 0 ? node.first : node.last) : line;
    let index = from + direction;
    const skipped = (row) =>
      editor.onlySpace(row.index) ||
      ['open', 'close'].includes(row.fence.kind) ||
      editor.hiddenLine(row.index);
    while (editor.lines[index] && skipped(editor.lines[index])) index += direction;
    const near = editor.lines[index];
    if (!near) {
      if (node) return true;
      if (direction > 0) editor.setSelection(editor.length);
      return line + direction !== index;
    }
    editor.clearNodeSelection();
    if (near.block.type === 'divider') return editor.selectNodeUnit({first: index, last: index});
    if (near.block.type === 'table') {
      const cells = near.state.cells?.length || 1;
      return editor.cellCaret(
        index,
        direction < 0 ? cells - 1 : 0,
        direction < 0 ? Number.MAX_SAFE_INTEGER : 0,
      );
    }
    const image = direction > 0 && editor.leadingImage(index);
    if (image) return editor.selectImage(image.frame);
    // The browser moves from text to the line beside it, but not always off an empty line.
    const text = visibleLength(editor, from) && visibleLength(editor, index);
    if (index === from + direction && text && !always && !node) return false;
    editor.setSelection(
      editor.sourceForVisible(index, direction < 0 ? visibleLength(editor, index) : 0),
    );
    return true;
  }

  const unitRange = (editor, unit) => sourceRange(editor, unit.first, unit.last);
  const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;

  global.VylkZenNavigation = {
    atCellEdge,
    blockUnitForLine,
    blockUnits,
    columnAtX,
    extendParagraph,
    extendSelection,
    extendToBound,
    closedBlock,
    filledLine,
    goalColumn,
    leaveGaps,
    trimRange,
    moveHorizontal,
    itemUnit,
    listUnit,
    unitForLine,
    stops,
    stopForLine,
    listItemUnit,
    listMark,
    moveVertical,
    nextTextLine,
    placeInCell,
    revealFocus,
    sectionUnit,
    selectableLabel,
    snapFocus,
    sourceRange,
    stepOffPicture,
    overlaps,
    unitRange,
    units,
  };
})(typeof window !== 'undefined' ? window : globalThis);
