(function (root) {
  'use strict';

  // What a link leads to and what can be done about it: a card where the pointer rests on the
  // link or the caret is in it, and a sheet of actions where a finger taps it in Rich.
  function create({
    document,
    window,
    getEditor,
    canEdit,
    // {find(id) → note, null when it is gone or undefined when it may still download,
    //  create(title) → id or null, open(id), when(date)}
    notes,
    // {enabled(), read(address) → {title, image} or null}
    web,
    // The note that is open.
    currentNote,
    // Points a note's links to one note at another: relink(from, to, noteID).
    relink,
    // Shows the image, video or audio file a link leads to in the note.
    embed,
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

    // The note that `link` leads to from now on: a new one, or the one that came meanwhile. Null
    // when it was not stored; the link then stays as it is.
    async function createNote(link) {
      const {noteId} = link.dataset;
      const source = currentNote();
      const title = link.textContent.replace(/\u200b/g, '').trim() || 'Untitled';
      const known = await notes.find(noteId);
      if (known === undefined) showToast('This note is not downloaded yet.');
      if (known !== null) return known;
      const id = await notes.create(title);
      if (!id) return null;
      await relink(noteId, id, source);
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

    const addressOf = (href) => href.replace(/^(https?:\/\/|mailto:|tel:)/i, '').replace(/\/$/, '');

    const titleOf = (link, href) =>
      link.dataset.assetId ? root.VylkAssetView.nameOf(link) : addressOf(href);

    // What shows a linked file in this note, or ''.
    const showLabel = (link) =>
      link.dataset.assetId && editable(link)
        ? root.VylkAssetView.showLabel(link.dataset.assetId)
        : '';

    function addressCard(link) {
      const {href} = link;
      const content = element('div', 'link-card', '');
      const title = element('a', 'link-card-title', titleOf(link, href));
      Object.assign(title, {href, target: '_blank', rel: 'noopener noreferrer'});
      content.append(title);
      const show = showLabel(link);
      if (!show) return content;
      content.classList.add('has-action');
      const button = element('button', 'btn-secondary', show);
      button.type = 'button';
      button.addEventListener('click', () => {
        card.hide();
        embed(link);
      });
      content.append(button);
      return content;
    }

    // Has its size from the start, so nothing moves when the page's title and picture arrive.
    function webCard(href) {
      const content = element('div', 'link-card is-web', '');
      const title = element('a', 'link-card-title', addressOf(href));
      Object.assign(title, {href, target: '_blank', rel: 'noopener noreferrer'});
      const text = element('div', 'link-card-text', '');
      const picture = element('div', 'link-card-picture', '');
      text.append(title, element('small', 'link-card-detail', addressOf(href)));
      content.append(picture, text);
      content.setAttribute('aria-busy', 'true');
      void web.read(href).then((page) => {
        content.removeAttribute('aria-busy');
        if (page?.title) title.textContent = page.title;
        // Without a title the address is the title, once.
        else text.lastChild.remove();
        if (!page?.image) return picture.remove();
        const image = document.createElement('img');
        image.alt = '';
        image.addEventListener('error', () => picture.remove());
        image.src = page.image;
        picture.append(image);
      });
      return content;
    }

    async function draw(link) {
      if (!link.dataset.noteId) return previewable(link) ? webCard(link.href) : addressCard(link);
      const note = await notes.find(link.dataset.noteId);
      if (note === undefined) return null;
      const content = element('div', 'link-card', '');
      if (note) {
        content.append(...noteCard(note));
        return content;
      }
      content.classList.add('has-action');
      content.append(element('span', 'link-card-detail', 'Note not found'));
      if (!editable(link)) return content;
      const button = element('button', 'btn-secondary', 'Create');
      button.type = 'button';
      button.addEventListener('click', async () => {
        const focused = document.activeElement === button;
        button.disabled = true;
        const made = await createNote(link);
        button.disabled = false;
        if (!made) return;
        content.classList.remove('has-action');
        content.replaceChildren(...noteCard(made));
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
      find(target) {
        const link = target.closest?.(':is(.preview, #zen-source-editor) a[href]');
        // The link box already shows where a link leads.
        if (!link || document.querySelector('#zen-link-popup:not([hidden])')) return null;
        const file = link.matches('.asset-file.is-words') && showLabel(link);
        return link.dataset.noteId || previewable(link) || file ? link : null;
      },
    });

    // Another site's page, once the reader has turned this on.
    function previewable(link) {
      return (
        web.enabled() &&
        /^https?:$/.test(link.protocol) &&
        link.origin !== window.location.origin &&
        !link.matches('.asset-file')
      );
    }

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
      const show = showLabel(link);
      const named = /^\[/.test(editor.source.slice(start, labelStart));
      const waiting = Boolean(id) && note === undefined;
      const title = missing
        ? 'Note not found'
        : waiting
          ? 'Not downloaded yet'
          : note
            ? note.title || 'Untitled'
            : titleOf(link, href);
      menu.open({
        editor: null,
        header:
          !id && previewable(link)
            ? webCard(link.href)
            : {title, lines: note ? [updated(note)] : []},
        items: [
          !missing && !waiting && {label: 'Open', action: 'open', icon: 'external-link'},
          missing && !locked && {label: 'Create', action: 'create', icon: 'plus'},
          !locked && show && {label: show, action: 'embed', icon: 'eye'},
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
          if (action === 'create') void createNote(link);
          else if (action === 'embed') embed(link);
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
      // Stays open at `rect` while the caret is in a link; null closes it. A deleted file has its menu.
      pin: (link, rect) => {
        const file = link?.dataset.assetId && root.VylkAssetView.hasMenu(link);
        card.pin(file ? null : link, rect);
      },
      // A press on a link to a missing note offers to make it.
      offer: (link) => card.openAndFocus(link),
    };
  }

  root.VylkLinkCard = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
