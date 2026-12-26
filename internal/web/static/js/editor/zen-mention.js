(function (global) {
  'use strict';

  // `@` after a space, or `[[` anywhere, lists the notes and files a link can point at.
  // Choosing one writes a link in place of what was typed; the text stays text until then.
  function create({document, window, getEditor}) {
    const targets = global.VylkLinkTargets;
    // Past this many words with no match, a person is writing, not searching.
    const MAX_WORDS = 5;
    let dismissed = null;
    // The trigger the notes were last read for.
    let loaded = null;

    const menu = global.VylkZenSuggest.create({
      document,
      window,
      getEditor,
      label: 'Link to a note or file',
      modifier: 'zen-mention',
      docks: true,
      draw: (row, item, {query}) => targets.draw(row, item, query),
      onChoose: insert,
      onDismiss: ({start}) => (dismissed = start),
    });
    const {close} = menu;

    // The trigger the caret is in and the text after it, or null.
    function trigger(editor) {
      if (!editor?.active) return null;
      const selection = editor.selection();
      if (selection.start !== selection.end) return null;
      const location = editor.visibleLocation(selection.start);
      const line = editor.lines[location.line];
      if (!line || line.fence.kind !== 'none' || line.block.type.startsWith('math')) return null;
      const from = line.state.cells?.[editor.currentCell()?.column]?.visibleStart || 0;
      const prefix = line.state.text.slice(from, location.visible);
      const match = /(?:(?<=^|\s)@(?!\s|@)|\[\[)((?:(?!\[\[|(?<=\s)@)[^\]\n])*)(\]\])?$/.exec(
        prefix,
      );
      if (!match || (match[2] && match[0][0] === '@')) return null;
      const at = editor.sourceForVisible(location.line, from + match.index);
      // Marks around what was typed, such as the end of bold text, stay in place.
      const {start, end} = editor.visibleSourceRange(at, selection.start);
      if (!editor.canAddLink(start) || editor.linkAt(start)) return null;
      return {
        start,
        caret: end,
        brackets: match[0].startsWith('[['),
        query: match[1],
        closed: Boolean(match[2]),
      };
    }

    // The rows for a query, or null when the text reads as prose rather than a search.
    function rows({query, brackets}) {
      const {items, exact} = targets.find(query);
      const words = query.trim().split(/\s+/).length;
      if (!items.length && !brackets && (words > MAX_WORDS || /[.,;:!?)](?:\s|$)/.test(query)))
        return null;
      // A new note is never the highlighted row: Enter after `@name` must not make one.
      const index = items.length ? 0 : -1;
      if (query.trim() && !exact) items.push(targets.createItem(query));
      return items.length ? {items, index} : null;
    }

    function show(found) {
      const shown = menu.state();
      const next = rows(found);
      if (!next) return close();
      // A new query highlights its best match; the same query keeps the row the arrows chose.
      if (shown?.query === found.query && shown.index < next.items.length) next.index = shown.index;
      menu.show({...found, ...next});
    }

    function sync(inputType = '') {
      const editor = getEditor();
      const found = trigger(editor);
      // Escape closes the list for this trigger, as does going back to it with undo; the
      // next trigger opens it again.
      if (found && inputType.startsWith('history')) dismissed = found.start;
      if (found && found.start === dismissed) return close();
      dismissed = null;
      if (!found) {
        loaded = null;
        return close();
      }
      if (found.closed) {
        close();
        return complete(editor, found);
      }
      if (loaded === found.start) return show(found);
      // Reads the notes once for each trigger, then answers every key from memory.
      const revision = editor.documentRevision;
      targets.load().then(() => {
        if (getEditor() !== editor || !editor.active || dismissed === found.start) return;
        if (editor.documentRevision !== revision) return;
        const now = trigger(editor);
        if (!now || now.closed) return;
        loaded = now.start;
        show(now);
      }, close);
    }

    // `[[Title]]` typed in full links to the one note of that title.
    async function complete(editor, {start, caret, query}) {
      await targets.load();
      const notes = targets.find(query).items.filter(({kind}) => kind === 'note');
      const same = (note) =>
        global.VylkNoteLinks.normalizeTitle(note.label) ===
        global.VylkNoteLinks.normalizeTitle(query);
      const found = notes.filter(same);
      const now = trigger(editor);
      if (found.length !== 1 || !now?.closed || now.start !== start || now.query !== query) return;
      write(editor, start, caret, {href: found[0].href, label: query.trim()});
    }

    function write(editor, start, caret, {href, label}) {
      const {line} = editor.visibleLocation(start);
      const text = global.VylkAssetLinks.escapeLabel(label);
      const inCell = editor.lines[line].block.type === 'table';
      const shown = inCell ? text.replace(/\|/g, '\\|') : text;
      const link = `[${shown}](${global.VylkMarkdownLinks.destination(href)})`;
      editor.replaceRange(start, caret, link, {inputType: 'insertReplacementText'});
      editor.setSelection(start + link.length);
      editor.settle();
    }

    function insert(item, {start, caret}) {
      const editor = getEditor();
      close();
      if (editor) write(editor, start, caret, targets.use(item));
    }

    return {
      sync,
      onKey(event) {
        // The caret leaves the typed name, so the list has nothing left to answer.
        if (/^(Arrow(Left|Right)|Home|End|Page(Up|Down))$/.test(event.key)) close();
        return menu.onKey(event);
      },
      isOpen: () => Boolean(menu.state()),
      close,
      destroy: menu.destroy,
    };
  }

  global.VylkZenMention = {create};
})(typeof window !== 'undefined' ? window : globalThis);
