// Files of notes that are deleted, cleared or left before the server has them.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {
  PASSWORD,
  backToNotes,
  json,
  newNote,
  open,
  otherDevice,
  preferences,
  saveNote,
  setOffline,
  startServer,
  stopAutomaticSync,
  storedNote,
  syncSettled,
} from './app-session.js';
import {paste, relayXHR} from './asset-helpers.js';
import {click, fill, get, until, visible} from './user.js';

vi.setConfig({testTimeout: 40000});
let server;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => server.stop());

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const settings = {startView: 'split', interactivePreview: false};
const setup = {realMarked: true, setupWindow: relayXHR};
const files = async (fetchImpl) => (await json(fetchImpl, '/api/assets')).assets;
const kept = async (fetchImpl) => (await files(fetchImpl)).filter((file) => !file.delete_after);
const idsIn = (text) => [...text.matchAll(/\/assets\/([a-z2-7]{26})/g)].map((match) => match[1]);

async function noteWithFiles(session, ...names) {
  const source = await newNote(session.document, 'Only here\n\n');
  source.selectionStart = source.selectionEnd = source.value.length;
  const each = names.map((name) => new File([`bytes of ${name}`], name, {type: 'text/plain'}));
  paste(session.document, source, each);
  await until(() => expect(idsIn(source.value)).toHaveLength(names.length));
  await until(async () => {
    const id = session.app.hooks.getState().currentNoteId;
    expect((await storedNote(session.indexedDB, id))?.content).toBe(source.value);
  });
  return idsIn(source.value);
}

async function deleteNote({document}, {files: withFiles = true} = {}) {
  await click(document.querySelector('#note-options-btn'));
  await click(document.querySelector('#delete-btn'));
  const check = document.querySelector('#delete-note-files-check');
  await until(() => expect(visible(check)).toBe(true));
  if (check.checked !== withFiles) await click(check);
  await click(document.querySelector('#delete-note-confirm'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
}

async function signIn(session) {
  const {document} = session;
  await until(() => expect(visible(document.querySelector('#login-password'))).toBe(true));
  fill(document.querySelector('#login-password'), PASSWORD);
  await click(get(document, 'button', 'Sign in'));
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
  await syncSettled(session.app);
}

test('a note deleted offline takes its unsent file with it', async () => {
  let offline = false;
  const session = await open(server, {
    ...setup,
    preferences: {...settings, autoSave: true},
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      return send();
    },
  });
  offline = true;
  setOffline(session.app, true);
  const [id] = await noteWithFiles(session, 'draft.txt');
  // An upload was tried and failed before the note is deleted.
  await pause(1200);
  await deleteNote(session);
  offline = false;
  setOffline(session.app, false);
  await syncSettled(session.app);
  await session.app.hooks.syncNow({upload: true});
  await pause(600);
  await syncSettled(session.app);
  expect(await kept(session.fetchImpl)).toEqual([]);
  expect(await json(session.fetchImpl, '/api/notes')).toEqual([]);
  expect(await session.app.hooks.pendingOperations()).toEqual([]);
  expect(session.app.hooks.assets.info(id)?.local).not.toBe(true);
});

test.each([
  ['with its file, sends neither', true],
  ['but not its file, sends the file alone', false],
])('with manual sync, a note deleted before Sync %s', async (_, withFiles) => {
  const session = await open(server, {...setup, preferences: {...settings, autoSave: false}});
  await stopAutomaticSync(session);
  const [id] = await noteWithFiles(session, 'draft.txt');
  await deleteNote(session, {files: withFiles});
  await session.app.hooks.syncNow({upload: true});
  await syncSettled(session.app);
  await pause(600);
  if (withFiles) {
    expect(await kept(session.fetchImpl)).toEqual([]);
    expect((await session.fetchImpl(`/api/assets/${id}`)).status).toBe(404);
  } else {
    await until(async () =>
      expect(await kept(session.fetchImpl)).toMatchObject([{id, state: 'ready'}]),
    );
  }
  expect(await json(session.fetchImpl, '/api/notes')).toEqual([]);
  expect(await session.app.hooks.pendingOperations()).toEqual([]);
});

test('a file the server has is deleted with its note', async () => {
  const session = await open(server, {...setup, preferences: {...settings, autoSave: true}});
  const [id] = await noteWithFiles(session, 'draft.txt');
  await saveNote(session);
  await until(async () => expect(await kept(session.fetchImpl)).toMatchObject([{state: 'ready'}]));
  await until(() => expect(session.app.hooks.assets.info(id)?.notes).toHaveLength(1));
  await deleteNote(session);
  await until(async () => expect(await kept(session.fetchImpl)).toEqual([]));
});

test('Clear and switch leaves no file of the old notes, and new files go to the new server', async () => {
  const next = await startServer();
  try {
    const there = await otherDevice(next);
    await preferences(there, {...settings, autoSave: true});
    let switched = false;
    const session = await open(server, {
      ...setup,
      preferences: {...settings, autoSave: true},
      intercept: (path, options, send) => {
        // The files stay unsent on the old server.
        if (!switched && path === '/api/sync/push') throw new TypeError('offline');
        return switched ? there(path, options) : send();
      },
    });
    const old = await noteWithFiles(session, 'one.txt', 'two.txt', 'three.txt');
    const note = session.app.hooks.getState().currentNoteId;
    await backToNotes(session.document);
    switched = true;
    setOffline(session.app, false);
    const dialog = await until(() =>
      get(session.document, 'dialog', 'This server has different notes'),
    );
    await click(get(dialog, 'button', 'Clear and switch'));
    await until(async () => expect(await storedNote(session.indexedDB, note)).toBeUndefined());
    await pause(200);
    await session.reload({startupSync: false});
    if (visible(session.document.querySelector('#login-password'))) await signIn(session);
    await syncSettled(session.app);
    const {assets} = session.app.hooks;
    for (const id of old) expect(assets.info(id)?.local).not.toBe(true);
    expect(await files(there)).toEqual([]);

    const [id] = await noteWithFiles(session, 'new.txt');
    await saveNote(session);
    await until(async () => expect(await files(there)).toMatchObject([{id, state: 'ready'}]));
    expect(await (await there(`/api/assets/${id}`)).text()).toBe('bytes of new.txt');
  } finally {
    await next.stop();
  }
});

// The announcements of these files are gone, as after a server was restored from a backup.
async function forgetAnnouncements(indexedDB, ids) {
  const db = await new Promise((resolve) => {
    const request = indexedDB.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
  });
  const transaction = db.transaction('queue', 'readwrite');
  const queue = transaction.objectStore('queue');
  let left = 0;
  queue.getAll().onsuccess = ({target}) => {
    for (const {asset, ...operation} of target.result)
      if (ids.includes(asset?.id)) {
        left++;
        queue.put({...operation, type: 'noop'});
      }
  };
  await new Promise((resolve) => (transaction.oncomplete = resolve));
  db.close();
  expect(left).toBe(ids.length);
}

test('files that the server does not know do not hold up the next one', async () => {
  let offline = false;
  const session = await open(server, {
    ...setup,
    preferences: {...settings, autoSave: true},
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      return send();
    },
  });
  offline = true;
  setOffline(session.app, true);
  const [one, two, three, next] = await noteWithFiles(session, 'a.txt', 'b.txt', 'c.txt', 'd.txt');
  await forgetAnnouncements(session.indexedDB, [one, two, three]);
  offline = false;
  setOffline(session.app, false);
  await until(async () =>
    expect(await files(session.fetchImpl)).toMatchObject([{id: next, state: 'ready'}]),
  );
  // Nothing is lost: the others wait on this device.
  for (const id of [one, two, three]) expect(session.app.hooks.assets.info(id)?.local).toBe(true);
});

