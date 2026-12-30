// Sync, device and reliability behaviour against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {device} from './server-harness.js';
import {
  PASSWORD,
  newNote,
  open,
  openNoteID,
  renameNote,
  saveNote,
  setOffline,
  startServer,
  storedNote,
  syncSettled,
  synced,
  toasts,
} from './app-session.js';
import {click, fill, get, press, select, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (options = {}) =>
  open(server, {preferences: {startView: 'split', interactivePreview: false}, ...options});

const dashboard = (document) => document.querySelector('#dashboard');
const editor = (document) => document.querySelector('#editor');
const loginScreen = (document) => document.querySelector('#login-screen');
const normalized = (text) => text.replace(/\s+/g, ' ').trim();
const noteItem = (document, text) =>
  [...document.querySelectorAll('.note-item')].find((item) => item.textContent.includes(text));

async function serverContent(session, noteID) {
  const response = await session.fetchImpl(`/api/notes/${noteID}`);
  return response.ok ? (await response.json()).content || '' : '';
}

async function openDatabase(factory) {
  return new Promise((resolve, reject) => {
    const request = factory.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putRecords(factory, storeName, records) {
  const db = await openDatabase(factory);
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      for (const record of records) transaction.objectStore(storeName).put(record);
    });
  } finally {
    db.close();
  }
}

async function getRecord(factory, storeName, key) {
  const db = await openDatabase(factory);
  try {
    const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    return await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

test('manual sync keeps edits on the device through a reload until Sync', async () => {
  const session = await openApp();
  const {app, document} = session;
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-editor'));
  const mode = document.querySelector('#pref-sync-mode');
  // Switching to manual asks first; keeping sync leaves it automatic.
  select(mode, 'manual');
  let warning = await until(() => get(document, 'dialog', 'Turn off automatic sync?'));
  await click(get(warning, 'button', 'Keep syncing'));
  await until(() => expect(mode.value).toBe('automatic'));
  select(mode, 'manual');
  warning = await until(() => get(document, 'dialog', 'Turn off automatic sync?'));
  await click(get(warning, 'button', 'Turn off sync'));
  await until(() => expect(mode.value).toBe('manual'));
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(document.querySelector('#prefs-modal'))).toBe(false));
  await until(() => expect(app.window.location.pathname).toBe('/'));

  const source = await newNote(document, 'Draft kept only on this device');
  await saveNote(session);
  const noteID = openNoteID(session);
  await until(async () =>
    expect(await serverContent(session, noteID)).toBe('Draft kept only on this device'),
  );

  const unsynced = 'Draft kept only on this device plus an unsynced edit';
  fill(source, unsynced);
  await until(async () =>
    expect((await storedNote(session.indexedDB, noteID))?.content).toBe(unsynced),
  );

  const reloaded = await session.reload();
  const reloadedDocument = reloaded.document;
  await until(() => expect(reloadedDocument.querySelector('#note-content').value).toBe(unsynced));
  expect(await serverContent(session, noteID)).toBe('Draft kept only on this device');

  // A background sync downloads but never uploads a held note.
  await click(reloadedDocument.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(reloadedDocument))).toBe(true));
  const before = session.requests.length;
  reloaded.app.window.dispatchEvent(new reloaded.app.window.Event('online'));
  await until(() =>
    expect(session.requests.slice(before).some((path) => path.startsWith('/api/sync?'))).toBe(true),
  );
  await syncSettled(reloaded.app);
  expect(await serverContent(session, noteID)).toBe('Draft kept only on this device');

  // The header lists the waiting note and can sync it.
  const reminder = reloadedDocument.querySelector('#dashboard .pending-btn');
  await until(() => expect(visible(reminder)).toBe(true));
  expect(normalized(reminder.textContent)).toBe('1 pending');
  await click(reminder);
  const list = await until(() => get(reloadedDocument, 'dialog', 'Pending changes'));
  expect(list.querySelectorAll('.pending-note')).toHaveLength(1);
  await click(get(list, 'button', 'Sync now'));
  await until(() => expect(visible(list)).toBe(false));
  await until(async () => expect(await serverContent(session, noteID)).toBe(unsynced));
  await until(() => expect(visible(reminder)).toBe(false));

  // Back to automatic: whatever was held syncs at once.
  await click(noteItem(reloadedDocument, 'Draft kept'));
  const reopened = reloadedDocument.querySelector('#note-content');
  await until(() => expect(visible(reopened)).toBe(true));
  fill(reopened, `${unsynced} and more`);
  await until(async () =>
    expect((await storedNote(session.indexedDB, noteID))?.content).toBe(`${unsynced} and more`),
  );
  await syncSettled(reloaded.app);
  expect(await serverContent(session, noteID)).toBe(unsynced);
  await click(reloadedDocument.querySelector('#editor-prefs-btn'));
  await click(reloadedDocument.querySelector('#prefs-tab-editor'));
  select(reloadedDocument.querySelector('#pref-sync-mode'), 'automatic');
  await until(async () =>
    expect(await serverContent(session, noteID)).toBe(`${unsynced} and more`),
  );
});

