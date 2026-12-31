(function (global) {
  'use strict';

  const inline = global.VylkZenInline;
  const box = global.VylkZenLine;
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
        if (header || index === 0) {
          const label = header ? 'Column actions' : 'Row actions';
          const data = {zenTableMenu: header ? 'column' : 'row', column: String(index)};
          const button = box.iconButton('zen-table-cell-menu', label, 'dots', data, {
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

  function cellPoint(cell, visible) {
    const local = Math.max(0, Math.min(cell.visibleEnd, visible) - cell.visibleStart);
    const own = (node) => inline.closest(node, '.zen-table-cell') === cell.element;
    return inline.textPoint(cell.element, local, own) || {node: cell.element, offset: 0};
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
      box.iconButton(className, label, icon, {zenTableAction: action}, attributes);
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
    box.setDepth(root, box.depthOf(first.block));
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

  global.VylkZenTable = {
    applyWidths,
    renderRow,
    patchRow,
    group,
    cellAtVisible,
    cellPoint,
  };
})(typeof window !== 'undefined' ? window : globalThis);
