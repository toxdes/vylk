// Files attached to notes, against the real server: paste, upload, render on other devices.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  PASSWORD,
  json,
  newNote,
  open,
  openNoteID,
  saveNote,
  startServer,
  syncSettled,
} from './app-session.js';
import {fakeImages, noteWithFiles, paste, pasteAndInsert, relayXHR} from './asset-helpers.js';
import {chooseItem, chooseView, click, fill, menuItems, press, until, visible} from './user.js';
import {
  bootstrap,
  confirmSetup,
  encryptVault,
  installVaultPlatform,
  openEncryptionPreferences,
} from './vault-platform.js';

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

test('a pasted file is linked at the caret, uploads, and opens from every device', async () => {
  const writer = await openApp();
  const source = await newNote(writer.document, 'Report:');
  source.selectionStart = source.selectionEnd = source.value.length;
  // Node's File, as jsdom's Blob cannot be stored in IndexedDB.
  const event = paste(writer.document, source, [
    new File(['%PDF-1.7 tiny'], 'report.pdf', {type: 'application/pdf'}),
  ]);
  expect(event.defaultPrevented).toBe(true);
  await until(() =>
    expect(source.value).toMatch(/^Report:\n\[report\.pdf\]\(\/assets\/[a-z2-7]{26}\)$/),
  );
  const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
  await saveNote(writer);

  await until(async () => {
    const {assets} = await json(writer.fetchImpl, '/api/assets');
    expect(assets).toMatchObject([
      {id, state: 'ready', meta: {name: 'report.pdf', mime: 'application/pdf'}},
    ]);
    expect(assets[0].notes).toHaveLength(1);
  });
  const download = await writer.fetchImpl(`/api/assets/${id}`);
  expect(await download.text()).toBe('%PDF-1.7 tiny');

  // Once uploaded, the link loses its upload status without the note changing.
  await until(() => {
    const link = writer.document.querySelector(`#preview a[href="/assets/${id}"]`);
    expect(link.classList).toContain('asset-file');
    expect(link.target).toBe('_blank');
    expect(link.hasAttribute('title')).toBe(false);
  });
});

test('Attach files in the block menu links the picked files at the caret', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const source = await newNote(document, 'Report:');
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  const line = rich.querySelector('[data-zen-line]');
  window.getSelection().setBaseAndExtent(line.firstChild, 7, line.firstChild, 7);
  rich.dispatchEvent(new window.Event('selectionchange'));
  for (const character of '\n/attach') {
    const event = new window.Event('beforeinput', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'inputType', {
      value: character === '\n' ? 'insertParagraph' : 'insertText',
    });
    Object.defineProperty(event, 'data', {value: character});
    rich.dispatchEvent(event);
  }
  const picker = document.querySelector('input[type=file][multiple]');
  const opened = vi.spyOn(picker, 'click').mockImplementation(() => {});
  rich.dispatchEvent(
    new window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}),
  );
  expect(opened).toHaveBeenCalledOnce();

  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: [new File(['%PDF-1.7 tiny'], 'report.pdf', {type: 'application/pdf'})],
  });
  picker.dispatchEvent(new window.Event('change'));
  await until(() => expect(rich.querySelector('a[href^="/assets/"]')).not.toBeNull());
  await chooseView(document, 'Markdown');
  expect(source.value).toMatch(/^Report:\n\n\[report\.pdf\]\(\/assets\/[a-z2-7]{26}\)$/);
});

test('a file over the server limit is refused before a link is inserted', async () => {
  const writer = await openApp();
  const source = await newNote(writer.document, 'x');
  await until(async () =>
    expect(await json(writer.fetchImpl, '/api/assets')).toMatchObject({max_size: 1 << 20}),
  );
  await writer.app.hooks.assets.refresh();
  paste(writer.document, source, [new File([new Uint8Array((1 << 20) + 1)], 'big.bin')]);
  await until(() =>
    expect(writer.document.querySelector('#toast-region').textContent).toContain(
      'big.bin is larger than 1 MB, the limit on this server.',
    ),
  );
  expect(source.value).toBe('x');
});

