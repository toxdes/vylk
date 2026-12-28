(function (global) {
  'use strict';

  // The bar's editing buttons on touch screens: Undo and Redo, then the caret's block: its
  // menu, which in a table is the table's, and what a touch keyboard has no key for.
  function create({document, editing, source, window}) {
    const group = document.querySelector('.edit-actions');
    const block = group.querySelector('[data-rich-block-menu]');
    const buttons = [...group.querySelectorAll('[data-history]')];
    const indents = [...group.querySelectorAll('[data-block-action]')];
    let frame = null;

    const richEditor = () => (source.zenActive() && source.zenEditor()) || null;
    const inTable = (editor) => Boolean(editor?.activeLine?.closest('.zen-table-scroll'));

    function available(action) {
      const editor = richEditor();
      if (editor) return (action === 'undo' ? editor.history : editor.future).length > 0;
      return document.activeElement === source.textarea && document.queryCommandEnabled(action);
    }

    function refresh() {
      frame = null;
      group.hidden = !editing();
      for (const button of buttons) button.disabled = !available(button.dataset.history);
      const editor = richEditor();
      const item = editor?.caretItem();
      const steps = item && editor.indentSteps(item);
      for (const button of indents) {
        button.hidden = !item;
        button.disabled = !steps?.[button.dataset.blockAction];
      }
      const table = inTable(editor);
      block.title = block.ariaLabel = table ? 'Table actions' : 'Block actions';
      block.querySelector('use').setAttribute('href', table ? '#icon-table' : '#icon-dots');
    }

    // An edit announces itself before its undo step is stored.
    function schedule() {
      frame ??= window.requestAnimationFrame(refresh);
    }

    function run(action) {
      if (!source.zenActive()) document.execCommand(action);
      // Takes the way of the keyboard, past everything that guards an edit.
      else {
        const inputType = action === 'undo' ? 'historyUndo' : 'historyRedo';
        source
          .zenEditor()
          .element.dispatchEvent(
            new window.InputEvent('beforeinput', {inputType, bubbles: true, cancelable: true}),
          );
      }
      schedule();
    }

    function openActions() {
      const editor = richEditor();
      if (!editor) return;
      if (!editor.active) editor.focus();
      if (inTable(editor)) editor.openTableMenu(block);
      else editor.openBlockMenu();
    }

    // Keeps the focus, and with it the keyboard, in the note.
    group.addEventListener('pointerdown', (event) => event.preventDefault());
    for (const button of buttons)
      button.addEventListener('click', () => run(button.dataset.history));
    block.addEventListener('click', openActions);
    for (const button of indents)
      button.addEventListener('click', () => {
        const editor = richEditor();
        editor.blockMenuAction(button.dataset.blockAction, editor.caretItem());
      });
    for (const type of ['selectionchange', 'focusin']) document.addEventListener(type, schedule);
    return {schedule};
  }

  global.VylkEditButtons = {create};
})(typeof window !== 'undefined' ? window : globalThis);
