// Preferences > Storage against the real server: the Files dialog and persistent storage.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  openNoteID,
  renameNote,
  saveNote,
  startServer,
  syncSettled,
} from './app-session.js';
import {noteWithFiles, relayXHR} from './asset-helpers.js';
import {click, fill, until, visible} from './user.js';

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
  [...document.querySelectorAll('#files-modal [data-filter]')].map((tab) =>
    tab.textContent.replace(/\s+/g, ' ').trim(),
  );

test('Preferences shows what files use and deletes only unused ones', async () => {
  const storageServer = await startServer({VYLK_ASSET_MAX_SIZE: '1M'});
  try {
    await storageScenario(storageServer);
  } finally {
    await storageServer.stop();
  }
});

async function storageScenario(target) {
  const writer = await openApp({}, target);
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  // With no files there is nothing to manage.
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  await until(() =>
    expect(document.querySelector('#storage-usage-total').textContent).toBe('No files yet'),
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
  expect(document.querySelector('#file-notes-count').textContent).toBe('No note uses this file.');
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
      toast.textContent.startsWith('Deleted Spare.txt. The space frees up in 24 hours.'),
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
      'Kept loose.txt: a note links it now.',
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

test('a device asks once to keep its data, and Preferences says whether the browser agreed', async () => {
  let granted = false;
  let permission = 'prompt';
  const persist = vi.fn(async () => granted);
  const setupWindow = (window) => {
    relayXHR(window);
    const storage = {persisted: async () => granted, persist};
    const permissions = {query: async ({name}) => ({name, state: permission})};
    Object.defineProperty(window.navigator, 'storage', {configurable: true, value: storage});
    Object.defineProperty(window.navigator, 'permissions', {
      configurable: true,
      value: permissions,
    });
  };
  let writer = await openApp({}, server, setupWindow);
  await until(() => expect(persist).toHaveBeenCalledTimes(1));
  writer = await writer.reload();
  // The reloaded page has synced; give a second request the time it would take to arrive.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(persist).toHaveBeenCalledTimes(1);

  const {document} = writer;
  const status = () => document.querySelector('#storage-persist-status').textContent;
  const state = () => document.querySelector('#storage-persist-state');
  const allow = document.querySelector('#storage-persist');
  const openStorage = async () => {
    await click(document.querySelector('#prefs-btn'));
    await click(document.querySelector('#prefs-tab-files'));
  };
  await openStorage();
  const risk =
    'For this device only. The browser may delete unsynced changes and files waiting to upload when space runs low.';
  await until(() => expect(status()).toBe(risk));
  // The status sits in the setting's name; the row's only control is Allow.
  expect(state().closest('strong').textContent.replace(/\s+/g, ' ')).toBe(
    'Persistent storage Not allowed',
  );
  expect(state().classList).toContain('pill--warning');

  // Chrome declines without asking; the refusal is explained, not silent.
  await click(allow);
  await until(() =>
    expect(status()).toBe(
      'The browser declined. Browsers usually allow it for sites you install as an app or use often.',
    ),
  );
  expect(persist).toHaveBeenCalledTimes(2);

  persist.mockImplementation(async () => (granted = true));
  await click(allow);
  await until(() =>
    expect(status()).toBe(
      'For this device only. The browser keeps unsynced changes and files waiting to upload, even when space runs low.',
    ),
  );
  expect(state().textContent).toBe('Allowed');
  expect(state().classList).toContain('pill--success');
  expect(visible(allow)).toBe(false);

  // Blocked in the site's settings, asking again cannot help.
  granted = false;
  permission = 'denied';
  await click(document.querySelector('#prefs-close'));
  await openStorage();
  await until(() => expect(state().textContent).toBe('Blocked'));
  expect(status()).toBe(`Blocked in this browser's site settings. ${risk}`);
  expect(visible(allow)).toBe(false);
});