test.each([
  ['a photo', 'xy3dkq7mzx2vlp5r6yfh4wncte', 255],
  ['a see-through image', 'xz3dkq7mzx2vlp5r6yfh4wncte', 100],
])('%s uploading elsewhere shows its blurred preview, then itself', async (_, id, alpha) => {
  const uploader = await openApp();
  // A 4x2 ThumbHash from the client encoder, as the uploading device would send it.
  const pixels = Uint8Array.from({length: 4 * 2 * 4}, (_, at) => (at % 4 === 3 ? alpha : 200));
  const thumbhash = uploader.app.window.VylkThumbHash.toBase64(
    uploader.app.window.VylkThumbHash.encode(4, 2, pixels),
  );
  await json(uploader.fetchImpl, '/api/sync/push', {
    method: 'POST',
    body: {
      device_id: `device_${alpha}`,
      operations: [
        {
          client_sequence: 1,
          op_id: `op-${id}`,
          type: 'asset.create',
          note_id: '__assets__',
          asset: {
            id,
            size: 3,
            meta: {name: 'cat.png', mime: 'image/png', w: 640, h: 320, thumbhash},
          },
        },
      ],
    },
  });

  const reader = await openApp();
  await newNote(reader.document, `![cat](/assets/${id})`);
  const image = () => reader.document.querySelector(`#preview img[data-asset-id="${id}"]`);
  await until(() => expect(image()?.getAttribute('src')).toMatch(/^data:image\/png;base64,/));
  expect(image().getAttribute('width')).toBe('640');
  expect(image().getAttribute('height')).toBe('320');
  expect(image().parentElement.dataset.status).toMatch(/^Uploading from /);

  const upload = await uploader.fetchImpl(`/api/assets/${id}/upload`, {
    method: 'PATCH',
    headers: {'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream'},
    body: 'png',
  });
  expect(upload.status).toBe(204);
  await until(() => expect(image().parentElement.dataset.status).toBeUndefined());
  // It is on the server now, but nothing downloads it until asked to.
  expect(image().getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  await click(reader.document.querySelector('#preview .asset-load'));
  expect(image().getAttribute('src')).toBe(`/assets/${id}`);
  // The preview stays behind the image while it loads, unless it would show through.
  const behind = image().style.getPropertyValue('--asset-preview');
  expect(behind.startsWith('url("data:image/png')).toBe(alpha === 255);
});

test('an image or file whose upload never finished can be removed from the note', async () => {
  const uploader = await openApp();
  const id = 'zz3dkq7mzx2vlp5r6yfh4wncte';
  const file = 'yy3dkq7mzx2vlp5r6yfh4wncte';
  await json(uploader.fetchImpl, '/api/sync/push', {
    method: 'POST',
    body: {
      device_id: 'device_gone',
      operations: [
        {
          client_sequence: 1,
          op_id: 'op-abandoned',
          type: 'asset.create',
          note_id: '__assets__',
          asset: {id, size: 3, meta: {name: 'cat.png', mime: 'image/png', w: 64, h: 32}},
        },
        {
          client_sequence: 2,
          op_id: 'op-abandoned-file',
          type: 'asset.create',
          note_id: '__assets__',
          asset: {id: file, size: 3, meta: {name: 'plan.pdf', mime: 'application/pdf'}},
        },
      ],
    },
  });
  // Signing out ends that device's uploads.
  await json(uploader.fetchImpl, '/api/logout', {method: 'POST'});

  const reader = await openApp();
  const {document} = reader;
  const source = await newNote(
    document,
    `Cats:\n\n![cat](/assets/${id})\n\nSee [plan.pdf](/assets/${file}). The end.`,
  );
  const image = () => document.querySelector(`#preview img[data-asset-id="${id}"]`);
  await until(() =>
    expect(image()?.parentElement.dataset.status).toMatch(/^Upload incomplete on /),
  );
  await click(image().parentElement.querySelector('.asset-more'));
  expect(menuItems(document)).toEqual(['Replace with a file…', 'Remove from note']);
  await chooseItem(document, 'Remove from note');
  expect(source.value).toBe(`Cats:\n\n\n\nSee [plan.pdf](/assets/${file}). The end.`);

  // The file's link is dimmed, does not open, and leaves its text behind when removed.
  const link = await until(() => {
    const found = document.querySelector(`#preview a[data-asset-id="${file}"]`);
    expect(found?.classList).toContain('is-waiting');
    return found;
  });
  expect(link.title).toMatch(/^Upload incomplete on /);
  const tap = new document.defaultView.MouseEvent('click', {bubbles: true, cancelable: true});
  link.dispatchEvent(tap);
  expect(tap.defaultPrevented).toBe(true);
  expect(menuItems(document)).toEqual(['Replace with a file…', 'Remove from note']);
  await chooseItem(document, 'Remove from note');
  expect(source.value).toBe('Cats:\n\n\n\nSee plan.pdf. The end.');
  await saveNote(reader);
  await until(async () => {
    const {assets} = await json(reader.fetchImpl, '/api/assets');
    for (const asset of [id, file])
      expect(assets.find((row) => row.id === asset)).toMatchObject({
        state: 'abandoned',
        notes: [],
      });
  });
});

// The page side of the service worker channel: what the app posts, and a way to ask it.
function workerChannel(window) {
  const channel = new window.EventTarget();
  channel.posted = [];
  channel.controller = {postMessage: (message) => channel.posted.push(message)};
  channel.register = async () => null;
  Object.defineProperty(window.navigator, 'serviceWorker', {value: channel, configurable: true});
  channel.requestKeys = () =>
    new Promise((resolve) => {
      const event = new window.MessageEvent('message', {data: {type: 'vylk-asset-keys-request'}});
      Object.defineProperty(event, 'source', {value: {postMessage: resolve}});
      channel.dispatchEvent(event);
      setTimeout(() => resolve(null), 500);
    });
  return channel;
}

const vaultHeaders = {'X-Vylk-Vault-Protocol': '1'};

async function workerReader(session, {fetch = session.fetchImpl} = {}) {
  await import('../internal/web/static/js/core/vault-crypto.js');
  await import('../internal/web/static/js/core/asset-fetch.js');
  await import('../internal/web/static/js/core/asset-reader.js');
  await import('../internal/web/static/js/core/asset-response-policy.js');
  return globalThis.VylkAssetReader.create({
    indexedDB: session.indexedDB,
    // The devices' fetch takes paths; the worker passes page requests on as they are.
    fetch: (input, options) =>
      fetch(typeof input === 'string' ? input : new URL(input.url).pathname, options),
    clients: {matchAll: async () => []},
    origin: 'http://localhost:8080',
    setTimeout,
  });
}

async function openWithWorker(session, channel, id, options) {
  const keys = await channel.requestKeys();
  expect(keys).toMatchObject({type: 'vylk-asset-keys', epoch: 1});
  const reader = await workerReader(session, options);
  reader.receive(keys, {type: 'window', url: 'http://localhost:8080/'});
  return reader.respond(new Request(`http://localhost:8080/assets/${id}`), id);
}

const offline = () => Promise.reject(new TypeError('Failed to fetch'));

test('files open when needed and are not kept on the device', async () => {
  const writer = await openApp();
  const source = await newNote(writer.document, '');
  paste(writer.document, source, [
    new File(['%PDF-1.7 kept'], 'kept.pdf', {type: 'application/pdf'}),
  ]);
  await until(() => expect(source.value).toMatch(/\/assets\/[a-z2-7]{26}\)$/));
  const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
  await saveNote(writer);
  await until(async () => {
    const {assets} = await json(writer.fetchImpl, '/api/assets');
    expect(assets.find((row) => row.id === id)?.state).toBe('ready');
  });
  // Uploaded from this device, the file opens from its local copy until that is gone.
  await writer.app.hooks.assets.clear();
  const request = () => new Request(`http://localhost:8080/assets/${id}`);
  const reader = await workerReader(writer);
  expect(await (await reader.respond(request(), id)).text()).toBe('%PDF-1.7 kept');
  const away = await (await workerReader(writer, {fetch: offline})).respond(request(), id);
  expect(away.status).toBe(503);
  expect(await away.text()).toBe('This file is unavailable offline.');
});

