(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  function create({document, window, getEditor}) {
    const backdrop = document.createElement('div');
    backdrop.className = 'zen-slash-backdrop';
    backdrop.setAttribute('data-animated-popover-backdrop', '');
    backdrop.hidden = true;
    const panel = document.createElement('div');
    panel.className = 'popover zen-slash-menu';
    panel.setAttribute('role', 'listbox');
    panel.setAttribute('aria-label', 'Insert a block');
    panel.hidden = true;
    const list = document.createElement('div');
    list.className = 'zen-slash-list';
    panel.append(list);
    document.body.append(backdrop, panel);

    let open = false;
    let state = null;
    let dismissed = null;
    let press = null;
    // The stylesheet's cap (about seven rows); the menu may shrink to fit the
    // free space but never grows past this.
    const menuCap =
      Number.parseFloat(window.getComputedStyle(panel).maxHeight) || Number.POSITIVE_INFINITY;
    const viewportListeners = new window.AbortController();
    const reposition = () => {
      if (open) position();
    };
    window.visualViewport?.addEventListener('resize', reposition, {
      signal: viewportListeners.signal,
    });
    window.visualViewport?.addEventListener('scroll', reposition, {
      signal: viewportListeners.signal,
    });

    // A block item converts the line; an action item asks the app to do something.
    const usable = (item) => Boolean(item?.block || item?.action);

    // The highlight starts on the first item that can be inserted.
    const result = (items) => ({
      items,
      index: Math.max(0, items.findIndex(usable)),
    });

    function matches(query) {
      const all = doc.slashItems();
      if (!query) return result(all.filter((item) => !item.hidden));
      const full = query.toLowerCase().trim();
      const tokens = full.split(/\s+/).filter(Boolean);
      const scored = all.map((item, index) => {
        const words = item.match.split(/\s+/);
        let score = 0;
        let prefix = false;
        for (const token of tokens) {
          if (words.some((word) => word.startsWith(token))) {
            score += 1;
            prefix = true;
          }
        }
        if (item.label.toLowerCase().startsWith(full)) score += 1000;
        return {item, index, score, prefix};
      });
      const found = scored
        .filter((entry) => entry.prefix)
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map((entry) => entry.item);
      if (found.length) return result(found);
      // Substring matching is a fallback only, so a query like `/ead` still
      // finds headings without widening the exact §11c result sets.
      const substrings = all.filter((item) =>
        tokens.some((token) => `${item.match} ${item.label.toLowerCase()}`.includes(token)),
      );
      return result(substrings);
    }

    function render() {
      const {items, index} = state;
      list.replaceChildren();
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'zen-slash-empty';
        empty.textContent = 'No results found';
        list.append(empty);
        return;
      }
      items.forEach((item, position) => {
        const row = document.createElement('div');
        row.className = 'menu-item zen-slash-row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(position === index));
        row.classList.toggle('is-selected', position === index);
        // Non-Markdown items are listed for discoverability but cannot be
        // inserted; a DOM model for them is out of scope for this editor.
        row.classList.toggle('is-disabled', !usable(item));
        if (!usable(item)) row.setAttribute('aria-disabled', 'true');
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('class', 'icon');
        icon.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `#icon-${item.icon}`);
        icon.append(use);
        const label = document.createElement('span');
        label.className = 'zen-slash-label';
        label.textContent = item.label;
        row.append(icon, label);
        if (usable(item)) row.dataset.index = String(position);
        else {
          // Not built yet: listed as a reminder, marked Soon.
          const soon = document.createElement('span');
          soon.className = 'zen-slash-soon';
          soon.textContent = 'Soon';
          row.append(soon);
        }
        list.append(row);
      });
      list.querySelector('.zen-slash-row.is-selected')?.scrollIntoView?.({block: 'nearest'});
    }

    // The menu lives between the fixed chrome: never over the header card,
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
      const point = editor && state && editor.domPoint(state.start);
      const rect = point && editor.rectAt(point.node, point.offset);
      if (!rect) return;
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
      panel.style.maxHeight = `${Math.round(Math.min(available, menuCap))}px`;
      const height = Math.min(panel.offsetHeight, available);
      const top = useBelow ? below : Math.max(view.top, above - height);
      const left = Math.max(
        view.left + 8,
        Math.min(rect.left - view.left, view.left + view.width - width - 8),
      );
      panel.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }

    function show(next) {
      state = next;
      open = true;
      backdrop.hidden = false;
      panel.hidden = false;
      render();
      position();
    }

    function close() {
      open = false;
      state = null;
      backdrop.hidden = true;
      panel.hidden = true;
      panel.style.maxHeight = '';
    }

    function moveSelection(direction) {
      const enabled = state.items
        .map((item, index) => ({item, index}))
        .filter((entry) => usable(entry.item));
      if (!enabled.length) return;
      const current = enabled.findIndex((entry) => entry.index === state.index);
      state.index = enabled[(current + direction + enabled.length) % enabled.length].index;
      render();
    }

    // A slash opens the menu only at a line start or after whitespace. A space
    // immediately after the slash cancels it; later spaces are part of the query.
    function sync(inputType = '') {
      const editor = getEditor();
      if (!editor?.active) return close();
      if (inputType.startsWith('history')) return close();
      const selection = editor.selection();
      if (selection.start !== selection.end) return close();
      const location = editor.visibleLocation(selection.start);
      const line = editor.lines[location.line];
      // Slashes in code are paths and comments, never commands.
      if (!line || line.fence.kind !== 'none') return close();
      // A callout body is quoted structure; block conversion would strand the
      // marker, and typed list prefixes still work there.
      if (line.block.callout) return close();
      // A cell is inline-only; block conversion has no meaning inside a table.
      if (line.block.type === 'table') return close();
      const prefix = line.state.text.slice(0, location.visible);
      const slash = prefix.lastIndexOf('/');
      const valid =
        slash >= 0 &&
        (slash === 0 || /\s/.test(prefix[slash - 1])) &&
        !/^\s/.test(prefix.slice(slash + 1));
      const start = valid ? editor.sourceForVisible(location.line, slash) : null;
      // Escape closes the menu for this slash; the next one opens it again.
      if (start === dismissed) return close();
      dismissed = null;
      if (!valid) return close();
      const query = prefix.slice(slash + 1);
      const next = {...matches(query), query, start, caret: selection.start, line: location.line};
      // A new query highlights its best match; the same query keeps the row the arrows chose.
      if (open && state?.query === query)
        next.index = Math.min(state.index, Math.max(0, next.items.length - 1));
      show(next);
    }

    // The query is removed and the line converted in one undoable edit; the
    // text around the query stays in the block.
    function insert() {
      const editor = getEditor();
      const item = state?.items[state.index];
      if (!editor || !usable(item)) return close();
      if (item.action) {
        dropQuery();
        const detail = {action: item.action};
        editor.element.dispatchEvent(
          new window.CustomEvent('zen-slash-action', {bubbles: true, detail}),
        );
        return;
      }
      const {start, caret, line} = state;
      const selectionBefore = editor.selection();
      const base = editor.offsets.prefix(line);
      const {text, block} = editor.lines[line];
      const bodyStart = block.prefix.length + (block.inner?.prefix.length || 0);
      let before = text.slice(bodyStart, start - base);
      const after = text.slice(caret - base);
      if (!after || /^\s/.test(after)) before = before.trimEnd();
      close();
      editor.setBlock(item.block, {
        line,
        body: before + after,
        caret: before.length,
        selectionBefore,
      });
      editor.settle();
    }

    function dropQuery() {
      const editor = getEditor();
      if (editor && state) {
        const {start, caret} = state;
        editor.replaceRange(start, caret, '', {inputType: 'deleteContentBackward'});
      }
      close();
    }

    function onKey(event) {
      if (!open || !state) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        moveSelection(event.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if (event.key === 'Enter') {
        // With nothing to insert, the slash is text and Enter starts a new line.
        if (!usable(state.items[state.index])) {
          close();
          return false;
        }
        event.preventDefault();
        insert();
        return true;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissed = state.start;
        close();
        return true;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        dropQuery();
        return true;
      }
      return false;
    }

    // A command runs on a finished tap. A finger that moves or scrolls the list
    // is browsing, not choosing. It runs on the click, not on pointerup: a touch
    // ends with a click, which would otherwise land on the editor once the menu closes.
    const enabledRow = (event) => event.target.closest?.('.zen-slash-row[data-index]');
    list.addEventListener('pointerdown', (event) => {
      const row = enabledRow(event);
      if (!row) return;
      event.preventDefault();
      press = {row, x: event.clientX, y: event.clientY, top: panel.scrollTop};
    });
    list.addEventListener('click', (event) => {
      const row = enabledRow(event);
      const tap =
        row &&
        press?.row === row &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) < 8 &&
        panel.scrollTop === press.top;
      press = null;
      if (!tap) return;
      state.index = Number(row.dataset.index);
      insert();
    });
    panel.addEventListener('pointercancel', () => (press = null));

    backdrop.addEventListener('pointerdown', () => {
      close();
      getEditor()?.focus();
    });

    return {
      sync,
      onKey,
      isOpen: () => open,
      close,
      destroy() {
        close();
        viewportListeners.abort();
        backdrop.remove();
        panel.remove();
      },
    };
  }

  global.VylkZenSlash = {create};
})(typeof window !== 'undefined' ? window : globalThis);
