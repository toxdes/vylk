(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;

  // The callout type picker: the five GitHub alert kinds in the shared menu.
  // Choosing one rewrites only the marker line.
  function create({document, window, getEditor}) {
    const menu = global.VylkZenMenu.create({document, window});
    let trigger = null;

    function open(line, button) {
      const editor = getEditor();
      if (!editor || line?.block.type !== 'callout') return;
      const current = doc.calloutMarker(line.text)?.kind || 'NOTE';
      trigger = button;
      // Anchored below the whole callout so the picker never covers it.
      const rect = button.getBoundingClientRect();
      const group = button.closest('.zen-quote-group')?.getBoundingClientRect();
      const height = group ? Math.max(rect.height, group.bottom - rect.top) : rect.height;
      menu.open({
        anchor: {left: rect.left, top: rect.top, width: rect.width, height},
        editor,
        items: global.VylkCalloutTypes.types.map((type) => ({
          label: type.label,
          action: type.kind,
          icon: type.icon,
          checked: type.kind === current,
        })),
        label: 'Callout type',
        onChoose: (kind) => {
          trigger = null;
          editor.setCalloutKind(line.index, kind);
          editor.settle();
        },
        revision: editor.documentRevision,
        trigger: button,
      });
      button.setAttribute('aria-expanded', 'true');
    }

    function toggle(line, button) {
      if (menu.isOpen() && trigger === button) {
        trigger = null;
        menu.close({refocus: true});
      } else open(line, button);
    }

    return {open, toggle, close: () => menu.close(), destroy: () => menu.destroy()};
  }

  global.VylkZenCallout = {create};
})(typeof window !== 'undefined' ? window : globalThis);
