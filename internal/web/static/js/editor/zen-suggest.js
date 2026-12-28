(function (global) {
  'use strict';

  // The list that opens at the caret while a person types: the slash menu's blocks, and the
  // notes and files a link can point at. The editor keeps the focus; the owner says which
  // rows to show and what choosing one does.
  function create({
    document,
    window,
    getEditor,
    label,
    modifier = '',
    // A press outside only closes the list. Without a backdrop it also does its own job.
    backdrop: hasBackdrop = false,
    // On a phone the list sits above the keyboard, its best match nearest the thumb.
    docks = false,
    usable = () => true,
    draw,
    emptyText = '',
    onChoose,
    onDismiss = () => {},
    onTab,
  }) {
    const panel = document.createElement('div');
    panel.className = `popover zen-suggest${modifier ? ` ${modifier}` : ''}`;
    panel.setAttribute('role', 'listbox');
    panel.setAttribute('aria-label', label);
    panel.hidden = true;
    const list = document.createElement('div');
    list.className = 'zen-suggest-list';
    panel.append(list);
    const backdrop = hasBackdrop ? document.createElement('div') : null;
    if (backdrop) {
      backdrop.className = 'zen-suggest-backdrop';
      backdrop.setAttribute('data-animated-popover-backdrop', '');
      backdrop.hidden = true;
      document.body.append(backdrop);
    }
    document.body.append(panel);

    let state = null;
    let press = null;
    let release = null;
    // The stylesheet's cap (about seven rows); the list may shrink to fit the
    // free space but never grows past this.
    const cap =
      Number.parseFloat(window.getComputedStyle(panel).maxHeight) || Number.POSITIVE_INFINITY;
    const listeners = new window.AbortController();
    const {signal} = listeners;
    const reposition = () => state && position();
    for (const type of ['resize', 'scroll'])
      window.visualViewport?.addEventListener(type, reposition, {signal});

    function render() {
      list.replaceChildren();
      if (!state.items.length) {
        const empty = document.createElement('div');
        empty.className = 'zen-suggest-empty';
        empty.textContent = emptyText;
        list.append(empty);
        return;
      }
      state.items.forEach((item, position) => {
        const row = document.createElement('div');
        const selected = position === state.index;
        row.className = 'menu-item zen-suggest-row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(selected));
        row.classList.toggle('is-selected', selected);
        row.classList.toggle('is-disabled', !usable(item));
        if (usable(item)) row.dataset.index = String(position);
        else row.setAttribute('aria-disabled', 'true');
        draw(row, item, state);
        list.append(row);
      });
      list.querySelector('.is-selected')?.scrollIntoView?.({block: 'nearest'});
    }

    // The list lives between the fixed chrome: never over the header card,
    // never under the docked bar, and never outside the visual viewport.
    function bounds() {
      const visual = window.visualViewport;
      const width = visual?.width || window.innerWidth;
      const height = visual?.height || window.innerHeight;
      const offsetTop = visual?.offsetTop || 0;
      const header = document.querySelector('#editor header');
      const headerRect = header?.getBoundingClientRect();
      const headerBottom =
        headerRect && headerRect.height > 0
          ? Math.max(0, Math.min(height, headerRect.bottom - offsetTop))
          : 0;
      const bar = document.querySelector('#editor .editor-toolbar');
      const barRect = bar?.getBoundingClientRect();
      const dockedTop =
        barRect && barRect.height > 0 && barRect.top - offsetTop > height / 2
          ? barRect.top - offsetTop
          : height;
      return {
        left: visual?.offsetLeft || 0,
        width,
        top: headerBottom + 8,
        bottom: Math.max(headerBottom + 8, Math.min(height, dockedTop) - 8),
      };
    }

    function position() {
      const editor = getEditor();
      const point = editor && editor.domPoint(state.start);
      const rect = point && editor.rectAt(point.node, point.offset);
      if (!rect) return;
      const docked = docks && window.matchMedia('(max-width: 640px)').matches;
      panel.classList.toggle('is-docked', docked);
      const view = bounds();
      const width = panel.offsetWidth || 242;
      const gap = 7;
      const caretTop = rect.top - (window.visualViewport?.offsetTop || 0);
      const caretBottom = rect.bottom - (window.visualViewport?.offsetTop || 0);
      const below = caretBottom + gap;
      const above = caretTop - gap;
      const spaceBelow = view.bottom - below;
      const spaceAbove = above - view.top;
      // Prefer the side with more room; the caret's own side decides a tie.
      const useBelow = spaceBelow >= spaceAbove && spaceBelow > 0;
      const available = Math.max(0, useBelow ? spaceBelow : spaceAbove);
      panel.style.maxHeight = `${Math.round(Math.min(available, cap))}px`;
      const height = Math.min(panel.offsetHeight, available);
      const top = useBelow
        ? docked
          ? view.bottom - height
          : below
        : Math.max(view.top, above - height);
      const left = docked
        ? view.left + 8
        : Math.max(
            view.left + 8,
            Math.min(rect.left - view.left, view.left + view.width - width - 8),
          );
      panel.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }

    // `next` holds the rows (`items`), the highlighted one (`index`, -1 for none) and the text
    // the list opened for (`start` to `caret`). The owner may keep more in it.
    function show(next) {
      state = next;
      if (backdrop) backdrop.hidden = false;
      panel.hidden = false;
      release ??= global.VylkBackButton.watch(window, getEditor().element);
      render();
      position();
    }

    function close() {
      state = null;
      press = null;
      release?.();
      release = null;
      if (backdrop) backdrop.hidden = true;
      panel.hidden = true;
      panel.style.maxHeight = '';
    }

    function move(direction) {
      const enabled = state.items.map((_, index) => index).filter((n) => usable(state.items[n]));
      if (!enabled.length) return;
      const current = enabled.indexOf(state.index);
      const next = current < 0 && direction < 0 ? -1 : current + direction;
      state.index = enabled.at(next % enabled.length);
      render();
    }

    function choose() {
      onChoose(state.items[state.index], state);
    }

    function onKey(event) {
      if (!state) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const reversed = panel.classList.contains('is-docked');
        move((event.key === 'ArrowDown') === reversed ? -1 : 1);
        return true;
      }
      const chosen = state.items[state.index];
      if (event.key === 'Enter') {
        // With no row to choose, the text stays and Enter starts a new line.
        if (!chosen || !usable(chosen)) {
          close();
          return false;
        }
        event.preventDefault();
        choose();
        return true;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismiss(state);
        close();
        return true;
      }
      if (event.key === 'Tab' && (onTab || chosen)) {
        event.preventDefault();
        if (onTab) onTab(state);
        else choose();
        return true;
      }
      return false;
    }

    // A row is chosen on a finished tap. A finger that moves or scrolls the list
    // is browsing, not choosing. It runs on the click, not on pointerup: a touch
    // ends with a click, which would otherwise land on the editor once the list closes.
    const enabledRow = (event) => event.target.closest?.('.zen-suggest-row[data-index]');
    list.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const row = enabledRow(event);
      if (row) press = {row, x: event.clientX, y: event.clientY, top: panel.scrollTop};
    });
    list.addEventListener('click', (event) => {
      const row = enabledRow(event);
      const tap =
        row &&
        // Assistive technology clicks without a press.
        (!press ||
          (press.row === row &&
            Math.hypot(event.clientX - press.x, event.clientY - press.y) < 8 &&
            panel.scrollTop === press.top));
      press = null;
      if (!tap) return;
      state.index = Number(row.dataset.index);
      choose();
    });
    panel.addEventListener('pointercancel', () => (press = null));
    backdrop?.addEventListener('pointerdown', () => {
      close();
      getEditor()?.focus();
    });
    if (!backdrop)
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (state && !panel.contains(event.target)) close();
        },
        {capture: true, signal},
      );

    return {
      close,
      destroy() {
        close();
        listeners.abort();
        backdrop?.remove();
        panel.remove();
      },
      onKey,
      show,
      state: () => state,
    };
  }

  // The icon and the label every row starts with.
  function lead(document, icon, className = 'zen-suggest-label') {
    const holder = document.createElement('template');
    holder.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${icon}"></use></svg><span class="${className}"></span>`;
    return [...holder.content.children];
  }

  global.VylkZenSuggest = {create, lead};
})(typeof window !== 'undefined' ? window : globalThis);
