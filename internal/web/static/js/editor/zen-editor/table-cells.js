(function (global) {
  'use strict';

  const inline = global.VylkZenInline;
  const marks = global.VylkZenMarks;
  const model = global.VylkZenTableModel;
  const {cellPoint} = global.VylkZenTable;
  const {multiCell, rangeRect} = model;

  function cellBounds(cell) {
    const total = cell.visibleEnd - cell.visibleStart;
    return {
      total,
      start: inline.boundary(cell.state, 0) ?? cell.start,
      end: inline.boundary(cell.state, total) ?? cell.end,
    };
  }

  // Cells of a table: the caret and the selection in them, and their text.
  class TableCells {
    cellCaret(lineIndex, column, visible = 0) {
      this.tablePendingSpace = null;
      const cell = this.lines[lineIndex]?.state.cells?.[column];
      if (!cell) return false;
      const local = Math.max(0, Math.min(cell.visibleEnd - cell.visibleStart, visible));
      const point = cellPoint(cell, cell.visibleStart + local);
      global.getSelection?.()?.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
      const source = this.cellOffset({line: this.lines[lineIndex], cell, visible: local});
      this.lastSelection = {start: source, end: source, direction: 'forward'};
      this.updateActiveLine();
      this.syncFormula();
      return true;
    }

    cellAtPoint(node, offset) {
      if (!node || !global.document.createRange) return null;
      const cellElement = inline.closest(node, '.zen-table-cell');
      if (!cellElement || !this.element.contains(cellElement)) return null;
      const line = this.lineAt(cellElement);
      if (line?.block.type !== 'table' || line.block.table.row === 'delimiter') return null;
      const column = Number(cellElement.dataset.column);
      const cell = line.state.cells?.[column];
      if (!cell) return null;
      let visible = 0;
      try {
        const range = global.document.createRange();
        range.setStart(cellElement, 0);
        range.setEnd(node, offset);
        visible = range.toString().replaceAll('​', '').length;
      } catch (_) {}
      visible = Math.min(cell.visibleEnd - cell.visibleStart, visible);
      return {line, cell, element: cellElement, column, visible};
    }

    cellAtLine(line, column) {
      const cell = line?.state.cells?.[column];
      return cell ? {line, cell, column, visible: 0, element: cell.element} : null;
    }

    // Where text written at a place in a cell goes. An empty one keeps its padding.
    cellOffset({line, cell, visible}) {
      const base = this.offsets.prefix(line.index);
      if (cell.state.visible) return base + (inline.boundary(cell.state, visible) ?? cell.start);
      return base + Math.min(cell.segmentStart + 1, cell.segmentEnd);
    }

    currentCell() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount || !this.element.contains(selection.focusNode)) return null;
      return this.cellAtPoint(selection.focusNode, selection.focusOffset);
    }

    cellRange(anchor, head) {
      const anchorTable = anchor.line.block.table.anchor;
      if (head.line.block.table.anchor !== anchorTable) return null;
      const anchorRow = this.visualRow(anchorTable, anchor.line.index);
      const headRow = this.visualRow(anchorTable, head.line.index);
      if (anchorRow === null || headRow === null) return null;
      const columns = {anchorCol: anchor.column, headCol: head.column};
      return {anchorTable, anchorRow, headRow, ...columns, anchor, head};
    }

    rangeFromNative() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount) return null;
      const anchor = this.cellAtPoint(selection.anchorNode, selection.anchorOffset);
      const focus = this.cellAtPoint(selection.focusNode, selection.focusOffset);
      return anchor && focus ? this.cellRange(anchor, focus) : null;
    }

    setTableRange(anchor, head) {
      this.typingGroup = null;
      this.clearTableRange();
      const range = this.cellRange(anchor, head);
      if (!range) return;
      const rect = rangeRect(range);
      const table = this.tableRange(range.anchorTable);
      const lines = [table.header, ...table.rows];
      for (let row = rect.firstRow; row <= rect.lastRow; row++)
        for (let column = rect.firstColumn; column <= rect.lastColumn; column++)
          this.lines[lines[row]]?.state.cells?.[column]?.element.classList.add('is-table-selected');
      this.tableRangeSelection = range;
      this.cellCaret(head.line.index, head.column, head.visible);
    }

    clearTableRange() {
      this.tableRangeSelection = null;
      for (const element of this.element.querySelectorAll('.is-table-selected'))
        element.classList.remove('is-table-selected');
    }

    selectedCellRange() {
      const range = this.tableRangeSelection || this.rangeFromNative();
      return range && multiCell(range) ? range : null;
    }

    // The cells of a range over more than one cell, row by row.
    selectedCells() {
      const range = this.selectedCellRange();
      if (!range) return null;
      const rect = rangeRect(range);
      const cells = [];
      for (let row = rect.firstRow; row <= rect.lastRow; row++) {
        const line = this.lines[this.rowLine(range.anchorTable, row)];
        for (let column = rect.firstColumn; column <= rect.lastColumn; column++) {
          const cell = this.cellAtLine(line, column);
          if (cell) cells.push(cell);
        }
      }
      return cells;
    }

    restoreCellRange({anchor, head}) {
      const cell = ({line, column}) => this.cellAtLine(this.lines[line.index], column);
      this.setTableRange(cell(anchor), cell(head));
    }

    // A shortcut chord or a click ends the range; ordinary typing replaces it.
    resetTableRange() {
      this.tablePendingSpace = null;
      this.typingGroup = null;
      if (this.tableRangeSelection) this.clearTableRange();
    }

    selectionInCell(cellInfo) {
      const {start, end} = cellBounds(cellInfo.cell);
      const base = this.offsets.prefix(cellInfo.line.index);
      const selection = this.selection();
      const clamp = (offset) => Math.max(start, Math.min(end, offset - base));
      return {start: clamp(selection.start), end: clamp(selection.end)};
    }

    visibleOffsetInCell(cell, source) {
      const total = cell.visibleEnd - cell.visibleStart;
      for (let visible = 0; visible <= total; visible++)
        if ((inline.boundary(cell.state, visible) ?? cell.start) >= source) return visible;
      return total;
    }

    pendingSpaceIn(cellInfo) {
      const pending = this.tablePendingSpace;
      return pending?.line === cellInfo.line.index && pending.column === cellInfo.column
        ? pending
        : null;
    }

    replaceInCell(cellInfo, text, inputType) {
      const {cell, line, column} = cellInfo;
      const base = this.offsets.prefix(line.index);
      const moveTo = (visible) => this.cellCaret(line.index, column, visible);
      if (this.tableRangeSelection) this.clearTableRange();
      if (!cell.state.visible) {
        if (/^[^\S\n]+$/.test(text)) return true;
        this.fillCell(text, (source) => {
          const escaped = model.escapeCell(source);
          const cells = line.block.table.cells.map((entry) => entry.raw);
          while (cells.length < column) cells.push('');
          cells[column] = escaped;
          const [from, to, inserted] = cell.virtual
            ? [line.block.table.inset, line.text.length, model.canonicalRow(cells)]
            : [cell.segmentStart, cell.segmentEnd, ` ${escaped} `];
          this.replaceRange(base + from, base + to, inserted, {inputType});
          moveTo(text.length);
          if (inputType === 'insertText') this.typingGroup = 'type';
        });
        return true;
      }
      const selection = this.selectionInCell(cellInfo);
      const collapsed = selection.start === selection.end;
      let at = cellInfo.visible;
      // GFM trims a cell's edge padding, so a space typed at the end is held
      // and prepended to the next word. One at the start is a no-op.
      if (collapsed && /^\s+$/.test(text) && !at) return true;
      if (collapsed && /^\s+$/.test(text) && at >= cell.state.visible) {
        const count = (this.pendingSpaceIn(cellInfo)?.count || 0) + text.length;
        this.tablePendingSpace = {line: line.index, column, count};
        return true;
      }
      const pending = this.pendingSpaceIn(cellInfo);
      const inserted = pending ? ' '.repeat(pending.count) + text : text;
      this.tablePendingSpace = null;
      let escaped = model.escapeCell(inserted);
      const caret = base + (inline.boundary(cell.state, at) ?? cell.start);
      const place = collapsed ? this.placeTyping({start: caret, end: caret}) : this.selection();
      if (this.insertWithPendingFormats(place, escaped, inputType, inserted.length)) return true;
      let from = collapsed ? place.start - base : selection.start;
      let to = collapsed ? from : selection.end;
      if (!collapsed) {
        const source = (left, right) => this.textBetween(base + left, base + right);
        const range = this.visibleSourceRange(base + from, base + to);
        from = range.start - base;
        to = range.end - base;
        at = this.visibleOffsetInCell(cell, from);
        ({
          start: from,
          end: to,
          inserted: escaped,
        } = marks.visibleEdit(source, from, to, escaped, cell.state.spans));
      }
      const typing = inputType === 'insertText';
      const run = this.typingRun();
      const old = line.text;
      this.replaceRange(base + from, base + to, escaped, {
        inputType,
        group: typing ? 'type' : null,
      });
      if (typing && collapsed) this.checkTyped(run, line.index, old, from + escaped.length - 1);
      moveTo(at + inserted.length);
      if (collapsed) this.keepPlace(base + from + escaped.length);
      return true;
    }

    deleteInCell(cellInfo, byWord, forward) {
      const {cell} = cellInfo;
      const inputType = `delete${byWord ? 'Word' : 'Content'}${forward ? 'Forward' : 'Backward'}`;
      const total = cell.visibleEnd - cell.visibleStart;
      const selection = this.selectionInCell(cellInfo);
      if (selection.start !== selection.end)
        return this.removeInCell(
          cellInfo,
          selection,
          `deleteContent${forward ? 'For' : 'Back'}ward`,
        );
      const local = Math.min(total, cellInfo.visible);
      if (!forward && local >= total && this.pendingSpaceIn(cellInfo)) {
        this.tablePendingSpace = null;
        return true;
      }
      if (forward ? local >= total : local <= 0) return true;
      let from = forward ? local : local - 1;
      let to = from + 1;
      if (byWord) {
        const text = cell.state.text;
        const word = forward
          ? text.slice(local).match(/^(?:\n|[^\S\n]*\S+)/)?.[0]
          : text.slice(0, local).match(/(?:\n|\S+[^\S\n]*)$/)?.[0];
        if (word && forward) to = local + word.length;
        else if (word) from = local - word.length;
      }
      const start =
        inline.charAt(cell.state, from)?.start ?? inline.boundary(cell.state, from) ?? cell.start;
      const end =
        inline.charAt(cell.state, to - 1)?.end ?? inline.boundary(cell.state, to) ?? cell.end;
      return this.removeInCell(cellInfo, {start, end}, inputType);
    }

    removeInCell({cell, line, column}, range, inputType) {
      const base = this.offsets.prefix(line.index);
      const read = (from, to) => this.textBetween(base + from, base + to);
      const visible = this.visibleOffsetInCell(cell, range.start);
      const {active, ...change} = marks.visibleEdit(
        read,
        range.start,
        range.end,
        '',
        cell.state.spans,
      );
      let {start, inserted} = change;
      // A space left at the cell's end is held, like one typed there.
      const held =
        change.end >= cell.end ? /\s*$/.exec(read(cell.start, start) + inserted)[0].length : 0;
      const own = Math.min(held, inserted.length);
      inserted = inserted.slice(0, inserted.length - own);
      start -= held - own;
      this.replaceRange(base + start, base + change.end, inserted, {inputType});
      this.cellCaret(line.index, column, visible);
      if (held) this.tablePendingSpace = {line: line.index, column, count: held};
      const offset = base + change.caret - held;
      if (active) this.pendingFormats = {caret: this.selection().start, offset, active, raw: true};
      else this.keepPlace(offset);
      return true;
    }

    enterInCell(cellInfo, inputType) {
      const {cell, line, column, visible} = cellInfo;
      const base = this.offsets.prefix(line.index);
      const point = this.pastWhole(base + (inline.boundary(cell.state, visible) ?? cell.start));
      const empty = !line.text.slice(cell.segmentStart, cell.segmentEnd).trim();
      if (inputType === 'insertParagraph' && this.fillRow(cellInfo, inputType)) return true;
      // In the last row, Enter on an empty cell or a second Enter at a cell's
      // end leaves the table, as a second Enter leaves a list.
      const range = this.tableRange(line.index);
      if (range?.rows.length && line.index === range.end) {
        const trailing = line.text.slice(cell.start, point - base).match(/<br\s*\/?>\s*$/i);
        const atEnd = visible >= cell.visibleEnd - cell.visibleStart;
        if (empty || (atEnd && trailing)) return this.exitTable(range, trailing, point, inputType);
      }
      if (cell.visibleEnd === cell.visibleStart && empty) return true;
      this.replaceRange(point, point, '<br>', {inputType});
      return this.cellCaret(line.index, column, this.visibleOffsetInCell(cell, point - base) + 1);
    }

    clearSelectedCells(range) {
      return this.replaceSelectionWith(range, '', 'deleteContentBackward');
    }

    selectCellText(cellInfo) {
      this.typingGroup = null;
      const {cell, line} = cellInfo;
      const start = cellPoint(cell, cell.visibleStart);
      const end = cellPoint(cell, cell.visibleEnd);
      global.getSelection?.()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
      const base = this.offsets.prefix(line.index);
      const bounds = cellBounds(cell);
      this.lastSelection = {
        start: base + bounds.start,
        end: base + bounds.end,
        direction: 'forward',
      };
      this.clearTableRange();
      this.updateActiveLine();
    }

    selectTable(anchor) {
      const range = this.tableRange(anchor);
      if (!range) return;
      const columns = this.lines[range.header].block.table.columns;
      const first = this.cellAtLine(this.lines[range.header], 0);
      const last = this.cellAtLine(this.lines[range.rows.at(-1) ?? range.header], columns - 1);
      if (first && last) this.setTableRange(first, last);
    }

    // Ctrl+A selects the cell's text, then the table, then the document.
    selectAllInTable() {
      const cell = this.currentCell();
      if (!cell) return false;
      if (this.tableRangeSelection) {
        this.clearTableRange();
        this.selectNote();
        return true;
      }
      const {anchor} = cell.line.block.table;
      // A selection that reaches the table from outside is already past it.
      if (this.offsets.locate(this.selection().start).line < anchor) return false;
      const {total, start, end} = cellBounds(cell.cell);
      const selection = this.selectionInCell(cell);
      if (!total || (selection.start <= start && selection.end >= end)) this.selectTable(anchor);
      else this.selectCellText(cell);
      return true;
    }

    selectionTouchesTable(selection) {
      if (!selection) return false;
      const first = this.visibleLocation(selection.start).line;
      const last = this.visibleLocation(selection.end).line;
      for (let index = first; index <= last; index++)
        if (this.lines[index]?.block.type === 'table') return true;
      return false;
    }

    // Whether a selection covers text on both sides of a table's edge.
    crossesTable(selection) {
      if (selection.start === selection.end) return false;
      const first = this.visibleLocation(selection.start).line;
      const last = this.visibleLocation(selection.end).line;
      const crosses = [first, last].some((index) => this.lines[index]?.block.type === 'table');
      return crosses && first !== last;
    }
  }

  global.VylkZenEditor.add(TableCells);
})(typeof window !== 'undefined' ? window : globalThis);
