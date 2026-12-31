(function (global) {
  'use strict';

  const places = global.VylkZenPlaces;
  const inline = global.VylkZenInline;
  const model = global.VylkZenTableModel;
  const navigation = global.VylkZenNavigation;
  const {multiCell} = model;

  const END = Number.MAX_SAFE_INTEGER;

  // Keys, clicks and typing in a table.
  class TableKeys {
    onClickTable(event) {
      const cellMenu = event.target.closest?.('[data-zen-table-menu]');
      if (cellMenu) {
        const line = this.lineAt(cellMenu);
        if (!line) return false;
        const row = this.visualRow(line.block.table.anchor, line.index);
        const target = {line: line.index, row, column: Number(cellMenu.dataset.column)};
        this.tableMenu?.toggle(cellMenu.dataset.zenTableMenu, target, cellMenu);
        return true;
      }
      const button = event.target.closest?.('[data-zen-table-action]');
      const first = button?.closest('.zen-table-scroll')?.querySelector('[data-zen-line]');
      const table = first && this.lineAt(first)?.block.table;
      if (!table) return false;
      const kind = button.dataset.zenTableAction;
      if (kind === 'add-row') return this.tableAddRow(table.anchor) || true;
      if (kind === 'add-column') return this.tableAddColumn(table.anchor) || true;
      if (kind !== 'table-menu') return false;
      const current = this.currentCell();
      const target =
        current?.line.block.table.anchor === table.anchor
          ? {
              line: current.line.index,
              row: this.visualRow(table.anchor, current.line.index),
              column: current.column,
            }
          : {line: table.anchor, row: 0, column: 0};
      this.tableMenu?.toggle('table', target, button);
      return true;
    }

    // The bar's table button on a touch screen: rows and columns go beside the caret's cell.
    openTableMenu(trigger) {
      const cell = this.currentCell();
      const line = cell?.line.index ?? this.lineAt(this.activeLine).index;
      const row = this.visualRow(this.lines[line].block.table.anchor, line) ?? 0;
      this.tableMenu?.toggle(
        'table',
        {line, row, column: cell?.column ?? 0, beside: true},
        trigger,
      );
    }

    keyTable(event) {
      const selection = this.selection();
      const collapsed = selection.start === selection.end;
      const mod = event.ctrlKey || event.metaKey;
      const plain = !mod && !event.altKey;
      const handled = (result) => {
        event.preventDefault();
        return result;
      };
      const cell = this.currentCell();
      if (!cell) return false;
      const {anchor, columns} = cell.line.block.table;
      const row = this.visualRow(anchor, cell.line.index);
      const total = cell.cell.visibleEnd - cell.cell.visibleStart;
      if (event.altKey && !mod && !event.shiftKey && event.key === 'F10') {
        const trigger = cell.line.element
          .closest('.zen-table-scroll')
          ?.querySelector('.zen-table-actions');
        const target = {line: cell.line.index, row, column: cell.column};
        if (trigger) this.tableMenu?.open('table', target, trigger);
        return handled(true);
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a')
        return this.selectAllInTable() && handled(true);
      if (event.key === 'Tab' && plain) {
        event.preventDefault();
        this.resetTableRange();
        if (event.shiftKey)
          return cell.column > 0 || row > 0
            ? this.moveCell(cell.line.index, cell.column, 'left', END)
            : true;
        if (cell.column < columns - 1 || row < this.tableBodyRows(anchor))
          return this.moveCell(cell.line.index, cell.column, 'right', END);
        return this.tableAddRow(anchor);
      }
      const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
      if (mod && event.altKey && event.shiftKey && event.key.startsWith('Arrow')) {
        const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
        return handled(
          vertical
            ? this.moveRowBy(anchor, cell.line.index, step)
            : this.moveColumnBy(anchor, cell.column, step),
        );
      }
      if (!plain) return false;
      const edge =
        vertical ||
        (event.key === 'ArrowLeft' && cell.visible === 0) ||
        (event.key === 'ArrowRight' && cell.visible === total);
      if (!edge) return false;
      // Up and Down go through the lines of a cell before they leave it.
      if (vertical && !this.tableRangeSelection) {
        const {atCellEdge, goalColumn} = navigation;
        goalColumn(this);
        if (!atCellEdge(this, cell.element, event.key === 'ArrowUp' ? -1 : 1)) return false;
      }
      if (event.shiftKey) {
        // A selection that began outside the table takes it as one object.
        if (!this.tableRangeSelection && !collapsed) {
          const inside = this.rangeFromNative();
          if (!inside || multiCell(inside)) return false;
        }
        return handled(this.extendTableRange(event.key));
      }
      if (!collapsed) return false;
      this.resetTableRange();
      const direction = event.key.slice('Arrow'.length).toLowerCase();
      return handled(this.moveCell(cell.line.index, cell.column, direction));
    }

    beforeInputTable(type, selection, data) {
      // Text dragged here from the note is moved, not typed.
      if (type === 'insertFromDrop' && this.internalDrop?.move) return false;
      const cell = this.currentCell();
      const range = this.tableRangeSelection || this.rangeFromNative();
      if (!cell && !range) return false;
      // Ctrl+A cycles to the whole document; that edit takes the generic path.
      if (this.coversNote(selection)) return false;
      // A selection crossing the table edge has no cell edit; the generic
      // visible edit replaces the whole range.
      if (!range) return selection.start === selection.end;
      const enter = type === 'insertParagraph' || type === 'insertLineBreak';
      if (multiCell(range)) {
        if (type.startsWith('delete')) return this.clearSelectedCells(range);
        const text = enter ? '' : data;
        if (type.startsWith('insert') && typeof text === 'string')
          this.replaceSelectionWith(range, text, type);
        return type.startsWith('insert');
      }
      if (!cell) return false;
      if (type.startsWith('delete'))
        return this.deleteInCell(cell, type.includes('Word'), type.includes('Forward'));
      if (enter) return this.enterInCell(cell, type);
      if (type.startsWith('insert') && typeof data === 'string')
        return this.replaceInCell(cell, data, type);
      return false;
    }

    moveCell(lineIndex, column, direction, visible = direction === 'left' ? END : 0) {
      const table = this.lines[lineIndex]?.block.table;
      if (!table) return false;
      const {anchor, columns} = table;
      const row = this.visualRow(anchor, lineIndex);
      const rows = this.tableBodyRows(anchor);
      this.tableColumnMemory = {anchor, column};
      if (direction === 'left') {
        if (column > 0) return this.cellCaret(lineIndex, column - 1, visible);
        if (row > 0) return this.cellCaret(this.rowLine(anchor, row - 1), columns - 1, visible);
        return this.leaveTable(lineIndex, 'up', 'end');
      }
      if (direction === 'right') {
        if (column < columns - 1) return this.cellCaret(lineIndex, column + 1, visible);
        if (row < rows) return this.cellCaret(this.rowLine(anchor, row + 1), 0, visible);
        return this.leaveTable(lineIndex, 'down', 'start');
      }
      const step = direction === 'down' ? 1 : -1;
      const next = row + step;
      if (next < 0 || next > rows) return this.leaveTable(lineIndex, direction);
      const {goalColumn, placeInCell} = navigation;
      return placeInCell(this, this.rowLine(anchor, next), column, step, goalColumn(this));
    }

    extendTableRange(key) {
      const cell = this.currentCell();
      if (!cell) return false;
      const {anchor, columns} = cell.line.block.table;
      const existing = this.tableRangeSelection;
      const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
      const vertical = key === 'ArrowUp' || key === 'ArrowDown';
      const headRow = this.visualRow(anchor, cell.line.index) + (vertical ? step : 0);
      const headColumn = cell.column + (vertical ? 0 : step);
      if (headColumn < 0 || headColumn >= columns || headRow < 0) return true;
      if (headRow > this.tableBodyRows(anchor)) return true;
      const headLine = this.rowLine(anchor, headRow);
      const head = this.cellAtLine(this.lines[headLine], headColumn);
      const start = existing
        ? this.cellAtLine(this.lines[existing.anchor.line.index], existing.anchorCol)
        : this.cellAtLine(cell.line, cell.column);
      if (!head || !start) return true;
      this.setTableRange(start, head);
      return this.cellCaret(headLine, headColumn, step < 0 ? END : 0) || true;
    }

    leaveTable(lineIndex, direction, edge = null) {
      const step = direction === 'up' ? -1 : 1;
      if (this.navigateBlock(step, edge ? {force: true, edge} : {force: true})) return true;
      const target = this.nearestVisibleLine(lineIndex + step, step);
      if (target < 0) return false;
      const visible = step < 0 ? inline.visibleLength(this.lines[target].element) : 0;
      this.setSelection(this.sourceForVisible(target, visible));
      return true;
    }

    // Drops the break Enter just typed, or an empty last row, and puts the caret on an
    // empty line after the table, reusing one that is already there.
    exitTable(range, trailing, point, inputType) {
      const last = this.lines[range.end];
      const end = this.lineEnd(range.end);
      const spare = range.rows.length > 1 && last.block.table.cells.every(({raw}) => !raw);
      const from = trailing
        ? point - trailing[0].length
        : spare
          ? this.lineEnd(range.end - 1)
          : end;
      const kept = trailing ? this.source.slice(point, end) : '';
      const frame = this.tableFrame(range);
      if (frame) {
        const [first, second] = [1, 2].map((step) => this.lines[range.end + step]);
        const there = [first, second].every((row) => row && places.emptyRow(row));
        const {gap, caret} = this.paragraphBelow(range.end, frame);
        const ready = there && second.text === frame;
        if (from < end || !ready)
          this.replaceRange(from, end, kept + (ready ? '' : gap), {inputType});
        this.setSelection(
          from + kept.length + (ready ? first.text.length + frame.length + 2 : caret),
        );
        return true;
      }
      const next = this.lines[range.end + 1];
      const tail = next?.text === '' && range.end + 2 === this.lines.length;
      const reuse = next?.text === '' && this.lines[range.end + 2]?.text === '';
      const gap = reuse ? '' : tail ? '\n' : '\n\n';
      if (from < end || gap) this.replaceRange(from, end, kept + gap, {inputType});
      this.setSelection(from + kept.length + 2);
      return true;
    }
  }

  global.VylkZenEditor.add(TableKeys);
})(typeof window !== 'undefined' ? window : globalThis);