test('a file being sent at sign-out goes on after the next sign-in', async () => {
  const held = [];
  let holding = true;
  const session = await open(server, {
    preferences: {...settings, autoSave: true},
    realMarked: true,
    setupWindow: (window) => {
      relayXHR(window);
      const Relay = window.XMLHttpRequest;
      window.XMLHttpRequest = class extends Relay {
        send(body) {
          if (this.method !== 'PATCH' || !holding) return super.send(body);
          return held.push(this);
        }
        abort() {
          this.onabort?.();
        }
      };
    },
  });
  const {document} = session;
  const [id] = await noteWithFiles(session, 'plan.txt');
  await saveNote(session);
  await until(() => expect(held).toHaveLength(1));
  await backToNotes(document);

  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-account'));
  const row = await until(() => {
    const found = [...document.querySelectorAll('#devices-list .pref-row')].find((each) =>
      each.textContent.includes('This device'),
    );
    expect(found).toBeDefined();
    return found;
  });
  await click(get(row, 'button', /Sign out/));
  await click(document.querySelector('#device-signout-confirm'));
  await until(() => expect(visible(document.querySelector('#login-password'))).toBe(true));
  const there = await otherDevice(server);
  await until(async () =>
    expect((await files(there)).map((file) => file.state)).not.toContain('pending'),
  );

  holding = false;
  await session.reload({startupSync: false});
  await signIn(session);
  await until(async () => expect((await there(`/api/assets/${id}`)).status).toBe(200));
  expect(await (await there(`/api/assets/${id}`)).text()).toBe('bytes of plan.txt');
  expect(await files(there)).toMatchObject([{id, state: 'ready'}]);
});
