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
    const item = (label, action, icon, options = {}) => ({label, action, icon, ...options});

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
          item('Insert row above', 'row-above', 'plus'),
          item('Insert row below', 'row-below', 'plus'),
          item('Move row up', 'row-up', 'arrow-up', {disabled: row <= 1}),
          item('Move row down', 'row-down', 'arrow-down', {disabled: row >= rows}),
          item('Delete row', 'row-delete', 'trash', {danger: true}),
        ];
      if (kind === 'column')
        return [
          item('Insert column left', 'column-left', 'plus'),
          item('Insert column right', 'column-right', 'plus'),
          item('Move column left', 'column-move-left', 'arrow-left', {disabled: column <= 0}),
          item('Move column right', 'column-move-right', 'arrow-right', {
            disabled: column >= header.columns - 1,
          }),
          item('Sort ascending', 'sort-asc', 'sort-ascending', {disabled: !rows}),
          item('Sort descending', 'sort-desc', 'sort', {disabled: !rows}),
          ...[null, 'left', 'center', 'right'].map((value) =>
            item(
              `Align ${value || 'default'}`,
              `align-${value || 'default'}`,
              value ? `align-${value}` : 'minus',
              {
                checked: align === value,
              },
            ),
          ),
          item('Delete column', 'column-delete', 'trash', {danger: true}),
        ];
      return [
        item('Add row', target.beside ? 'row-below' : 'add-row', 'plus'),
        item('Add column', target.beside ? 'column-right' : 'add-column', 'plus'),
        item('Row actions', 'row-menu', 'table', {disabled: rows === 0, submenu: true}),
        item('Column actions', 'column-menu', 'layout-columns', {submenu: true}),
        item('Copy table', 'copy-table', 'copy'),
        item('Delete table', 'table-delete', 'trash', {danger: true}),
      ];
    }

    function show(kind, target, trigger, parent = null, current = null) {
      const editor = getEditor();
      if (!editor) return;
      state = {editor, kind, target, trigger, parent, revision: editor.documentRevision};
      // A touch screen's table has no button of its own to open at.
      const anchor = trigger?.getClientRects().length ? trigger : editor.caretRect();
      menu.open({
        anchor,
        current,
        editor,
        focusOnClose: target.beside || anchor !== trigger ? 'editor' : 'trigger',
        items: items(kind, target),
        label: labels[kind],
        // A submenu keeps the cell it belongs to and returns to the table menu.
        onBack: parent ? () => show('table', target, trigger, null, `${kind}-menu`) : null,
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
