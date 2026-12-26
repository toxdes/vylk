(function (global) {
  'use strict';

  // The block menu edits the block the caret is in, or the block whose gutter
  // handle was used. It is one popover shared by every block.
  function create({document, window, getEditor}) {
    const menu = global.VylkZenMenu.create({document, window});
    let state = null;

    function items(unit) {
      const editor = getEditor();
      const navigation = global.VylkZenNavigation;
      const list = navigation?.blockUnits(editor) || [];
      const moving = list.find((entry) => entry.first === unit.first) || unit;
      const {before, after} = unit.item
        ? editor.listItemNeighbours(unit)
        : {
            before: list.some((entry) => entry.last < moving.first),
            after: list.some((entry) => entry.first > moving.last),
          };
      const indent = [
        {label: 'Indent', action: 'indent', icon: 'arrow-right', disabled: !before},
        {
          label: 'Outdent',
          action: 'outdent',
          icon: 'arrow-left',
          disabled: !editor.listItemAt(unit.first)?.indent,
        },
      ];
      return [
        {label: 'Move up', action: 'move-up', icon: 'arrow-up', disabled: !before},
        {label: 'Move down', action: 'move-down', icon: 'arrow-down', disabled: !after},
        ...(unit.item ? indent : []),
        {label: 'Duplicate', action: 'duplicate', icon: 'copy'},
        {label: 'Delete', action: 'delete', icon: 'trash', danger: true},
      ];
    }

    function close(options) {
      state = null;
      menu.close(options);
    }

    function open(unit, trigger = null) {
      const editor = getEditor();
      if (!editor || !unit) return;
      close();
      state = {editor, unit, trigger, revision: editor.documentRevision};
      const block = unit.element?.getBoundingClientRect?.();
      const handle = trigger?.getBoundingClientRect?.();
      const caret = editor.caretRect?.();
      // The menu opens below the whole block, not below the handle, so it never
      // covers the block it acts on.
      const anchor = handle
        ? {
            left: handle.left,
            top: handle.top,
            width: handle.width,
            height: Math.max(handle.height, (block?.bottom ?? handle.bottom) - handle.top),
          }
        : caret && block
          ? {
              left: caret.left,
              top: caret.top,
              width: 1,
              height: Math.max(1, block.bottom - caret.top),
            }
          : block || null;
      menu.open({
        anchor,
        editor,
        focusOnClose: 'editor',
        items: items(unit),
        label: 'Block actions',
        onChoose: (action) => {
          const current = state;
          state = null;
          if (!current || getEditor() !== current.editor) return;
          current.editor.blockMenuAction(action, current.unit);
        },
        revision: editor.documentRevision,
        trigger,
      });
      trigger?.setAttribute('aria-expanded', 'true');
    }

    return {
      open,
      close,
      destroy() {
        close();
        menu.destroy();
      },
    };
  }

  global.VylkZenBlockMenu = {create};
})(typeof window !== 'undefined' ? window : globalThis);
