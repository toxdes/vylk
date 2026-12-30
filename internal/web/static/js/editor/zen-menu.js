(function (global) {
  'use strict';

  // One portalled popover serves the block menu, the table menu and its row and
  // column menus. Items are data; the owner applies an action when one is chosen.
  // The popover is created on first use, so notes that never open a menu pay nothing.
  function create({document, window}) {
    let menu = null;
    let backdrop = null;
    let listeners = null;
    let signal = null;
    let state = null;
    let release = null;

    function ensure() {
      if (menu) return;
      menu = document.createElement('div');
      menu.className = 'popover zen-menu';
      menu.setAttribute('role', 'menu');
      menu.hidden = true;
      // Dims the page behind a sheet, and keeps a tap beside it from reaching the page.
      backdrop = document.createElement('div');
      backdrop.className = 'zen-menu-backdrop';
      backdrop.hidden = true;
      document.body.append(backdrop, menu);
      listeners = new window.AbortController();
      signal = listeners.signal;

      menu.addEventListener(
        'keydown',
        (event) => {
          const options = [...menu.querySelectorAll('.zen-menu-item:not(:disabled)')];
          if (!options.length) return;
          const index = options.indexOf(document.activeElement);
          const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
          if (step) {
            event.preventDefault();
            options[(index + step + options.length) % options.length].focus();
          } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            options[event.key === 'Home' ? 0 : options.length - 1].focus();
          } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            const {menuAction} = options[index]?.dataset || {};
            const submenu = state.items.find((item) => item.action === menuAction)?.submenu;
            if (event.key === 'ArrowRight' ? !submenu : !state.onBack) return;
            event.preventDefault();
            apply(event.key === 'ArrowRight' ? menuAction : 'back');
          } else if (event.key === 'Tab') {
            event.preventDefault();
            close({refocus: true});
          }
        },
        {signal},
      );

      backdrop.addEventListener('click', () => close(), {signal});
      menu.addEventListener(
        'click',
        (event) => {
          const item = event.target.closest('.zen-menu-item');
          if (item && !item.disabled) apply(item.dataset.menuAction);
        },
        {signal},
      );

      document.addEventListener(
        'keydown',
        (event) => {
          if (!state || event.isComposing || event.keyCode === 229) return;
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopImmediatePropagation();
          close({refocus: true});
        },
        {capture: true, signal},
      );

      document.addEventListener(
        'pointerdown',
        (event) => {
          if (!state || state.sheet) return;
          if (menu.contains(event.target) || state.trigger?.contains(event.target)) return;
          close();
        },
        {capture: true, signal},
      );

      // A menu belongs to a block. Scrolling moves that block away, so the menu
      // closes instead of tracking a trigger the person can no longer see.
      document.addEventListener(
        'scroll',
        (event) => {
          if (!state || state.sheet || menu.contains(event.target)) return;
          close();
        },
        {capture: true, passive: true, signal},
      );
      window.addEventListener('resize', () => state && place(state.anchor), {signal});
    }

    function place(anchor) {
      menu.classList.toggle('is-sheet', Boolean(state?.sheet));
      if (!state) return;
      if (state.sheet) return menu.removeAttribute('style');
      const rect = anchor?.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
      if (!rect) return;
      if (global.VylkZenToolbar?.placeNearSelection)
        global.VylkZenToolbar.placeNearSelection(window, menu, rect, 0, 6, true);
    }

    function focusEditor(current) {
      const editor = current?.editor;
      if (!editor) return;
      const selection = editor.lastSelection;
      editor.focus();
      if (selection) editor.setSelection(selection.start, selection.end, selection.direction);
    }

    function conceal() {
      if (menu) menu.hidden = backdrop.hidden = true;
      release?.();
      release = null;
    }

    function close({refocus = false} = {}) {
      const current = state;
      state = null;
      conceal();
      if (!current) return;
      if (current.trigger?.isConnected) current.trigger.setAttribute('aria-expanded', 'false');
      if (!refocus) {
        if (current?.editor) current.editor.focus();
        return;
      }
      if (current?.focusOnClose === 'editor' || !current?.trigger?.isConnected)
        focusEditor(current);
      else current.trigger.focus();
    }

    function render() {
      menu.replaceChildren();
      if (state.header) {
        const header = document.createElement('div');
        header.className = 'zen-menu-header';
        if (state.header.nodeType) header.append(state.header);
        else {
          const title = document.createElement('strong');
          title.textContent = state.header.title;
          header.append(title);
          for (const line of state.header.lines) {
            const detail = document.createElement('small');
            detail.textContent = line;
            header.append(detail);
          }
        }
        menu.append(header);
      }
      for (const item of state.items) {
        if (item.heading || item.separator) {
          const part = document.createElement(item.heading ? 'div' : 'hr');
          part.className = `zen-menu-${item.heading ? 'heading' : 'separator'}`;
          if (item.heading) part.setAttribute('role', 'presentation');
          part.textContent = item.heading || '';
          menu.append(part);
          continue;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `menu-item zen-menu-item${item.danger ? ' danger' : ''}`;
        button.dataset.menuAction = item.action;
        if (item.name) button.setAttribute('aria-label', item.name);
        const radio = typeof item.checked === 'boolean';
        button.setAttribute('role', radio ? 'menuitemradio' : 'menuitem');
        if (radio) button.setAttribute('aria-checked', String(item.checked));
        button.disabled = Boolean(item.disabled);
        if (item.disabled) button.setAttribute('aria-disabled', 'true');
        const icon = (name) =>
          name ? `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>` : '';
        const trailing = item.checked ? 'check' : item.submenu && 'chevron-right';
        button.innerHTML = `${icon(item.icon)}<span>${item.label}</span>${icon(trailing)}`;
        menu.append(button);
      }
      (
        menu.querySelector(`[data-menu-action="${state.current}"]`) ||
        menu.querySelector('[aria-checked="true"]') ||
        menu.querySelector('.zen-menu-item:not(:disabled)')
      )?.focus();
    }

    function apply(action) {
      const current = state;
      if (!current) return close();
      if (current.editor && current.editor.documentRevision !== current.revision) return close();
      if (action === 'back' && current.onBack) {
        current.onBack();
        return;
      }
      state = null;
      conceal();
      current.trigger?.setAttribute('aria-expanded', 'false');
      current.onChoose(action);
      // The action may have opened a submenu or a dialog, which has the focus.
      if (state || document.activeElement?.closest('[aria-modal="true"]')) return;
      if (current.editor && document.activeElement !== current.editor.element) {
        const selection = current.editor.selection();
        current.editor.focus();
        current.editor.setSelection(selection.start, selection.end, selection.direction);
      }
    }

    // `items` is a flat list; `icon` leads an item, a boolean `checked` makes it
    // a radio item, `disabled` blocks it. `onBack` turns the popover into a submenu with a Back row.
    // `current` is the action to focus first.
    // `{heading}` names the items below it, which take a `name` of their own for screen readers,
    // and `{separator}` sets items apart. A `fitted` menu is as wide as its longest item.
    // An optional `header` ({title, lines} or an element) names what the menu acts on.
    // A `sheet` rises from the bottom of a phone's screen instead of opening at an anchor.
    function open({
      anchor = null,
      current = null,
      editor,
      fitted = false,
      focusOnClose = 'trigger',
      header = null,
      items,
      label,
      onBack = null,
      onChoose,
      revision,
      sheet = false,
      trigger,
    }) {
      ensure();
      const previous = state;
      state = null;
      conceal();
      if (previous?.trigger?.isConnected) previous.trigger.setAttribute('aria-expanded', 'false');
      const entries = onBack ? [{label: 'Back', action: 'back'}, ...items] : items;
      state = {
        anchor: anchor || trigger || editor?.caretRect?.() || null,
        current,
        editor,
        focusOnClose,
        header,
        items: entries,
        onBack,
        onChoose,
        revision,
        sheet,
        trigger,
      };
      menu.hidden = false;
      menu.classList.toggle('is-fitted', fitted);
      backdrop.hidden = !sheet;
      release = global.VylkBackButton.watch(window, menu);
      menu.setAttribute('aria-label', label);
      render();
      place(state.anchor);
    }

    return {
      close,
      destroy() {
        close();
        if (!menu) return;
        listeners.abort();
        backdrop.remove();
        menu.remove();
        menu = null;
      },
      isOpen: () => Boolean(state),
      open,
    };
  }

  global.VylkZenMenu = {create};
})(typeof window !== 'undefined' ? window : globalThis);
