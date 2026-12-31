// Two tabs of one browser share one database. Against the real server.
import {afterEach, beforeEach, expect, onTestFinished, test, vi} from 'vitest';
import {
  backToNotes,
  json,
  newNote,
  open,
  openNoteID,
  openTab,
  saveNote,
  startServer,
  stopAutomaticSync,
  storedNote,
  syncSettled,
  tabChannel,
} from './app-session.js';
import {all, chooseView, click, fill, get, until} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
let Channel;
beforeEach(async () => {
  server = await startServer();
  Channel = tabChannel();
});
afterEach(async () => {
  Channel.closeAll();
  await server.stop();
});

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const source = (document) => document.querySelector('#note-content');
const pushes = (requests) => requests.filter((path) => path === '/api/sync/push').length;
const conflictOf = (session, id) => session.app.hooks.getOfflineState(`unresolvedConflict:${id}`);

async function twoTabs(content, {channel = Channel, ...preferences} = {}) {
  const options = {broadcastChannel: channel, realMarked: true, realMerge: true};
  const session = await open(server, {...options, preferences: {autoSave: true, ...preferences}});
  if (content !== undefined) {
    await newNote(session.document, content);
    await saveNote(session);
    await syncSettled(session.app);
  }
  const requests = [];
  const tab = await openTab(session, {...options, requests});
  const {document} = tab.window;
  if (content !== undefined) {
    await until(() => expect(source(document).value).toBe(content));
    await chooseView(document, 'Markdown');
  }
  return {session, tab, document, requests, id: content === undefined ? null : openNoteID(session)};
}

const stored = async (session, id) => (await storedNote(session.indexedDB, id)).content;
const onServer = async (session, id) => (await json(session.fetchImpl, `/api/notes/${id}`)).content;

test('manual sync chosen in one tab holds in a tab that was already open', async () => {
  const {session, tab, document, requests} = await twoTabs();
  await stopAutomaticSync(session);
  session.requests.length = 0;
  requests.length = 0;

  await newNote(session.document, 'Stays here');
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  // Longer than the pause before an automatic upload, in either tab.
  await pause(2500);
  tab.window.dispatchEvent(new tab.window.Event('online'));
  await syncSettled(tab);
  await syncSettled(session.app);
  expect([pushes(session.requests), pushes(requests)]).toEqual([0, 0]);
  expect(await json(session.fetchImpl, '/api/notes')).toEqual([]);
  expect(await session.app.hooks.pendingOperations()).toHaveLength(1);

  // The other tab shows what waits, and sends it when asked.
  const waiting = document.querySelector('#dashboard .pending-btn');
  await until(() => expect(waiting.textContent.trim()).toBe('1 pending'));
  await click(waiting);
  const dialog = await until(() => get(document, 'dialog', 'Pending changes'));
  await click(get(dialog, 'button', 'Sync now'));
  await until(async () => expect(await json(session.fetchImpl, '/api/notes')).toHaveLength(1));
});

