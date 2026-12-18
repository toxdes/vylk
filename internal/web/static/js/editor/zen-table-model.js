(function (root) {
  'use strict';

  // GFM table grammar, mirrored from marked 15 with `gfm: true`. The Rich editor
  // and the preview must agree on what is a table, so the recognition rules here
  // follow marked's block tokenizer: a header line, a delimiter line with the same
  // cell count, then body rows until a blank line or another block starts.
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
  const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/;
  const quote = /^ {0,3}>/;
  const fence = /^ {0,3}(`{3,}|~{3,})/;
  const list = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]+|$)/;
  const html = /^ {0,3}<(?:[a-z][^>]*>|!--)/i;
  const indented = /^(?: {4}|\t)/;
  const delimiterShape = /^:?-+:?$/;

  const ALIGNMENTS = Object.freeze(['left', 'center', 'right']);

  // Column widths ride in a comment on the line after the table, one share per
  // column. Other Markdown readers hide the comment and size columns themselves.
  const widthsComment = /^ {0,3}<!--[ \t]*vylk:columns((?:[ \t]+\d{1,3})+)[ \t]*-->[ \t]*$/;

  function columnWidths(text, columns) {
    const match = widthsComment.exec(text);
    if (!match) return null;
    const values = match[1]
      .trim()
      .split(/[ \t]+/)
      .map(Number);
    return values.length === columns && values.every((value) => value > 0) ? values : null;
  }

  // Whole percentages of the available width, so the comment stays short. Columns
  // that add up to less than 100 make a narrower table; more than 100 scale down.
  function normalWidths(values) {
    const total = values.reduce((sum, value) => sum + value, 0);
    const target = total > 99.5 ? 100 : Math.max(values.length, Math.round(total));
    const exact = values.map((value) => (value / total) * target);
    const result = exact.map((value) => Math.max(1, Math.floor(value)));
    const order = exact
      .map((value, index) => ({index, rest: value - Math.floor(value)}))
      .sort((left, right) => right.rest - left.rest);
    for (let left = target - result.reduce((sum, value) => sum + value, 0), i = 0; left > 0; left--)
      result[order[i++ % order.length].index]++;
    return result;
  }

  function widthsLine(values) {
    return `<!-- vylk:columns ${normalWidths(values).join(' ')} -->`;
  }

  function blockStarts(text) {
    return (
      !text.trim() ||
      rule.test(text) ||
      heading.test(text) ||
      quote.test(text) ||
      fence.test(text) ||
      list.test(text) ||
      html.test(text) ||
      indented.test(text)
    );
  }

  function escapedPipe(text, index) {
    let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor--) slashes++;
    return slashes % 2 === 1;
  }

  // One source row split at unescaped pipes. Cell offsets point at the trimmed
  // content, so a content edit can splice one cell without touching padding.
  function splitRow(text) {
    const pipes = [];
    for (let index = 0; index < text.length; index++)
      if (text[index] === '|' && !escapedPipe(text, index)) pipes.push(index);
    const cells = [];
    let start = 0;
    for (const pipe of pipes) {
      cells.push({start, end: pipe});
      start = pipe + 1;
    }
    cells.push({start, end: text.length});
    let first = 0;
    let last = cells.length - 1;
    const outerStart = pipes.length > 0 && !text.slice(0, pipes[0]).trim();
    const outerEnd = pipes.length > 0 && !text.slice(pipes.at(-1) + 1).trim();
    if (outerStart) first++;
    if (outerEnd && last >= first) last--;
    const kept = cells.slice(first, last + 1).map((cell) => {
      const raw = text.slice(cell.start, cell.end);
      const leading = raw.match(/^[ \t]*/)[0].length;
      const trailing = raw.match(/[ \t]*$/)[0].length;
      const contentStart = cell.start + Math.min(leading, raw.length);
      const contentEnd = Math.max(contentStart, cell.end - Math.min(trailing, raw.length));
      return {
        start: contentStart,
        end: contentEnd,
        raw: text.slice(contentStart, contentEnd),
        segmentStart: cell.start,
        segmentEnd: cell.end,
      };
    });
    return {cells: kept, pipes, outerStart, outerEnd};
  }

  function alignOf(text) {
    if (/^:-+:$/.test(text)) return 'center';
    if (/^:-+$/.test(text)) return 'left';
    if (/^-+:$/.test(text)) return 'right';
    return null;
  }

  function marker(align) {
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    if (align === 'left') return ':---';
    return '---';
  }

  function delimiter(text) {
    if (indented.test(text)) return null;
    if (!/[|:]/.test(text)) return null;
    const row = splitRow(text);
    if (!row.cells.length) return null;
    for (const cell of row.cells) if (!delimiterShape.test(cell.raw)) return null;
    return row.cells.map((cell) => ({...cell, align: alignOf(cell.raw)}));
  }

  // A header may have up to three leading spaces. Four make an indented code
  // block, which wins over the table.
  function header(text) {
    if (indented.test(text) || blockStarts(text)) return null;
    const row = splitRow(text);
    return row.cells.length ? row : null;
  }

  function state(text, fenceState, previous, index, nextText) {
    if (fenceState && fenceState.kind !== 'none') return null;
    // A table needs a pipe in the row, or a delimiter line below it; ordinary
    // prose skips the grammar entirely.
    if (
      !previous &&
      !text.includes('|') &&
      !(typeof nextText === 'string' && (nextText.includes('|') || nextText.includes(':')))
    )
      return null;
    const inherited = previous;
    if (inherited) {
      if (inherited.row === 'header') {
        const cells = delimiter(text);
        if (!cells || cells.length !== inherited.columns) return null;
        return {
          anchor: inherited.anchor,
          row: 'delimiter',
          columns: inherited.columns,
          aligns: cells.map((cell) => cell.align),
          cells,
          visualRow: inherited.visualRow ?? 0,
        };
      }
      if (inherited.row === 'widths') return null;
      const widths = columnWidths(text, inherited.columns);
      if (widths)
        return {
          anchor: inherited.anchor,
          row: 'widths',
          columns: inherited.columns,
          aligns: inherited.aligns,
          cells: [],
          widths,
          visualRow: inherited.visualRow ?? 0,
        };
      if (blockStarts(text)) return null;
      const row = splitRow(text);
      return {
        anchor: inherited.anchor,
        row: 'body',
        columns: inherited.columns,
        aligns: inherited.aligns,
        cells: row.cells,
        outerStart: row.outerStart,
        outerEnd: row.outerEnd,
        visualRow: (inherited.visualRow ?? 0) + 1,
      };
    }
    const head = header(text);
    if (!head) return null;
    const cells = delimiter(nextText || '');
    if (!cells || cells.length !== head.cells.length) return null;
    return {
      anchor: index,
      row: 'header',
      columns: head.cells.length,
      aligns: cells.map((cell) => cell.align),
      cells: head.cells,
      outerStart: head.outerStart,
      outerEnd: head.outerEnd,
      visualRow: 0,
    };
  }

  // `refresh` revisits the line before an edit because that line's next sibling
  // decides whether it is a header. Ordinary prose has no pipe and cannot be
  // one, so the hot path stays a substring check.
  function isHeaderCandidate(text) {
    return text.includes('|') && header(text) !== null;
  }

  function canonicalRow(cells) {
    return `| ${cells.join(' | ')} |`;
  }

  function padRow(cells, width) {
    const result = cells.slice();
    while (result.length < width) result.push('');
    return result;
  }

  // Widths survive only while they still match the column count.
  function canonicalTable(rows, aligns = [], widths = null) {
    const width = Math.max(1, ...rows.map((row) => row.length));
    const headerCells = padRow(rows[0] || [], width);
    const markerCells = Array.from({length: width}, (_, index) => marker(aligns[index]));
    const lines = [canonicalRow(headerCells), canonicalRow(markerCells)];
    for (const row of rows.slice(1)) lines.push(canonicalRow(padRow(row, width)));
    if (widths?.length === width) lines.push(widthsLine(widths));
    return lines.join('\n');
  }

  function escapeCell(text) {
    return String(text)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\r\n?/g, '\n')
      .replace(/\n/g, '<br>');
  }

  // Plain text for TSV, sorting and previews. The Rich view uses rendered cell
  // text when it has it; this is the source-level fallback.
  function plainCell(text) {
    return String(text)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/\\\|/g, '|')
      .replace(/\\\\/g, '\\')
      .trim();
  }

  function plainRows(rows) {
    return rows.map((row) => row.map(plainCell));
  }

  function tsv(rows) {
    return plainRows(rows)
      .map((row) => row.map((cell) => cell.replace(/\t/g, ' ')).join('\t'))
      .join('\n');
  }

  function padAll(rows, aligns = []) {
    const width = Math.max(1, ...rows.map((row) => row.length));
    return {
      rows: rows.map((row) => padRow(row, width)),
      aligns: Array.from({length: width}, (_, index) => aligns[index] || null),
      width,
    };
  }

  // Copy-on-write list edits; callers keep their rows untouched.
  function spliced(list, index, remove, ...items) {
    const copy = list.slice();
    copy.splice(index, remove, ...items);
    return copy;
  }

  const moved = (list, from, to) => spliced(spliced(list, from, 1), to, 0, list[from]);

  function insertRow(rows, index, cells = []) {
    return spliced(
      rows.map((row) => row.slice()),
      index,
      0,
      cells.slice(),
    );
  }

  // A new column takes an even share; the others shrink in proportion.
  function insertColumn(rows, aligns, index, widths = null) {
    const share = widths && widths.reduce((sum, value) => sum + value, 0) / widths.length;
    return {
      rows: rows.map((row) => spliced(row, index, 0, '')),
      aligns: spliced(aligns, index, 0, null),
      ...(widths && {widths: spliced(widths, index, 0, share)}),
    };
  }

  function removeColumn(rows, aligns, index, widths = null) {
    return {
      rows: rows.map((row) => spliced(row, index, 1)),
      aligns: spliced(aligns, index, 1),
      ...(widths && {widths: spliced(widths, index, 1)}),
    };
  }

  function moveColumn(rows, aligns, from, to) {
    return {rows: rows.map((row) => moved(row, from, to)), aligns: moved(aligns, from, to)};
  }

  function moveRow(rows, from, to) {
    return moved(
      rows.map((row) => row.slice()),
      from,
      to,
    );
  }

  function markdownTable(rows, aligns = [], body) {
    return rows
      ? canonicalTable(rows, aligns)
      : canonicalTable([
          [body || '', ''],
          ['', ''],
          ['', ''],
        ]);
  }

  function trimBlankLines(lines) {
    let first = 0;
    let last = lines.length;
    while (first < last && !lines[first].trim()) first++;
    while (last > first && !lines[last - 1].trim()) last--;
    return lines.slice(first, last);
  }

  function parseMarkdownTable(text) {
    const lines = trimBlankLines(String(text).replace(/\r\n?/g, '\n').split('\n'));
    if (lines.length < 2) return null;
    const head = header(lines[0]);
    const cells = delimiter(lines[1]);
    if (!head || !cells || head.cells.length !== cells.length) return null;
    const rows = [head.cells.map((cell) => cell.raw)];
    let index = 2;
    while (index < lines.length && !blockStarts(lines[index]))
      rows.push(splitRow(lines[index++]).cells.map((cell) => cell.raw));
    if (index < lines.length) return null;
    const padded = padAll(
      rows,
      cells.map((cell) => cell.align),
    );
    return {rows: padded.rows, aligns: padded.aligns};
  }

  function parseTSV(text) {
    const source = String(text).replace(/\r\n?/g, '\n');
    if (!source.includes('\t')) return null;
    const lines = trimBlankLines(source.split('\n'));
    if (!lines.length) return null;
    return lines.map((line) => line.split('\t'));
  }

  // HTML tables from other editors carry words, not Markdown. A `<br>` or a
  // block boundary is a blank in the cell text; a pipe or backslash is escaped
  // when the table is later serialised.
  function parseHTMLTable(document, source) {
    if (!source) return null;
    const parsed = new document.defaultView.DOMParser().parseFromString(source, 'text/html');
    const table = parsed.querySelector('table');
    // Copied prose that merely contains a table pastes as text, not as the table alone.
    const outside = (parsed.body.textContent || '').replace(table?.textContent || '', '');
    if (!table || outside.trim()) return null;
    const rows = [...table.rows].map((row) =>
      [...row.cells].map((cell) => {
        const copy = cell.cloneNode(true);
        for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
        return (copy.textContent || '').replace(/\s+/g, ' ').trim();
      }),
    );
    if (!rows.length) return null;
    // A column is aligned only when every cell that names an alignment agrees.
    const width = Math.max(...rows.map((row) => row.length));
    const aligns = Array.from({length: width}, (_, column) => {
      const values = [...table.rows]
        .map((row) => row.cells[column])
        .map((cell) =>
          (cell?.getAttribute('align') || cell?.style?.textAlign || '').trim().toLowerCase(),
        )
        .filter((value) => ALIGNMENTS.includes(value));
      return values.length && values.every((value) => value === values[0]) ? values[0] : null;
    });
    return {rows, aligns};
  }

  root.VylkZenTableModel = Object.freeze({
    ALIGNMENTS,
    blockStarts,
    splitRow,
    alignOf,
    marker,
    delimiter,
    header,
    state,
    isHeaderCandidate,
    canonicalRow,
    canonicalTable,
    columnWidths,
    widthsLine,
    escapeCell,
    plainCell,
    tsv,
    padAll,
    insertRow,
    insertColumn,
    removeColumn,
    moveColumn,
    moveRow,
    markdownTable,
    parseMarkdownTable,
    parseTSV,
    parseHTMLTable,
  });
})(typeof window !== 'undefined' ? window : globalThis);
