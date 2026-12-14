(function (global) {
  'use strict';

  // Row, column and table menus share one popover. Its items are data; the
  // editor methods that apply them live on the editor prototype. The table menu
  // offers the row and column menus for the focused cell, so every table action
  // is reachable from the keyboard without a pointer.
  function create({document, window, getEditor}) {
    const menu = global.VylkZenMenu.create({document, window});
    let state = null;

    function close(options) {
      state = null;
      menu.close(options);
    }

    const labels = {row: 'Row actions', column: 'Column actions', table: 'Table actions'};
    const item = (label, action, options = {}) => ({label, action, ...options});

    function items(kind, target) {
      const editor = getEditor();
      const table = editor?.lines[target.line]?.block.table;
      if (!table) return [];
      const range = editor.tableRange(table.anchor);
      const header = editor.lines[range.header].block.table;
      const rows = range.rows.length;
      const {row, column} = target;
      const align = header.aligns[column] || null;
      if (kind === 'row')
        return [
          item('Insert row above', 'row-above'),
          item('Insert row below', 'row-below'),
          item('Move row up', 'row-up', {disabled: row <= 1}),
          item('Move row down', 'row-down', {disabled: row >= rows}),
          item('Delete row', 'row-delete'),
        ];
      if (kind === 'column')
        return [
          item('Insert column left', 'column-left'),
          item('Insert column right', 'column-right'),
          item('Move column left', 'column-move-left', {disabled: column <= 0}),
          item('Move column right', 'column-move-right', {disabled: column >= header.columns - 1}),
          item('Sort ascending', 'sort-asc', {disabled: !rows}),
          item('Sort descending', 'sort-desc', {disabled: !rows}),
          ...[null, 'left', 'center', 'right'].map((value) =>
            item(`Align ${value || 'default'}`, `align-${value || 'default'}`, {
              checked: align === value,
            }),
          ),
          item('Delete column', 'column-delete'),
        ];
      return [
        item('Add row', 'add-row'),
        item('Add column', 'add-column'),
        item('Row actions', 'row-menu', {disabled: rows === 0}),
        item('Column actions', 'column-menu'),
        item('Copy table', 'copy-table'),
        item('Delete table', 'table-delete'),
      ];
    }

    function show(kind, target, trigger, parent = null) {
      const editor = getEditor();
      if (!editor) return;
      state = {editor, kind, target, trigger, parent, revision: editor.documentRevision};
      menu.open({
        editor,
        items: items(kind, target),
        label: labels[kind],
        // A submenu keeps the cell it belongs to and returns to the table menu.
        onBack: parent ? () => show('table', target, trigger, null) : null,
        onChoose: (action) => apply(action, target, trigger, parent),
        revision: editor.documentRevision,
        trigger,
      });
      trigger?.setAttribute('aria-expanded', 'true');
    }

    function apply(action, target, trigger) {
      const editor = getEditor();
      if (!editor) return;
      // The chosen item ends this menu; the next click on the same trigger must
      // open it again instead of looking like a second toggle that closes it.
      state = null;
      if (action === 'row-menu') return show('row', target, trigger, 'table');
      if (action === 'column-menu') return show('column', target, trigger, 'table');
      editor.tableMenuAction(action, target);
    }

    function open(kind, target, trigger) {
      close();
      const editor = getEditor();
      if (!editor?.lines[target.line]?.block.table) return;
      show(kind, target, trigger);
    }

    function toggle(kind, target, trigger) {
      // Escape, a scroll or an outside click can close the shared popover
      // without telling this owner; a stale state must open again, not close.
      if (
        state &&
        menu.isOpen() &&
        state.target.line === target.line &&
        state.target.column === target.column &&
        state.trigger === trigger
      )
        close({refocus: true});
      else open(kind, target, trigger);
    }

    return {
      open,
      toggle,
      close,
      destroy() {
        close();
        menu.destroy();
      },
    };
  }

  global.VylkZenTableMenu = {create};
})(typeof window !== 'undefined' ? window : globalThis);