test('an offline reload restores the cached note and says it is offline', async () => {
  let offline = false;
  const session = await openApp({
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      return send();
    },
  });
  const {document} = session;
  const title = `Offline note ${Date.now()}`;
  await newNote(document, 'Durable content for the offline reload');
  await renameNote(document, title);
  await saveNote(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await synced(document);

  offline = true;
  const reloaded = await session.reload({startupSync: false});
  const reloadedDocument = reloaded.document;
  await until(() =>
    expect(visible(reloadedDocument.querySelector('#dashboard .offline-btn'))).toBe(true),
  );
  expect(reloadedDocument.querySelector('#sync-status').title).toContain(
    'Changes are saved on this device',
  );
  expect(visible(dashboard(reloadedDocument))).toBe(true);
  const item = await until(() => {
    const found = noteItem(reloadedDocument, title);
    expect(found).toBeDefined();
    return found;
  });
  expect(visible(item)).toBe(true);
});

test('offline is reported by the status, which retries, and reconnecting says so briefly', async () => {
  let offline = false;
  const session = await openApp({
    intercept: (path, options, send) => {
      if (offline && path.startsWith('/api/')) throw new TypeError('offline');
      return send();
    },
  });
  const {document} = session;
  const status = document.querySelector('#editor .offline-btn');
  const label = () => normalized(document.querySelector('#editor-status').textContent);
  const banner = () => visible(document.querySelector('#editor .sync-paused-notice'));
  offline = true;
  await newNote(document, 'Written without a connection');
  await saveNote(session);
  await until(() => expect(visible(status)).toBe(true));
  expect(normalized(status.textContent)).toBe('Offline. Retry');

  // Another failed sync still shows no banner or toast; offline is a normal mode.
  const attempts = () => session.requests.filter((path) => path.startsWith('/api/sync')).length;
  const before = attempts();
  fill(document.querySelector('#note-content'), 'Written without a connection, twice');
  await saveNote(session);
  await until(() => expect(attempts()).toBeGreaterThan(before));
  await syncSettled(session.app);
  expect(banner()).toBe(false);
  expect(toasts(document)).not.toMatch(/offline/i);
  expect(visible(status)).toBe(true);

  offline = false;
  await click(status);
  await until(() => expect(label()).toBe('Back online'));
  expect(visible(status)).toBe(false);
  await until(() => expect(label()).toBe('Saved'), 5000);

  // The browser's online signal reconnects too.
  offline = true;
  fill(document.querySelector('#note-content'), 'Offline once more');
  await saveNote(session);
  await until(() => expect(visible(status)).toBe(true));
  offline = false;
  setOffline(session.app, false);
  await until(() => expect(label()).toBe('Back online'));
});

