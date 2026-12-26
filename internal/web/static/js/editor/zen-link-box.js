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
      </div>
      <p id="zen-link-error" class="label-input__error" role="alert" hidden></p>
      <div id="zen-link-targets" class="zen-suggest-list" role="listbox"
        aria-label="Notes and files" hidden></div>
      </form>`;
    document.body.append(popup);
    const textInput = popup.querySelector('#zen-link-text');
    const input = popup.querySelector('#zen-link-url');
    const error = popup.querySelector('#zen-link-error');
    const list = popup.querySelector('#zen-link-targets');
    let saved = null;
    let items = [];
    let index = -1;

    // A label is plain text in the field; brackets and backslashes would end
    // the label early, so they keep their Markdown escape.
    function escapeLabel(text) {
      return text.replace(/[\\[\]]/g, '\\$&');
    }

    function position() {
      if (saved?.anchor) place(popup, saved.anchor, saved.below);
    }

    function hide() {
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
          targets.draw(row, item, input.value);
          return row;
        }),
      );
      list.hidden = !items.length;
      input.setAttribute('aria-expanded', String(items.length > 0));
      if (index >= 0) input.setAttribute('aria-activedescendant', `zen-link-target-${index}`);
      else input.removeAttribute('aria-activedescendant');
      list.children[index]?.scrollIntoView?.({block: 'nearest'});
    }

    // An untouched field offers what fits the link's text, with nothing highlighted, so Enter
    // still means what it says. Typing highlights the best match.
    function suggest() {
      if (!saved) return;
      const typed = input.value.trim();
      if (!typed) {
        const fitting = targets.find(textInput.value).items;
        showItems(fitting.length ? fitting : targets.find('').items, -1);
      } else if (typed === saved.name) showItems([], -1);
      else {
        const {items: found, exact} = targets.find(typed);
        const href = targets.address(typed);
        if (href) {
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
        const first = found.length ? 0 : -1;
        if (!href && !exact) found.push(targets.createItem(typed));
        showItems(found, first);
      }
      position();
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
      const height = window.visualViewport?.height || window.innerHeight;
      saved = {
        anchor,
        back,
        // The fields stay beside the text, and the list grows away from it.
        below: !anchor || height - anchor.bottom >= anchor.top,
        editor,
        link,
        name: link?.href || '',
        revision: editor.documentRevision,
        selection,
        text,
        value: editor.source,
      };
      popup.classList.toggle('is-above', !saved.below);
      popup.hidden = false;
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
      if (items[index]) return targets.use(items[index]);
      if (saved.link && input.value.trim() === saved.name)
        return {href: saved.link.href, label: saved.name};
      const href = targets.address(input.value);
      return href ? {href, label: input.value.trim()} : null;
    }

    function apply() {
      const state = saved;
      if (
        !state ||
        getEditor() !== state.editor ||
        state.editor.source !== state.value ||
        state.editor.documentRevision !== state.revision
      )
        return hide();
      const unlink = !input.value.trim() && !items[index];
      if (unlink && !state.link) return close();
      const typed = textInput.value.replace(/\s*\n\s*/g, ' ');
      const inserts = !state.link && state.selection.start === state.selection.end;
      if (!unlink && !typed.trim() && !inserts)
        return setError('Enter the text the link shows.', textInput);
      const target = unlink ? null : chosen();
      if (!unlink && !target)
        return setError(
          'No note or file has that name. Enter a web address, or add a note.',
          input,
        );
      const same = target?.href === state.link?.href;
      if (state.link && same && typed === state.text) return close();
      write(state, target, typed.trim() ? typed : target?.label || '', inserts);
    }

    function write({editor, selection, link, value, text}, target, typed, inserts) {
      const rawStart = link?.start ?? selection.start;
      const rawEnd = link?.end ?? selection.end;
      // A new link wraps whole format tokens: selecting "Docs" in "**Docs**"
      // links "**Docs**". An existing link keeps its bounds.
      const place = inserts ? editor.typingPlace(rawStart) : rawStart;
      const {start, end} =
        link || inserts
          ? {start: place, end: inserts ? place : rawEnd}
          : editor.expandVisibleRange(rawStart, rawEnd);
      const inCell = editor.lines[editor.offsets.locate(start).line].block.type === 'table';
      const written = escapeLabel(typed);
      // Unchanged text keeps the source label so its inline formatting stays.
      const label =
        typed === text
          ? value.slice(link ? link.labelStart : start, link ? link.labelEnd : end)
          : inCell
            ? written.replace(/\|/g, '\\|')
            : written;
      const title = link
        ? value
            .slice(link.labelEnd, link.end)
            .match(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))\s*\)$/s)?.[0]
            .slice(0, -1) || ''
        : '';
      if (target && link?.title && !title) {
        onUnsupported('Edit this link in the Markdown editor to preserve its title.');
        return;
      }
      const insertion = target
        ? `[${label}](${global.VylkMarkdownLinks.destination(target.href)}${title})`
        : label;
      hide();
      onClose();
      if (insertion !== value.slice(start, end))
        editor.replaceRange(start, end, insertion, {inputType: 'insertReplacementText'});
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
      apply();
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
      apply();
    });
    popup.addEventListener('focusout', (event) => {
      if (popup.hidden || popup.contains(event.relatedTarget)) return;
      hide();
      onClose();
    });

    return {
      close,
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