test('in an encrypted vault the server holds only sealed files, which the worker opens', async () => {
  const vaultServer = await startServer();
  try {
    let channel;
    const setupWindow = async (window) => {
      relayXHR(window);
      await installVaultPlatform(window);
      // Sealed files are built in the page; fake IndexedDB stores only Node's Blob.
      Object.assign(window, {Blob, Response, TransformStream});
      channel = workerChannel(window);
    };
    let writer = await openApp({}, vaultServer, setupWindow);
    const shown = async () => {
      const {document} = writer;
      await click(document.querySelector('#prefs-btn'));
      await click(document.querySelector('#prefs-tab-files'));
      const text = ['state', 'status'].map(
        (part) => document.querySelector(`#files-encryption-${part}`).textContent,
      );
      text.push(visible(document.querySelector('#files-encryption-setup')));
      await click(document.querySelector('#prefs-close'));
      await until(() => expect(writer.app.window.location.pathname).toBe('/'));
      return text;
    };
    expect(await shown()).toEqual(['Off', expect.stringContaining('The server can read'), true]);
    await encryptVault(writer);
    writer = await writer.reload();
    fill(writer.document.querySelector('#login-password'), PASSWORD);
    await click(writer.document.querySelector('#login-form button[type="submit"]'));
    await until(() => expect(visible(writer.document.querySelector('#dashboard'))).toBe(true));
    expect(await shown()).toEqual(['On', expect.stringContaining('The server cannot read'), false]);

    const source = await newNote(writer.document, 'Report:');
    source.selectionStart = source.selectionEnd = source.value.length;
    paste(writer.document, source, [
      new File(['%PDF-1.7 secret'], 'report.pdf', {type: 'application/pdf'}),
    ]);
    await until(() => expect(source.value).toMatch(/\/assets\/[a-z2-7]{26}\)$/));
    const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
    await saveNote(writer);

    let listed;
    await until(async () => {
      listed = await json(writer.fetchImpl, '/api/assets', {headers: vaultHeaders});
      expect(listed.assets).toMatchObject([{id, state: 'ready', epoch: 1}]);
    });
    expect(JSON.stringify(listed)).not.toContain('report');
    const stored = new Uint8Array(
      await (await writer.fetchImpl(`/api/assets/${id}`, {headers: vaultHeaders})).arrayBuffer(),
    );
    expect(new TextDecoder().decode(stored.subarray(0, 8))).toBe('VYLKAST1');
    expect(new TextDecoder().decode(stored)).not.toContain('secret');
    expect(writer.app.hooks.assets.info(id).meta).toMatchObject({name: 'report.pdf'});

    // A new name reaches the server sealed, with the rest of the file's details.
    const {meta} = writer.app.hooks.assets.info(id);
    await writer.app.hooks.assets.rename(id, 'summary.pdf');
    await until(async () => {
      const next = await json(writer.fetchImpl, '/api/assets', {headers: vaultHeaders});
      expect(next.sequence).toBeGreaterThan(listed.sequence);
      expect(next.assets[0].meta).not.toEqual(listed.assets[0].meta);
      expect(JSON.stringify(next)).not.toContain('summary');
    });
    await writer.app.hooks.assets.refresh();
    expect(writer.app.hooks.assets.info(id)).toMatchObject({
      local: false,
      meta: {...meta, name: 'summary.pdf'},
    });

    // The page itself opens the file for a download.
    expect(await (await writer.app.hooks.assets.read(id)).text()).toBe('%PDF-1.7 secret');

    // An unlocked tab hands the worker keys, which open the server's copy.
    const opened = await openWithWorker(writer, channel, id);
    expect(await opened.text()).toBe('%PDF-1.7 secret');
    expect(opened.headers.get('Content-Type')).toBe('application/pdf');

    // A revoked session locks the vault and takes the keys back from the worker.
    channel.posted.length = 0;
    await json(writer.fetchImpl, '/api/logout', {method: 'POST'});
    await writer.app.hooks.verifyPeerSession().catch(() => {});
    await until(() => expect(channel.posted).toContainEqual({type: 'vylk-asset-keys-clear'}));
    expect(await channel.requestKeys()).toBeNull();
  } finally {
    await vaultServer.stop();
  }
});

