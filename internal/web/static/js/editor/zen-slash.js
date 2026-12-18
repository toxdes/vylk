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

    function matches(query) {
      const all = doc.slashItems();
      if (!query) return {items: all.filter((item) => !item.hidden), index: 0};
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
      if (found.length) return {items: found, index: 0};
      // Substring matching is a fallback only, so a query like `/ead` still
      // finds headings without widening the exact §11c result sets.
      const substrings = all.filter((item) =>
        tokens.some((token) => `${item.match} ${item.label.toLowerCase()}`.includes(token)),
      );
      return {items: substrings, index: 0};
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
      let group = null;
      items.forEach((item, position) => {
        if (item.group !== group) {
          group = item.group;
          if (position) {
            const gap = document.createElement('div');
            gap.className = 'zen-slash-group-gap';
            list.append(gap);
          }
        }
        const row = document.createElement('div');
        row.className = 'menu-item zen-slash-row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(position === index));
        row.classList.toggle('is-selected', position === index);
        // Non-Markdown items are listed for discoverability but cannot be
        // inserted; a DOM model for them is out of scope for this editor.
        row.classList.toggle('is-disabled', !item.block);
        if (!item.block) row.setAttribute('aria-disabled', 'true');
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('class', 'icon');
        icon.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `#icon-${item.icon}`);
        icon.append(use);
        const label = document.createElement('span');
        label.className = 'zen-slash-label';
        label.textContent = item.label;
        const shortcut = document.createElement('span');
        shortcut.className = 'zen-slash-shortcut';
        if (item.shortcut)
          for (const part of item.shortcut.split(' ')) {
            const key = document.createElement('kbd');
            key.className = 'kbd';
            key.textContent = part;
            shortcut.append(key);
          }
        row.append(icon, label, shortcut);
        if (item.block) row.dataset.index = String(position);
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
      const rect = editor?.caretRect();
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
      dismissed = null;
      backdrop.hidden = true;
      panel.hidden = true;
      panel.style.maxHeight = '';
    }

    function moveSelection(direction) {
      const enabled = state.items
        .map((item, index) => ({item, index}))
        .filter((entry) => entry.item.block);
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
      if (
        dismissed &&
        dismissed.line === location.line &&
        dismissed.text === line.text &&
        dismissed.caret === selection.start
      )
        return close();
      dismissed = null;
      if (!valid) return close();
      const query = prefix.slice(slash + 1);
      const start = editor.sourceForVisible(location.line, slash);
      const next = {...matches(query), query, start, caret: selection.start, line: location.line};
      if (open && state) next.index = Math.min(state.index, Math.max(0, next.items.length - 1));
      show(next);
    }

    // The query is removed and the line converted in one undoable edit; the
    // text around the query stays in the block.
    function insert() {
      const editor = getEditor();
      const item = state?.items[state.index];
      if (!editor || !item?.block) return close();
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
    }

    function dropQuery() {
      const editor = getEditor();
      let dismissedFor = null;
      if (editor && state) {
        const {start, caret, line} = state;
        dismissedFor = {line, text: editor.lines[line].text, caret: start};
        editor.replaceRange(start, caret, '', {inputType: 'deleteContentBackward'});
      }
      close();
      dismissed = dismissedFor;
    }

    function onKey(event) {
      if (!open || !state) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        moveSelection(event.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        insert();
        return true;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        const editor = getEditor();
        const dismissedFor = {
          line: state.line,
          text: editor?.lines[state.line].text || '',
          caret: state.caret,
        };
        close();
        dismissed = dismissedFor;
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
