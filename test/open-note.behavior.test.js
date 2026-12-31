// Edits, links and storage failures around the note that is open, against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  backToNotes,
  failNoteWrites,
  json,
  newNote,
  open,
  openFromList,
  openNoteID,
  otherDevice,
  renameNote,
  saveNote,
  saveRemote,
  startServer,
  storedNote,
  syncSettled,
  toasts,
} from './app-session.js';
import {all, chooseView, click, fill, get, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => server?.stop());

const openApp = (preferences = {}) =>
  open(server, {
    realMarked: true,
    realMerge: true,
    preferences: {startView: 'split', interactivePreview: false, autoSave: true, ...preferences},
  });
const source = (session) => session.document.querySelector('#note-content');
const onServer = async (session, id) => (await json(session.fetchImpl, `/api/notes/${id}`)).content;
const stored = async (session, id) => (await storedNote(session.indexedDB, id))?.content;

async function addNote(session, content, title) {
  await newNote(session.document, content);
  if (title) await renameNote(session.document, title);
  await saveNote(session);
  await syncSettled(session.app);
  const id = openNoteID(session);
  await until(async () => expect(await onServer(session, id)).toBe(content));
  return id;
}

const link = (session, selector = '#preview a') =>
  until(() => {
    const found = session.document.querySelector(selector);
    expect(found).toBeTruthy();
    return found;
  });

const body = 'Draft\n\nKeep all these words.\n\nLast line';

// Selects words of the open note in one view; types over them, as a person does.
function selection(session, view) {
  const {window} = session.app;
  if (view === 'Markdown') {
    const field = source(session);
    return {
      text: () => field.value,
      selected: () => field.value.slice(field.selectionStart, field.selectionEnd),
      select: (start, end) => {
        field.focus();
        field.setSelectionRange(start, end);
      },
      type: (words) => {
        field.setRangeText(words, field.selectionStart, field.selectionEnd, 'end');
        const input = {bubbles: true, inputType: 'insertText', data: words};
        field.dispatchEvent(new window.InputEvent('input', input));
      },
    };
  }
  const zen = session.app.hooks.zenEditor();
  return {
    text: () => zen.value,
    selected: () => zen.value.slice(zen.selection().start, zen.selection().end),
    select: (start, end) => {
      zen.element.focus();
      zen.setSelection(start, end);
    },
    type: (words) => {
      const input = {bubbles: true, cancelable: true, inputType: 'insertText', data: words};
      zen.element.dispatchEvent(new window.InputEvent('beforeinput', input));
    },
  };
}

test.each([
  // [what is selected, the text that arrives, what is then selected]
  ['Markdown', 'Draft', `New ${body} updated`, 'Draft'],
  ['Rich', 'Draft', `New ${body} updated`, 'Draft'],
  ['Markdown', 'these', `Intro\n\n${body.replace('Last', 'The last')}`, 'these'],
  ['Rich', 'these', `Intro\n\n${body.replace('Last', 'The last')}`, 'these'],
  // The selected words themselves changed: what is typed must not replace the new ones.
  ['Markdown', 'Draft', body.replace('Draft', 'Final text'), ''],
  ['Rich', 'Draft', body.replace('Draft', 'Final text'), ''],
])(
  '%s: a selection of “%s” covers no other words after an edit arrives',
  async (view, words, arriving, after) => {
    const session = await openApp();
    const there = await otherDevice(server);
    const id = await addNote(session, body);
    await chooseView(session.document, view);
    const editor = selection(session, view);
    await until(() => expect(editor.text()).toBe(body));
    editor.select(body.indexOf(words), body.indexOf(words) + words.length);
    expect(editor.selected()).toBe(words);

    await saveRemote(there, id, arriving);
    await session.app.hooks.syncNow();
    await until(() => expect(editor.text()).toBe(arriving));
    expect(editor.selected()).toBe(after);
    editor.type('X');
    const lost = after ? arriving.replace(after, 'X') : null;
    await until(() => expect(editor.text()).toContain('X'));
    await saveNote(session);
    await until(async () => expect(await onServer(session, id)).toContain('X'));
    const saved = await onServer(session, id);
    if (lost) expect(saved).toBe(lost);
    else expect(saved.replace('X', '')).toBe(arriving);
  },
);

