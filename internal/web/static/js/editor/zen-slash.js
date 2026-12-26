(function (global) {
  'use strict';

  const doc = global.VylkZenDocument;
  function create({document, window, getEditor}) {
    let dismissed = null;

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

    const menu = global.VylkZenSuggest.create({
      document,
      window,
      getEditor,
      label: 'Insert a block',
      backdrop: true,
      usable,
      emptyText: 'No results found',
      draw(row, item) {
        const [icon, label] = global.VylkZenSuggest.lead(document, item.icon);
        label.textContent = item.label;
        row.append(icon, label);
        if (usable(item)) return;
        // Not built yet: listed as a reminder, marked Soon.
        const soon = document.createElement('span');
        soon.className = 'zen-slash-soon';
        soon.textContent = 'Soon';
        row.append(soon);
      },
      onChoose: insert,
      onDismiss: ({start}) => (dismissed = start),
      onTab: dropQuery,
    });
    const {close} = menu;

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
      const shown = menu.state();
      if (shown?.query === query)
        next.index = Math.min(shown.index, Math.max(0, next.items.length - 1));
      menu.show(next);
    }

    // The query is removed and the line converted in one undoable edit; the
    // text around the query stays in the block.
    function insert(item, state) {
      const editor = getEditor();
      if (!editor) return close();
      if (item.action) {
        dropQuery(state);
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

    function dropQuery({start, caret}) {
      getEditor()?.replaceRange(start, caret, '', {inputType: 'deleteContentBackward'});
      close();
    }

    return {
      sync,
      onKey: menu.onKey,
      isOpen: () => Boolean(menu.state()),
      close,
      destroy: menu.destroy,
    };
  }

  global.VylkZenSlash = {create};
})(typeof window !== 'undefined' ? window : globalThis);
