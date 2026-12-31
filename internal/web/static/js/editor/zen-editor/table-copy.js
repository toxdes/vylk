(function (global) {
  'use strict';

  const model = global.VylkZenTableModel;
  const {rangeRect} = model;
  const {cellMarkdown} = global.VylkZenClipboard;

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

  // Copying and pasting cells and tables.
  class TableCopy {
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

    // Empties the selected cells and writes `text` into the first one.
    replaceSelectionWith(range, text, inputType) {
      const rect = rangeRect(range);
      const data = this.tableData(range.anchorTable);
      if (!data) return false;
      for (let row = rect.firstRow; row <= rect.lastRow; row++)
        for (let column = rect.firstColumn; column <= rect.lastColumn; column++)
          if (data.rows[row]) data.rows[row][column] = '';
      const {firstRow, firstColumn} = rect;
      if (text) data.rows[firstRow][firstColumn] = model.escapeCell(text);
      this.writeTable(range.anchorTable, data, inputType);
      // What is typed next belongs to the same undo step.
      if (inputType === 'insertText') this.typingGroup = 'type';
      return this.cellCaret(this.rowLine(range.anchorTable, firstRow), firstColumn, text.length);
    }

    parseTablePayload(event, inTable) {
      const clipboard = event.clipboardData;
      if (!clipboard || this.pastePlain) return null;
      const types = Array.from(clipboard.types || [], (type) => type.toLowerCase());
      const read = (type) => (types.includes(type) ? clipboard.getData(type) : '');
      const plain = read('text/plain');
      const markdown = model.parseMarkdownTable(read('text/markdown') || plain);
      if (markdown) return {...markdown, source: 'markdown'};
      const html =
        read('text/html') && model.parseHTMLTable(global.document, read('text/html'), cellMarkdown);
      if (html) return {...html, source: 'markdown'};
      const tsv = plain && model.parseTSV(plain, {inTable});
      return tsv ? {rows: tsv, aligns: [], source: 'tsv'} : null;
    }

    pasteTable(event) {
      const cell = this.currentCell();
      const payload = this.parseTablePayload(event, Boolean(cell));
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
  }

  global.VylkZenEditor.add(TableCopy);
})(typeof window !== 'undefined' ? window : globalThis);
