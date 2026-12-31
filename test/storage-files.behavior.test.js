// Preferences > Storage against the real server: the Files dialog and persistent storage.
import {createServer} from 'node:http';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  openNoteID,
  openTab,
  renameNote,
  saveNote,
  startServer,
  storedNote,
  syncSettled,
} from './app-session.js';
import {noteWithFiles, relayXHR} from './asset-helpers.js';
import {chooseItem, click, fill, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer({VYLK_ASSET_MAX_SIZE: '1M'});
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (options = {}, target = server, setupWindow = relayXHR) =>
  open(target, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow,
    ...options,
  });

const rows = (document) =>
  [...document.querySelectorAll('#files-table tbody tr')].map((row) =>
    [...row.cells].slice(1, 4).map((cell) => cell.textContent.trim()),
  );
const tabCounts = (document) =>
  [...document.querySelectorAll('#files-modal [data-filter]')]
    .filter(visible)
    .map((tab) => tab.textContent.replace(/\s+/g, ' ').trim());

test('a file is renamed for every note, without changing its extension', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const assets = writer.app.hooks.assets;
  const first = await noteWithFiles(writer, 'First', [
    new File(['numbers'], 'q4.txt', {type: 'text/plain'}),
    new File(['read me'], 'README', {type: 'text/plain'}),
  ]);
  const [file, plain] = first.assets;
  await click(document.querySelector('#back-btn'));
  await newNote(
    document,
    `Read [q4.txt](/assets/${file}) or [the numbers](/assets/${file}), [Read q4.txt](/assets/${file}).`,
  );
  await saveNote(writer);
  await until(() => expect(assets.info(file).notes).toHaveLength(2));
  const preview = document.querySelector('#preview');
  const links = () => [...preview.querySelectorAll('a.asset-file')].map((link) => link.textContent);
  await until(() => expect(links()).toEqual(['q4.txt', 'the numbers', 'Read q4.txt']));

  const at = (id) => document.querySelector(`#rename-file-${id}`);
  const open = async (link) => {
    await click(link);
    await chooseItem(document, 'Rename');
    await until(() => expect(visible(at('modal'))).toBe(true));
  };
  const closed = (modal) => until(() => expect(modal.classList).toContain('hidden'));
  await open(preview.querySelector('a.asset-file'));
  expect(document.activeElement).toBe(at('name'));
  expect([at('name').value, at('extension').textContent]).toEqual(['q4', '.txt']);
  expect(at('copy').textContent.replace(/\s+/g, ' ').trim()).toBe(
    'This file is currently being used in 2 notes. The new name will show up in all of them.',
  );
  // The count lists the notes, over the dialog.
  await click(at('notes'));
  const notes = document.querySelector('#file-notes-modal');
  await until(() => expect(visible(notes)).toBe(true));
  expect(at('modal').hasAttribute('inert')).toBe(true);
  expect(document.querySelectorAll('#file-notes-list li')).toHaveLength(2);
  expect(visible(document.querySelector('#file-notes-rename'))).toBe(false);
  await click(document.querySelector('#file-notes-close'));
  await closed(notes);

  fill(at('name'), '  ');
  expect(at('confirm').disabled).toBe(true);
  // Typing the extension does not repeat it.
  fill(at('name'), 'Annual report.TXT');
  await click(at('confirm'));
  await closed(at('modal'));
  // The link that shows the file's name follows it; the writer's own words stay.
  await until(() => expect(links()).toEqual(['Annual report.txt', 'the numbers', 'Read q4.txt']));
  expect(document.querySelector('#toast-region').textContent).toContain(
    'Renamed to Annual report.txt.',
  );
  // The notes keep their text, and another device gets the name.
  expect(document.querySelector('#note-content').value).toContain('[q4.txt]');
  await syncSettled(writer.app);
  const other = await openApp();
  await until(() => expect(other.app.hooks.assets.info(file)?.meta.name).toBe('Annual report.txt'));

  // A file without an extension can't be given one.
  await click(document.querySelector('#back-btn'));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  await click(document.querySelector('#storage-manage-files'));
  const row = (name) =>
    [...document.querySelectorAll('#files-table tbody tr')].find(
      (entry) => entry.cells[1].textContent.trim() === name,
    );
  await until(() => expect(row('README')).toBeTruthy());
  await click(row('README').querySelector('button.tag'));
  await until(() => expect(visible(notes)).toBe(true));
  await click(document.querySelector('#file-notes-rename'));
  await until(() => expect(visible(at('modal'))).toBe(true));
  expect(visible(at('copy'))).toBe(false);
  fill(at('name'), 'page.html');
  expect(visible(at('error'))).toBe(true);
  expect(at('confirm').disabled).toBe(true);
  at('form').dispatchEvent(new window.Event('submit', {cancelable: true}));
  expect(visible(at('modal'))).toBe(true);
  fill(at('name'), 'Read first');
  expect(visible(at('error'))).toBe(false);
  await click(at('confirm'));
  await until(() =>
    expect(document.querySelector('#file-notes-title').textContent).toBe('Read first'),
  );
  expect(assets.info(plain).meta.name).toBe('Read first');
  await until(() => expect(row('Read first')).toBeTruthy());
});

