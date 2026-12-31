(function (global) {
  'use strict';

  // The blocks of a note as people see them: what the caret steps over, and what moves as one.

  const {isList} = global.VylkZenPlaces;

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

  const isItem = (line) => isList(line?.block.type);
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

  const unitRange = (editor, unit) => sourceRange(editor, unit.first, unit.last);
  const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;

  global.VylkZenUnits = {
    blockUnitForLine,
    blockUnits,
    itemUnit,
    listItemUnit,
    listMark,
    listUnit,
    overlaps,
    sectionUnit,
    selectableLabel,
    sourceRange,
    stopForLine,
    stops,
    unitForLine,
    unitRange,
    units,
  };
})(typeof window !== 'undefined' ? window : globalThis);