test('turning on encryption waits for uploads, then seals the files already stored', async () => {
  const vaultServer = await startServer();
  try {
    let channel;
    let online = false;
    const setupWindow = async (window) => {
      relayXHR(window);
      // Offline, uploads stay queued on this device.
      window.XMLHttpRequest = class extends window.XMLHttpRequest {
        send(body) {
          return online ? super.send(body) : this.onerror();
        }
      };
      await installVaultPlatform(window);
      // Sealing streams through Node's web streams, which jsdom lacks.
      Object.assign(window, {Blob, Response, TransformStream});
      channel = workerChannel(window);
    };
    let writer = await openApp({}, vaultServer, setupWindow);
    const {document} = writer;
    const source = await newNote(document, 'Report:');
    source.selectionStart = source.selectionEnd = source.value.length;
    paste(document, source, [
      new File(['%PDF-1.7 secret'], 'report.pdf', {type: 'application/pdf'}),
    ]);
    await until(() => expect(source.value).toMatch(/\/assets\/[a-z2-7]{26}\)$/));
    const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
    await saveNote(writer);
    await click(document.querySelector('#back-btn'));

    const progress = [];
    new writer.app.window.MutationObserver(() =>
      progress.push(document.querySelector('#vault-progress').textContent),
    ).observe(document.querySelector('#vault-progress'), {childList: true, characterData: true});
    await openEncryptionPreferences(document);
    fill(document.querySelector('#vault-old-password'), PASSWORD);
    await click(document.querySelector('#vault-setup-continue'));
    await confirmSetup(document);
    await until(() =>
      expect(document.querySelector('#alert-message').textContent).toBe(
        'Finish or cancel 1 upload first.',
      ),
    );
    expect((await bootstrap(writer)).mode).toBe('legacy');

    // Back online, the file uploads unencrypted; starting again seals it.
    await click(document.querySelector('#alert-ok'));
    online = true;
    writer.app.hooks.assets.resume();
    await until(async () => {
      const {assets} = await json(writer.fetchImpl, '/api/assets');
      expect(assets).toMatchObject([{id, state: 'ready', meta: {name: 'report.pdf'}}]);
    });
    await click(document.querySelector('#vault-start'));
    await until(async () => expect((await bootstrap(writer)).mode).toBe('encrypted'));
    expect(progress).toContain('Encrypting file report.pdf… 0%');
    expect(progress).toContain('Encrypting note Untitled… 0%');

    writer = await writer.reload();
    fill(writer.document.querySelector('#login-password'), PASSWORD);
    await click(writer.document.querySelector('#login-form button[type="submit"]'));
    await until(() => expect(writer.app.hooks.assets.info(id)?.meta?.name).toBe('report.pdf'));
    const listed = await json(writer.fetchImpl, '/api/assets', {headers: vaultHeaders});
    expect(listed.assets).toMatchObject([{id, state: 'ready', epoch: 1}]);
    expect(JSON.stringify(listed)).not.toContain('report');
    const stored = new Uint8Array(
      await (await writer.fetchImpl(`/api/assets/${id}`, {headers: vaultHeaders})).arrayBuffer(),
    );
    expect(new TextDecoder().decode(stored.subarray(0, 8))).toBe('VYLKAST1');
    expect(new TextDecoder().decode(stored)).not.toContain('secret');

    expect(await (await openWithWorker(writer, channel, id)).text()).toBe('%PDF-1.7 secret');
  } finally {
    await vaultServer.stop();
  }
});

