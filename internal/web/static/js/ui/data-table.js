(function (root) {
  'use strict';

  // A .data-table whose rows can be sorted by column and selected the way a file manager does:
  // a click selects one row, Ctrl or Cmd adds or drops one, Shift adds the run from the last
  // row picked, and the header box takes every row. Long lists draw a page at a time as they
  // scroll. Each column is {key, label, cell(row), compare(a, b)}, plus optionally descending
  // (its first sort), numeric and className. Rows that `selectable(row)` turns down keep a
  // disabled box, and every way of selecting passes over them.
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
    pageSize = 100,
    onChange,
  }) {
    const head = table.tHead.rows[0];
    const body = table.tBodies[0];
    let rows = [];
    let sorted = [];
    let shown = pageSize;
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

    // Draws the rows up to the current page. One already drawn stays while its data is the
    // same, so it keeps its place, its focus and its thumbnail.
    let drawn = new Map();
    function render() {
      order();
      const previous = drawn;
      drawn = new Map();
      for (const row of sorted.slice(0, shown)) {
        const data = JSON.stringify(row);
        const old = previous.get(row.id);
        drawn.set(row.id, old?.data === data ? old : {data, element: rowElement(row)});
      }
      const elements = [...drawn.values()].map(({element}) => element);
      const kept = new Set(elements);
      for (const element of [...body.rows]) if (!kept.has(element)) element.remove();
      // Only a row out of place moves: moving one drops its focus.
      for (const [at, element] of elements.entries())
        if (body.rows[at] !== element) body.insertBefore(element, body.rows[at] || null);
      paint();
    }

    function paint() {
      // One row takes Tab: the last one picked, or the first.
      const current = sorted.some((row) => row.id === anchor) ? anchor : sorted[0]?.id;
      for (const element of body.rows) {
        const on = selected.has(element.dataset.id);
        element.classList.toggle('is-selected', on);
        element.cells[0].firstChild.checked = on;
        element.tabIndex = element.dataset.id === current ? 0 : -1;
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
      const index = sorted.findIndex((row) => row.id === id);
      const from = sorted.findIndex((row) => row.id === anchor);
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
      const target = sorted[Math.max(0, Math.min(sorted.length - 1, index))];
      if (!target) return null;
      while (body.rows.length <= sorted.indexOf(target)) more();
      const element = body.querySelector(`tr[data-id="${target.id}"]`);
      element?.focus();
      return target;
    }

    function more() {
      if (shown >= sorted.length) return false;
      shown += pageSize;
      render();
      return true;
    }

    const interactive = 'a, button, input, select, textarea, label';
    body.addEventListener('click', (event) => {
      const element = event.target.closest('tr');
      if (!element) return;
      const box = event.target.matches('input[type="checkbox"]');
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
      const index = sorted.findIndex((row) => row.id === element.dataset.id);
      const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
      if (step) {
        event.preventDefault();
        const target = focusRow(index + step);
        if (target && event.shiftKey) pick(target.id, {range: true});
        else if (target) pick(target.id);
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
      if (
        scroller.scrollTop + scroller.clientHeight >=
        scroller.scrollHeight - scroller.clientHeight
      )
        more();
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
      // Starts over from the first page, as when the dialog opens.
      reset() {
        shown = pageSize;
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
