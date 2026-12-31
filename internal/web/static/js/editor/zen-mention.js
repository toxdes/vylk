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
    // The trigger whose list opens once the notes are read.
    let waiting = null;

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

    function stop() {
      waiting = null;
      close();
    }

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

    // The rows for a query, or null when the text reads as prose rather than a search. Only
    // one word after `@`, or any text after `[[`, highlights a new note when nothing else
    // matches: Enter after "mail @kim today" ends the line.
    function rows({query, brackets}) {
      const {items, exact} = targets.find(query);
      const words = query.trim().split(/\s+/).length;
      if (!items.length && !brackets && (words > MAX_WORDS || /[.,;:!?)](?:\s|$)/.test(query)))
        return null;
      const index = items.length || brackets || words === 1 ? 0 : -1;
      if (query.trim() && !exact) items.push(targets.createItem(query));
      return {items: [...items, targets.newFile], index: items.length ? index : -1};
    }

    function show(found) {
      const next = rows(found);
      if (next) menu.show({...found, ...next});
      else close();
    }

    function sync(inputType = '') {
      waiting = null;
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
      waiting = found.start;
      targets.load().then(() => {
        if (getEditor() !== editor || !editor.active || waiting !== found.start) return;
        waiting = null;
        const now = trigger(editor);
        if (!now || now.closed) return;
        loaded = now.start;
        show(now);
      }, stop);
    }

    // `[[Title]]` typed in full links to the one note of that title, also when the notes
    // are read after more was typed.
    async function complete(editor, {start, caret, query}) {
      const typed = editor.textBetween(start, caret);
      if (loaded !== start) await targets.load();
      const note = targets.named(query);
      if (!note || getEditor() !== editor || !editor.active) return;
      if (editor.textBetween(start, caret) !== typed) return;
      writeBeside(editor, start, caret, {href: note.href, label: query.trim()});
    }

    // Writes a link while the caret may have gone on.
    function writeBeside(editor, start, end, target) {
      const {start: from, end: to, direction} = editor.selection();
      const {length} = editor;
      write(editor, start, end, target);
      if (from === end && to === end) return;
      const moved = (at) => (at < end ? Math.min(at, start) : at + editor.length - length);
      editor.setSelection(moved(from), moved(to), direction);
    }

    // The typed name becomes a link once its note is stored, and stays text when that fails.
    async function writeNew(editor, {start, caret}, item) {
      dismissed = start;
      const typed = editor.source;
      const target = await targets.create(item);
      if (!target || getEditor() !== editor || !editor.active) return;
      const place = global.VylkZenText.moves(typed, editor.source).range({start, end: caret});
      if (place) writeBeside(editor, place.start, place.end, target);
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
      if (!editor) return;
      if (item.kind === 'create') return void writeNew(editor, {start, caret}, item);
      if (item.kind !== 'new-file') return write(editor, start, caret, item);
      editor.replaceRange(start, caret, '', {inputType: 'deleteContentBackward'});
      editor.settle();
      const detail = {action: 'link-file'};
      editor.element.dispatchEvent(
        new window.CustomEvent('zen-slash-action', {bubbles: true, detail}),
      );
    }

    return {
      sync,
      onKey(event) {
        // The caret leaves the typed name, so the list has nothing left to answer.
        if (/^(Arrow(Left|Right)|Home|End|Page(Up|Down))$/.test(event.key)) stop();
        if (event.key !== 'Escape' || waiting === null) return menu.onKey(event);
        event.preventDefault();
        dismissed = waiting;
        stop();
        return true;
      },
      isOpen: () => waiting !== null || Boolean(menu.state()),
      close: stop,
      destroy: menu.destroy,
    };
  }

  global.VylkZenMention = {create};
})(typeof window !== 'undefined' ? window : globalThis);