test('unchanged dashboard navigation issues no sync requests', async () => {
  const session = await openApp();
  const {document} = session;
  await newNote(document, 'Navigation traffic probe');
  await saveNote(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await synced(document);
  await session.app.hooks.waitForSyncIdle();

  const before = session.requests.length;
  await click(document.querySelector('.note-item'));
  await until(() => expect(visible(editor(document))).toBe(true));
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await syncSettled(session.app);

  const syncRequests = session.requests
    .slice(before)
    .filter((path) => path.startsWith('/api/sync'));
  expect(syncRequests).toEqual([]);
});

test('offline sign-out keeps pending edits and stays signed out after reload', async () => {
  let offline = false;
  const session = await openApp({
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      return send();
    },
  });
  let {document} = session;
  const title = `Offline sign-out ${Date.now()}`;
  offline = true;
  await newNote(document);
  await renameNote(document, title);
  fill(document.querySelector('#note-content'), 'Pending changes must survive sign-out.');
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await until(() => expect(noteItem(document, title)).toBeDefined());

  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-account'));
  const current = await until(() => {
    const row = [...document.querySelectorAll('#devices-list .pref-row')].find((candidate) =>
      candidate.textContent.includes('This device'),
    );
    expect(row).toBeDefined();
    return row;
  });
  await click(get(current, 'button', /Sign out/));
  await click(document.querySelector('#device-signout-confirm'));
  await until(() => expect(visible(loginScreen(document)), 'login after sign-out').toBe(true));

  ({document} = await session.reload({startupSync: false}));
  await until(() =>
    expect(visible(loginScreen(document)), 'login after offline reload').toBe(true),
  );

  // The offline action cannot revoke the cookie, but it must not auto sign in.
  offline = false;
  expect((await session.fetchImpl('/api/check')).status).toBe(200);
  ({document} = await session.reload({startupSync: false}));
  await until(() => expect(visible(loginScreen(document)), 'login after online reload').toBe(true));

  await fill(document.querySelector('#login-password'), PASSWORD);
  await click(get(document, 'button', 'Sign in'));
  await until(() =>
    expect(visible(loginScreen(document)), 'login hidden after sign-in').toBe(false),
  );
  await until(async () => {
    const notes = await (await session.fetchImpl('/api/notes')).json();
    expect(
      notes.some((note) => note.title === title),
      'uploaded pending note',
    ).toBe(true);
  });
  expect(session.app.window.localStorage.getItem('vylk-local-signout')).toBeNull();
});

test('a replaced encrypted dataset keeps the remembered key until the switch is confirmed', async () => {
  const oldDataset = 'old-dataset';
  const encryptedConfig = {
    mode: 'encrypted',
    vault_id: 'vault-a',
    epoch: 1,
    revision: 7,
    instance_id: oldDataset,
  };
  let replaced = false;
  const session = await openApp({
    intercept: (path, options, send) => {
      if (!replaced) return send();
      if (path === '/api/vault/bootstrap')
        return Response.json({...encryptedConfig, instance_id: 'new-dataset', revision: 8});
      if (path === '/api/check') return Response.json({error: 'unauthorized'}, {status: 401});
      return send();
    },
  });
  // A previous launch unlocked this encrypted vault and remembered its root key.
  await putRecords(session.indexedDB, 'keys', [
    {id: 'dataset-identity', value: oldDataset, initial: true},
    {id: 'bootstrap', value: encryptedConfig},
    {id: 'root', vaultID: 'vault-a', epoch: 1, key: 'remembered-root'},
  ]);
  await putRecords(session.indexedDB, 'state', [
    {key: 'vault-local-format', value: 1, vaultID: 'vault-a', epoch: 1},
    {key: 'serverInstanceID', value: oldDataset},
  ]);

  session.app.window.localStorage.setItem('vylk-image-sites', '["old.test"]');

  replaced = true;
  const reloaded = await session.start(session.app.window.location.href, {startupSync: false});
  const document = reloaded.document;
  const dialog = await until(() => get(document, 'dialog', 'This server has different notes'));
  expect(visible(dialog)).toBe(true);
  // Detection must not forget the key that protects the local data.
  expect(await getRecord(session.indexedDB, 'keys', 'root')).toBeDefined();
  expect((await getRecord(session.indexedDB, 'keys', 'dataset-identity')).value).toBe(oldDataset);

  await click(get(dialog, 'button', 'Keep changes'));
  await until(() => expect(visible(dialog)).toBe(false));
  expect(await getRecord(session.indexedDB, 'keys', 'root')).toBeDefined();

  // Confirming the switch is what forgets the old vault, and signs this device out.
  const confirmed = (await session.start(session.app.window.location.href, {startupSync: false}))
    .document;
  const again = await until(() => get(confirmed, 'dialog', 'This server has different notes'));
  await click(get(again, 'button', 'Clear and switch'));
  await until(async () =>
    expect(await getRecord(session.indexedDB, 'keys', 'root')).toBeUndefined(),
  );
  // The app reloads itself after the switch; jsdom cannot, so reload as the browser would.
  const fresh = (await session.reload({startupSync: false})).document;
  await until(() => expect(visible(loginScreen(fresh))).toBe(true));
  expect(fresh.defaultView.localStorage.getItem('vylk-image-sites')).toBeNull();
});