test('Preferences shows what files use and deletes only unused ones', async () => {
  const storageServer = await startServer({VYLK_ASSET_MAX_SIZE: '1M'});
  try {
    await storageScenario(storageServer, 'Using server storage');
  } finally {
    await storageServer.stop();
  }
});

test('Preferences says when files are in S3', async () => {
  // Keeps no bytes: it answers the start-up check, and uploads of one part each.
  const sizes = new Map();
  const bucket = createServer((request, response) => {
    const {pathname, searchParams} = new URL(request.url, 'http://bucket');
    if (request.method === 'PUT') sizes.set(pathname, request.headers['content-length']);
    const size = sizes.get(pathname);
    const part = size
      ? `<Part><PartNumber>1</PartNumber><ETag>"1"</ETag><Size>${size}</Size></Part>`
      : '';
    request.resume().on('end', () => {
      if (searchParams.has('uploads')) response.end('<Upload><UploadId>1</UploadId></Upload>');
      else if (searchParams.has('uploadId')) response.end(`<Parts>${part}</Parts>`);
      else response.end();
    });
  });
  await new Promise((resolve) => bucket.listen(0, '127.0.0.1', resolve));
  const s3Server = await startServer({
    VYLK_ASSET_MAX_SIZE: '1M',
    VYLK_ASSET_STORE: 's3',
    VYLK_S3_BUCKET: 'notes',
    VYLK_S3_ENDPOINT: `http://127.0.0.1:${bucket.address().port}`,
    VYLK_S3_FORCE_PATH_STYLE: 'true',
    AWS_ACCESS_KEY_ID: 'id',
    AWS_SECRET_ACCESS_KEY: 'secret',
  });
  try {
    await storageScenario(s3Server, 'Using S3');
  } finally {
    await s3Server.stop();
    bucket.close();
  }
});

