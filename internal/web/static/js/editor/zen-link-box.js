(function (global) {
  'use strict';

  // The box that writes and edits every link in Rich: the text it shows, and the note, file or
  // address it leads to. The row that is highlighted is the one Enter uses.
  function create({
    document,
    window,
    getEditor,
    linkAt,
    place,
    restore,
    onClose = () => {},
    onUnsupported,
  }) {
    const targets = global.VylkLinkTargets;
    // Room the list needs below its field: about four rows.
    const LIST_ROOM = 150;
    const popup = document.createElement('div');
    popup.id = 'zen-link-popup';
    popup.className = 'popover zen-link-popup';
    popup.hidden = true;
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'Edit link');
    popup.innerHTML = `<form>
      <div class="label-input">
        <input id="zen-link-text" class="label-input__control" type="text" autocomplete="off"
          placeholder=" " aria-label="Link text" aria-describedby="zen-link-error">
        <label class="label-input__label" for="zen-link-text">Text</label>
      </div>
      <div class="label-input">
        <input id="zen-link-url" class="label-input__control" type="text" autocomplete="off"
          autocapitalize="off" spellcheck="false" placeholder=" " role="combobox"
          aria-label="Link to a note, file or web address" aria-autocomplete="list"
          aria-controls="zen-link-targets" aria-expanded="false" aria-describedby="zen-link-error">
        <label class="label-input__label" for="zen-link-url">Link</label>
        <button type="submit" class="label-input__action" aria-label="Apply link" title="Apply link">
          <svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>
        </button>
        <div id="zen-link-targets" class="popover zen-link-targets" role="listbox"
          aria-label="Notes and files" hidden></div>
      </div>
      <p id="zen-link-error" class="label-input__error" role="alert" hidden></p>
      </form>`;
    document.body.append(popup);
    const textInput = popup.querySelector('#zen-link-text');
    const input = popup.querySelector('#zen-link-url');
    const error = popup.querySelector('#zen-link-error');
    const list = popup.querySelector('#zen-link-targets');
    let saved = null;
    let release = null;
    let items = [];
    let index = -1;
    let creating = false;

    // A label is plain text in the field; brackets and backslashes would end
    // the label early, so they keep their Markdown escape.
    function escapeLabel(text) {
      return text.replace(/[\\[\]]/g, '\\$&');
    }

    // The box goes where the list has room below the field, since the list never moves above it.
    function position() {
      if (!saved?.anchor) return;
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop || 0;
      const limit = top + (viewport?.height || window.innerHeight) - 8;
      const {anchor} = saved;
      place(popup, anchor, anchor.bottom + popup.offsetHeight + LIST_ROOM < limit);
      const room = limit - input.getBoundingClientRect().bottom;
      const lift = Math.min(LIST_ROOM - room, popup.getBoundingClientRect().top - top - 8);
      if (lift > 0) popup.style.top = `${Number.parseFloat(popup.style.top) - lift}px`;
      list.style.maxHeight = `${Math.max(0, room + Math.max(0, lift) - 8)}px`;
    }

    function hide() {
      release?.();
      release = null;
      popup.hidden = true;
      saved = null;
      showItems([], -1);
    }

    function close() {
      const previous = saved;
      hide();
      onClose();
      if (previous && getEditor() === previous.editor) restore(previous.editor, previous.back);
    }

    function showItems(next, highlighted) {
      items = next;
      index = highlighted;
      list.replaceChildren(
        ...items.map((item, position) => {
          const row = document.createElement('div');
          row.id = `zen-link-target-${position}`;
          row.className = 'menu-item zen-suggest-row';
          row.classList.toggle('is-selected', position === index);
          row.setAttribute('role', 'option');
          row.setAttribute('aria-selected', String(position === index));
          row.dataset.index = String(position);
          targets.draw(row, item, input.value.replace(/^@/, ''));
          return row;
        }),
      );
      showList(document.activeElement === input);
      if (index >= 0) input.setAttribute('aria-activedescendant', `zen-link-target-${index}`);
      else input.removeAttribute('aria-activedescendant');
      list.children[index]?.scrollIntoView?.({block: 'nearest'});
    }

    function showList(focused) {
      list.hidden = !items.length || !focused;
      input.setAttribute('aria-expanded', String(!list.hidden));
    }

    // Typing lists what matches, the best highlighted. `@` lists notes and files, as in the text.
    function suggest() {
      if (!saved) return;
      const typed = input.value.trim();
      const query = typed.replace(/^@/, '').trim();
      if (!typed || typed === saved.name) showItems([], -1);
      else {
        const {items: found, exact} = targets.find(query);
        const href = targets.address(typed);
        // An address needs no list of its own.
        if (href && found.length) {
          // `notes.txt` is a file's name before it is a web address.
          const named = found.findIndex(
            ({kind, label}) =>
              kind === 'file' && label.toLocaleLowerCase().startsWith(typed.toLocaleLowerCase()),
          );
          found.splice(named < 0 ? 0 : named + 1, 0, {
            kind: 'address',
            icon: 'link',
            href,
            label: typed,
          });
        }
        if (query && !href && !exact) found.push(targets.createItem(query));
        showItems(found, found.length ? 0 : -1);
      }
    }

    // `at` is what the box points to on screen. At a caret it links the word there, or adds a
    // link with its own text.
    function open(at) {
      const editor = getEditor();
      if (!editor) return false;
      const back = editor.selection();
      const link = linkAt(editor, back);
      const atCaret = !link && back.start === back.end;
      const selection = atCaret ? editor.wordAt(back.start) : back;
      if (
        atCaret
          ? !editor.canAddLink(back.start)
          : !editor.canLinkSelection(selection.start, selection.end)
      )
        return false;
      const text = link
        ? editor.visibleTextBetween(link.labelStart, link.labelEnd)
        : editor.visibleTextBetween(selection.start, selection.end);
      const anchor = at || editor.caretRect();
      saved = {
        anchor,
        back,
        editor,
        link,
        name: link?.href || '',
        revision: editor.documentRevision,
        selection,
        text,
        value: editor.source,
      };
      popup.hidden = false;
      release ??= global.VylkBackButton.watch(window, popup);
      setError('');
      textInput.value = text;
      input.value = saved.name;
      const first = text ? input : textInput;
      first.focus({preventScroll: true});
      first.select();
      position();
      const session = saved;
      // A note or file shows its name, never its address.
      if (link)
        void targets.nameOf(link.href).then((name) => {
          if (saved !== session || !name || input.value !== session.name) return;
          input.value = session.name = name;
          if (document.activeElement === input) input.select();
        });
      void targets.load().then(() => saved === session && suggest());
      return true;
    }

    function setError(message, field = null) {
      error.textContent = message;
      error.hidden = !message;
      for (const each of [textInput, input])
        if (each === field) each.setAttribute('aria-invalid', 'true');
        else each.removeAttribute('aria-invalid');
      field?.focus();
      if (message) position();
    }

    // Where the field leads: the highlighted row, what the link already pointed at, or null.
    function chosen() {
      if (items[index]) return items[index];
      if (saved.link && input.value.trim() === saved.name)
        return {href: saved.link.href, label: saved.name};
      const href = targets.address(input.value);
      return href ? {href, label: input.value.trim()} : null;
    }

    // Whether the note is still as it was when the box opened.
    const current = ({editor, value, revision}) =>
      getEditor() === editor && editor.source === value && editor.documentRevision === revision;

    async function apply() {
      const state = saved;
      if (creating) return;
      if (!state || !current(state)) return hide();
      const unlink = !input.value.trim() && !items[index];
      if (unlink && !state.link) return close();
      const typed = textInput.value.replace(/\s*\n\s*/g, ' ');
      const inserts = !state.link && state.selection.start === state.selection.end;
      if (!unlink && !typed.trim() && !inserts) return setError('Enter link text.', textInput);
      let target = unlink ? null : chosen();
      if (!unlink && !target)
        return setError('No match. Enter a web address or a note title.', input);
      if (target?.kind === 'create') {
        creating = true;
        target = await targets.create(target);
        creating = false;
        // The box stays open for another try when the note was not stored.
        if (!target || saved !== state) return;
        if (!current(state)) return hide();
      }
      const same = target?.href === state.link?.href;
      if (state.link && same && typed === state.text) return close();
      write(state, target, typed.trim() ? typed : target?.label || '', inserts);
    }

    function write({editor, selection, link, value, text}, target, typed, inserts) {
      const rawStart = link?.start ?? selection.start;
      const rawEnd = link?.end ?? selection.end;
      const place = inserts ? editor.typingPlace(rawStart) : rawStart;
      const over = link || inserts ? null : editor.linkOver(rawStart, rawEnd);
      const {start, end} = over || {start: place, end: inserts ? place : rawEnd};
      const inCell = editor.lines[editor.offsets.locate(start).line].block.type === 'table';
      const plain = escapeLabel(typed);
      // Unchanged text keeps the source label so its inline formatting stays.
      const label =
        typed === text
          ? (over?.label ?? value.slice(link ? link.labelStart : start, link ? link.labelEnd : end))
          : inCell
            ? plain.replace(/\|/g, '\\|')
            : plain;
      const title = link
        ? value
            .slice(link.labelEnd, link.end)
            .match(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))\s*\)$/s)?.[0]
            .slice(0, -1) || ''
        : '';
      if (target && link?.title && !title) {
        onUnsupported('This link has a title. Edit it in Markdown.');
        return;
      }
      const written = target
        ? `[${label}](${global.VylkMarkdownLinks.destination(target.href)}${title})`
        : label;
      const insertion = (over?.before || '') + written;
      hide();
      onClose();
      const source = insertion + (over?.after || '');
      if (source !== value.slice(start, end))
        editor.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      // The caret lands after the link, so typing goes on in plain text.
      const after = start + insertion.length;
      restore(editor, {start: after, end: after});
      editor.settle();
    }

    // The arrows move through the list while the field keeps the focus.
    function onKey(event) {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!step || !items.length || event.target !== input) return;
      event.preventDefault();
      const next = index < 0 && step < 0 ? -1 : index + step;
      showItems(items, (next + items.length) % items.length);
    }

    popup.addEventListener('submit', (event) => {
      event.preventDefault();
      void apply();
    });
    input.addEventListener('input', () => {
      if (input.hasAttribute('aria-invalid')) setError('');
      suggest();
    });
    textInput.addEventListener('input', () => {
      if (textInput.hasAttribute('aria-invalid') && textInput.value.trim()) setError('');
    });
    // The field keeps the focus while a row is pressed.
    list.addEventListener('pointerdown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => {
      const row = event.target.closest('.zen-suggest-row');
      if (!row) return;
      index = Number(row.dataset.index);
      void apply();
    });
    popup.addEventListener('focusin', (event) => showList(event.target === input));
    popup.addEventListener('focusout', (event) => {
      if (popup.hidden || popup.contains(event.relatedTarget)) return;
      hide();
      onClose();
    });

    return {
      close,
      // Escape closes the list first, then the box. Returns whether a list was open.
      closeList() {
        if (list.hidden) return false;
        showItems([], -1);
        return true;
      },
      contains: (node) => popup.contains(node),
      destroy: () => popup.remove(),
      hide,
      isOpen: () => !popup.hidden,
      onKey,
      open,
      position,
    };
  }

  global.VylkZenLinkBox = {create};
})(typeof window !== 'undefined' ? window : globalThis);