test.each(['the note itself', 'a heading in it', 'another note'])(
  'typing just before a click on a link to %s is kept',
  async (kind) => {
    const session = await openApp();
    const other = await addNote(session, 'second');
    await backToNotes(session.document);
    const id = await addNote(session, 'first');
    const address = {'the note itself': `/${id}`, 'a heading in it': '#details'}[kind];
    const text = `[Jump](${address || `/${other}`})\n\n## Details\n\nOld`;
    fill(source(session), text);
    await saveNote(session);
    await until(async () => expect(await stored(session, id)).toBe(text));
    const jump = await link(session);

    fill(source(session), `${text} and the latest words`);
    await click(jump);
    await until(() => expect(openNoteID(session)).toBe(address ? id : other));
    await until(async () => expect(await stored(session, id)).toBe(`${text} and the latest words`));
    if (address) expect(source(session).value).toBe(`${text} and the latest words`);
    await session.app.hooks.syncNow({upload: true});
    await until(async () =>
      expect(await onServer(session, id)).toBe(`${text} and the latest words`),
    );
  },
);

// Ways to leave a note, and where each leads.
const leaving = {
  'a link to a new note': async (session) =>
    click(await link(session, '#preview a[data-wiki-title]')),
  'the Back button': (session) => click(session.document.querySelector('#back-btn')),
  "the browser's Back": (session) => session.app.window.history.back(),
};

test.each(Object.keys(leaving))(
  'when the last edit cannot be stored, %s leaves the note open',
  async (way) => {
    const session = await openApp();
    const text = 'See [[Linked project]]';
    const id = await addNote(session, text, 'Source');
    await link(session, '#preview a[data-wiki-title]');
    const disk = failNoteWrites((note) => note.id === id && note.content.includes('latest'));
    fill(source(session), `${text} latest words`);
    await leaving[way](session);
    await until(() => expect(disk.failures()).toBeGreaterThan(0));
    await until(() => expect(toasts(session.document)).not.toBe(''));
    await new Promise((done) => setTimeout(done, 500));
    expect(openNoteID(session)).toBe(id);
    expect(source(session).value).toBe(`${text} latest words`);
    expect(await stored(session, id)).toBe(text);

    // Storage works again: the same words are saved, and the way out is open.
    disk.freeSpace();
    await leaving[way](session);
    await until(async () => expect(await stored(session, id)).toBe(`${text} latest words`));
    await until(() => expect(openNoteID(session)).not.toBe(id));
    await session.app.hooks.syncNow({upload: true});
    await until(async () => expect(await onServer(session, id)).toBe(`${text} latest words`));
  },
);

const GONE = '0'.repeat(32);
const forms = {
  'an inline link': (id) => `Read [Plan](/${id}) and [the rest](/${GONE}1)`,
  'a reference link': (id) => `Read [Plan][ref]\n\n[ref]: /${id} "the plan"\n[x]: /${GONE}1`,
  'a reference link by its text': (id) => `Read [Plan][]\n\n[plan]: </${id}#top>`,
  'a link beside text like it': (id) => `Read [Plan](/${id})\n\nIt says href="/${GONE}"`,
  'an escaped reference': (id) => `Read [Plan][ref]\n\n[ref]: ${id === GONE ? '\\/' : '/'}${id}`,
  'a reference with an entity': (id) =>
    `Read [Plan][ref]\n\n[ref]: ${id === GONE ? '&#47;' : '/'}${id}`,
};
const plans = async (session) =>
  (await json(session.fetchImpl, '/api/notes')).filter((note) => note.title === 'Plan');

