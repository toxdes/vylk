import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';
import '../internal/web/static/js/ui/data-table.js';

function setup(count, {selectable} = {}) {
  const {window} = new JSDOM(
    '<div id="scroller"><table><thead><tr></tr></thead><tbody></tbody></table></div>',
  );
  const {document} = window;
  const changes = [];
  const rows = Array.from({length: count}, (_, index) => ({
    id: `r${index}`,
    name: `File ${index}`,
    size: (index * 7) % 10,
  }));
  const table = globalThis.VylkDataTable.create({
    document,
    table: document.querySelector('table'),
    scroller: document.querySelector('#scroller'),
    columns: [
      {
        key: 'name',
        label: 'Name',
        cell: (row) => row.name,
        compare: (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}),
      },
      {
        key: 'size',
        label: 'Size',
        numeric: true,
        descending: true,
        cell: (row) => String(row.size),
        compare: (a, b) => a.size - b.size || a.id.localeCompare(b.id),
      },
    ],
    rowLabel: (row) => row.name,
    sort: {key: 'name', descending: false},
    selectable,
    onChange: (selected) => changes.push(selected.map((row) => row.id)),
  });
  table.setRows(rows);
  const body = document.querySelector('tbody');
  const row = (id) => body.querySelector(`tr[data-id="${id}"]`);
  const key = (target, name, init = {}) =>
    target.dispatchEvent(
      new window.KeyboardEvent('keydown', {key: name, bubbles: true, cancelable: true, ...init}),
    );
  const drawn = () =>
    [...body.rows].map((element) => element.dataset.id).filter((id) => id !== undefined);
  return {window, document, table, body, row, key, drawn, changes};
}

