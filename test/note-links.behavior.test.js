// Links between notes, against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  openNoteID,
  renameNote,
  saveNote,
  startServer,
  storedNote,
  syncSettled,
  toasts,
} from './app-session.js';
import {chooseView, click, fill, get, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (options = {}) =>
  open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    ...options,
  });
const source = (document) => document.querySelector('#note-content');
const title = (document) => document.querySelector('#note-title').value;
const links = (document) => [...document.querySelectorAll('#preview a.note-link')];

async function backToNotes(document) {
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
}

async function addNote(session, name, content) {
  const {document} = session;
  await newNote(document, content);
  await renameNote(document, name);
  await saveNote(session);
  return openNoteID(session);
}

async function openFromList(document, id) {
  await click(() => document.querySelector(`.note-item[data-id="${id}"]`));
  await until(() => expect(visible(document.querySelector('#editor'))).toBe(true));
}

test('a [[Title]] link becomes a link to the note, which outlives a new title', async () => {
  const session = await openApp();
  const {document} = session;
  const list = await addNote(session, 'Shopping list', 'Milk');
  await backToNotes(document);
  const trip = await addNote(session, 'Trip', 'Pack [[shopping list]]');
  await backToNotes(document);

  // Opening the note changes nothing that is stored.
  await openFromList(document, trip);
  await until(() => expect(source(document).value).toBe(`Pack [shopping list](/${list})`));
  await backToNotes(document);
  expect((await storedNote(session.indexedDB, trip)).content).toBe('Pack [[shopping list]]');

  // The first edit stores the link.
  await openFromList(document, trip);
  fill(source(document), `${source(document).value} today`);
  await saveNote(session);
  const linked = `Pack [shopping list](/${list}) today`;
  await until(async () =>
    expect((await json(session.fetchImpl, `/api/notes/${trip}`)).content).toBe(linked),
  );

  await until(() => expect(links(document)).toHaveLength(1));
  await click(links(document)[0]);
  await until(() => expect(title(document)).toBe('Shopping list'));
  await renameNote(document, 'Groceries');
  await saveNote(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(title(document)).toBe('Trip'));
  expect(source(document).value).toBe(linked);
  await click(() => links(document)[0]);
  await until(() => expect(title(document)).toBe('Groceries'));
});

test('a link to a note that is gone shows so and opens nothing', async () => {
  const session = await openApp();
  const {document} = session;
  await addNote(session, 'Kept', 'Here');
  await syncSettled(session.app);
  const path = session.app.window.location.pathname;
  fill(source(document), `See [the boats](/00000000000000000000000000000000) and [me](${path})`);
  await until(() =>
    expect(links(document).map((link) => link.classList.contains('is-missing'))).toEqual([
      true,
      false,
    ]),
  );
  await click(links(document)[0]);
  await until(() => expect(toasts(document)).toContain('That note is no longer available.'));
  expect(session.app.window.location.pathname).toBe(path);
});

test('a note made from the list at the caret is stored, synced and opens', async () => {
  const session = await openApp();
  const {document, app, fetchImpl} = session;
  const {window} = app;
  await addNote(session, 'Trip two', 'Pack');
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.textContent).toContain('Pack'));
  const text = document.createTreeWalker(rich, 4).nextNode();
  window.getSelection().collapse(text, text.length);
  rich.dispatchEvent(new window.Event('selectionchange'));
  for (const data of ' @Tent') {
    const event = new window.Event('beforeinput', {bubbles: true, cancelable: true});
    Object.assign(event, {inputType: 'insertText', data, isComposing: false});
    rich.dispatchEvent(event);
  }
  const list = await until(() => get(document, 'listbox', 'Link to a note or file'));
  await click(get(list, 'option', 'New note “Tent”'));
  const link = await until(() => {
    const found = rich.querySelector('a.note-link');
    expect(found.textContent).toBe('Tent');
    return found;
  });
  const id = link.getAttribute('href').slice(1);
  await until(async () => {
    const {title: stored, content} = await json(fetchImpl, `/api/notes/${id}`);
    expect({stored, content}).toEqual({stored: 'Tent', content: ''});
  });
  await until(() => expect(link.isConnected && link.classList.contains('is-missing')).toBe(false));
  await saveNote(session);
  await backToNotes(document);
  await openFromList(document, id);
  await until(() => expect(title(document)).toBe('Tent'));
});