test.each(Object.keys(forms))('a note made from %s is where the link leads', async (form) => {
  const session = await openApp();
  const text = forms[form](GONE);
  const id = await addNote(session, text, 'Source');
  const before = (await plans(session)).length;
  await click(await link(session, '#preview a.note-link'));
  await click(() => get(session.document, 'button', 'Create'));
  await until(() => expect(source(session).value).not.toBe(text));
  await saveNote(session);
  await until(async () => expect(await plans(session)).toHaveLength(before + 1));
  const target = await until(async () => {
    const saved = await onServer(session, id);
    const made = (await plans(session)).find((note) => saved.includes(note.id));
    expect(made).toBeTruthy();
    expect(saved).toBe(forms[form](made.id));
    return made.id;
  });
  await backToNotes(session.document);
  await openFromList(session, id);
  const again = await link(session, '#preview a.note-link');
  expect(again.classList.contains('is-missing')).toBe(false);
  await click(again);
  await until(() => expect(openNoteID(session)).toBe(target));
});

test('a link stays as it was when the note for it cannot be stored', async () => {
  const session = await openApp();
  const text = forms['an inline link'](GONE);
  const id = await addNote(session, text, 'Source');
  const before = (await plans(session)).length;
  await click(await link(session, '#preview a.note-link'));
  const disk = failNoteWrites((note) => note.title === 'Plan');
  await click(() => get(session.document, 'button', 'Create'));
  await until(() => expect(disk.failures()).toBeGreaterThan(0));
  await until(() => expect(toasts(session.document)).not.toBe(''));
  expect(source(session).value).toBe(text);
  expect(await stored(session, id)).toBe(text);

  // The offer is still there, and works once there is space.
  disk.freeSpace();
  await click(() => get(session.document, 'button', 'Create'));
  await until(() => expect(source(session).value).not.toBe(text));
  await saveNote(session);
  await until(async () => expect(await plans(session)).toHaveLength(before + 1));
  expect(all(session.document, 'dialog')).toEqual([]);
  expect(visible(source(session))).toBe(true);
});

test.each([
  ['the note cannot be stored', true],
  ['typing goes on', false],
])('New note in the @ menu: %s', async (_, full) => {
  const session = await openApp();
  const {document, app} = session;
  const {window} = app;
  const id = await addNote(session, 'Pack', 'Trip');
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.textContent).toContain('Pack'));
  const editor = app.hooks.zenEditor();
  const type = (words) => {
    for (const data of words) {
      const init = {bubbles: true, cancelable: true, inputType: 'insertText', data};
      rich.dispatchEvent(new window.InputEvent('beforeinput', init));
    }
  };
  editor.setSelection(4);
  type(' @Tent');
  const list = await until(() => get(document, 'listbox', 'Link to a note or file'));
  const disk = full ? failNoteWrites((note) => note.title === 'Tent') : null;
  // Typing goes on at once, before the note is stored.
  get(list, 'option', 'New note “Tent”').click();
  type(' and rope');
  if (full) {
    await until(() => expect(disk.failures()).toBe(1));
    await until(() => expect(toasts(document)).toContain('Could not create the note'));
  } else await until(() => expect(editor.value).toContain(']('));
  await saveNote(session);
  await syncSettled(app);
  const saved = await until(async () => {
    const text = await onServer(session, id);
    expect(text).toContain('rope');
    return text;
  });
  const titles = (await json(session.fetchImpl, '/api/notes')).map((note) => [note.title, note.id]);
  const made = titles.find(([title]) => title === 'Tent')?.[1];
  if (full) {
    expect(made).toBeUndefined();
    expect(saved).toBe('Pack @Tent and rope');
  } else {
    expect(saved).toBe(`Pack [Tent](/${made}) and rope`);
    expect(editor.selection().start).toBe(editor.value.length);
  }
});
