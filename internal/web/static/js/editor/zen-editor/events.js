(function (global) {
  'use strict';

  const navigation = global.VylkZenNavigation;

  // The page's events, and what each one calls.
  class Events {
    listen() {
      const {element} = this;
      this.listeners = new global.AbortController();
      const {signal} = this.listeners;
      const listen = (type, fn, options) =>
        element.addEventListener(type, fn, {...options, signal});
      const listenAndSettle = (type, fn) =>
        listen(type, (event) => {
          fn(event);
          this.settle();
        });
      listenAndSettle('beforeinput', (event) => this.onBeforeInput(event));
      // Non-cancelable browser replacements provide no data in beforeinput.
      // The native input event is the only record of what the browser wrote.
      listen('input', () => this.onNativeInput());
      listen('pointerdown', (event) => this.onPointerDown(event));
      listen('wheel', () => this.cancelTypingAnchor(), {passive: true});
      listen('touchstart', () => this.cancelTypingAnchor(), {passive: true});
      listen('blur', () => {
        this.pastePlain = false;
        this.cancelTypingAnchor();
      });
      listenAndSettle('keydown', (event) => this.onKeyDown(event));
      listen('keyup', (event) => this.onKeyUp(event));
      listenAndSettle('paste', (event) => this.onPaste(event));
      // A drag inside the note is a move. The drop applies it as one edit.
      listen('dragstart', () => {
        const selection = this.selection();
        this.dragSource =
          selection.start === selection.end
            ? null
            : {...selection, value: this.source, revision: this.documentRevision};
      });
      listen('drop', () => {
        this.internalDrop = this.dragSource;
      });
      listen('dragend', () => {
        this.dragSource = null;
        this.internalDrop = null;
      });
      listen('copy', (event) => this.onCopy(event));
      listenAndSettle('cut', (event) => this.onCut(event));
      listen('mousedown', (event) => {
        this.pressedFormula = event.target.closest?.('zen-formula')?.parentElement;
        // A tap on a link opens its actions, so it must not bring up the keyboard first.
        if (this.touched && event.target.closest?.('.zen-md-link')) event.preventDefault();
      });
      listenAndSettle('click', (event) => this.onClick(event));
      listen('dblclick', (event) => {
        if (event.target.closest?.('[data-zen-table-resize]')) this.resetColumnWidths(event);
        else this.selectCaption(event.target);
      });
      listen('compositionstart', () => this.onCompositionStart());
      listen('compositionend', () => this.finishComposition());
      document.addEventListener('selectionchange', () => this.onSelectionChange(), {signal});
      for (const type of ['pointerup', 'pointercancel'])
        document.addEventListener(type, () => this.finishPointerSelection(), {signal});
      // A phone keyboard shrinks the editor without moving the caret into view.
      const keepCaret = () => {
        if (document.activeElement !== element) return;
        global.requestAnimationFrame(() => navigation.revealFocus(this, this.selectionEnd));
      };
      global.addEventListener('resize', keepCaret, {signal});
      global.visualViewport?.addEventListener('resize', keepCaret, {signal});
    }
  }

  global.VylkZenEditor.add(Events);
})(typeof window !== 'undefined' ? window : globalThis);