test('the keyboard moves, extends and toggles the selection, and one row takes Tab', () => {
  const {document, table, row, key, changes} = setup(5);
  const ids = () => table.selected().map((entry) => entry.id);
  expect(row('r0').tabIndex).toBe(0);
  expect(row('r1').tabIndex).toBe(-1);
  row('r0').focus();
  key(row('r0'), 'ArrowDown');
  expect(ids()).toEqual(['r1']);
  expect(document.activeElement).toBe(row('r1'));
  expect([row('r0').tabIndex, row('r1').tabIndex]).toEqual([-1, 0]);
  key(row('r1'), 'ArrowDown', {shiftKey: true});
  key(row('r2'), 'ArrowDown', {shiftKey: true});
  expect(ids()).toEqual(['r1', 'r2', 'r3']);
  key(row('r3'), ' ');
  expect(ids()).toEqual(['r1', 'r2']);
  key(row('r3'), 'a', {ctrlKey: true});
  expect(ids()).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
  expect(changes.at(-1)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
  expect(row('r2').classList.contains('is-selected')).toBe(true);
});

test('select all takes the rows not drawn yet', () => {
  const {document, table} = setup(250);
  const all = document.querySelector('thead input');
  all.click();
  expect(table.selected()).toHaveLength(250);
  all.click();
  expect(table.selected()).toEqual([]);
});

test('a long list draws only the rows around the ones in view', () => {
  const {window, document, table, body, drawn, row, key} = setup(1000);
  const HEIGHT = 30;
  const scroller = document.querySelector('#scroller');
  Object.defineProperty(body, 'offsetHeight', {value: 1000 * HEIGHT});
  const scrollTo = (index) => {
    scroller.scrollTop = index * HEIGHT;
    scroller.dispatchEvent(new window.Event('scroll'));
  };
  // Every row is drawn or counted by a gap, in order, and knows its place in the whole list.
  const covered = () => {
    let next = 0;
    for (const element of body.rows) {
      const {id} = element.dataset;
      if (id === undefined) next += Number(element.style.getPropertyValue('--rows'));
      else {
        expect(id).toBe(`r${next++}`);
        expect(element.getAttribute('aria-rowindex')).toBe(String(next + 1));
      }
    }
    return next;
  };
  expect(document.querySelector('table').getAttribute('aria-rowcount')).toBe('1001');
  for (const index of [0, 39, 40, 500, 519, 989, 41, 0]) {
    scrollTo(index);
    // With some to spare on both sides, for a scroll that is faster than its event.
    for (let shown = Math.max(0, index - 20); shown < Math.min(1000, index + 30); shown++)
      expect(row(`r${shown}`)).not.toBeNull();
    expect(drawn().length).toBeLessThan(125);
    expect(covered()).toBe(1000);
  }

  // The focused row stays, so its keys keep working, and the row the arrow reaches is drawn.
  row('r5').cells[1].click();
  const focused = row('r5');
  scrollTo(700);
  expect(row('r5')).toBe(focused);
  expect(document.activeElement).toBe(focused);
  expect(covered()).toBe(1000);
  key(focused, 'ArrowDown');
  expect(document.activeElement).toBe(row('r6'));
  expect(table.selected().map(({id}) => id)).toEqual(['r6']);
  // The row that takes Tab stays without the focus too.
  document.activeElement.blur();
  scrollTo(700);
  expect(row('r6').tabIndex).toBe(0);
  row('r705').cells[1].dispatchEvent(
    new window.MouseEvent('click', {bubbles: true, shiftKey: true}),
  );
  expect(table.selected()).toHaveLength(700);
  scrollTo(0);
  expect(document.activeElement).toBe(row('r705'));
  expect(covered()).toBe(1000);

  // A shorter list shows its own rows, not a gap where the old ones were.
  const list = (count) =>
    Array.from({length: count}, (_, index) => ({id: `r${index}`, name: `File ${index}`, size: 0}));
  scrollTo(700);
  table.setRows(list(3));
  expect(drawn()).toEqual(['r0', 'r1', 'r2']);
  // Opened again, the list starts from its first rows.
  table.setRows(list(1000));
  scrollTo(700);
  table.reset();
  table.setRows(list(1000));
  expect(row('r20')).not.toBeNull();
});

test('a header sorts its column, the second click reverses it, and the selection stays', () => {
  const {document, table, drawn, row} = setup(4);
  const header = (label) =>
    [...document.querySelectorAll('th')].find((cell) => cell.textContent === label);
  row('r1').cells[1].click();
  header('Size').querySelector('button').click();
  // Sizes are 0, 7, 4, 1: the first click on Size sorts largest first.
  expect(drawn()).toEqual(['r1', 'r2', 'r3', 'r0']);
  expect(header('Size').getAttribute('aria-sort')).toBe('descending');
  expect(header('Name').hasAttribute('aria-sort')).toBe(false);
  header('Size').querySelector('button').click();
  expect(drawn()).toEqual(['r0', 'r3', 'r2', 'r1']);
  expect(header('Size').getAttribute('aria-sort')).toBe('ascending');
  expect(table.selected().map((entry) => entry.id)).toEqual(['r1']);
  // Rows that go away leave the selection.
  table.setRows([{id: 'r0', name: 'File 0', size: 0}]);
  expect(table.selected()).toEqual([]);
  const all = document.querySelector('thead input');
  expect([all.checked, all.indeterminate]).toEqual([false, false]);
  row('r0').cells[1].click();
  expect(all.checked).toBe(true);
});

test('rows that cannot be selected are passed over by every way of selecting', () => {
  const {window, document, table, row, key} = setup(5, {
    selectable: ({id}) => id !== 'r1' && id !== 'r3',
  });
  const ids = () => table.selected().map((entry) => entry.id);
  const all = document.querySelector('thead input');
  const box = (id) => row(id).querySelector('input');
  expect(['r0', 'r1', 'r2', 'r3', 'r4'].map((id) => box(id).disabled)).toEqual([
    false,
    true,
    false,
    true,
    false,
  ]);
  row('r0').cells[1].click();
  expect([all.checked, all.indeterminate]).toEqual([false, true]);
  const shift = new window.MouseEvent('click', {bubbles: true, shiftKey: true});
  row('r4').cells[1].dispatchEvent(shift);
  expect(ids()).toEqual(['r0', 'r2', 'r4']);
  // Every row that can be selected is, so the header box is full and clears them.
  expect([all.checked, all.indeterminate]).toEqual([true, false]);
  all.click();
  expect(ids()).toEqual([]);
  all.click();
  expect(ids()).toEqual(['r0', 'r2', 'r4']);
  row('r1').cells[1].dispatchEvent(new window.MouseEvent('click', {bubbles: true, ctrlKey: true}));
  expect(ids()).toEqual(['r0', 'r2', 'r4']);
  // The arrows still stop on such a row, so its links can be reached, with nothing selected.
  row('r0').focus();
  key(row('r0'), 'ArrowDown');
  expect(document.activeElement).toBe(row('r1'));
  expect(row('r1').tabIndex).toBe(0);
  key(row('r1'), ' ');
  expect(ids()).toEqual([]);
  key(row('r1'), 'ArrowDown', {shiftKey: true});
  expect(ids()).toEqual(['r2']);
  key(row('r2'), 'a', {ctrlKey: true});
  expect(ids()).toEqual(['r0', 'r2', 'r4']);
});

test('a click beside a box works as the box', () => {
  const {table, row} = setup(3);
  row('r0').cells[1].click();
  row('r1').cells[0].click();
  row('r2').querySelector('input').click();
  expect(table.selected().map(({id}) => id)).toEqual(['r0', 'r1', 'r2']);
  row('r1').cells[0].click();
  expect(table.selected().map(({id}) => id)).toEqual(['r0', 'r2']);
});

test('with nothing to select, the header box is off', () => {
  const {document} = setup(2, {selectable: () => false});
  const all = document.querySelector('thead input');
  expect([all.disabled, all.checked]).toEqual([true, false]);
});

test('new rows redraw only what changed, and the focused row keeps the focus', () => {
  const {document, table, drawn, row} = setup(4);
  const rows = ['r0', 'r1', 'r2', 'r3'].map((id, index) => ({
    id,
    name: `File ${index}`,
    size: (index * 7) % 10,
  }));
  const before = new Map(rows.map(({id}) => [id, row(id)]));
  row('r2').focus();
  // One row grew, one went away, and one arrived above the focused row.
  table.setRows([{id: 'r9', name: 'File 0b', size: 1}, {...rows[1], size: 8}, rows[2], rows[3]]);
  expect(drawn()).toEqual(['r9', 'r1', 'r2', 'r3']);
  expect(document.activeElement).toBe(before.get('r2'));
  expect(row('r2')).toBe(before.get('r2'));
  expect(row('r1')).not.toBe(before.get('r1'));
  expect(row('r1').cells[2].textContent).toBe('8');
  // Opening the list again draws every row afresh, so a thumbnail that failed is tried again.
  table.reset();
  table.setRows([rows[2]]);
  expect(row('r2')).not.toBe(before.get('r2'));
});
