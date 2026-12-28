(function (global) {
  'use strict';

  // Listed A to Z. Commands without a Zen DOM model stay visible but disabled,
  // marked Soon; placeholder Markdown would falsely present them as working
  // insertions. `hidden` rows appear only in search results.
  const slashItems = [
    {
      label: 'Heading 1',
      match: 'heading h1',
      icon: 'h1',
      block: 'heading-1',
    },
    {
      label: 'Heading 2',
      match: 'heading h2',
      icon: 'h2',
      block: 'heading-2',
    },
    {
      label: 'Heading 3',
      match: 'heading h3',
      icon: 'h3',
      block: 'heading-3',
    },
    {
      label: 'Heading 4',
      match: 'heading h4',
      icon: 'h4',
      block: 'heading-4',
      hidden: true,
    },
    {
      label: 'Bulleted list',
      match: 'bulleted list unordered ul bullets',
      icon: 'list',
      block: 'bullet',
    },
    {
      label: 'Numbered list',
      match: 'numbered list ordered ol',
      icon: 'list-ordered',
      block: 'ordered',
    },
    {
      label: 'Checklist',
      match: 'todo check checklist task list',
      icon: 'check-square',
      block: 'todo',
    },
    {label: 'Insert media…', match: 'insert media', icon: 'image'},
    {
      label: 'Attach files…',
      match: 'attach files upload image photo picture video audio',
      icon: 'cloud-upload',
      action: 'attach-files',
    },
    {
      label: 'Quote',
      match: 'quote blockquote',
      icon: 'quote',
      block: 'quote',
    },
    {
      label: 'Callout',
      match: 'callout note tip important warning caution',
      icon: 'info-circle',
      block: 'callout',
    },
    {
      label: 'Collapsible section',
      match: 'collapsible section toggle collapse',
      icon: 'chevron-right',
      block: 'collapsible',
    },
    {
      label: 'Code block',
      match: 'code block pre',
      icon: 'code-block',
      block: 'code',
    },
    {label: 'Table', match: 'table grid', icon: 'table', block: 'table'},
    {
      label: 'Divider',
      match: 'divider hr rule horizontal line',
      icon: 'minus',
      block: 'divider',
    },
    {label: 'Date', match: 'date time', icon: 'tag'},
    {label: 'Diagram', match: 'diagram media mermaid', icon: 'image'},
    {
      label: 'LaTeX math block',
      match: 'latex math block quote formula equation',
      icon: 'code',
      block: 'math',
    },
    {label: 'Page', match: 'page table', icon: 'layout-grid', hidden: true},
  ].sort((a, b) => a.label.localeCompare(b.label));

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
      if (!query) return result(slashItems.filter((item) => !item.hidden));
      const full = query.toLowerCase().trim();
      const tokens = full.split(/\s+/).filter(Boolean);
      const scored = slashItems.map((item, index) => {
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
      return result(found);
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

    // The query goes and the block comes in one undoable edit. With text before the query
    // the block goes below that text, and otherwise the line becomes the block.
    function insert(item, state) {
      const editor = getEditor();
      if (!editor) return close();
      if (item.action) {
        dropQuery(state);
        editor.settle();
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
      const before = text.slice(bodyStart, start - base);
      const after = text.slice(caret - base);
      close();
      if (before.trim()) {
        const spaces = /^(\s|<\/summary>|$)/.test(after) ? before.match(/\s*$/)[0].length : 0;
        editor.insertBelow(item.block, {line, start: start - spaces, caret, selectionBefore});
      } else editor.setBlock(item.block, {line, body: after, selectionBefore});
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

  global.VylkZenSlash = {create, items: slashItems};
})(typeof window !== 'undefined' ? window : globalThis);