test('manual sync holds when the other tab gets its older settings afterwards', async () => {
  const session = await open(server, {
    broadcastChannel: Channel,
    realMerge: true,
    preferences: {autoSave: true},
  });
  let answered;
  let release;
  const waiting = new Promise((resolve) => (answered = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  let held = false;
  const requests = [];
  const tab = await openTab(session, {
    broadcastChannel: Channel,
    realMerge: true,
    fetchImpl: async (path, init) => {
      requests.push(String(path));
      const response = await session.fetchImpl(path, init);
      if (!held && String(path) === '/api/device-state' && (init?.method || 'GET') === 'GET') {
        held = true;
        answered();
        await gate;
      }
      return response;
    },
  });
  await waiting;
  await stopAutomaticSync(session);
  await until(async () =>
    expect((await json(session.fetchImpl, '/api/device-state')).syncMode).toBe('manual'),
  );
  release();
  await syncSettled(tab);
  requests.length = 0;

  await newNote(session.document, 'Stays here');
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  await pause(2500);
  tab.window.dispatchEvent(new tab.window.Event('online'));
  await syncSettled(tab);
  await syncSettled(session.app);
  expect(await json(session.fetchImpl, '/api/notes')).toEqual([]);
  expect(pushes(requests)).toBe(0);
  expect((await json(session.fetchImpl, '/api/device-state')).syncMode).toBe('manual');
});

test.each(['this', 'the other'])(
  'text typed in %s tab once manual sync is on stays there, also when a save was due',
  async (which) => {
    const {session, tab, requests} = await twoTabs();
    const app = which === 'this' ? session.app : tab;
    const {document} = app.window;
    // Starts the pause before an automatic upload.
    await newNote(document, 'Before');
    await stopAutomaticSync(session);
    await until(() =>
      expect(JSON.parse(app.window.localStorage.getItem('vylk-device-state')).state.syncMode).toBe(
        'manual',
      ),
    );
    session.requests.length = 0;
    requests.length = 0;
    fill(source(document), 'After');
    await pause(2500);
    await syncSettled(session.app);
    await syncSettled(tab);
    expect([pushes(session.requests), pushes(requests)]).toEqual([0, 0]);
    expect(await app.hooks.pendingOperations()).not.toHaveLength(0);
    const id = openNoteID({document, app});
    expect(await stored(session, id)).toBe('After');

    await click(get(document, 'button', /pending/));
    const dialog = await until(() => get(document, 'dialog', 'Pending changes'));
    await click(get(dialog, 'button', 'Sync now'));
    await until(async () => expect(await onServer(session, id)).toBe('After'));
  },
);

test.each([
  ['before', 0],
  ['after', 2500],
])('text typed while the last changes go out stays here, %s the automatic save', async (_, due) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let held = false;
  const bodies = [];
  const session = await open(server, {
    realMerge: true,
    preferences: {autoSave: true, startView: 'editor'},
    intercept: async (path, init, send) => {
      if (path === '/api/sync/push') bodies.push(String(init.body));
      // The download that comes before the upload.
      if (held && path.startsWith('/api/sync?')) await gate;
      return send();
    },
  });
  const {document} = session;
  await syncSettled(session.app);
  held = true;
  onTestFinished(release);
  await newNote(document, 'Before');
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  await until(() => expect(openNoteID(session)).not.toBe(''));
  const id = openNoteID(session);
  await pause(due);
  const turningOff = stopAutomaticSync(session);
  await until(() =>
    expect(
      JSON.parse(session.app.window.localStorage.getItem('vylk-device-state')).state.syncMode,
    ).toBe('manual'),
  );
  fill(source(document), 'After');
  await until(async () => expect(await stored(session, id)).toBe('After'));
  release();
  await turningOff;
  await until(async () => expect(await onServer(session, id)).toBe('Before'));
  await pause(300);
  await syncSettled(session.app);
  expect(await onServer(session, id)).toBe('Before');
  expect(bodies.join()).not.toContain('After');

  await saveNote(session);
  await until(async () => expect(await onServer(session, id)).toBe('After'));
});

test('with automatic sync the other tab still sends what waits', async () => {
  const {session, tab, requests} = await twoTabs();
  const {fetch} = session.app.window;
  session.app.window.fetch = async (path, options) => {
    if (String(path) === '/api/sync/push') throw new TypeError('offline');
    return fetch(path, options);
  };
  await newNote(session.document, 'Sent by the other tab');
  await until(async () => expect(await session.app.hooks.pendingOperations()).toHaveLength(1));
  tab.window.dispatchEvent(new tab.window.Event('online'));
  await until(async () => expect(await json(session.fetchImpl, '/api/notes')).toHaveLength(1));
  expect(pushes(requests)).toBeGreaterThan(0);
});

// Types in the first tab, then in the second before it has heard of the first tab's edit:
// because the message is late, or because both type at once.
const orders = ['one after the other', 'at the same moment'];
async function editBoth(order, first, second) {
  const channel = order === 'at the same moment' ? Channel : tabChannel();
  if (channel !== Channel) channel.prototype.postMessage = () => {};
  const tabs = await twoTabs('one\ntwo\nthree', {autoSave: false, channel});
  fill(source(tabs.session.document), first);
  if (channel !== Channel)
    await until(async () => expect(await stored(tabs.session, tabs.id)).toBe(first));
  expect(source(tabs.document).value).toBe('one\ntwo\nthree');
  fill(source(tabs.document), second);
  return tabs;
}

test.each(orders)('edits of separate lines in two tabs are both kept, made %s', async (order) => {
  const {session, tab, id} = await editBoth(order, 'ONE\ntwo\nthree', 'one\ntwo\nTHREE');
  await until(async () => expect(await stored(session, id)).toBe('ONE\ntwo\nTHREE'));
  await tab.hooks.saveCurrentNote(true);
  await until(async () => expect(await onServer(session, id)).toBe('ONE\ntwo\nTHREE'));
  expect(await conflictOf(session, id)).toBeFalsy();
  expect(await json(session.fetchImpl, '/api/notes')).toHaveLength(1);
});

async function overlappingEdits(order = orders[0]) {
  const tabs = await editBoth(order, 'FIRST TAB\ntwo\nthree', 'SECOND TAB\ntwo\nthree');
  const {session, document, id} = tabs;
  const dialog = await until(() => get(document, 'dialog', 'Resolve conflicting edits'));
  // Nothing is decided yet: the saved text is the first tab's, the conflict has the second's.
  expect(await stored(session, id)).toBe('FIRST TAB\ntwo\nthree');
  expect(await conflictOf(session, id)).toMatchObject({
    local: {content: 'SECOND TAB\ntwo\nthree'},
    remote: {content: 'FIRST TAB\ntwo\nthree'},
  });
  return {...tabs, dialog};
}

test.each(orders)('edits of one line in two tabs, made %s, ask which to keep', async (order) => {
  const {session, tab, document, id, dialog} = await overlappingEdits(order);
  expect(dialog.querySelector('.conflict-local-name').textContent).toBe('This tab');
  expect(dialog.querySelector('.conflict-remote-name').textContent).toBe('Other tab');
  fill(document.querySelector('#conflict-note-content'), 'BOTH TABS\ntwo\nthree');
  await click(document.querySelector('#conflict-save'));
  await until(async () => expect(await stored(session, id)).toBe('BOTH TABS\ntwo\nthree'));
  await tab.hooks.saveCurrentNote(true);
  await until(async () => expect(await onServer(session, id)).toBe('BOTH TABS\ntwo\nthree'));
  expect(await conflictOf(session, id)).toBeFalsy();
});

test('the edits of both tabs survive as two notes with Keep as copy', async () => {
  const {session, tab, document, id} = await overlappingEdits();
  await click(document.querySelector('#conflict-copy'));
  await tab.hooks.syncNow({upload: true});
  await until(async () => {
    const notes = await json(session.fetchImpl, '/api/notes');
    const texts = await Promise.all(notes.map((note) => onServer(session, note.id)));
    expect(texts.sort()).toEqual(['FIRST TAB\ntwo\nthree', 'SECOND TAB\ntwo\nthree']);
  });
  expect(await onServer(session, id)).toBe('FIRST TAB\ntwo\nthree');
});

test('an unresolved conflict of two tabs is still there after a reload', async () => {
  const {session, tab, id} = await overlappingEdits();
  await tab.close();
  await session.reload();
  expect(await conflictOf(session, id)).toMatchObject({local: {content: 'SECOND TAB\ntwo\nthree'}});
  expect(await stored(session, id)).toBe('FIRST TAB\ntwo\nthree');
});

test('one tab editing alone is never asked', async () => {
  const {session, id} = await twoTabs('one\ntwo\nthree');
  for (const word of ['a', 'b', 'c']) {
    fill(source(session.document), `${word}\ntwo\nthree`);
    await until(async () => expect(await stored(session, id)).toBe(`${word}\ntwo\nthree`));
  }
  await saveNote(session);
  await until(async () => expect(await onServer(session, id)).toBe('c\ntwo\nthree'));
  expect(all(session.document, 'dialog')).toEqual([]);
  await backToNotes(session.document);
  expect(await json(session.fetchImpl, '/api/notes')).toHaveLength(1);
});
