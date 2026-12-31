(function (root) {
  'use strict';

  // A .data-table whose rows can be sorted by column and selected the way a file manager does:
  // a click selects one row, Ctrl or Cmd adds or drops one, Shift adds the run from the last
  // row picked, and the header box takes every row. A long list draws only the rows around the
  // ones in view, so every row must have the height _data-table.scss gives it. Each column is {key, label, cell(row), compare(a, b)}, plus optionally descending
  // (its first sort), numeric and className. Rows that `selectable(row)` turns down keep a
  // disabled box, and every way of selecting passes over them.
  const BLOCK = 40;

  const classes = (column) =>
    [column.numeric && 'is-number', column.className].filter(Boolean).join(' ');

  function create({
    document,
    table,
    scroller,
    columns,
    rowLabel,
    sort,
    selectable = () => true,
    onChange,
  }) {
    const head = table.tHead.rows[0];
    const body = table.tBodies[0];
    let rows = [];
    let sorted = [];
    // The block of rows in view; the ones before and after it are drawn too.
    let block = 0;
    let anchor = null;
    const selected = new Set();

    const all = document.createElement('input');
    all.type = 'checkbox';
    all.setAttribute('aria-label', 'Select all');
    const corner = document.createElement('th');
    corner.className = 'is-check';
    corner.append(all);
    head.replaceChildren(
      corner,
      ...columns.map((column) => {
        const cell = document.createElement('th');
        cell.className = classes(column);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'data-table-sort';
        button.innerHTML = '<span></span><svg class="icon" aria-hidden="true"><use></use></svg>';
        button.firstChild.textContent = column.label;
        button.addEventListener('click', () => {
          sort =
            sort.key === column.key
              ? {key: column.key, descending: !sort.descending}
              : {key: column.key, descending: Boolean(column.descending)};
          render();
        });
        cell.append(button);
        return cell;
      }),
    );

    function order() {
      const column = columns.find((candidate) => candidate.key === sort.key);
      const direction = sort.descending ? -1 : 1;
      sorted = [...rows].sort((a, b) => direction * column.compare(a, b));
      for (const [index, cell] of [...head.cells].slice(1).entries()) {
        const active = columns[index].key === sort.key;
        if (active) cell.setAttribute('aria-sort', sort.descending ? 'descending' : 'ascending');
        else cell.removeAttribute('aria-sort');
        cell
          .querySelector('use')
          .setAttribute('href', sort.descending ? '#icon-arrow-down' : '#icon-arrow-up');
      }
    }

    function rowElement(row) {
      const element = document.createElement('tr');
      element.dataset.id = row.id;
      const check = document.createElement('td');
      check.className = 'is-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.tabIndex = -1;
      box.disabled = !selectable(row);
      box.setAttribute('aria-label', `Select ${rowLabel(row)}`);
      check.append(box);
      element.append(
        check,
        ...columns.map((column) => {
          const cell = document.createElement('td');
          cell.className = classes(column);
          const content = column.cell(row);
          cell.append(content);
          return cell;
        }),
      );
      return element;
    }

    // One row takes Tab: the last one picked, or the first.
    const tabRow = () => Math.max(0, indexOf(anchor));
    const indexOf = (id) => sorted.findIndex((row) => row.id === id);

    // The rows to draw. The row that takes Tab and the one with the focus always are.
    function wanted() {
      block = Math.min(block, Math.floor(Math.max(0, sorted.length - 1) / BLOCK));
      const first = Math.max(0, block - 1) * BLOCK;
      const last = Math.min(sorted.length, (block + 2) * BLOCK);
      const indexes = new Set([
        tabRow(),
        indexOf(document.activeElement?.closest('tr')?.dataset.id),
      ]);
      for (let index = first; index < last; index++) indexes.add(index);
      return [...indexes].filter((index) => sorted[index]).sort((a, b) => a - b);
    }

    function gap(count) {
      const element = document.createElement('tr');
      element.className = 'data-table-gap';
      element.setAttribute('aria-hidden', 'true');
      element.style.setProperty('--rows', String(count));
      return element;
    }

    // One already drawn stays while its data is the same, so it keeps its place, its focus and
    // its thumbnail.
    let drawn = new Map();
    function draw() {
      const previous = drawn;
      drawn = new Map();
      const elements = [];
      let next = 0;
      for (const index of wanted()) {
        const row = sorted[index];
        const data = JSON.stringify(row);
        const old = previous.get(row.id);
        const entry = old?.data === data ? old : {data, element: rowElement(row)};
        // The header is the first row.
        entry.element.setAttribute('aria-rowindex', String(index + 2));
        drawn.set(row.id, entry);
        if (index > next) elements.push(gap(index - next));
        elements.push(entry.element);
        next = index + 1;
      }
      if (next < sorted.length) elements.push(gap(sorted.length - next));
      const kept = new Set(elements);
      for (const element of [...body.rows]) if (!kept.has(element)) element.remove();
      // Only a row out of place moves: moving one drops its focus.
      for (const [at, element] of elements.entries())
        if (body.rows[at] !== element) body.insertBefore(element, body.rows[at] || null);
      paint();
    }

    function render() {
      order();
      table.setAttribute('aria-rowcount', String(sorted.length + 1));
      draw();
    }

    function paint() {
      const current = sorted[tabRow()]?.id;
      for (const [id, {element}] of drawn) {
        const on = selected.has(id);
        element.classList.toggle('is-selected', on);
        element.cells[0].firstChild.checked = on;
        element.tabIndex = id === current ? 0 : -1;
      }
      const most = rows.filter(selectable).length;
      all.disabled = !most;
      all.checked = most > 0 && selected.size === most;
      all.indeterminate = selected.size > 0 && selected.size < most;
      onChange?.(rowsSelected());
    }

    function rowsSelected() {
      return sorted.filter((row) => selected.has(row.id));
    }

    const select = (picked) => {
      for (const row of picked) if (selectable(row)) selected.add(row.id);
    };

    // Picks a row as a click with these keys would.
    function pick(id, {toggle = false, range = false} = {}) {
      const index = indexOf(id);
      const from = indexOf(anchor);
      if (range && from !== -1) {
        const [low, high] = from < index ? [from, index] : [index, from];
        select(sorted.slice(low, high + 1));
      } else if (toggle) {
        if (!selected.delete(id)) select([sorted[index]]);
        anchor = id;
      } else {
        selected.clear();
        select([sorted[index]]);
        anchor = id;
      }
      paint();
    }

    function focusRow(index) {
      const at = Math.max(0, Math.min(sorted.length - 1, index));
      const target = sorted[at];
      if (!drawn.has(target.id)) show(Math.floor(at / BLOCK));
      drawn.get(target.id).element.focus();
      return target;
    }

    function show(next) {
      if (next === block) return;
      block = next;
      draw();
    }

    const interactive = 'a, button, input, select, textarea, label';
    body.addEventListener('click', (event) => {
      const element = event.target.closest('tr');
      if (!element) return;
      const box = event.target.closest('.is-check');
      if (!box && event.target.closest(interactive)) return;
      pick(element.dataset.id, {
        toggle: box || event.ctrlKey || event.metaKey,
        range: event.shiftKey,
      });
      if (!box) element.focus();
    });
    // Shift-clicking would otherwise select the text between the two rows.
    body.addEventListener('mousedown', (event) => {
      if (event.shiftKey) event.preventDefault();
    });
    body.addEventListener('keydown', (event) => {
      const element = event.target.closest('tr');
      if (!element || event.target !== element) return;
      const index = indexOf(element.dataset.id);
      const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
      if (step) {
        event.preventDefault();
        const target = focusRow(index + step);
        pick(target.id, {range: event.shiftKey});
      } else if (event.key === ' ') {
        event.preventDefault();
        pick(element.dataset.id, {toggle: true});
      }
    });
    table.addEventListener('keydown', (event) => {
      if (event.key.toLowerCase() !== 'a' || !(event.ctrlKey || event.metaKey)) return;
      if (event.target.matches?.('input:not([type="checkbox"]), textarea')) return;
      event.preventDefault();
      setSelection(rows.map((row) => row.id));
    });
    all.addEventListener('change', () =>
      setSelection(all.checked ? rows.map((row) => row.id) : []),
    );
    scroller.addEventListener('scroll', () => {
      const height = body.offsetHeight / sorted.length;
      if (height) show(Math.floor(scroller.scrollTop / height / BLOCK));
    });

    function setSelection(ids) {
      selected.clear();
      const wanted = new Set(ids);
      select(rows.filter((row) => wanted.has(row.id)));
      anchor = ids.at(-1) ?? null;
      paint();
    }

    // New rows replace the old; a selected row that is gone is no longer selected.
    function setRows(next) {
      rows = next;
      const present = new Set(rows.map((row) => row.id));
      for (const id of [...selected]) if (!present.has(id)) selected.delete(id);
      render();
    }

    return {
      // Starts over from the first row, as when the dialog opens.
      reset() {
        block = 0;
        anchor = null;
        drawn = new Map();
        selected.clear();
        scroller.scrollTop = 0;
      },
      selected: rowsSelected,
      setRows,
    };
  }

  root.VylkDataTable = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