test('a file link opened while signed out goes back to the file once signed in', async () => {
  const id = 'xy3dkq7mzx2vlp5r6yfh4wncte';
  const session = await openApp({
    url: `http://localhost:8080/assets/${id}`,
    signIn: false,
    startupSync: false,
  });
  const {document, app} = session;
  await until(() => expect(visible(document.querySelector('#login-form'))).toBe(true));
  fill(document.querySelector('#login-password'), PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  // jsdom cannot navigate; the app records the file it is leaving for.
  await until(() =>
    expect(app.window.sessionStorage.getItem('vylk-opened-asset')).toMatch(new RegExp(`^${id} `)),
  );
});

async function openNote(session, noteID) {
  await click(session.document.querySelector('#back-btn'));
  await click(() => session.document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(openNoteID(session)).toBe(noteID));
}

const filesRow = (document) => document.querySelector('#delete-note-files');
async function askToDelete(document) {
  await click(document.querySelector('#note-options-btn'));
  await click(document.querySelector('#delete-btn'));
}

test('deleting a note offers to delete the files only it uses', async () => {
  const writer = await openApp();
  const {document} = writer;
  const a = await noteWithFiles(writer, 'A', [
    new File(['only in A'], 'a.txt', {type: 'text/plain'}),
    new File(['in both'], 'shared.txt', {type: 'text/plain'}),
  ]);
  const [own, shared] = a.assets;
  await click(document.querySelector('#back-btn'));
  await newNote(document, `B [shared](/assets/${shared})`);
  await saveNote(writer);
  await openNote(writer, a.id);
  await until(() => expect(writer.app.hooks.assets.info(shared).notes).toHaveLength(2));

  await askToDelete(document);
  expect(visible(filesRow(document))).toBe(true);
  expect(document.querySelector('#delete-note-files-label').textContent).toBe(
    'Also delete 1 file used only by this note (9 bytes)',
  );
  expect(document.querySelector('#delete-note-files-hint').textContent).toBe(
    '1 file stays because another note uses it.',
  );
  expect(document.querySelector('#delete-note-files-check').checked).toBe(true);
  await click(document.querySelector('#delete-note-confirm'));
  await syncSettled(writer.app);
  await until(async () => {
    const {assets} = await json(writer.fetchImpl, '/api/assets');
    const byID = Object.fromEntries(assets.map((row) => [row.id, row]));
    expect(byID[own].delete_after).toBeTruthy();
    expect(byID[shared].delete_after).toBeUndefined();
    expect(byID[shared].notes).toHaveLength(1);
  });

  // Unticked, the note's own file stays; a note without files never shows the choice.
  const c = await noteWithFiles(writer, 'C', [new File(['keep'], 'c.txt', {type: 'text/plain'})]);
  await openNote(writer, c.id);
  await until(() => expect(writer.app.hooks.assets.info(c.assets[0]).notes).toEqual([c.id]));
  await askToDelete(document);
  await click(document.querySelector('#delete-note-files-check'));
  await click(document.querySelector('#delete-note-confirm'));
  await syncSettled(writer.app);
  await until(async () => {
    const {assets} = await json(writer.fetchImpl, '/api/assets');
    const row = assets.find((asset) => asset.id === c.assets[0]);
    expect(row.notes).toEqual([]);
    expect(row.delete_after).toBeUndefined();
  });
  await newNote(document, 'no files');
  await saveNote(writer);
  await askToDelete(document);
  expect(visible(filesRow(document))).toBe(false);
});

test('Original image quality pastes images without compressing them', async () => {
  const writer = await openApp();
  const {document} = writer;
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  const original = document.querySelector('input[name="pref-image-quality"][value="original"]');
  expect(document.querySelector('input[name="pref-image-quality"]:checked').value).toBe(
    'compressed',
  );
  await click(original);
  await until(async () =>
    expect((await json(writer.fetchImpl, '/api/prefs')).imageQuality).toBe('original'),
  );
  await click(document.querySelector('#prefs-close'));

  const addFiles = vi.spyOn(writer.app.hooks.assets, 'addFiles');
  const source = await newNote(document, '');
  paste(document, source, [new File(['png'], 'shot.png', {type: 'image/png'})]);
  await until(() => expect(source.value).toContain('/assets/'));
  expect(addFiles.mock.calls.map((call) => call[1])).toEqual([{compress: false}]);
});

test('Edit note lists the files the note links, folded away', async () => {
  const writer = await openApp();
  const {document} = writer;
  const note = await noteWithFiles(writer, 'Trip', [
    new File(['plan'], 'plan.txt', {type: 'text/plain'}),
    new File(['tickets!'], 'tickets.pdf', {type: 'application/pdf'}),
  ]);
  const [plan, tickets] = note.assets;
  // Listed as the note links them, not by ID.
  const names = {[plan]: 'plan.txt', [tickets]: 'tickets.pdf'};
  const order = [plan, tickets].sort().reverse();
  fill(
    document.querySelector('#note-content'),
    order.map((id) => `[${names[id]}](/assets/${id})`).join('\n'),
  );
  await saveNote(writer);
  await click(document.querySelector('#back-btn'));
  await newNote(document, `[t](/assets/${tickets})`);
  await saveNote(writer);
  await openNote(writer, note.id);
  await until(() => expect(writer.app.hooks.assets.info(tickets).notes).toHaveLength(2));

  await click(document.querySelector('#note-options-btn'));
  const section = document.querySelector('#note-attachments');
  expect(visible(section)).toBe(true);
  expect(section.open).toBe(false);
  expect(section.querySelector('summary').textContent.trim()).toBe('2 attachments (12 bytes)');
  const items = [...section.querySelectorAll('li')].map((item) => ({
    name: item.querySelector('a').textContent,
    href: item.querySelector('a').getAttribute('href'),
    target: item.querySelector('a').target,
    text: item.textContent,
  }));
  const expected = {
    [plan]: 'plan.txt4 bytes',
    [tickets]: 'tickets.pdfAlso in 1 note8 bytes',
  };
  expect(items).toEqual(
    order.map((id) => ({
      name: names[id],
      href: `/assets/${id}`,
      target: '_blank',
      text: expected[id],
    })),
  );
  await click(document.querySelector('#note-options-cancel'));

  await click(document.querySelector('#back-btn'));
  await newNote(document, 'nothing attached');
  await saveNote(writer);
  await click(document.querySelector('#note-options-btn'));
  expect(visible(document.querySelector('#note-attachments'))).toBe(false);
});

const imagePrefs = {startView: 'split', interactivePreview: false, imageQuality: 'original'};
const editImage = async (document) => {
  const modal = document.querySelector('#image-edit-modal');
  await until(() => expect(modal.classList).toContain('hidden'));
  await click(document.querySelector('#preview .asset-more'));
  await chooseItem(document, 'Edit image…');
  await until(() => expect(modal.classList.value).toBe('modal'));
};
const editState = (document) => ({
  dimensions: document.querySelector('#image-edit-dimensions').textContent,
  compress: document.querySelector('#image-edit-compress-hint').textContent,
  canSave: !document.querySelector('#image-edit-save').disabled,
});

test('an image is cropped, turned and compressed into a new file only this note uses', async () => {
  const writer = await openApp({preferences: imagePrefs}, server, fakeImages);
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const note = await noteWithFiles(writer, 'Photo', [
    new File(['x'.repeat(4000)], 'photo.png', {type: 'image/png'}),
  ]);
  const [original] = note.assets;
  await until(() => {
    expect(assets.info(original)).toMatchObject({state: 'ready', local: false});
    expect(
      document.querySelector('#preview img.asset-image:not(.is-waiting)')?.dataset.assetId,
    ).toBe(original);
  });
  const source = document.querySelector('#note-content');

  // Escape leaves the note as it was.
  await editImage(document);
  expect(editState(document)).toEqual({
    dimensions: '400 × 300 pixels',
    compress: 'Original quality, 3.9 KB.',
    canSave: false,
  });
  press(document.querySelector('#image-edit-alt'), 'Escape');
  await until(() =>
    expect(document.querySelector('#image-edit-modal').classList).toContain('hidden'),
  );

  // Only the caption changed: the same file, new text.
  await editImage(document);
  fill(document.querySelector('#image-edit-alt'), 'The pier');
  expect(editState(document).canSave).toBe(true);
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).toBe(`Photo\n![The pier](/assets/${original})`));

  await editImage(document);
  expect(document.querySelector('#image-edit-alt').value).toBe('The pier');
  await click(document.querySelector('#image-edit-modal input[value="1:1"]'));
  expect(editState(document).dimensions).toBe('300 × 300 pixels');
  press(document.querySelector('#image-edit-crop'), 'ArrowLeft', {shiftKey: true});
  expect(editState(document).dimensions).toBe('292 × 292 pixels');
  await click(document.querySelector('#image-edit-modal input[value="free"]'));
  await click(document.querySelector('#image-edit-rotate'));
  expect(editState(document)).toMatchObject({dimensions: '300 × 400 pixels', canSave: true});
  await click(document.querySelector('#image-edit-modal input[value="16:9"]'));
  expect(editState(document).dimensions).toBe('300 × 169 pixels');
  await click(document.querySelector('input[name="image-edit-quality"][value="compressed"]'));
  await until(() =>
    expect(editState(document).compress).toBe('Saves 3.4 KB (3.9 KB to 507 bytes).'),
  );
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).not.toContain(original));
  const [edited] = [...source.value.matchAll(/\/assets\/([a-z2-7]{26})/g)].map((m) => m[1]);
  expect(source.value).toBe(`Photo\n![The pier](/assets/${edited})`);
  expect(assets.info(edited).meta).toMatchObject({
    name: 'photo.webp',
    mime: 'image/webp',
    w: 300,
    h: 169,
    compressed: true,
  });

  await saveNote(writer);
  await syncSettled(writer.app);
  await until(async () => {
    const {assets: stored} = await json(writer.fetchImpl, '/api/assets');
    const byID = Object.fromEntries(stored.map((row) => [row.id, row]));
    expect(byID[original].notes).toEqual([]);
    expect(byID[edited]).toMatchObject({state: 'ready', notes: [note.id]});
  });
});

