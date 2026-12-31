// What the app says and changes while part of the notes is still to come, against the real server.
import {afterEach, beforeEach, expect, onTestFinished, test, vi} from 'vitest';
import {
  backToNotes,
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
import {all, click, fill, until} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => server.stop());

const TARGET = 'a'.repeat(32);
const PLAN = 'b'.repeat(32);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const source = (session) => session.document.querySelector('#note-content');
const link = (session) =>
  until(() => {
    const found = session.document.querySelector('#preview a.note-link');
    expect(found).toBeTruthy();
    return found;
  });

// A server with an old note, two full download parts between, and newer notes. The device gets
// the newest part; the one with the old note arrives with `finish()`.
async function halfDownloaded(old, newer) {
  const there = await otherDevice(server);
  const make = (note) =>
    json(there, '/api/notes', {method: 'POST', body: {tags: '', base_revision: 0, ...note}});
  await make({id: TARGET, ...old});
  // Notes arrive newest first, and their times are whole seconds.
  await pause(1100);
  const others = Array.from({length: 25}, (_, n) => ({id: `f${n}`, title: `F${n}`, content: ''}));
  await Promise.all(others.map((note) => make({tags: old.tags || '', ...note})));
  await pause(1100);
  for (const note of newer) await make(note);

  let held = [];
  let holding = true;
  let parts = 0;
  const release = () => {
    holding = false;
    for (const {resolve} of held) resolve();
  };
  onTestFinished(release);
  const session = await open(server, {
    startupSync: false,
    realMarked: true,
    preferences: {startView: 'split', interactivePreview: false, autoSave: true},
    intercept: async (path, options, send) => {
      if (path.startsWith('/api/sync/notes') && ++parts > 1 && holding)
        await new Promise((resolve, reject) => held.push({resolve, reject}));
      return send();
    },
  });
  await until(async () =>
    expect(await storedNote(session.indexedDB, newer.at(-1).id)).toBeTruthy(),
  );
  await until(() => expect(parts).toBeGreaterThan(1));
  expect(await storedNote(session.indexedDB, TARGET)).toBeUndefined();
  return {
    session,
    there,
    onServer: async (id) => (await json(there, `/api/notes/${id}`)).content,
    // The browser drops the page's requests; the new page's wait like the old one's did.
    reload: async () => {
      const dropped = held;
      held = [];
      for (const {reject} of dropped) reject(new TypeError('The page is gone'));
      await session.reload({startupSync: false});
      await until(() => expect(held).not.toEqual([]));
    },
    finish: async () => {
      release();
      await until(async () => expect(await storedNote(session.indexedDB, TARGET)).toBeTruthy());
      await syncSettled(session.app);
    },
  };
}

const linking = [{id: PLAN, title: 'Plan', content: `See [Project](/${TARGET})`}];

test('a link to a note still to come is not offered as missing', async () => {
  const {session, finish, onServer} = await halfDownloaded(
    {title: 'Project', content: 'Original'},
    linking,
  );
  const {document} = session;
  await openFromList(session, PLAN);
  const early = await link(session);
  expect(early.classList.contains('is-missing')).toBe(false);
  await click(early);
  await pause(400);
  expect(all(document, 'button', 'Create')).toEqual([]);
  expect(toasts(document)).toContain('This note is not downloaded yet.');
  expect(openNoteID(session)).toBe(PLAN);

  await finish();
  await click(await link(session));
  await until(() => expect(openNoteID(session)).toBe(TARGET));
  expect(source(session).value).toBe('Original');
  expect(await onServer(PLAN)).toBe(`See [Project](/${TARGET})`);
  expect(
    (await json(session.fetchImpl, '/api/notes')).filter((n) => n.title === 'Project'),
  ).toHaveLength(1);
});

test('a reload during the download does not make the missing notes gone', async () => {
  const {session, finish, reload} = await halfDownloaded(
    {title: 'Project', content: 'Original'},
    linking,
  );
  await reload();
  await openFromList(session, PLAN);
  expect((await link(session)).classList.contains('is-missing')).toBe(false);
  await finish();
});

test('once every note is here, a link to a note that is gone offers to make it', async () => {
  const gone = [{id: PLAN, title: 'Plan', content: `See [Project](/${'0'.repeat(32)})`}];
  const {session, finish} = await halfDownloaded({title: 'Other', content: ''}, gone);
  await openFromList(session, PLAN);
  expect((await link(session)).classList.contains('is-missing')).toBe(false);
  await finish();
  await until(async () =>
    expect((await link(session)).classList.contains('is-missing')).toBe(true),
  );
  await click(await link(session));
  await until(() => expect(all(session.document, 'button', 'Create')).toHaveLength(1));
});

const byTitle = [
  {id: 'newer', title: 'Project', content: 'Two'},
  {id: PLAN, title: 'Plan', content: 'See [[Project]]'},
];