test('a replaced dataset keeps pending edits until the original data returns', async () => {
  const replacement = await startServer();
  const another = await startServer();
  const replacementDevice = device(replacement);
  const anotherDevice = device(another);
  let route = 'primary';
  let offline = false;
  const session = await openApp({
    intercept: (path, options, send) => {
      if (offline) throw new TypeError('offline');
      if (route === 'primary') return send();
      return (route === 'replacement' ? replacementDevice : anotherDevice)(path, options);
    },
  });
  let {document} = session;
  try {
    await newNote(document, 'Synced before the reset');
    await renameNote(document, 'Synced before reset');
    await saveNote(session);
    const noteID = openNoteID(session);
    await click(document.querySelector('#back-btn'));
    await until(() => expect(visible(dashboard(document))).toBe(true));
    await session.app.hooks.waitForSyncIdle();

    // The same server URL now answers with a different database.
    route = 'replacement';
    document = session.document;
    session.app.window.dispatchEvent(new session.app.window.Event('online'));
    const switchDialog = await until(() =>
      get(document, 'dialog', 'This server has different notes'),
    );
    await click(get(switchDialog, 'button', 'Clear and switch'));
    await until(async () => expect(await storedNote(session.indexedDB, noteID)).toBeUndefined());

    document = (await session.reload({startupSync: false})).document;
    await until(() =>
      expect(visible(loginScreen(document)), 'login on the fresh server').toBe(true),
    );
    await fill(document.querySelector('#login-password'), PASSWORD);
    await click(get(document, 'button', 'Sign in'));
    await until(() => expect(visible(loginScreen(document))).toBe(false));
    await until(() => expect(visible(dashboard(document))).toBe(true));
    expect(document.querySelectorAll('.note-item')).toHaveLength(0);
    await newNote(document, 'Fresh content after the switch');
    await renameNote(document, 'After reset');
    await saveNote(session);
    await click(document.querySelector('#back-btn'));
    await until(() => expect(visible(dashboard(document))).toBe(true));

    // An edit that only exists on this device, then another database replacement.
    offline = true;
    await newNote(document, 'Pending content from the original database');
    await renameNote(document, 'Pending from original database');
    await click(document.querySelector('#back-btn'));
    await until(() => expect(visible(dashboard(document))).toBe(true));
    offline = false;
    route = 'another';
    document = (await session.start(session.app.window.location.href, {startupSync: false}))
      .document;
    const pendingDialog = await until(() =>
      get(document, 'dialog', 'This server has different notes'),
    );
    expect(document.activeElement).toBe(document.querySelector('#dataset-switch-keep'));
    expect(toasts(document)).toContain('This server has different notes');
    await click(get(pendingDialog, 'button', 'Keep changes'));
    await until(() => expect(visible(pendingDialog)).toBe(false));
    expect((await anotherDevice('/api/notes')).status).toBe(401);

    document = (await session.reload({startupSync: false})).document;
    await until(() => expect(visible(document.querySelector('#dataset-switch-modal'))).toBe(true));
    press(document.querySelector('#dataset-switch-keep'), 'Escape');
    await until(() => expect(visible(document.querySelector('#dataset-switch-modal'))).toBe(false));
    expect((await anotherDevice('/api/notes')).status).toBe(401);

    // The original database returns: nothing was lost while the change was unconfirmed.
    route = 'replacement';
    document = (await session.start('http://localhost:8080/', {startupSync: true})).document;
    await until(() => expect(visible(dashboard(document))).toBe(true));
    const restored = await until(() => {
      const found = noteItem(document, 'Pending from original database');
      expect(found).toBeDefined();
      return found;
    });
    expect(visible(restored)).toBe(true);
    await synced(document);
    await until(async () => {
      const notes = await (await replacementDevice('/api/notes')).json();
      expect(notes.some((note) => note.title === 'Pending from original database')).toBe(true);
    });
  } finally {
    await Promise.all([replacement.stop(), another.stop()]);
  }
});

