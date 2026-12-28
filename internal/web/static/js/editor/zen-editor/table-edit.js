(function (global) {
  'use strict';

  const places = global.VylkZenPlaces;
  const inline = global.VylkZenInline;
  const model = global.VylkZenTableModel;
  const {applyWidths} = global.VylkZenTable;

  // Menu actions as [method, ...arguments after the table anchor].
  const menuActions = {
    'add-row': (t) => ['tableAddRow'],
    'add-column': (t) => ['tableAddColumn'],
    'row-above': (t) => ['tableInsertRow', t.row, 'above'],
    'row-below': (t) => ['tableInsertRow', t.row, 'below'],
    'row-up': (t) => ['moveRowBy', t.line, -1],
    'row-down': (t) => ['moveRowBy', t.line, 1],
    'row-delete': (t) => ['tableDeleteRow', t.row],
    'column-left': (t) => ['tableInsertColumn', t.column, 'left'],
    'column-right': (t) => ['tableInsertColumn', t.column, 'right'],
    'column-move-left': (t) => ['moveColumnBy', t.column, -1],
    'column-move-right': (t) => ['moveColumnBy', t.column, 1],
    'column-delete': (t) => ['tableDeleteColumn', t.column],
    'sort-asc': (t) => ['tableSort', t.column, 'ascending'],
    'sort-desc': (t) => ['tableSort', t.column, 'descending'],
    'align-default': (t) => ['tableAlignColumn', t.column, null],
    'align-left': (t) => ['tableAlignColumn', t.column, 'left'],
    'align-center': (t) => ['tableAlignColumn', t.column, 'center'],
    'align-right': (t) => ['tableAlignColumn', t.column, 'right'],
    'copy-table': () => ['copyTableToClipboard'],
    'table-delete': () => ['tableDelete'],
  };

  // A table's rows and columns: adding, moving, sorting, aligning and sizing them.
  class TableEdit {
    tableRange(anchor) {
      const start = this.lines[anchor]?.block.table?.anchor;
      if (start === undefined || !this.lines[start]?.block.table) return null;
      const cached = this.tableExtent;
      if (cached?.version === this.structureVersion && cached.range.header === start)
        return cached.range;
      const range = {header: start, delimiter: -1, widths: -1, rows: [], end: start};
      for (let index = start; this.lines[index]?.block.table?.anchor === start; index++) {
        const row = this.lines[index].block.table.row;
        if (row === 'delimiter') range.delimiter = index;
        else if (row === 'widths') range.widths = index;
        else if (row === 'body') range.rows.push(index);
        range.end = index;
      }
      this.tableExtent = {version: this.structureVersion, range};
      return range;
    }

    tableData(anchor) {
      const range = this.tableRange(anchor);
      if (!range) return null;
      const rows = [range.header, ...range.rows].map((index) =>
        this.lines[index].block.table.cells.map((cell) => cell.raw),
      );
      const data = model.padAll(rows, this.lines[range.header].block.table.aligns);
      data.widths = this.lines[range.widths]?.block.table.widths || null;
      return data;
    }

    tableBodyRows(anchor) {
      return this.tableRange(anchor)?.rows.length || 0;
    }

    visualRow(anchor, lineIndex) {
      const range = this.tableRange(anchor);
      if (!range) return null;
      const row = [range.header, ...range.rows].indexOf(lineIndex);
      return row < 0 ? null : row;
    }

    rowLine(anchor, visualRow) {
      const range = this.tableRange(anchor);
      return range ? ([range.header, ...range.rows][visualRow] ?? null) : null;
    }

    // The quotes and item a table is in, as the source its rows start with.
    tableFrame({header}) {
      return places.frame(this.lines[header].block);
    }

    replaceTableLines(first, last, text, inputType = 'insertReplacementText') {
      this.clearTableRange();
      this.replaceRange(this.offsets.prefix(first), this.lineEnd(last), text, {inputType});
    }

    writeTable(anchor, data, inputType) {
      const range = this.tableRange(anchor);
      if (!range) return;
      const table = model.canonicalTable(data.rows, data.aligns, data.widths);
      const {source} = places.framed(table, 0, this.tableFrame(range));
      this.replaceTableLines(range.header, range.end, source, inputType);
    }

    // Row-only edits move the original source lines, so hand-written padding
    // in every row survives them.
    writeBodyLines(anchor, texts) {
      const rows = this.tableRange(anchor)?.rows || [];
      if (rows.length) this.replaceTableLines(rows[0], rows.at(-1), texts.join('\n'));
    }

    // Rewrites the table with `change(data)` applied and puts the caret in the
    // current row at `column(data)`.
    rewriteColumns(anchor, change, column, inputType = 'insertReplacementText') {
      const data = this.tableData(anchor);
      if (!data) return false;
      Object.assign(data, change(data));
      const line = this.currentCell()?.line.index;
      const row = line === undefined ? 0 : (this.visualRow(anchor, line) ?? 0);
      this.writeTable(anchor, data, inputType);
      return this.cellCaret(this.rowLine(anchor, row), column(data), 0);
    }

    // Enter after a row typed with its pipes into an empty one gives each cell its text
    // and goes to the next row. A line of dashes only sets the columns' alignment.
    fillRow({line, column, cell, visible}, inputType) {
      const {anchor, cells} = line.block.table;
      const typed = line.text.slice(cell.start, cell.end).replaceAll('\\|', '|');
      const values = visible === cell.visibleEnd - cell.visibleStart && model.typedRow(typed);
      if (!values || cells.some((other, at) => at !== column && other.raw)) return false;
      const data = this.tableData(anchor);
      const row = this.visualRow(anchor, line.index);
      const rule = model.delimiter(typed);
      if (rule) data.aligns = rule.map(({align}) => align);
      data.rows[row] = rule ? [] : values;
      const next = rule ? row : row + 1;
      data.rows[next] ??= [];
      this.writeTable(anchor, data, inputType);
      return this.cellCaret(this.rowLine(anchor, next), 0);
    }

    tableAddRow(anchor) {
      return this.tableInsertRow(anchor, this.tableBodyRows(anchor), 'below');
    }

    // Inserts an empty body row next to visual row `row`; row 0 is the header,
    // so a row "below" it goes after the delimiter.
    tableInsertRow(anchor, row, where) {
      const range = this.tableRange(anchor);
      const target = row ? range?.rows[row - 1] : range?.delimiter;
      if (target === undefined || target < 0 || (where === 'above' && !row)) return false;
      const cells = new Array(this.lines[range.header].block.table.columns).fill('');
      const source = this.tableFrame(range) + model.canonicalRow(cells);
      const at = where === 'above' ? this.offsets.prefix(target) : this.lineEnd(target);
      this.clearTableRange();
      const text = where === 'above' ? `${source}\n` : `\n${source}`;
      this.replaceRange(at, at, text, {inputType: 'insertReplacementText'});
      return this.cellCaret(this.rowLine(anchor, where === 'above' ? row : row + 1), 0, 0);
    }

    tableDeleteRow(anchor, row) {
      const target = this.rowLine(anchor, row);
      if (row < 1 || target === null) return false;
      const start = this.offsets.prefix(target);
      const end = this.lineEnd(target);
      // Take one adjacent newline with the row so no hole is left behind.
      const [from, to] = target < this.lines.length - 1 ? [start, end + 1] : [start - 1, end];
      this.replaceRange(Math.max(0, from), Math.min(this.length, to), '', {
        inputType: 'deleteContentBackward',
      });
      return this.cellCaret(this.rowLine(anchor, Math.min(row, this.tableBodyRows(anchor))), 0, 0);
    }

    moveRowBy(anchor, lineIndex, direction) {
      const row = this.visualRow(anchor, lineIndex);
      const texts = (this.tableRange(anchor)?.rows || []).map((index) => this.lines[index].text);
      const to = row - 1 + direction;
      if (!row || to < 0 || to >= texts.length) return false;
      texts.splice(to, 0, ...texts.splice(row - 1, 1));
      this.writeBodyLines(anchor, texts);
      return this.cellCaret(this.rowLine(anchor, row + direction), 0, 0);
    }

    // Appends after the widest row, so a ragged row keeps its extra cells.
    tableAddColumn(anchor) {
      return this.rewriteColumns(
        anchor,
        (data) => model.insertColumn(data.rows, data.aligns, data.aligns.length, data.widths),
        (data) => data.aligns.length - 1,
      );
    }

    tableInsertColumn(anchor, column, where) {
      const index = where === 'left' ? column : column + 1;
      return this.rewriteColumns(
        anchor,
        (data) => model.insertColumn(data.rows, data.aligns, index, data.widths),
        () => index,
      );
    }

    tableDeleteColumn(anchor, column) {
      if ((this.lines[anchor]?.block.table?.columns ?? 0) <= 1) return this.tableDelete(anchor);
      return this.rewriteColumns(
        anchor,
        (data) => model.removeColumn(data.rows, data.aligns, column, data.widths),
        (data) => Math.min(column, data.aligns.length - 1),
        'deleteContentBackward',
      );
    }

    // Swaps two columns' cell contents while every pipe and pad stays put.
    moveColumnBy(anchor, column, direction) {
      const range = this.tableRange(anchor);
      const to = column + direction;
      if (!range || to < 0 || to >= this.lines[range.header].block.table.columns) return false;
      const swapped = [];
      for (let index = range.header; index <= range.end; index++) {
        const {table} = this.lines[index].block;
        const prefix = this.lines[index].text.slice(0, table.inset);
        const text = this.lines[index].text.slice(table.inset);
        if (index === range.widths) {
          const widths = table.widths.slice();
          [widths[column], widths[to]] = [widths[to], widths[column]];
          swapped.push(prefix + model.widthsLine(widths));
          continue;
        }
        const cells = model.splitRow(text).cells;
        if (!cells[column] || !cells[to]) return false;
        const [left, right] = [cells[column], cells[to]].sort((a, b) => a.start - b.start);
        swapped.push(
          prefix +
            text.slice(0, left.start) +
            right.raw +
            text.slice(left.end, right.start) +
            left.raw +
            text.slice(right.end),
        );
      }
      const line = this.currentCell()?.line.index ?? range.header;
      this.replaceTableLines(range.header, range.end, swapped.join('\n'));
      return this.cellCaret(line, to, 0);
    }

    tableAlignColumn(anchor, column, align) {
      const range = this.tableRange(anchor);
      const cell = range && this.lines[range.delimiter]?.block.table.cells[column];
      if (!cell || (cell.align || null) === align) return false;
      const selectionBefore = this.selection();
      const base = this.offsets.prefix(range.delimiter);
      this.clearTableRange();
      this.replaceRange(base + cell.start, base + cell.end, model.marker(align), {
        inputType: 'insertReplacementText',
      });
      this.setSelection(selectionBefore.start, selectionBefore.end, selectionBefore.direction);
      this.amendLastStep(selectionBefore);
      return true;
    }

    tableSort(anchor, column, direction) {
      const range = this.tableRange(anchor);
      if (!range?.rows.length) return false;
      const sign = direction === 'descending' ? -1 : 1;
      const key = (index) =>
        this.lines[index].state.cells?.[column]?.state.text ??
        model.plainCell(this.lines[index].block.table.cells[column]?.raw || '');
      const order = range.rows.map((line, index) => ({line, index, key: key(line)}));
      // Equal keys keep their source order in both directions.
      order.sort(
        (left, right) =>
          sign *
            left.key.localeCompare(right.key, undefined, {numeric: true, sensitivity: 'base'}) ||
          left.index - right.index,
      );
      this.writeBodyLines(
        anchor,
        order.map((entry) => this.lines[entry.line].text),
      );
      return this.cellCaret(this.rowLine(anchor, 1), column, 0);
    }

    // Writes the widths comment, or removes it for even columns, as one undo step
    // that leaves the caret on the same text.
    setTableWidths(anchor, widths) {
      const range = this.tableRange(anchor);
      if (!range) return false;
      const line = widths && this.tableFrame(range) + model.widthsLine(widths);
      let edit;
      if (range.widths >= 0) {
        const start = this.offsets.prefix(range.widths);
        const end = this.lineEnd(range.widths);
        edit = line ? {from: start, to: end, text: line} : {from: start - 1, to: end, text: ''};
      } else if (line) {
        const at = this.lineEnd(range.end);
        edit = {from: at, to: at, text: `\n${line}`};
      } else return false;
      const before = this.selection();
      const keep = (offset) =>
        offset <= edit.from
          ? offset
          : Math.max(edit.from, offset + edit.text.length - (edit.to - edit.from));
      this.clearTableRange();
      this.replaceRange(edit.from, edit.to, edit.text, {
        inputType: edit.text ? 'insertReplacementText' : 'deleteContentBackward',
      });
      this.setSelection(keep(before.start), keep(before.end), before.direction);
      this.amendLastStep(before);
      return true;
    }

    // A drag on a column boundary trades width between its two columns; the
    // table's right edge sizes the last column and so the table. The note
    // changes once, on release.
    startColumnResize(event) {
      const handle = event.target.closest('[data-zen-table-resize]');
      const frame = handle?.closest('.zen-table-frame');
      const table = frame?.querySelector('.zen-table');
      const anchor =
        table && this.lineAt(table.querySelector('[data-zen-line]'))?.block.table?.anchor;
      if (anchor === undefined || event.button !== 0) return false;
      event.preventDefault();
      const column = Number(handle.dataset.column);
      const header = this.lines[this.tableRange(anchor).header].state.cells || [];
      const span = Number.parseFloat(frame.style.getPropertyValue('--table-span')) || 100;
      const total = (frame.getBoundingClientRect().width * 100) / span;
      if (!total || header.length < column + 1) return false;
      const start = header.map(
        (cell) => (cell.element.getBoundingClientRect().width / total) * 100,
      );
      const edge = column === header.length - 1;
      const pair = edge
        ? 100 - start.slice(0, -1).reduce((sum, value) => sum + value, 0)
        : start[column] + start[column + 1];
      const minimum = Math.min(
        (Number.parseFloat(global.getComputedStyle(header[column].element).minWidth) / total) *
          100 || 0,
        edge ? start[column] : pair / 2,
      );
      let widths = start;
      const resize = (move) => {
        const delta = ((move.clientX - event.clientX) / total) * 100;
        const width = Math.max(
          minimum,
          Math.min(pair - (edge ? 0 : minimum), start[column] + delta),
        );
        // Past a limit the width stops changing; skip redrawing the same table.
        if (widths !== start && width === widths[column]) return;
        widths = start.slice();
        widths[column] = width;
        if (!edge) widths[column + 1] = pair - width;
        applyWidths(table, widths);
      };
      const finish = () => {
        handle.removeEventListener('pointermove', resize);
        handle.removeEventListener('pointerup', finish);
        handle.removeEventListener('lostpointercapture', finish);
        handle.classList.remove('is-resizing');
        if (widths !== start) this.setTableWidths(anchor, widths);
      };
      handle.setPointerCapture?.(event.pointerId);
      handle.classList.add('is-resizing');
      handle.addEventListener('pointermove', resize);
      handle.addEventListener('pointerup', finish);
      handle.addEventListener('lostpointercapture', finish);
      return true;
    }

    // A double-click on a boundary evens the columns out again.
    resetColumnWidths(event) {
      const table = event.target
        .closest('[data-zen-table-resize]')
        ?.closest('.zen-table-frame')
        ?.querySelector('.zen-table');
      const anchor =
        table && this.lineAt(table.querySelector('[data-zen-line]'))?.block.table?.anchor;
      return anchor !== undefined && this.setTableWidths(anchor, null);
    }

    tableDelete(anchor) {
      const range = this.tableRange(anchor);
      if (!range) return false;
      if (this.tableFrame(range)) {
        this.clearTableRange();
        this.removeUnit({first: range.header, last: range.end}, 'Deleted table');
        return true;
      }
      const start = this.offsets.prefix(range.header);
      const end = this.lineEnd(range.end);
      // Take the table's line breaks too, so the seam keeps one blank line.
      const consumed = /^\n*/.exec(this.source.slice(end))[0].length;
      const more = this.source.slice(end + consumed).trim();
      const before = this.source.slice(0, start);
      this.clearTableRange();
      this.replaceRange(
        start,
        end + consumed,
        more && before && !before.endsWith('\n\n') ? '\n' : '',
        {
          inputType: 'deleteContentBackward',
        },
      );
      this.setSelection(start);
      return true;
    }

    tableMenuAction(action, target) {
      const anchor = this.lines[target.line]?.block.table?.anchor;
      const [method, ...args] = menuActions[action]?.(target) || [];
      if (anchor === undefined || !method) return;
      this[method](anchor, ...args);
      this.settle();
    }

    insertTableAtSelection(payload) {
      const selection = this.selection();
      const first = this.visibleLocation(selection.start);
      const last = this.visibleLocation(selection.end);
      const firstLine = this.lines[first.line];
      const lastLine = this.lines[last.line];
      const {prefix, inner} = firstLine.block;
      const body = prefix.length + (inner?.prefix.length || 0);
      const at = Math.max(body, inline.sourceFromVisible(firstLine.element, first.visible));
      const before = firstLine.text.slice(0, at).trimEnd();
      const after = lastLine.text
        .slice(inline.sourceFromVisible(lastLine.element, last.visible))
        .trimStart();
      const frame = places.holder(firstLine.block);
      const text = Boolean(firstLine.text.slice(body, at).trim());
      const lead = text ? '\n\n' : this.textAbove(first.line, frame) ? '\n' : '';
      const table = model.canonicalTable(payload.rows, payload.aligns);
      const {source, caret} = places.framed(
        `${lead}${table}\n${after ? `\n${after}` : ''}`,
        lead.length + 2,
        frame,
      );
      // The text before it keeps its line.
      const skip = text ? frame.trimEnd().length : 0;
      const start = this.offsets.prefix(first.line) + (text ? before.length : 0);
      this.replaceRange(start, this.lineEnd(last.line), source.slice(skip), {
        inputType: 'insertFromPaste',
      });
      this.setSelection(start + caret - skip);
    }
  }

  global.VylkZenEditor.add(TableEdit);
})(typeof window !== 'undefined' ? window : globalThis);