async function storageScenario(target, place) {
  const writer = await openApp({}, target);
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  // With no files there is nothing to manage.
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  await until(() =>
    expect(document.querySelector('#storage-usage-total').textContent).toBe('No files'),
  );
  expect(document.querySelector('#storage-manage-files').disabled).toBe(true);
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(writer.app.window.location.pathname).toBe('/'));
  const note = await noteWithFiles(writer, 'Files', [
    new File(['kept file'], 'kept.txt', {type: 'text/plain'}),
    new File(['loose'], 'loose.txt', {type: 'text/plain'}),
    new File(['spare'], 'Spare.txt', {type: 'text/plain'}),
  ]);
  const [kept, loose, spare] = note.assets;
  const source = document.querySelector('#note-content');
  fill(source, source.value.replace(/\n\[loose.*/s, ''));
  await renameNote(document, 'Files');
  await saveNote(writer);
  await until(() => {
    expect(assets.info(kept)).toMatchObject({state: 'ready', local: false});
    expect(assets.info(kept).notes).toHaveLength(1);
    expect(assets.info(loose)).toMatchObject({state: 'ready', local: false, notes: []});
    expect(assets.info(spare)).toMatchObject({state: 'ready', local: false, notes: []});
  });

  await click(document.querySelector('#back-btn'));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  expect(document.querySelector('#storage-usage-total').textContent).toBe('19 bytes in 3 files');
  expect(document.querySelector('#storage-manage-files').disabled).toBe(false);
  expect(document.querySelector('#storage-limit').textContent).toBe('Max file size: 1 MB');
  expect(document.querySelector('#storage-meter .meter').getAttribute('aria-label')).toBe(
    'Files 9 bytes, Unused 10 bytes',
  );
  expect(
    [...document.querySelectorAll('#storage-meter .meter-legend li')].map((li) => li.textContent),
  ).toEqual(['Files 9 bytes', 'Unused 10 bytes', place]);

  await click(document.querySelector('#storage-manage-files'));
  await until(() => expect(visible(document.querySelector('#files-table'))).toBe(true));
  expect(tabCounts(document)).toEqual(['All 3', 'Images 0', 'Files 3', 'Unused 2']);
  expect(rows(document)).toContainEqual(['kept.txt', '9 bytes', '1 note']);
  await click(document.querySelector('#files-modal [data-filter="unused"]'));
  expect(
    rows(document)
      .map(([name]) => name)
      .sort(),
  ).toEqual(['Spare.txt', 'loose.txt']);
  fill(document.querySelector('#files-search'), 'sPa');
  expect(rows(document)).toEqual([['Spare.txt', '5 bytes', 'Unused']]);
  fill(document.querySelector('#files-search'), '');
  await click(document.querySelector('#files-modal [data-filter="all"]'));

  // A file's tag lists the notes that use it.
  const rowOf = (name) =>
    [...document.querySelectorAll('#files-table tbody tr')].find(
      (row) => row.cells[1].textContent.trim() === name,
    );
  await click(rowOf('kept.txt').querySelector('button.tag'));
  await until(() =>
    expect(document.querySelector('#file-notes-title').textContent).toBe('kept.txt'),
  );
  expect(
    ['#file-notes-size', '#file-notes-count', '#file-notes-list'].map(
      (selector) => document.querySelector(selector).textContent,
    ),
  ).toEqual(['9 bytes', 'Used in 1 note', 'Files']);
  expect(document.querySelector('#file-notes-added').textContent).toMatch(/^Added .*\d{4} from \S/);
  const openLink = document.querySelector('#file-notes-open');
  expect([openLink.getAttribute('href'), openLink.target]).toEqual([`/assets/${kept}`, '_blank']);
  await click(document.querySelector('#file-notes-close'));
  await until(() =>
    expect(document.querySelector('#file-notes-modal').classList).toContain('hidden'),
  );

  // An unused file's tag opens the same details, with no notes to list.
  await click(rowOf('Spare.txt').querySelector('button.tag'));
  await until(() =>
    expect(document.querySelector('#file-notes-title').textContent).toBe('Spare.txt'),
  );
  expect(document.querySelector('#file-notes-count').textContent).toBe('Not used in any note.');
  expect(visible(document.querySelector('#file-notes-list'))).toBe(false);
  expect(visible(openLink)).toBe(true);
  await click(document.querySelector('#file-notes-close'));
  await until(() =>
    expect(document.querySelector('#file-notes-modal').classList).toContain('hidden'),
  );

  // Columns sort; a second click on one reverses it.
  const sortBy = (label) =>
    click(
      [...document.querySelectorAll('#files-table th button')].find(
        (button) => button.textContent.trim() === label,
      ),
    );
  const names = () => rows(document).map(([name]) => name);
  await sortBy('Name');
  expect(names()).toEqual(['kept.txt', 'loose.txt', 'Spare.txt']);
  await sortBy('Name');
  expect(names()).toEqual(['Spare.txt', 'loose.txt', 'kept.txt']);
  await sortBy('Size');
  expect(names()[0]).toBe('kept.txt');
  expect(
    document.querySelector('#files-table th[aria-sort]').textContent.trim() +
      document.querySelector('#files-table th[aria-sort]').getAttribute('aria-sort'),
  ).toBe('Sizedescending');
  await sortBy('Name');

  // Rows select as in a file manager: a click picks one, Shift adds the run, Ctrl toggles one.
  const pick = (name, keys = {}) =>
    rowOf(name).cells[2].dispatchEvent(
      new document.defaultView.MouseEvent('click', {bubbles: true, ...keys}),
    );
  const ticked = () =>
    [...document.querySelectorAll('#files-table tbody tr')]
      .filter((row) => row.querySelector('input').checked)
      .map((row) => row.cells[1].textContent.trim());
  const all = document.querySelector('#files-table thead input[type="checkbox"]');
  // A file a note uses can't be deleted, so it can't be selected.
  expect(rowOf('kept.txt').querySelector('input').disabled).toBe(true);
  pick('kept.txt');
  expect(ticked()).toEqual([]);
  expect(document.querySelector('#files-delete').disabled).toBe(true);
  pick('loose.txt');
  expect(ticked()).toEqual(['loose.txt']);
  pick('kept.txt', {shiftKey: true});
  pick('Spare.txt', {shiftKey: true});
  expect(ticked()).toEqual(['loose.txt', 'Spare.txt']);
  expect([all.checked, all.indeterminate]).toEqual([true, false]);
  expect(document.querySelector('#files-delete').textContent).toBe('Delete 2 files');
  pick('loose.txt', {ctrlKey: true});
  expect(ticked()).toEqual(['Spare.txt']);
  expect([all.checked, all.indeterminate]).toEqual([false, true]);
  await click(all);
  expect(ticked()).toEqual(['loose.txt', 'Spare.txt']);
  await click(all);
  expect(ticked()).toEqual([]);
  pick('Spare.txt');
  await click(document.querySelector('#files-delete'));
  await until(() => expect(assets.info(spare).deleteAfter).toBeTruthy());
  expect(assets.info(note.assets[0])).not.toBeNull();
  expect(document.querySelector('#toast-region').textContent).not.toContain('kept.txt');
  await until(() => expect(names()).toEqual(['kept.txt', 'loose.txt']));
  // Undo brings a deleted file back.
  const undo = () =>
    [...document.querySelectorAll('#toast-region .toast')].find((toast) =>
      toast.textContent.startsWith('Deleted Spare.txt. Space is freed in 24 hours.'),
    );
  await until(() => expect(undo()).toBeTruthy());
  await click(undo().querySelector('button'));
  await until(() => expect(names()).toEqual(['kept.txt', 'loose.txt', 'Spare.txt']));
  expect(assets.info(spare).deleteAfter).toBe('');
  await assets.remove(spare);
  await until(() => expect(names()).toEqual(['kept.txt', 'loose.txt']));

  // Another device links one of the ticked files just before the delete reaches the server.
  const other = await openApp({}, target);
  const remove = assets.remove;
  let linkedBy = null;
  assets.remove = async (id) => {
    if (id === loose && !linkedBy) {
      await newNote(other.document, `[l](/assets/${loose})`);
      await renameNote(other.document, 'Linked');
      await saveNote(other);
      linkedBy = openNoteID(other);
      await syncSettled(other.app);
      await until(() =>
        expect(document.querySelector(`.note-item[data-id="${linkedBy}"]`)).not.toBeNull(),
      );
    }
    return remove(id);
  };
  // The dialog opens on every file again; the header box ticks each unused one.
  await click(document.querySelector('#files-modal [data-filter="unused"]'));
  await click(document.querySelector('#files-close'));
  await until(() => {
    const {classList} = document.querySelector('#files-modal');
    expect(classList.contains('hidden') && !classList.contains('is-closing')).toBe(true);
  });
  await click(document.querySelector('#storage-manage-files'));
  await until(() => expect(visible(document.querySelector('#files-table'))).toBe(true));
  expect(
    document.querySelector('#files-modal [data-filter="all"]').getAttribute('aria-pressed'),
  ).toBe('true');
  await click(document.querySelector('#files-modal [data-filter="unused"]'));
  await click(document.querySelector('#files-table thead input'));
  expect(
    [...document.querySelectorAll('#files-table tbody input')].map((box) => box.checked),
  ).toEqual([true]);
  expect(document.querySelector('#files-delete').textContent).toBe('Delete 1 file');
  await click(document.querySelector('#files-delete'));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'loose.txt is used in a note and was not deleted.',
    ),
  );
  const {assets: stored} = await json(writer.fetchImpl, '/api/assets');
  expect(stored.find((row) => row.id === spare).delete_after).toBeTruthy();
  expect(stored.find((row) => row.id === loose).delete_after).toBeUndefined();
  expect(stored.find((row) => row.id === loose).notes).toEqual([linkedBy]);
  await click(document.querySelector('#files-modal [data-filter="all"]'));
  await until(() => expect(rowOf('loose.txt').cells[3].textContent).toBe('1 note'));
  await click(rowOf('loose.txt').querySelector('button.tag'));
  await until(() => expect(document.querySelector('#file-notes-list').textContent).toBe('Linked'));

  // The note opens in place of Preferences.
  await click(document.querySelector('#file-notes-list button'));
  await until(() => expect(openNoteID(writer)).toBe(linkedBy));
  await until(() => {
    for (const id of ['#prefs-modal', '#files-modal', '#file-notes-modal'])
      expect(document.querySelector(id).classList).toContain('hidden');
  });
}