test('a saved note is not downloaded again, and changes from elsewhere still are', async () => {
  let beforePush = null;
  const session = await openApp({
    async intercept(path, options, send) {
      if (path === '/api/sync/push' && beforePush) {
        const run = beforePush;
        beforePush = null;
        await run();
      }
      return send();
    },
  });
  const {app, document, requests} = session;
  const elsewhere = device(server);
  await elsewhere('/api/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({password: PASSWORD}),
  });
  const saveElsewhere = (note) =>
    elsewhere('/api/notes', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({tags: '', base_revision: 0, ...note}),
    });
  await syncSettled(app);
  requests.length = 0;
  const source = await newNote(document, 'First text');
  await saveNote(session);
  await syncSettled(app);
  const id = openNoteID(session);
  const sent = requests.splice(0).filter((path) => path.startsWith('/api/sync'));
  expect(sent.filter((path) => path.startsWith('/api/sync/notes'))).toEqual([]);
  // One pull before the push and none after it.
  expect(sent.at(-1)).toBe('/api/sync/push');
  // The device keeps the time the server gave the save, as every other device shows it.
  const stored = async () => (await session.fetchImpl(`/api/notes/${id}`)).json();
  expect((await storedNote(session.indexedDB, id)).updated_at).toBe((await stored()).updated_at);

  // A note saved elsewhere while this one is on its way is fetched, and this one is not.
  const other = 'elsewhere-note';
  beforePush = () => saveElsewhere({id: other, title: 'Elsewhere', content: 'Other text'});
  fill(source, 'Second text');
  await saveNote(session);
  await until(async () => expect((await stored()).content).toBe('Second text'));
  await syncSettled(app);
  expect((await storedNote(session.indexedDB, other)).content).toBe('Other text');
  expect(requests.filter((path) => path.startsWith('/api/sync/notes'))).toEqual([
    `/api/sync/notes?ids=${other}`,
  ]);

  // The cursor is where the server's is: a later change arrives with nothing lost or repeated.
  requests.length = 0;
  await saveElsewhere({id: other, title: 'Elsewhere', content: 'Newer text', base_revision: 1});
  await app.hooks.syncNow();
  await syncSettled(app);
  expect((await storedNote(session.indexedDB, other)).content).toBe('Newer text');
  expect(requests.filter((path) => path.startsWith('/api/sync/notes'))).toHaveLength(1);
});

test('a reload lists the notes again only when this device holds something else', async () => {
  const answers = [];
  const session = await openApp({
    async intercept(path, options, send) {
      const response = await send();
      if (path === '/api/notes') answers.push(response.status);
      return response;
    },
  });
  await newNote(session.document, 'Kept text');
  await saveNote(session);
  await syncSettled(session.app);
  const id = openNoteID(session);
  await click(session.document.querySelector('#back-btn'));
  await until(() => expect(session.app.window.location.pathname).toBe('/'));
  answers.length = 0;
  await session.reload();
  await syncSettled(session.app);
  expect(answers).toEqual([304]);

  const db = await openDatabase(session.indexedDB);
  await new Promise((resolve) => {
    const transaction = db.transaction(['notes', 'note_meta'], 'readwrite');
    transaction.oncomplete = resolve;
    transaction.objectStore('notes').delete(id);
    transaction.objectStore('note_meta').delete(id);
  });
  db.close();
  await session.reload();
  await syncSettled(session.app);
  expect(answers).toEqual([304, 200]);
  expect((await storedNote(session.indexedDB, id)).content).toBe('Kept text');
});

