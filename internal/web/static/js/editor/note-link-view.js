(function (root) {
  'use strict';

  // Marks the links to notes in every renderer, and shows which of them lead nowhere. What a
  // note is called now comes from the local store, so nothing in the link has to change when a
  // note is renamed.
  let find = null;
  let owner = null;
  let asked = 0;
  const missing = new Set();
  const seen = new Set();

  function apply(link) {
    link.classList.toggle('is-missing', missing.has(link.dataset.noteId));
  }

  async function look(ids) {
    const round = asked;
    const found = await Promise.all([...ids].map(async (id) => [id, await find(id)]));
    if (round !== asked) return;
    for (const [id, note] of found) {
      if (note === null) missing.add(id);
      else missing.delete(id);
    }
    for (const link of owner.querySelectorAll('a[data-note-id]'))
      if (ids.has(link.dataset.noteId)) apply(link);
  }

  let waiting = null;
  function lookUp(id) {
    if (!find || seen.has(id)) return;
    seen.add(id);
    if (!waiting) {
      waiting = new Set();
      queueMicrotask(() => {
        const ids = waiting;
        waiting = null;
        look(ids).catch(() => {});
      });
    }
    waiting.add(id);
  }

  // Called by renderers on each kept <a>; ignores anything that is not a note's address.
  function decorate(element) {
    const id = root.VylkNoteLinks.noteIDFromURL(element.getAttribute('href') || '');
    if (!id) return;
    element.dataset.noteId = id;
    element.classList.add('note-link');
    apply(element);
    lookUp(id);
  }

  // Notes came, went or were restored: asks again about the links on screen.
  function refresh() {
    if (!owner) return;
    asked++;
    seen.clear();
    const links = owner.querySelectorAll('a[data-note-id]');
    const shown = new Set([...links].map((link) => link.dataset.noteId));
    for (const id of missing) if (!shown.has(id)) missing.delete(id);
    for (const id of shown) lookUp(id);
  }

  // `findNote` resolves to the note's summary, null when there is no such note, or undefined
  // while this device cannot tell.
  function connect(findNote, document) {
    find = findNote;
    owner = document;
  }

  root.VylkNoteLinkView = Object.freeze({connect, decorate, refresh});
})(typeof window !== 'undefined' ? window : globalThis);