test.each([
  ['the server refuses it', (app) => app.hooks.api('/api/check').catch(() => {})],
  ['another tab signs out', (app) => app.hooks.lockRevokedSession(false)],
])('a session that ended because %s leaves no dialog over the sign-in screen', async (_, end) => {
  let ended = false;
  const session = await openApp({
    intercept: (path, _options, send) =>
      ended && path === '/api/check' ? Response.json({error: ''}, {status: 401}) : send(),
  });
  const {app, document} = session;
  await noteWithFiles(session, 'Files', [new File(['kept'], 'kept.txt', {type: 'text/plain'})]);
  await until(() => expect(app.hooks.assets.list()[0]?.state).toBe('ready'));
  await click(document.querySelector('#back-btn'));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  await click(document.querySelector('#storage-manage-files'));
  await click(() => document.querySelector('#files-table button.tag'));
  await until(() => expect(visible(document.querySelector('#file-notes-modal'))).toBe(true));
  ended = true;
  await end(app);
  await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(true));
  await until(() => {
    for (const id of ['#prefs-modal', '#files-modal', '#file-notes-modal'])
      expect(document.querySelector(id).classList).toContain('hidden');
  });
  expect(app.reloads()).toBe(0);
});

// A browser's storage permission: what it grants, and whether it can ask the reader.
function deviceStorage({asks}) {
  const browser = {
    granted: false,
    permission: 'prompt',
    persist: vi.fn(async () => browser.granted),
  };
  browser.setup = (window) => {
    relayXHR(window);
    if (!asks) window.onbeforeinstallprompt = null;
    const storage = {persisted: async () => browser.granted, persist: browser.persist};
    const permissions = {query: async ({name}) => ({name, state: browser.permission})};
    Object.defineProperty(window.navigator, 'storage', {configurable: true, value: storage});
    Object.defineProperty(window.navigator, 'permissions', {
      configurable: true,
      value: permissions,
    });
  };
  return browser;
}

