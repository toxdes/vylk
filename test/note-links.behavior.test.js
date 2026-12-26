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

test('a link to a note that is gone offers to make the note', async () => {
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
  await until(() => expect(card(document)).toBe('Note not found Create'));
  expect(session.app.window.location.pathname).toBe(path);
  await click(get(document, 'button', 'Create'));
  const id = await until(() => {
    const [, found] = /^See \[the boats\]\(\/(\w+)\) and \[me\]/.exec(source(document).value);
    expect(found).not.toMatch(/^0+$/);
    return found;
  });
  expect(card(document)).toBe('the boats Updated just now');
  await saveNote(session);
  await click(get(document.querySelector('.hover-card'), 'link', 'the boats'));
  await until(() => expect(title(document)).toBe('the boats'));
  expect(session.app.window.location.pathname).toBe(`/${id}`);
});

const card = (document) => {
  const panel = document.querySelector('.hover-card');
  return panel.hidden ? null : [...panel.firstChild.children].map((e) => e.textContent).join(' ');
};
const gone = '0'.repeat(32);

function point(target, type = 'pointermove', pointerType = 'mouse') {
  const {Event} = target.ownerDocument.defaultView;
  const event = new Event(type, {bubbles: true, cancelable: true});
  target.dispatchEvent(
    Object.assign(event, {clientX: point.x++, clientY: 1, buttons: 0, button: 0, pointerType}),
  );
}
point.x = 1;

test('pointing at a link in Rich says which note it leads to', async () => {
  const session = await openApp();
  const {document} = session;
  const list = await addNote(session, 'Packing list', 'Socks');
  await backToNotes(document);
  await addNote(
    session,
    'Trip three',
    `Take [the usual](/${list}). Ask [**Ana**](/${gone}) and [her](/${gone} "x") \`](/${gone})\``,
  );
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  const link = (text) =>
    until(() => {
      const found = [...rich.querySelectorAll('a')].find((a) => a.textContent === text);
      expect(found).toBeTruthy();
      return found;
    });
  point(await link('Ana'));
  await until(() => expect(card(document)).toBe('Note not found Create'));
  await click(get(document, 'button', 'Create'));
  await until(() => expect(card(document)).toBe('Ana Updated just now'));
  // Every link to the missing note now leads to the new one; code is only text.
  const written = await storedNoteWhen(session, (content) => !content.includes(`**](/${gone}`));
  const [, made] = /\*\*Ana\*\*\]\(\/(\w+)\)/.exec(written);
  expect(written).toBe(
    `Take [the usual](/${list}). Ask [**Ana**](/${made}) and [her](/${made} "x") \`](/${gone})\``,
  );
  point(document.body);
  point(await link('the usual'));
  await until(() => expect(card(document)).toBe('Packing list Updated just now'));
  await click(get(document.querySelector('.hover-card'), 'link', 'Packing list'));
  await until(() => expect(title(document)).toBe('Packing list'));
  await click(document.querySelector('#back-btn'));
  await until(() => expect(title(document)).toBe('Trip three'));
});

async function storedNoteWhen(session, matches) {
  const id = openNoteID(session);
  return until(async () => {
    const {content} = await storedNote(session.indexedDB, id);
    expect(matches(content)).toBe(true);
    return content;
  });
}

test('a tapped link in Rich opens its actions', async () => {
  const session = await openApp();
  const {document, app} = session;
  const list = await addNote(session, 'Tap list', 'Socks');
  await backToNotes(document);
  await addNote(session, 'Trip four', `[one **two**](/${list}) [web](https://a.example/b)`);
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  const tap = async (text) => {
    const link = await until(() => {
      const found = [...rich.querySelectorAll('a')].find((a) => a.textContent === text);
      expect(found).toBeTruthy();
      return found;
    });
    point(link, 'pointerdown', 'touch');
    const press = new app.window.Event('mousedown', {bubbles: true, cancelable: true});
    link.dispatchEvent(press);
    // The keyboard stays away.
    expect(press.defaultPrevented).toBe(true);
    link.click();
    return until(() => get(document, 'menu', 'Link actions'));
  };
  const labels = (menu) => [...menu.children].map((row) => row.textContent);
  expect(labels(await tap('one two'))).toEqual([
    'Tap listUpdated just now',
    'Open',
    'Edit link',
    'Copy link',
    'Remove link',
  ]);
  await click(document.querySelector('.zen-menu-backdrop:not([hidden])'));
  expect(document.querySelector('.zen-menu-backdrop:not([hidden])')).toBeNull();

  expect(labels(await tap('web'))[0]).toBe('a.example/b');
  await click(get(document, 'menuitem', 'Edit link'));
  const field = await until(() => get(document, 'combobox', /^Link to/));
  expect(field.value).toBe('https://a.example/b');
  fill(field, 'https://a.example/c');
  field.form.requestSubmit();
  await tap('one two');
  await click(get(document, 'menuitem', 'Remove link'));
  expect(
    await storedNoteWhen(session, (content) => content.includes('/c)') && content[0] === 'o'),
  ).toBe('one **two** [web](https://a.example/c)');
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