test.each([
  ['read while notes are still to come', false],
  ['read once all notes are here', true],
])('[[Title]] of two notes stays as written, %s', async (_, wait) => {
  const {session, finish, onServer} = await halfDownloaded(
    {title: 'Project', content: 'One'},
    byTitle,
  );
  if (wait) await finish();
  await openFromList(session, PLAN);
  await until(() => expect(source(session).value).toContain('Project'));
  if (!wait) await finish();
  fill(source(session), `${source(session).value} tomorrow`);
  await saveNote(session);
  await until(async () => expect(await onServer(PLAN)).toBe('See [[Project]] tomorrow'));
});

test('[[Title]] of one note becomes its link once all notes are here', async () => {
  const {session, finish, onServer} = await halfDownloaded({title: 'Project', content: 'One'}, [
    byTitle[1],
  ]);
  await openFromList(session, PLAN);
  expect(source(session).value).toBe('See [[Project]]');
  await finish();
  await until(() => expect(source(session).value).toBe(`See [Project](/${TARGET})`));
  fill(source(session), `${source(session).value} tomorrow`);
  await saveNote(session);
  await until(async () => expect(await onServer(PLAN)).toBe(`See [Project](/${TARGET}) tomorrow`));
});

test('[[Title]] in a text that arrives is read with the titles notes have now', async () => {
  const session = await open(server, {
    realMarked: true,
    realMerge: true,
    preferences: {startView: 'split', interactivePreview: false, autoSave: true},
  });
  const there = await otherDevice(server);
  const add = async (title, content) => {
    await newNote(session.document, content);
    await renameNote(session.document, title);
    await saveNote(session);
    await syncSettled(session.app);
    const id = openNoteID(session);
    await backToNotes(session.document);
    return id;
  };
  const rename = async (id, title) => {
    const note = await json(there, `/api/notes/${id}`);
    const {content, tags, revision} = note;
    await json(there, '/api/notes', {
      method: 'POST',
      body: {id, title, content, tags, base_revision: revision},
    });
  };
  const old = await add('Project', 'old');
  const current = await add('Other', 'new');
  const note = await add('Source', 'Read [[Project]]');
  await openFromList(session, note);
  await until(() => expect(source(session).value).toBe(`Read [Project](/${old})`));

  await rename(old, 'Archive');
  await rename(current, 'Project');
  await saveRemote(there, note, 'Now read [[Project]]');
  await session.app.hooks.syncNow();
  await until(() => expect(source(session).value).toBe(`Now read [Project](/${current})`));
  fill(source(session), `${source(session).value}!`);
  await saveNote(session);
  await until(async () =>
    expect((await json(there, `/api/notes/${note}`)).content).toBe(
      `Now read [Project](/${current})!`,
    ),
  );
});

async function renameTag(session, from, to) {
  const {document} = session;
  await click(document.querySelector('.tag-more'));
  await click(document.querySelector('.tag-menu-manage'));
  const row = (tag) => document.querySelector(`.tag-row[data-tag="${tag}"] .tag-row-name`);
  await until(() => expect(row(from)).toBeTruthy());
  fill(row(from), to);
  await until(() => expect(row(to)).toBeTruthy());
  await until(() => expect(toasts(document)).toMatch(/renamed|changed|updated/i));
}

const tagsOnServer = async (there) =>
  [...new Set((await json(there, '/api/notes')).map((note) => note.tags))].sort();
const tagged = [{id: PLAN, title: 'Plan', content: '', tags: 'old'}];

test.each([
  ['during the download', 'before'],
  ['after it', 'after'],
  ['during the download, then the page reloads', 'reload'],
])('a tag renamed %s changes every note', async (_, when) => {
  const {session, there, finish, reload} = await halfDownloaded(
    {title: 'Project', content: 'One', tags: 'old'},
    tagged,
  );
  if (when === 'after') await finish();
  await renameTag(session, 'old', 'new');
  const message = toasts(session.document);
  if (when === 'reload') await reload();
  if (when !== 'after') await finish();
  await until(async () => {
    await session.app.hooks.syncNow({upload: true});
    expect(await tagsOnServer(there)).toEqual(['new']);
  });
  expect(await json(there, '/api/notes')).toHaveLength(27);
  expect((await storedNote(session.indexedDB, TARGET)).tags).toBe('new');
  const partly = 'The rest change when they are downloaded.';
  if (when === 'after') expect(message).not.toContain(partly);
  else expect(message).toContain(partly);
});

test.each(['before', 'reload'])(
  'a tag renamed twice during the download has the last name everywhere: %s',
  async (when) => {
    const {session, there, finish, reload} = await halfDownloaded(
      {title: 'Project', content: 'One', tags: 'old, side'},
      tagged,
    );
    await renameTag(session, 'old', 'new');
    await renameTag(session, 'new', 'final');
    if (when === 'reload') await reload();
    await finish();
    await until(async () => {
      await session.app.hooks.syncNow({upload: true});
      const notes = await json(there, '/api/notes');
      const tags = notes.map((note) => note.tags.split(/, ?/)[0]);
      expect([...new Set(tags)]).toEqual(['final']);
    });
    expect((await storedNote(session.indexedDB, TARGET)).tags.split(/, ?/)).toEqual([
      'final',
      'side',
    ]);
  },
);