const persistence = ({document}) => ({
  allow: document.querySelector('#storage-persist'),
  read: () =>
    ['state', 'status'].map(
      (part) => document.querySelector(`#storage-persist-${part}`).textContent,
    ),
  async open() {
    await click(document.querySelector('#prefs-btn'));
    await click(document.querySelector('#prefs-tab-files'));
  },
});

const RISK = 'This browser may delete unsynced changes on this device when storage is low.';
const INSTALL = `${RISK} Installing Vylk as an app usually prevents this.`;
const KEPT = 'Unsynced changes stay on this device when storage is low.';

test('a device asks once to keep its data, and Allow asks again where the browser can', async () => {
  const browser = deviceStorage({asks: true});
  const {persist} = browser;
  let writer = await openApp({}, server, browser.setup);
  await until(() => expect(persist).toHaveBeenCalledTimes(1));
  writer = await writer.reload();
  // The reloaded page has synced; give a second request the time it would take to arrive.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(persist).toHaveBeenCalledTimes(1);

  const {open, read, allow} = persistence(writer);
  await open();
  await until(() => expect(read()).toEqual(['Off', RISK]));
  expect(visible(allow)).toBe(true);

  // A refusal is explained, and leaves no button that does nothing.
  await click(allow);
  await until(() => expect(read()).toEqual(['Off', INSTALL]));
  expect(visible(allow)).toBe(false);
  expect(persist).toHaveBeenCalledTimes(2);

  await click(writer.document.querySelector('#prefs-close'));
  await open();
  await until(() => expect(visible(allow)).toBe(true));
  persist.mockImplementation(async () => (browser.granted = true));
  await click(allow);
  await until(() => expect(read()).toEqual(['On', KEPT]));
  expect(visible(allow)).toBe(false);

  // Blocked in the site's settings, asking again cannot help.
  browser.granted = false;
  browser.permission = 'denied';
  await click(writer.document.querySelector('#prefs-close'));
  await open();
  await until(() => expect(read()).toEqual(['Off', `${RISK} Allow storage in the site settings.`]));
  expect(visible(allow)).toBe(false);
});

