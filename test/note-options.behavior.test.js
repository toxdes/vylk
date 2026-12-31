// The Edit note dialog, against the real server.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  openNoteID,
  otherDevice,
  renameNote,
  saveNote,
  startServer,
  stopAutomaticSync,
  syncSettled,
} from './app-session.js';
import {click, fill, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => server.stop());

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const at = (session, id) => session.document.querySelector(id);
const tagNames = async (session) =>
  (await json(session.fetchImpl, '/api/tag-settings')).tags.map((tag) => tag.name);

async function editOptions(session, {title, tag} = {}) {
  await click(at(session, '#note-options-btn'));
  await until(() => expect(visible(at(session, '#note-options-title'))).toBe(true));
  if (title !== undefined) fill(at(session, '#note-options-title'), title);
  if (tag) fill(at(session, '#note-tags-entry'), `${tag},`);
}

test.each([
  ['manual', '#note-options-cancel'],
  ['auto', '#note-options-cancel'],
  ['auto', '#note-options-close'],
])('a tag typed and then cancelled never leaves the dialog (%s sync, %s)', async (mode, leave) => {
  const session = await open(server, {preferences: {autoSave: false}});
  if (mode === 'manual') await stopAutomaticSync(session);
  await newNote(session.document, 'Body');
  await editOptions(session, {title: 'Draft', tag: 'unannounced'});
  expect(at(session, '#note-options-tags').value).toContain('unannounced');
  await click(at(session, leave));
  await pause(600);
  await syncSettled(session.app);
  expect(await tagNames(session)).toEqual([]);
  expect(at(session, '#note-tags').value).toBe('');
  expect(at(session, '#note-title').value).toBe('');
  // Nor does it wait here for a later sync.
  await session.app.hooks.syncNow({upload: true});
  await syncSettled(session.app);
  expect(await tagNames(session)).toEqual([]);
});

test('a saved tag reaches the server with its note, and with manual sync only when asked', async () => {
  const session = await open(server, {preferences: {autoSave: true}});
  await stopAutomaticSync(session);
  await newNote(session.document, 'Body');
  await editOptions(session, {tag: 'planned'});
  await click(at(session, '#note-options-save'));
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  await pause(600);
  expect(await tagNames(session)).toEqual([]);
  await session.app.hooks.syncNow({upload: true});
  await until(async () => expect(await tagNames(session)).toEqual(['planned']));
  const [note] = await json(session.fetchImpl, '/api/notes');
  expect(note.tags).toBe('planned');
});

async function editedElsewhere(session, change) {
  const there = await otherDevice(server);
  await newNote(session.document, 'Body');
  await renameNote(session.document, 'Draft');
  await saveNote(session);
  await syncSettled(session.app);
  const id = openNoteID(session);
  const during = async (values) => {
    const note = await json(there, `/api/notes/${id}`);
    await json(there, '/api/notes', {
      method: 'POST',
      body: {
        id,
        title: note.title,
        tags: note.tags,
        content: note.content,
        base_revision: note.revision,
        ...values,
      },
    });
    await session.app.hooks.syncNow();
  };
  await change(during);
  await click(at(session, '#note-options-save'));
  await saveNote(session);
  return {
    saved: () => json(there, `/api/notes/${id}`),
    conflict: () => session.app.hooks.getOfflineState(`unresolvedConflict:${id}`),
  };
}

test('adding a tag keeps the title another device gave the note meanwhile', async () => {
  const session = await open(server, {realMerge: true});
  const {saved, conflict} = await editedElsewhere(session, async (during) => {
    await editOptions(session, {tag: 'planned'});
    await during({title: 'Published'});
    await until(() => expect(at(session, '#note-title').value).toBe('Published'));
  });
  await until(async () =>
    expect(await saved()).toMatchObject({title: 'Published', tags: 'planned'}),
  );
  expect(await conflict()).toBeFalsy();
});

test('a new title keeps the tags another device added meanwhile', async () => {
  const session = await open(server, {realMerge: true});
  const {saved, conflict} = await editedElsewhere(session, async (during) => {
    await editOptions(session, {title: 'Mine', tag: 'planned'});
    await during({tags: 'urgent'});
    await until(() => expect(at(session, '#note-tags').value).toBe('urgent'));
  });
  await until(async () => expect((await saved()).title).toBe('Mine'));
  expect((await saved()).tags.split(/,\s*/).sort()).toEqual(['planned', 'urgent']);
  expect(await conflict()).toBeFalsy();
});

test('a tag saved while a manual sync is still sending waits for the next sync', async () => {
  let release;
  const held = new Promise((done) => (release = done));
  let sending = false;
  const session = await open(server, {
    preferences: {autoSave: true},
    intercept: async (path, options, send) => {
      const response = await send();
      if (path.startsWith('/api/tag-settings/') && options?.method === 'PUT' && !sending) {
        sending = true;
        await held;
      }
      return response;
    },
  });
  await stopAutomaticSync(session);
  await newNote(session.document, 'Body');
  await editOptions(session, {tag: 'first'});
  await click(at(session, '#note-options-save'));
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  void session.app.hooks.syncNow({upload: true});
  await until(() => expect(sending).toBe(true));
  await editOptions(session, {tag: 'second'});
  await click(at(session, '#note-options-save'));
  await until(() => expect(at(session, '#note-tags').value).toContain('second'));
  release();
  await pause(600);
  await syncSettled(session.app);
  expect(await tagNames(session)).toEqual(['first']);
  await session.app.hooks.syncNow({upload: true});
  await until(async () => expect((await tagNames(session)).sort()).toEqual(['first', 'second']));
});
