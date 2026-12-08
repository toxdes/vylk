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
  const reminder = reloadedDocument.querySelector('#dashboard .unsynced-btn');
  await until(() => expect(visible(reminder)).toBe(true));
  expect(normalized(reminder.textContent)).toBe('1 pending');
  await click(reminder);
  const list = await until(() => get(reloadedDocument, 'dialog', 'Pending changes'));
  expect(list.querySelectorAll('.unsynced-note')).toHaveLength(1);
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
    'changes are saved on this device',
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
  expect(normalized(status.textContent)).toBe('Offline · Retry');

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
    reset_available: true,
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