test('a photo kept at original quality keeps its details and loses the bytes after it', async () => {
  const writer = await openApp({preferences: imagePrefs}, server, fakeImages);
  const source = await newNote(writer.document, '');
  const text = (value) => [...new TextEncoder().encode(value)];
  const exif = [...text('Exif\0\0II*\0'), 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0];
  const body = [...exif, 0, 0, 0, 0, ...text('GPS 51.5074N')];
  const photo = Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    0,
    body.length + 2,
    ...body,
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0x12,
    0x34,
    0xff,
    0xd9,
    ...text('camera padding'),
  ]);
  await pasteAndInsert(writer.document, source, [
    new File([photo], 'photo.jpg', {type: 'image/jpeg'}),
  ]);
  await until(() => expect(source.value).toMatch(/\/assets\/[a-z2-7]{26}\)$/));
  const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
  await saveNote(writer);
  await until(async () => {
    const {assets} = await json(writer.fetchImpl, '/api/assets');
    expect(assets.find((row) => row.id === id)?.state).toBe('ready');
  });
  const stored = new TextDecoder('latin1').decode(
    await (await writer.fetchImpl(`/api/assets/${id}`)).arrayBuffer(),
  );
  expect(stored).toContain('GPS 51.5074N');
  expect(stored).toContain('Exif\0\0II');
  expect(stored.endsWith('\xff\xd9')).toBe(true);
});

test('GIFs can be removed but not edited, which would lose their animation', async () => {
  const writer = await openApp({preferences: imagePrefs}, server, fakeImages);
  const {document} = writer;
  await noteWithFiles(writer, 'Gif', [new File(['gif'], 'loop.gif', {type: 'image/gif'})]);
  await click(() => document.querySelector('#preview .asset-more'));
  expect(menuItems(document)).toEqual([
    'Open',
    'Download',
    'Add caption',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
});
