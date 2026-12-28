(function (global) {
  'use strict';

  // Undo and Redo in the docked bar, for touch screens, which have no Ctrl+Z.
  function create({document, editing, source, window}) {
    const group = document.querySelector('.history-actions');
    const buttons = [...group.querySelectorAll('[data-history]')];
    let frame = null;

    function available(action) {
      const editor = source.zenActive() && source.zenEditor();
      if (editor) return (action === 'undo' ? editor.history : editor.future).length > 0;
      return document.activeElement === source.textarea && document.queryCommandEnabled(action);
    }

    function refresh() {
      frame = null;
      group.hidden = !editing();
      for (const button of buttons) button.disabled = !available(button.dataset.history);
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

    for (const button of buttons) {
      // Keeps the focus, and with it the keyboard, in the note.
      button.addEventListener('pointerdown', (event) => event.preventDefault());
      button.addEventListener('click', () => run(button.dataset.history));
    }
    for (const type of ['selectionchange', 'focusin']) document.addEventListener(type, schedule);
    return {schedule};
  }

  global.VylkHistoryButtons = {create};
})(typeof window !== 'undefined' ? window : globalThis);
