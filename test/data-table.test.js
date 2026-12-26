import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';
import '../internal/web/static/js/ui/data-table.js';

function setup(count, {pageSize = 100, selectable} = {}) {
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
    pageSize,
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
  const drawn = () => [...body.rows].map((element) => element.dataset.id);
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

test('select all takes the rows not drawn yet, and a long list draws a page at a time', () => {
  const {document, table, drawn, row, key} = setup(250);
  expect(drawn()).toHaveLength(100);
  const all = document.querySelector('thead input');
  all.click();
  expect(table.selected()).toHaveLength(250);
  all.click();
  expect(table.selected()).toEqual([]);
  const scroller = document.querySelector('#scroller');
  Object.defineProperties(scroller, {
    clientHeight: {value: 200},
    scrollHeight: {value: 1000},
  });
  scroller.scrollTop = 500;
  scroller.dispatchEvent(new document.defaultView.Event('scroll'));
  expect(drawn()).toHaveLength(100);
  scroller.scrollTop = 700;
  scroller.dispatchEvent(new document.defaultView.Event('scroll'));
  expect(drawn()).toHaveLength(200);
  // Arrowing past the last drawn row draws the next page.
  row('r199').focus();
  key(row('r199'), 'ArrowDown');
  expect(drawn()).toHaveLength(250);
  expect(document.activeElement).toBe(row('r200'));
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