test('a browser that decides alone is asked on opening, with no Allow button', async () => {
  const browser = deviceStorage({asks: false});
  const writer = await openApp({}, server, browser.setup);
  await until(() => expect(browser.persist).toHaveBeenCalledTimes(1));
  const {open, read, allow} = persistence(writer);
  await open();
  await until(() => expect(read()).toEqual(['Off', INSTALL]));
  expect(visible(allow)).toBe(false);
  // The browser may agree later, once the app is installed.
  browser.persist.mockImplementation(async () => (browser.granted = true));
  await click(writer.document.querySelector('#prefs-close'));
  await open();
  await until(() => expect(read()).toEqual(['On', KEPT]));
  expect(visible(allow)).toBe(false);
});

test('Files leads to the encryption settings while encryption is off', async () => {
  const writer = await openApp();
  await persistence(writer).open();
  await click(writer.document.querySelector('#files-encryption-setup'));
  expect(visible(writer.document.querySelector('#prefs-panel-encryption'))).toBe(true);
});
test('a file that only an unsynced note uses is not offered for deleting', async () => {
  const session = await openApp({
    preferences: {autoSave: false, startView: 'split', interactivePreview: false},
  });
  const {app, document} = session;
  const {
    assets: [first, second],
  } = await noteWithFiles(session, 'Report', [
    new File(['one'], 'one.txt', {type: 'text/plain'}),
    new File(['two'], 'two.txt', {type: 'text/plain'}),
  ]);
  await until(() => {
    for (const id of [first, second])
      expect(app.hooks.assets.info(id)).toMatchObject({state: 'ready', local: false});
  });
  fill(document.querySelector('#note-content'), 'Report');
  await saveNote(session);
  await syncSettled(app);
  await until(() => expect(app.hooks.assets.info(first).notes).toEqual([]));
  await click(document.querySelector('#back-btn'));

  const body = `See [one](/assets/${first})`;
  await newNote(document, body);
  await until(async () => {
    const stored = await storedNote(session.indexedDB, openNoteID(session));
    expect(stored?.content).toBe(body);
  });
  await click(document.querySelector('#back-btn'));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  await click(document.querySelector('#storage-manage-files'));
  const row = (name) =>
    [...document.querySelectorAll('#files-table tbody tr')].find(
      (entry) => entry.cells[1].textContent.trim() === name,
    );
  const state = (name) => [
    row(name).querySelector('input').disabled,
    row(name).cells[3].textContent.trim(),
  ];
  await until(() => expect(state('one.txt')).toEqual([true, '1 note']));
  expect(state('two.txt')).toEqual([false, 'Unused']);

  // A link another tab added since the list was drawn counts too.
  await click(row('two.txt').querySelector('input'));
  const tab = await openTab(session, {realMarked: true, url: 'http://localhost:8080/'});
  const late = `See [two](/assets/${second})`;
  await newNote(tab.window.document, late);
  await until(async () => {
    const stored = await storedNote(session.indexedDB, openNoteID({app: tab}));
    expect(stored?.content).toBe(late);
  });
  await click(document.querySelector('#files-delete'));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'two.txt is used in a note and was not deleted.',
    ),
  );
  expect(state('two.txt')).toEqual([true, '1 note']);
  const {assets: stored} = await json(session.fetchImpl, '/api/assets');
  expect(stored.find(({id}) => id === second).delete_after).toBeUndefined();
});
