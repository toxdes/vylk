(function (root) {
  'use strict';

  // What a link leads to and what can be done about it: a card where the pointer rests on the
  // link, and a sheet of actions where a finger taps it in Rich.
  function create({
    document,
    window,
    getEditor,
    canEdit,
    // {find(id), create(title) → id, open(id), when(date)}
    notes,
    // Points this note's links to one note at another.
    relink,
    editLink,
    place,
    showToast,
  }) {
    const {noteIDFromURL} = root.VylkNoteLinks;
    const menu = root.VylkZenMenu.create({document, window});

    const updated = (note) =>
      `Updated ${notes.when(note.updated_at).replace(/^(Just now|Yesterday)$/, (word) => word.toLowerCase())}`;

    // The reader also shows other notes, which nothing here may change.
    const editable = (link) => canEdit() && Boolean(link.closest('#preview, #zen-source-editor'));

    function createNote(link) {
      const title = link.textContent.replace(/\u200b/g, '').trim() || 'Untitled';
      const id = notes.create(title);
      relink(link.dataset.noteId, id);
      return {id, title, updated_at: new Date().toISOString()};
    }

    function element(tag, className, text) {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = text;
      return node;
    }

    function noteCard(note) {
      const title = element('a', 'link-card-title', note.title || 'Untitled');
      title.href = `/${note.id}`;
      title.dataset.noteId = note.id;
      return [title, element('small', 'link-card-detail', updated(note))];
    }

    async function draw(link) {
      const note = await notes.find(link.dataset.noteId);
      if (note === undefined) return null;
      const content = element('div', 'link-card', '');
      if (note) {
        content.append(...noteCard(note));
        return content;
      }
      content.classList.add('is-missing');
      content.append(element('span', 'link-card-detail', 'Note not found'));
      if (!editable(link)) return content;
      const button = element('button', 'btn-secondary', 'Create');
      button.type = 'button';
      button.addEventListener('click', () => {
        const focused = document.activeElement === button;
        content.classList.remove('is-missing');
        content.replaceChildren(...noteCard(createNote(link)));
        card.reposition();
        if (focused) content.querySelector('a').focus();
      });
      content.append(button);
      return content;
    }

    const card = root.VylkHoverCard.create({
      document,
      window,
      label: 'Link preview',
      draw,
      place,
      // The link box already shows where a link leads.
      find: (target) =>
        document.querySelector('#zen-link-popup:not([hidden])')
          ? null
          : target.closest?.(':is(.preview, #zen-source-editor) a[data-note-id]') || null,
    });

    async function copy(href) {
      try {
        await window.navigator.clipboard.writeText(new window.URL(href, window.location).href);
        showToast('Link copied.', 'success');
      } catch (_) {
        showToast('Could not copy the link.', 'warning');
      }
    }

    function open(href, id) {
      if (id) return notes.open(id);
      const opener = document.createElement('a');
      Object.assign(opener, {href, target: '_blank', rel: 'noopener noreferrer'});
      opener.click();
    }

    // The link's text stays, with its formatting.
    function unlink(editor, {start, end, labelStart, labelEnd}) {
      const text = editor.source.slice(labelStart, labelEnd);
      editor.replaceRange(start, end, text, {inputType: 'insertReplacementText'});
      editor.setSelection(start + text.length);
      editor.settle();
    }

    async function openSheet(at) {
      const {link, href, labelStart, start} = at;
      const editor = getEditor();
      if (!editor) return;
      const revision = editor.documentRevision;
      const id = noteIDFromURL(href);
      const note = id ? await notes.find(id) : undefined;
      if (getEditor() !== editor || editor.documentRevision !== revision) return;
      const missing = note === null;
      const locked = !canEdit();
      const named = /^\[/.test(editor.source.slice(start, labelStart));
      const title = missing
        ? 'Note not found'
        : note
          ? note.title || 'Untitled'
          : href.replace(/^(https?:\/\/|mailto:|tel:)/i, '');
      menu.open({
        editor: null,
        header: {title, lines: note ? [updated(note)] : []},
        items: [
          !missing && {label: 'Open', action: 'open', icon: 'external-link'},
          missing && !locked && {label: 'Create', action: 'create', icon: 'plus'},
          !locked && {label: 'Edit link', action: 'edit', icon: 'edit'},
          !missing && {label: 'Copy link', action: 'copy', icon: 'copy'},
          !locked && named && {label: 'Remove link', action: 'remove', icon: 'unlink'},
        ].filter(Boolean),
        label: 'Link actions',
        sheet: true,
        onChoose(action) {
          if (action === 'open') return open(href, id);
          if (action === 'copy') return void copy(href);
          if (getEditor() !== editor || editor.documentRevision !== revision) return;
          if (action === 'create') createNote(link);
          else if (action === 'remove') unlink(editor, at);
          else {
            editor.focus();
            editor.setSelection(at.labelEnd);
            editLink(link.isConnected ? link.getBoundingClientRect() : undefined);
          }
        },
      });
    }

    document.addEventListener('zen-link-tap', (event) => void openSheet(event.detail));

    return {
      hide: () => card.hide(),
      // A press on a link to a missing note offers to make it.
      offer: (link) => card.openAndFocus(link),
    };
  }

  root.VylkLinkCard = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