// Pins a note and edits its second line offline, while another device saves `content`.
async function pinAndEditOffline(content) {
  let offline = false;
  const session = await openApp({
    realMerge: true,
    async intercept(path, options, send) {
      if (offline && path.startsWith('/api/')) throw new TypeError('Failed to fetch');
      return send();
    },
  });
  const {app, document} = session;
  const elsewhere = device(server);
  await elsewhere('/api/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({password: PASSWORD}),
  });
  const title = `Pinned while away ${Date.now()}`;
  const source = await newNote(document, 'one\ntwo\nthree\nfour');
  await renameNote(document, title);
  await saveNote(session);
  await syncSettled(app);
  const id = openNoteID(session);
  const stored = async () => (await session.fetchImpl(`/api/notes/${id}`)).json();
  const {revision} = await stored();

  offline = true;
  await click(document.querySelector('#back-btn'));
  const row = () => noteItem(document, title)?.closest('li');
  await click(() => row()?.querySelector('.note-pin'));
  await until(async () =>
    expect(await storedNote(session.indexedDB, id)).toMatchObject({pinned: true}),
  );
  await click(() => row()?.querySelector('.note-item'));
  await until(() => expect(visible(editor(document))).toBe(true));
  fill(source, 'one\ntwo, here\nthree\nfour');
  await until(async () =>
    expect((await storedNote(session.indexedDB, id)).content).toContain('here'),
  );
  await elsewhere('/api/notes', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      id,
      title,
      tags: '',
      content,
      base_revision: revision,
    }),
  });

  offline = false;
  await app.hooks.syncNow();
  return {document, elsewhere, id, stored};
}

test('a note pinned and edited offline merges with an edit made elsewhere', async () => {
  const {stored} = await pinAndEditOffline('one\ntwo\nthree\nfour, there');
  await until(async () =>
    expect(await stored()).toMatchObject({
      content: 'one\ntwo, here\nthree\nfour, there',
      pinned: true,
    }),
  );
});

test.each([
  ['#conflict-save', 'one\ntwo, here\nthree\nfour'],
  ['#conflict-copy', 'one\ntwo, there\nthree\nfour'],
])('a note pinned offline stays pinned when a conflict ends with %s', async (button, content) => {
  const {document, stored} = await pinAndEditOffline('one\ntwo, there\nthree\nfour');
  await until(() => expect(visible(document.querySelector('#conflict-modal'))).toBe(true));
  if (button === '#conflict-save') fill(document.querySelector('#conflict-note-content'), content);
  await click(document.querySelector(button));
  await until(async () => expect(await stored()).toMatchObject({content, pinned: true}));
});

test('a new device lists notes as they arrive and downloads each once', async () => {
  const elsewhere = device(server);
  await elsewhere('/api/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({password: PASSWORD}),
  });
  // More than one download of 25 notes and more than one page of 100 changes.
  for (let index = 0; index < 101; index++)
    await elsewhere('/api/notes', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        id: `library-${index}`,
        title: `Library ${index}`,
        tags: '',
        content: 'Text',
        base_revision: 0,
      }),
    });
  let batches = 0;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const session = await openApp({
    startupSync: false,
    async intercept(path, options, send) {
      if (path.startsWith('/api/sync/notes') && ++batches === 2) await held;
      return send();
    },
  });
  const {document} = session;
  // The later batches are on their way together, and are listed in their order.
  await until(() => expect(batches).toBe(5));
  await until(() => expect(document.querySelectorAll('.note-item')).toHaveLength(25));
  release();
  await syncSettled(session.app);
  await until(() => expect(document.querySelectorAll('.note-item').length).toBeGreaterThan(100));
  expect(batches).toBe(5);

  session.requests.length = 0;
  await session.reload();
  await syncSettled(session.app);
  // The next load asks only for what is newer, and nothing is.
  const {latestSequence} = await (await elsewhere('/api/sync?since=0&limit=1')).json();
  expect(session.requests.filter((path) => path.startsWith('/api/sync'))).toEqual([
    `/api/sync?since=${latestSequence}&limit=100`,
  ]);
});
