(function (root) {
  'use strict';

  // The one field that writes an image's caption, in every view. It opens below the image;
  // Enter or its button saves, and Escape or a press elsewhere leaves the caption as it was.
  function create({document, window}) {
    const popup = document.createElement('div');
    popup.className = 'popover zen-link-popup';
    popup.hidden = true;
    popup.setAttribute('role', 'dialog');
    popup.innerHTML = `<form>
      <div class="label-input">
        <input id="caption-text" class="label-input__control" type="text" autocomplete="off"
          placeholder=" ">
        <label class="label-input__label" for="caption-text">Caption</label>
        <button type="submit" class="label-input__action" aria-label="Save caption" title="Save caption">
          <svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>
        </button>
      </div>
      </form>`;
    document.body.append(popup);
    const input = popup.querySelector('input');
    let state = null;
    let release = () => {};

    function place() {
      if (!state?.anchor.isConnected) return;
      // At the image's left edge, where the caption shows.
      const {left, top, bottom} = state.anchor.getBoundingClientRect();
      const width = popup.offsetWidth;
      root.VylkZenToolbar.placeNearSelection(window, popup, {left, top, bottom, width}, 0, 6, true);
    }

    function hide() {
      state = null;
      popup.hidden = true;
      release();
    }

    function close() {
      const {onClose} = state || {};
      hide();
      onClose?.();
    }

    // `onSave` gets the new text only when it changed; `onClose` puts the focus back.
    function open({anchor, caption, onSave, onClose}) {
      state = {anchor, caption, onSave, onClose};
      popup.setAttribute('aria-label', caption ? 'Edit caption' : 'Add caption');
      popup.hidden = false;
      release();
      release = root.VylkBackButton.watch(window, popup);
      input.value = caption;
      place();
      input.focus({preventScroll: true});
      input.select();
    }

    popup.addEventListener('submit', (event) => {
      event.preventDefault();
      const {caption, onSave} = state;
      const next = input.value.trim();
      close();
      if (next !== caption) onSave(next);
    });
    popup.addEventListener('focusout', (event) => {
      if (popup.hidden || popup.contains(event.relatedTarget)) return;
      hide();
    });
    // Before the page's own Escape and shortcuts.
    document.addEventListener(
      'keydown',
      (event) => {
        if (popup.hidden || event.isComposing || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      },
      true,
    );
    popup.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') event.stopPropagation();
    });
    document.addEventListener('scroll', place, {capture: true, passive: true});
    window.addEventListener('resize', place);

    return {open};
  }

  root.VylkCaptionPopup = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
