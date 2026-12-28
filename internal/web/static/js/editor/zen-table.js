(function (global) {
  'use strict';

  const model = global.VylkZenTableModel;
  const inline = global.VylkZenInline;
  const {SHOW_TEXT = 4, FILTER_ACCEPT = 1, FILTER_SKIP = 3} = global.NodeFilter || {};
  const TEXT_NODE = 3;
  const END = Number.MAX_SAFE_INTEGER;
  const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  const escapeHTML = (value) => String(value || '').replace(/[&<>"']/g, (char) => entities[char]);

  function inlineHTML(source) {
    const marked = global.marked;
    if (!marked?.parseInline || !marked.Renderer) return escapeHTML(source);
    const renderer = new marked.Renderer();
    renderer.html = (token) => escapeHTML(token.text ?? token.raw ?? '');
    const extensions = global.VylkPreviewMarkdown?.extensions();
    return marked.parseInline(source || '', {gfm: true, extensions, renderer});
  }

  function tableHTML(rows, aligns) {
    const row = (cells, tag) =>
      `<tr>${cells
        .map((cell, index) => {
          const align = aligns[index] ? ` align="${aligns[index]}"` : '';
          return `<${tag}${align}>${inlineHTML(cell)}</${tag}>`;
        })
        .join('')}</tr>`;
    const body = rows
      .slice(1)
      .map((cells) => row(cells, 'td'))
      .join('');
    return `<table><thead>${row(rows[0] || [], 'th')}</thead>${body && `<tbody>${body}</tbody>`}</table>`;
  }

  function renderCell(element, source, start, end, block) {
    const state = inline.createState(source, block);
    Object.assign(state, {bodyStart: start, end, after: start});
    if (!inline.renderBody(element, source, state, start, end)) inline.appendCaretAnchor(element);
    return state;
  }

  // A table row is one source line with several editable cells. Each cell owns
  // its inline state; the row state concatenates them and maps every caret
  // boundary through the pipes and padding between them.
  function renderRow(element, source, block, previous = null) {
    const table = block.table;
    const state = {
      ...inline.createState(source, block),
      bodyStart: 0,
      cells: [],
    };
    if (table.row === 'widths') {
      element.classList.add('zen-table-widths');
      element.setAttribute('aria-hidden', 'true');
      inline.skip(state, 0, source.length);
      // The row is placed after rendering; its table takes the widths then.
      global.queueMicrotask?.(() => applyWidths(element.closest?.('.zen-table'), table.widths));
      return state;
    }
    if (table.row === 'delimiter') {
      element.classList.add('zen-table-delimiter');
      element.setAttribute('aria-hidden', 'true');
      const filler = document.createElement('td');
      filler.className = 'zen-table-delimiter-cell';
      filler.colSpan = Math.max(1, table.columns);
      element.append(filler);
      inline.skip(state, 0, source.length);
      return state;
    }
    const header = table.row === 'header';
    element.classList.add('zen-table-row', header ? 'zen-table-header' : 'zen-table-body');
    element.setAttribute('aria-rowindex', String((table.visualRow ?? 0) + 1));
    let lastEnd = 0;
    for (let index = 0; index < table.columns; index++) {
      const sourceCell = table.cells[index];
      const at = source.length;
      const prior = previous?.cells[index];
      let element_, cell;
      if (
        prior &&
        sourceCell.start === prior.state.bodyStart &&
        sourceCell.end === prior.state.end &&
        sourceCell.raw === previous.block.table.cells[index].raw
      ) {
        element_ = prior.element;
        cell = prior.state;
        cell.source = source;
        cell.block = block;
      } else {
        element_ = document.createElement(header ? 'th' : 'td');
        element_.className = 'zen-table-cell';
        element_.dataset.column = String(index);
        element_.setAttribute('aria-colindex', String(index + 1));
        if (header) element_.setAttribute('scope', 'col');
        if (table.aligns[index]) element_.dataset.align = table.aligns[index];
        cell = renderCell(element_, source, sourceCell?.start ?? at, sourceCell?.end ?? at, block);
        // A trailing break draws no line of its own; a zero-width anchor gives the
        // caret one, as an empty Rich line has.
        if (sourceCell?.raw.trim() && element_.lastChild?.nodeName === 'BR')
          element_.append('\u200b');
        if (header || index === 0) {
          const label = header ? 'Column actions' : 'Row actions';
          const data = {zenTableMenu: header ? 'column' : 'row', column: String(index)};
          const button = inline.iconButton('zen-table-cell-menu', label, 'dots', data, {
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
          });
          button.tabIndex = -1;
          element_.append(button);
        }
        if (prior) prior.element.replaceWith(element_);
        else element.append(element_);
      }
      const visibleStart = state.visible;
      const contentStart = inline.boundary(cell, 0) ?? at;
      const contentEnd = inline.boundary(cell, cell.visible) ?? at;
      if (contentStart > lastEnd)
        state.syntax.push({from: lastEnd, to: contentStart, visible: visibleStart});
      state.spans.push(...cell.spans);
      state.links.push(...cell.links);
      state.formulas.push(...cell.formulas);
      state.text += cell.text;
      state.visible += cell.visible;
      state.cells.push({
        index,
        element: element_,
        state: cell,
        start: contentStart,
        end: contentEnd,
        segmentStart: sourceCell?.segmentStart ?? contentStart,
        segmentEnd: sourceCell?.segmentEnd ?? contentStart,
        visibleStart,
        visibleEnd: state.visible,
        header,
        virtual: !sourceCell,
      });
      lastEnd = contentEnd;
    }
    if (lastEnd < source.length)
      state.syntax.push({from: lastEnd, to: source.length, visible: state.visible});
    return state;
  }

  // Only reuse cells with unchanged source offsets in an intact body row.
  function patchRow(element, source, block, previous) {
    const old = previous?.block.table;
    const next = block.table;
    if (
      old?.row !== 'body' ||
      next.row !== 'body' ||
      old.anchor !== next.anchor ||
      old.visualRow !== next.visualRow ||
      old.columns !== next.columns ||
      old.cells.length !== old.columns ||
      next.cells.length !== next.columns ||
      old.aligns.some((align, i) => align !== next.aligns[i]) ||
      block.details ||
      previous.block.details ||
      block.callout ||
      previous.block.callout ||
      previous.cells.some((cell) => cell.element.parentNode !== element) ||
      source.includes('\\') ||
      previous.source.includes('\\')
    )
      return null;
    return renderRow(element, source, block, previous);
  }

  function cellAtVisible(element, visible) {
    const cells = inline.state(element)?.cells;
    if (!cells?.length) return null;
    return cells.find((cell) => visible <= cell.visibleEnd) || cells.at(-1);
  }

  const trailingBreak = /<br\s*\/?>$/i;
  const leadingBreak = /^<br\s*\/?>/i;

  // Whether the DOM point sits right before a `<br>` in its cell. A break takes
  // no visible character, so this is what tells its two sides apart.
  function beforeBreak(cellElement, node, offset) {
    let next;
    if (node.nodeType === TEXT_NODE && offset < node.data.length) return false;
    if (node.nodeType !== TEXT_NODE && node.childNodes[offset]) next = node.childNodes[offset];
    else {
      next = node;
      while (next && next !== cellElement && !next.nextSibling) next = next.parentNode;
      next = next && next !== cellElement ? next.nextSibling : null;
    }
    while (next?.firstChild) next = next.firstChild;
    return next?.nodeName === 'BR';
  }

  // `after` picks the start of the next text over the end of this one: a `<br>`
  // between them takes no visible character, so both name the same position.
  function cellPoint(cell, visible, after = false) {
    let remaining = Math.max(0, Math.min(cell.visibleEnd, visible) - cell.visibleStart);
    const walker = document.createTreeWalker(cell.element, SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest?.('.zen-table-cell') === cell.element
          ? FILTER_ACCEPT
          : FILTER_SKIP,
    });
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (last) return {node, offset: 0};
      if (remaining < node.data.length || (remaining === node.data.length && !after))
        return {node, offset: remaining};
      if (remaining === node.data.length) last = {node, offset: remaining};
      remaining -= node.data.length;
    }
    return last || {node: cell.element, offset: 0};
  }

  // The scroll box is the top-level block. It owns the table and its add-row,
  // add-column and actions controls, none of which belong to a source line.
  function tableContainer(first, used) {
    const current = first.element.closest?.('.zen-table-scroll');
    if (current && !used.has(current)) {
      used.add(current);
      return current;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'zen-table-scroll';
    wrapper.innerHTML =
      '<div class="zen-table-frame"><table class="zen-table"><tbody></tbody></table>' +
      '<div class="zen-table-controls" role="group" aria-label="Table controls"></div></div>';
    const button = (className, action, label, icon, attributes) =>
      inline.iconButton(className, label, icon, {zenTableAction: action}, attributes);
    wrapper.querySelector('.zen-table-controls').append(
      button('zen-table-actions', 'table-menu', 'Table actions', 'dots', {
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-keyshortcuts': 'Alt+F10',
      }),
      button('zen-table-add-row', 'add-row', 'Add row', 'plus'),
      button('zen-table-add-column', 'add-column', 'Add column', 'plus'),
    );
    used.add(wrapper);
    return wrapper;
  }

  // Column shares from the widths comment, or even columns without one. The
  // resize handles sit on the boundaries between columns.
  function applyWidths(table, widths) {
    const frame = table?.closest('.zen-table-frame');
    if (!frame) return;
    const columns = Number(table.getAttribute('aria-colcount')) || widths?.length || 1;
    // Widths are percentages of the available width; columns adding up to less narrow the frame.
    const shares = widths?.length === columns ? widths : Array(columns).fill(100 / columns);
    const total = shares.reduce((sum, value) => sum + value, 0);
    const percent = shares.map((value) => (value / total) * 100);
    const span = Math.min(100, total);
    let colgroup = table.querySelector(':scope > colgroup');
    if (!colgroup)
      colgroup = table.insertBefore(document.createElement('colgroup'), table.firstChild);
    while (colgroup.children.length > columns) colgroup.lastChild.remove();
    while (colgroup.children.length < columns) colgroup.append(document.createElement('col'));
    percent.forEach((value, index) => (colgroup.children[index].style.width = `${value}%`));
    frame.style.setProperty('--table-columns', String(columns));
    if (span < 100) frame.style.setProperty('--table-span', `${span}%`);
    else frame.style.removeProperty('--table-span');
    let handles = frame.querySelector('.zen-table-resizers');
    if (!handles) {
      handles = document.createElement('div');
      handles.className = 'zen-table-resizers';
      handles.contentEditable = 'false';
      frame.append(handles);
    }
    // One handle per column's right edge; the last one sizes the table itself.
    while (handles.children.length > columns) handles.lastChild.remove();
    while (handles.children.length < columns) {
      const handle = document.createElement('div');
      handle.className = 'zen-table-resize';
      handle.dataset.zenTableResize = '';
      handle.dataset.column = String(handles.children.length);
      handle.setAttribute('role', 'separator');
      handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', 'Resize column');
      handle.title = 'Drag to resize. Double-click for even columns.';
      handles.append(handle);
    }
    let at = 0;
    for (const [index, handle] of [...handles.children].entries()) {
      at += percent[index];
      handle.style.setProperty('--resize-at', `${at}%`);
    }
  }

  // The scroll box, its body and the source lines it holds, for `groupLines`.
  // Explicit counts keep assistive technology from counting the hidden
  // delimiter row or the control strips.
  function group(allLines, index, used) {
    const first = allLines[index];
    const anchor = first.block.table.anchor;
    const root = tableContainer(first, used);
    const members = [];
    let cursor = index;
    let rows = 0;
    let widths = null;
    for (; allLines[cursor]?.block.table?.anchor === anchor; cursor++) {
      members.push(allLines[cursor].element);
      const row = allLines[cursor].block.table;
      if (row.row === 'widths') widths = row.widths;
      else if (row.row !== 'delimiter') rows++;
    }
    const table = root.querySelector('.zen-table');
    table.setAttribute('aria-rowcount', String(rows));
    table.setAttribute('aria-colcount', String(first.block.table.columns));
    applyWidths(table, widths);
    return {root, body: table.tBodies[0], members, cursor};
  }

  const multiCell = (range) =>
    Boolean(range && (range.anchorRow !== range.headRow || range.anchorCol !== range.headCol));

  function rangeRect(range) {
    return {
      firstRow: Math.min(range.anchorRow, range.headRow),
      lastRow: Math.max(range.anchorRow, range.headRow),
      firstColumn: Math.min(range.anchorCol, range.headCol),
      lastColumn: Math.max(range.anchorCol, range.headCol),
    };
  }

  function cellBounds(cell) {
    const total = cell.visibleEnd - cell.visibleStart;
    return {
      total,
      start: inline.boundary(cell.state, 0) ?? cell.start,
      end: inline.boundary(cell.state, total) ?? cell.end,
    };
  }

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

  class TableMethods {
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

    replaceTableLines(first, last, text, inputType = 'insertReplacementText') {
      this.clearTableRange();
      this.replaceRange(this.offsets.prefix(first), this.lineEnd(last), text, {inputType});
    }

    writeTable(anchor, data, inputType) {
      const range = this.tableRange(anchor);
      if (range)
        this.replaceTableLines(
          range.header,
          range.end,
          model.canonicalTable(data.rows, data.aligns, data.widths),
          inputType,
        );
    }

    // Row-only edits move the original source lines, so hand-written padding
    // in every row survives them.
    writeBodyLines(anchor, texts) {
      const rows = this.tableRange(anchor)?.rows || [];
      if (rows.length) this.replaceTableLines(rows[0], rows.at(-1), texts.join('\n'));
    }

    // The source offset of a visible position in a cell, on the chosen side of a break.
    cellSource(lineIndex, cell, visible, onBreak = false) {
      const at = inline.boundary(cell.state, visible) ?? cell.start;
      const before = this.lines[lineIndex].text.slice(cell.start, at).match(trailingBreak);
      return onBreak && before ? at - before[0].length : at;
    }

    cellCaret(lineIndex, column, visible = 0, onBreak = false) {
      this.tablePendingSpace = null;
      const cell = this.lines[lineIndex]?.state.cells?.[column];
      if (!cell) return false;
      const local = Math.max(0, Math.min(cell.visibleEnd - cell.visibleStart, visible));
      const at = this.cellSource(lineIndex, cell, local, onBreak);
      const afterBreak = trailingBreak.test(this.lines[lineIndex].text.slice(cell.start, at));
      const point = cellPoint(cell, cell.visibleStart + local, afterBreak);
      global.getSelection?.()?.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
      const source = this.offsets.prefix(lineIndex) + at;
      this.lastSelection = {start: source, end: source, direction: 'forward'};
      this.updateActiveLine?.();
      this.syncFormula?.();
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
      const onBreak = beforeBreak(cellElement, node, offset);
      return {line, cell, element: cellElement, column, visible, onBreak};
    }

    cellAtLine(line, column) {
      const cell = line?.state.cells?.[column];
      return cell ? {line, cell, column, visible: 0, element: cell.element} : null;
    }

    currentCell() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount || !this.element.contains(selection.focusNode)) return null;
      return this.cellAtPoint(selection.focusNode, selection.focusOffset);
    }

    cellRange(anchor, head, outsideAnchor = null) {
      const anchorTable = anchor.line.block.table.anchor;
      if (head.line.block.table.anchor !== anchorTable) return null;
      const anchorRow = this.visualRow(anchorTable, anchor.line.index);
      const headRow = this.visualRow(anchorTable, head.line.index);
      if (anchorRow === null || headRow === null) return null;
      const columns = {anchorCol: anchor.column, headCol: head.column};
      return {anchorTable, anchorRow, headRow, ...columns, anchor, head, outsideAnchor};
    }

    rangeFromNative() {
      const selection = global.getSelection?.();
      if (!selection?.rangeCount) return null;
      const anchor = this.cellAtPoint(selection.anchorNode, selection.anchorOffset);
      const focus = this.cellAtPoint(selection.focusNode, selection.focusOffset);
      return anchor && focus ? this.cellRange(anchor, focus) : null;
    }

    setTableRange(anchor, head, outsideAnchor = null) {
      this.typingGroup = null;
      this.clearTableRange();
      const range = this.cellRange(anchor, head, outsideAnchor);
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
      const moveTo = (visible) => this.cellCaret(line.index, column, visible, cellInfo.onBreak);
      if (this.tableRangeSelection) this.clearTableRange();
      if (!cell.state.visible) {
        if (/^[^\S\n]+$/.test(text)) return true;
        this.fillCell(text, (source) => {
          const escaped = model.escapeCell(source);
          const cells = line.block.table.cells.map((entry) => entry.raw);
          while (cells.length < column) cells.push('');
          cells[column] = escaped;
          const [from, to, inserted] = cell.virtual
            ? [0, line.text.length, model.canonicalRow(cells)]
            : [cell.segmentStart, cell.segmentEnd, ` ${escaped} `];
          this.replaceRange(base + from, base + to, inserted, {inputType});
          moveTo(text.replace(/\n/g, '').length);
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
      const caret = base + this.cellSource(line.index, cell, at, cellInfo.onBreak);
      const place = collapsed ? this.placeTyping({start: caret, end: caret}) : this.selection();
      if (this.insertWithPendingFormats(place, escaped, inputType, inserted.length)) return true;
      let from = collapsed ? place.start - base : selection.start;
      let to = collapsed ? from : selection.end;
      if (!collapsed) {
        const source = (left, right) => this.textBetween(base + left, base + right);
        at = this.visibleOffsetInCell(cell, from);
        ({
          start: from,
          end: to,
          inserted: escaped,
        } = inline.visibleEdit(source, from, to, escaped, cell.state.spans));
      }
      const typing = inputType === 'insertText';
      const run = this.typingRun();
      const old = line.text;
      this.replaceRange(base + from, base + to, escaped, {
        inputType,
        group: typing ? 'type' : null,
      });
      if (typing && collapsed) this.checkTyped(run, line.index, old, from + escaped.length - 1);
      moveTo(at + inserted.replace(/\n/g, '').length);
      if (collapsed) this.keepPlace(base + from + escaped.length);
      return true;
    }

    deleteInCell(cellInfo, byWord, forward) {
      const {cell, line, column} = cellInfo;
      const base = this.offsets.prefix(line.index);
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
      // A line break in the cell is `<br>` in the source; Backspace after it or
      // Delete before it removes the break, not the letter beyond it.
      const caretSource = this.cellSource(line.index, cell, local, cellInfo.onBreak);
      const text = line.text;
      const brk = forward
        ? text.slice(caretSource, cell.end).match(leadingBreak)
        : text.slice(cell.start, caretSource).match(trailingBreak);
      if (brk && !byWord) {
        const from = forward ? caretSource : caretSource - brk[0].length;
        this.replaceRange(base + from, base + from + brk[0].length, '', {inputType});
        return this.cellCaret(line.index, column, local);
      }
      if (forward ? local >= total : local <= 0) return true;
      let from = forward ? local : local - 1;
      let to = from + 1;
      if (byWord) {
        const text = cell.state.text;
        const word = forward
          ? text.slice(local).match(/^\s*\S+/)?.[0]
          : text.slice(0, local).match(/\S+\s*$/)?.[0];
        if (word && forward) to = local + word.length;
        else if (word) from = local - word.length;
      }
      const start =
        inline.charAt(cell.state, from)?.start ?? inline.boundary(cell.state, from) ?? cell.start;
      const end =
        inline.charAt(cell.state, to - 1)?.end ?? inline.boundary(cell.state, to) ?? cell.end;
      return this.removeInCell(cellInfo, {start, end}, inputType);
    }

    removeInCell({cell, line, column, onBreak}, range, inputType) {
      const base = this.offsets.prefix(line.index);
      const read = (from, to) => this.textBetween(base + from, base + to);
      const visible = this.visibleOffsetInCell(cell, range.start);
      const {active, ...change} = inline.visibleEdit(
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
      this.cellCaret(line.index, column, visible, onBreak);
      if (held) this.tablePendingSpace = {line: line.index, column, count: held};
      const offset = base + change.caret - held;
      if (active) this.pendingFormats = {caret: this.selection().start, offset, active, raw: true};
      else this.keepPlace(offset);
      return true;
    }

    tablePayload(anchor, range = null) {
      const data = this.tableData(anchor);
      if (!data) return null;
      let {rows, aligns} = data;
      if (range) {
        const rect = rangeRect(range);
        const columns = (cells) => cells.slice(rect.firstColumn, rect.lastColumn + 1);
        rows = rows.slice(rect.firstRow, rect.lastRow + 1).map(columns);
        aligns = columns(aligns);
      }
      return {
        html: tableHTML(rows, aligns),
        text: model.tsv(rows),
        markdown: model.canonicalTable(rows, aligns),
      };
    }

    copyTable(event, range) {
      const payload = this.tablePayload(
        range?.anchorTable ?? this.tableRangeSelection?.anchorTable,
        range,
      );
      if (!payload) return false;
      event.clipboardData?.setData('text/html', payload.html);
      event.clipboardData?.setData('text/plain', payload.text);
      event.clipboardData?.setData('text/markdown', payload.markdown);
      return true;
    }

    // Empties the selected cells and writes `text` into the head cell.
    replaceSelectionWith(range, text, inputType) {
      const rect = rangeRect(range);
      const data = this.tableData(range.anchorTable);
      if (!data) return false;
      for (let row = rect.firstRow; row <= rect.lastRow; row++)
        for (let column = rect.firstColumn; column <= rect.lastColumn; column++)
          if (data.rows[row]) data.rows[row][column] = '';
      const {head} = range;
      const headRow = data.rows[this.visualRow(range.anchorTable, head.line.index)];
      if (headRow && text) headRow[head.column] = model.escapeCell(text);
      this.writeTable(range.anchorTable, data, inputType);
      return this.cellCaret(head.line.index, head.column, text.replace(/\n/g, '').length);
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
      this.updateActiveLine?.();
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

    enterTable(anchor, visualRow, edge, x = null) {
      this.typingGroup = null;
      const lineIndex = this.rowLine(anchor, visualRow);
      if (lineIndex === null) return false;
      const columns = this.lines[lineIndex].block.table.columns;
      const measured = global.VylkZenNavigation?.columnAtX(this, this.rowLine(anchor, 0), x);
      const memory = this.tableColumnMemory;
      const column = Math.min(
        columns - 1,
        Math.max(0, measured ?? (memory?.anchor === anchor ? memory.column : 0)),
      );
      return this.cellCaret(lineIndex, column, edge === 'end' ? END : 0);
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

    moveCell(lineIndex, column, direction) {
      const table = this.lines[lineIndex]?.block.table;
      if (!table) return false;
      const {anchor, columns} = table;
      const row = this.visualRow(anchor, lineIndex);
      const rows = this.tableBodyRows(anchor);
      this.tableColumnMemory = {anchor, column};
      if (direction === 'left') {
        if (column > 0) return this.cellCaret(lineIndex, column - 1, END);
        if (row > 0) return this.cellCaret(this.rowLine(anchor, row - 1), columns - 1, END);
        return this.leaveTable(lineIndex, 'up', 'end');
      }
      if (direction === 'right') {
        if (column < columns - 1) return this.cellCaret(lineIndex, column + 1, 0);
        if (row < rows) return this.cellCaret(this.rowLine(anchor, row + 1), 0, 0);
        return this.leaveTable(lineIndex, 'down', 'start');
      }
      const next = direction === 'down' ? row + 1 : row - 1;
      if (next < 0 || next > rows) return this.leaveTable(lineIndex, direction);
      return this.cellCaret(this.rowLine(anchor, next), column, direction === 'down' ? 0 : END);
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

    // Swaps two columns' cell contents while every pipe and pad stays put.
    moveColumnBy(anchor, column, direction) {
      const range = this.tableRange(anchor);
      const to = column + direction;
      if (!range || to < 0 || to >= this.lines[range.header].block.table.columns) return false;
      const swapped = [];
      for (let index = range.header; index <= range.end; index++) {
        const text = this.lines[index].text;
        if (index === range.widths) {
          const widths = this.lines[index].block.table.widths.slice();
          [widths[column], widths[to]] = [widths[to], widths[column]];
          swapped.push(model.widthsLine(widths));
          continue;
        }
        const cells = model.splitRow(text).cells;
        if (!cells[column] || !cells[to]) return false;
        const [left, right] = [cells[column], cells[to]].sort((a, b) => a.start - b.start);
        swapped.push(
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

    // Inserts an empty body row next to visual row `row`; row 0 is the header,
    // so a row "below" it goes after the delimiter.
    tableInsertRow(anchor, row, where) {
      const range = this.tableRange(anchor);
      const target = row ? range?.rows[row - 1] : range?.delimiter;
      if (target === undefined || target < 0 || (where === 'above' && !row)) return false;
      const source = model.canonicalRow(
        new Array(this.lines[range.header].block.table.columns).fill(''),
      );
      const at = where === 'above' ? this.offsets.prefix(target) : this.lineEnd(target);
      this.clearTableRange();
      const text = where === 'above' ? `${source}\n` : `\n${source}`;
      this.replaceRange(at, at, text, {inputType: 'insertReplacementText'});
      return this.cellCaret(this.rowLine(anchor, where === 'above' ? row : row + 1), 0, 0);
    }

    tableAddRow(anchor) {
      return this.tableInsertRow(anchor, this.tableBodyRows(anchor), 'below');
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

    tableInsertColumn(anchor, column, where) {
      const index = where === 'left' ? column : column + 1;
      return this.rewriteColumns(
        anchor,
        (data) => model.insertColumn(data.rows, data.aligns, index, data.widths),
        () => index,
      );
    }

    // Appends after the widest row, so a ragged row keeps its extra cells.
    tableAddColumn(anchor) {
      return this.rewriteColumns(
        anchor,
        (data) => model.insertColumn(data.rows, data.aligns, data.aligns.length, data.widths),
        (data) => data.aligns.length - 1,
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

    tableDelete(anchor) {
      const range = this.tableRange(anchor);
      if (!range) return false;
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

    // Writes the widths comment, or removes it for even columns, as one undo step
    // that leaves the caret on the same text.
    setTableWidths(anchor, widths) {
      const range = this.tableRange(anchor);
      if (!range) return false;
      const line = widths && model.widthsLine(widths);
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

    tableMenuAction(action, target) {
      const anchor = this.lines[target.line]?.block.table?.anchor;
      const [method, ...args] = menuActions[action]?.(target) || [];
      if (anchor !== undefined && method) this[method](anchor, ...args);
    }

    copyTableToClipboard(anchor) {
      const payload = this.tablePayload(anchor);
      const {navigator, ClipboardItem, Blob} = global;
      if (!payload) return;
      if (!navigator?.clipboard?.write || !ClipboardItem || !Blob) return this.selectTable(anchor);
      const item = new ClipboardItem({
        'text/plain': new Blob([payload.text], {type: 'text/plain'}),
        'text/html': new Blob([payload.html], {type: 'text/html'}),
        'text/markdown': new Blob([payload.markdown], {type: 'text/markdown'}),
      });
      navigator.clipboard.write([item]).catch(() => this.selectTable(anchor));
    }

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
      if (!cell) {
        // Entering a table vertically keeps the caret's horizontal goal column.
        if (!collapsed || !plain || event.shiftKey) return false;
        const index = this.visibleLocation(selection.start).line;
        const below = this.lines[index + 1]?.block.table;
        const above = this.lines[index - 1]?.block.table;
        if (event.key === 'ArrowDown' && below?.row === 'header')
          return handled(this.enterTable(below.anchor, 0, 'start', this.caretRect()?.left) || true);
        if (event.key === 'ArrowUp' && above) {
          const row = this.tableBodyRows(above.anchor);
          return handled(this.enterTable(above.anchor, row, 'end', this.caretRect()?.left) || true);
        }
        return false;
      }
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
            ? this.moveCell(cell.line.index, cell.column, 'left')
            : true;
        if (cell.column < columns - 1 || row < this.tableBodyRows(anchor))
          return this.moveCell(cell.line.index, cell.column, 'right');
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
      if (event.key === 'Home' || event.key === 'End') {
        this.resetTableRange();
        return handled(
          this.cellCaret(cell.line.index, cell.column, event.key === 'Home' ? 0 : total),
        );
      }
      const edge =
        vertical ||
        (event.key === 'ArrowLeft' && cell.visible === 0) ||
        (event.key === 'ArrowRight' && cell.visible === total);
      if (!edge) return false;
      if (event.shiftKey) {
        // A selection that began outside the table keeps that anchor; this
        // press starts the cell range and a later press extends it.
        const outside = !this.tableRangeSelection && !collapsed;
        if (outside && this.rangeFromNative()) return false;
        const from = selection.direction === 'backward' ? selection.end : selection.start;
        return handled(this.extendTableRange(event.key, outside ? from : null));
      }
      if (!collapsed) return false;
      this.resetTableRange();
      const direction = event.key.slice('Arrow'.length).toLowerCase();
      return handled(this.moveCell(cell.line.index, cell.column, direction));
    }

    // A range that began outside the table keeps its outside anchor, so the
    // press after the whole table is covered continues to the neighbour block.
    leaveRange(key, anchor, outside) {
      const range = this.tableRange(anchor);
      const before = key === 'ArrowUp' || key === 'ArrowLeft';
      const from = before ? range.header - 1 : range.end + 1;
      const index = global.VylkZenNavigation?.nextTextLine(this, from, before ? -1 : 1);
      if (index === null || index === undefined) return true;
      const visible = before ? inline.visibleLength(this.lines[index].element) : 0;
      const offset = this.sourceForVisible(index, visible);
      this.clearTableRange();
      this.setSelection(
        Math.min(outside, offset),
        Math.max(outside, offset),
        offset < outside ? 'backward' : 'forward',
      );
      return true;
    }

    extendTableRange(key, outsideAnchor = null) {
      const cell = this.currentCell();
      if (!cell) return false;
      const {anchor, columns} = cell.line.block.table;
      const existing = this.tableRangeSelection;
      const outside = existing?.outsideAnchor ?? outsideAnchor;
      const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
      const vertical = key === 'ArrowUp' || key === 'ArrowDown';
      const headRow = this.visualRow(anchor, cell.line.index) + (vertical ? step : 0);
      const headColumn = cell.column + (vertical ? 0 : step);
      if (headColumn < 0 || headColumn >= columns || headRow < 0)
        return outside === null || this.leaveRange(key, anchor, outside);
      if (headRow > this.tableBodyRows(anchor))
        return outside === null || this.leaveRange(key, anchor, outside);
      const headLine = this.rowLine(anchor, headRow);
      const head = this.cellAtLine(this.lines[headLine], headColumn);
      const start = existing
        ? this.cellAtLine(this.lines[existing.anchor.line.index], existing.anchorCol)
        : this.cellAtLine(cell.line, cell.column);
      if (!head || !start) return true;
      this.setTableRange(start, head, outside);
      return this.cellCaret(headLine, headColumn, step < 0 ? END : 0) || true;
    }

    beforeInputTable(type, selection, data) {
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
        const text = enter ? '\n' : data;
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

    enterInCell(cellInfo, inputType) {
      const {cell, line, column, visible} = cellInfo;
      const base = this.offsets.prefix(line.index);
      const point = base + this.cellSource(line.index, cell, visible, cellInfo.onBreak);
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
      return this.cellCaret(line.index, column, visible);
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
      const next = this.lines[range.end + 1];
      const tail = next?.text === '' && range.end + 2 === this.lines.length;
      const reuse = next?.text === '' && this.lines[range.end + 2]?.text === '';
      const gap = reuse ? '' : tail ? '\n' : '\n\n';
      if (from < end || gap) this.replaceRange(from, end, kept + gap, {inputType});
      this.setSelection(from + kept.length + 2);
      return true;
    }

    parseTablePayload(event) {
      const clipboard = event.clipboardData;
      if (!clipboard || this.pastePlain) return null;
      const types = Array.from(clipboard.types || [], (type) => type.toLowerCase());
      const read = (type) => (types.includes(type) ? clipboard.getData(type) : '');
      const plain = read('text/plain');
      const markdown = model.parseMarkdownTable(read('text/markdown') || plain);
      if (markdown) return {...markdown, source: 'markdown'};
      const html =
        read('text/html') &&
        model.parseHTMLTable(
          global.document,
          read('text/html'),
          global.VylkZenClipboard.cellMarkdown,
        );
      if (html) return {...html, source: 'markdown'};
      const tsv = plain && model.parseTSV(plain);
      return tsv ? {rows: tsv, aligns: [], source: 'tsv'} : null;
    }

    pasteTable(event) {
      const cell = this.currentCell();
      const payload = this.parseTablePayload(event);
      if (!cell && !payload) return false;
      event.preventDefault();
      if (!cell) this.insertTableAtSelection(payload);
      else if (!payload) this.replaceInCell(cell, this.cellPaste(event), 'insertFromPaste');
      else if (payload.rows.length === 1 && payload.rows[0].length === 1) {
        const [[value]] = payload.rows;
        const text = payload.source === 'markdown' ? model.plainCell(value) : value;
        this.replaceInCell(cell, text, 'insertFromPaste');
      } else this.fillCells(cell, payload);
      return true;
    }

    fillCells(cell, payload) {
      const anchor = cell.line.block.table.anchor;
      const top = this.visualRow(anchor, cell.line.index);
      const left = cell.column;
      const data = this.tableData(anchor);
      const width = Math.max(...payload.rows.map((row) => row.length));
      while (data.rows.length < top + payload.rows.length) data.rows.push([]);
      for (const row of data.rows) while (row.length < left + width) row.push('');
      while (data.aligns.length < left + width) data.aligns.push(null);
      payload.rows.forEach((values, row) =>
        values.forEach((value, column) => {
          data.rows[top + row][left + column] =
            payload.source === 'markdown' ? value : model.escapeCell(value);
        }),
      );
      this.writeTable(anchor, data, 'insertFromPaste');
      this.cellCaret(this.rowLine(anchor, top + payload.rows.length - 1), left + width - 1, END);
    }

    insertTableAtSelection(payload) {
      const selection = this.selection();
      const first = this.visibleLocation(selection.start);
      const last = this.visibleLocation(selection.end);
      const firstLine = this.lines[first.line];
      const lastLine = this.lines[last.line];
      const bodyStart = firstLine.block.prefix.length + (firstLine.block.inner?.prefix.length || 0);
      const before = firstLine.text
        .slice(bodyStart, inline.sourceFromVisible(firstLine.element, first.visible))
        .trimEnd();
      const after = lastLine.text
        .slice(inline.sourceFromVisible(lastLine.element, last.visible))
        .trimStart();
      const gap = this.lines[first.line - 1]?.text.trim() ? '\n' : '';
      const lead = gap + (before ? `${before}\n\n` : '');
      const table = model.canonicalTable(payload.rows, payload.aligns);
      const start = this.offsets.prefix(first.line);
      this.replaceRange(
        start,
        this.lineEnd(last.line),
        `${lead}${table}\n${after ? `\n${after}` : ''}`,
        {inputType: 'insertFromPaste'},
      );
      this.setSelection(start + lead.length + 2);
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

  global.VylkZenTable = {
    attach(prototype) {
      for (const name of Object.getOwnPropertyNames(TableMethods.prototype))
        if (name !== 'constructor') prototype[name] = TableMethods.prototype[name];
    },
    renderRow,
    patchRow,
    group,
    cellAtVisible,
    cellPoint,
  };
})(typeof window !== 'undefined' ? window : globalThis);
