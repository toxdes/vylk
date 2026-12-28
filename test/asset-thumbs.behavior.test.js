// Thumbnails against the real server: made on devices, stored beside the file, shown in lists.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {PASSWORD, json, newNote, open, openNoteID, saveNote, startServer} from './app-session.js';
import {fakeImages, paste, pasteAndInsert} from './asset-helpers.js';
import {all, click, fill, until, visible} from './user.js';
import {encryptVault, installVaultPlatform} from './vault-platform.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const vaultHeaders = {'X-Vylk-Vault-Protocol': '1'};
// A 400 × 300 image fits 256 × 192, and the fake canvas writes a JPEG of a hundredth of a
// byte a pixel.
const THUMB_BYTES = 492;

async function openWithImages(target = server, setup = () => {}, thumbnails = false, extra = {}) {
  let urls;
  const session = await open(target, {
    preferences: {startView: 'split', interactivePreview: false, thumbnails, ...extra},
    realMarked: true,
    setupWindow: async (window) => {
      urls = fakeImages(window);
      await setup(window);
    },
  });
  return {session, urls: () => urls};
}

async function pasteImage(session, source, name) {
  const before = new Set(source.value.match(/[a-z2-7]{26}/g));
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(session.document, source, [
    new File(['x'.repeat(4000)], name, {type: 'image/png'}),
  ]);
  const id = await until(() => {
    const found = (source.value.match(/[a-z2-7]{26}/g) || []).find((m) => !before.has(m));
    expect(found).toBeDefined();
    return found;
  });
  await saveNote(session);
  return id;
}

async function assetRow(session, id, headers) {
  const {assets} = await json(session.fetchImpl, '/api/assets', {headers});
  return assets.find((row) => row.id === id);
}

// Files preferences open from Home.
async function openStorage(document) {
  const back = document.querySelector('#back-btn');
  if (visible(back)) await click(back);
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
}

async function turnOnThumbnails(session) {
  await openStorage(session.document);
  const toggle = session.document.querySelector('#pref-thumbnails');
  expect(toggle.checked).toBe(false);
  await click(toggle);
  await until(async () =>
    expect((await json(session.fetchImpl, '/api/prefs')).thumbnails).toBe(true),
  );
  await click(session.document.querySelector('#prefs-close'));
}

// The thumbnails the Files dialog shows, as the blobs behind their URLs.
async function filesThumbs(document, urls) {
  await openStorage(document);
  await click(document.querySelector('#storage-manage-files'));
  const images = await until(() => {
    const found = [...document.querySelectorAll('#files-table tbody .files-name')].filter((cell) =>
      cell.querySelector('img.thumb'),
    );
    expect(found).toHaveLength(2);
    return found;
  });
  return images.map((cell) => urls.get(cell.querySelector('img.thumb').getAttribute('src')));
}

async function jpeg(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {size: bytes.length, signature: [...bytes.subarray(0, 3)]};
}
const thumbJPEG = {size: THUMB_BYTES, signature: [0xff, 0xd8, 0xff]};

test('Thumbnails make a preview of every image, shown in Files and Edit note', async () => {
  const {session: writer, urls} = await openWithImages();
  const {document} = writer;
  const source = await newNote(document, 'Photos');
  const older = await pasteImage(writer, source, 'older.png');
  await until(async () => expect((await assetRow(writer, older))?.state).toBe('ready'));
  expect((await assetRow(writer, older)).thumb).toBeUndefined();

  const noteID = openNoteID(writer);

  // Turning thumbnails on gives images already stored theirs.
  await turnOnThumbnails(writer);
  await until(async () => expect((await assetRow(writer, older)).thumb).toBe(true));

  // A new image's preview comes from the copy this device uploaded, not a download.
  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(openNoteID(writer)).toBe(noteID));
  const newer = await pasteImage(writer, document.querySelector('#note-content'), 'newer.png');
  await until(async () => expect((await assetRow(writer, newer))?.thumb).toBe(true));
  expect(writer.requests).not.toContain(`/api/assets/${newer}`);
  for (const id of [older, newer]) {
    const stored = await writer.fetchImpl(`/api/assets/${id}/thumb`);
    expect(await jpeg(await stored.blob())).toEqual(thumbJPEG);
  }

  const shown = await filesThumbs(document, urls());
  for (const blob of shown) {
    expect(blob.type).toBe('image/jpeg');
    expect(await jpeg(blob)).toEqual(thumbJPEG);
  }
  await click(document.querySelector('#files-close'));
  await click(document.querySelector('#prefs-close'));

  // Edit note puts each image's preview where its icon was.
  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await click(document.querySelector('#note-options-btn'));
  const items = [...document.querySelectorAll('#note-attachments-list li')];
  await until(() =>
    expect(items.map((item) => Boolean(item.querySelector('img.thumb')))).toEqual([true, true]),
  );
  expect(items.some((item) => item.querySelector('svg'))).toBe(false);
});

test('Thumbnails stay off until chosen, then a device makes the missing ones', async () => {
  const {session: writer} = await openWithImages();
  const source = await newNote(writer.document, 'Mixed');
  const image = await pasteImage(writer, source, 'plain.png');
  source.selectionStart = source.selectionEnd = source.value.length;
  paste(writer.document, source, [new File(['notes'], 'notes.txt', {type: 'text/plain'})]);
  await until(() => expect(source.value).toContain('notes.txt'));
  const text = source.value.match(/notes\.txt\]\(\/assets\/([a-z2-7]{26})/)[1];
  await saveNote(writer);
  await until(async () => expect((await assetRow(writer, text))?.state).toBe('ready'));
  await writer.app.hooks.assets.backfillThumbs();
  expect((await assetRow(writer, image)).thumb).toBeUndefined();

  // A device that starts with thumbnails on fills in what is missing; text files get none.
  const {session: reader} = await openWithImages(server, () => {}, true);
  await until(async () => expect((await assetRow(reader, image)).thumb).toBe(true));
  await reader.app.hooks.assets.backfillThumbs();
  expect((await assetRow(reader, text)).thumb).toBeUndefined();
  expect(reader.requests).not.toContain(`/api/assets/${text}`);
  // An image another device adds while this one is open gets its preview too.
  const later = 'tt3dkq7mzx2vlp5r6yfh4wncte';
  await json(writer.fetchImpl, '/api/sync/push', {
    method: 'POST',
    body: {
      device_id: 'device_thumbs',
      operations: [
        {
          client_sequence: 1,
          op_id: 'op-later',
          type: 'asset.create',
          note_id: '__assets__',
          asset: {id: later, size: 3, meta: {name: 'later.png', mime: 'image/png', w: 4, h: 2}},
        },
      ],
    },
  });
  const upload = await writer.fetchImpl(`/api/assets/${later}/upload`, {
    method: 'PATCH',
    headers: {'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream'},
    body: 'png',
  });
  expect(upload.status).toBe(204);
  await until(async () => expect((await assetRow(reader, later))?.thumb).toBe(true));
});

test('in an encrypted vault thumbnails are sealed like the files they preview', async () => {
  const vaultServer = await startServer();
  try {
    const setup = async (window) => {
      await installVaultPlatform(window);
      Object.assign(window, {Blob, Response, TransformStream});
    };
    const opened = await openWithImages(vaultServer, setup);
    let writer = opened.session;
    await encryptVault(writer);
    writer = await writer.reload();
    fill(writer.document.querySelector('#login-password'), PASSWORD);
    await click(writer.document.querySelector('#login-form button[type="submit"]'));
    await until(() => expect(visible(writer.document.querySelector('#dashboard'))).toBe(true));

    const {document} = writer;
    const source = await newNote(document, 'Secret photos');
    const older = await pasteImage(writer, source, 'older.png');
    await until(async () =>
      expect((await assetRow(writer, older, vaultHeaders))?.state).toBe('ready'),
    );
    const noteID = openNoteID(writer);
    await turnOnThumbnails(writer);
    await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
    await until(() => expect(openNoteID(writer)).toBe(noteID));
    const newer = await pasteImage(writer, document.querySelector('#note-content'), 'newer.png');
    for (const id of [older, newer]) {
      await until(async () => expect((await assetRow(writer, id, vaultHeaders))?.thumb).toBe(true));
      const stored = new Uint8Array(
        await (
          await writer.fetchImpl(`/api/assets/${id}/thumb`, {headers: vaultHeaders})
        ).arrayBuffer(),
      );
      expect(new TextDecoder().decode(stored.subarray(0, 8))).toBe('VYLKAST1');
    }

    const shown = await filesThumbs(document, opened.urls());
    for (const blob of shown) expect(await jpeg(blob)).toEqual(thumbJPEG);
  } finally {
    await vaultServer.stop();
  }
});

test('a large image from another device waits for Download, and makes no thumbnail', async () => {
  const {session: reader} = await openWithImages(server, () => {}, true, {
    imageQuality: 'original',
  });
  const big = 'bb3dkq7mzx2vlp5r6yfh4wncte';
  const size = 3 * 1024 * 1024;
  await json(reader.fetchImpl, '/api/sync/push', {
    method: 'POST',
    body: {
      device_id: 'device_camera',
      operations: [
        {
          client_sequence: 1,
          op_id: 'op-big',
          type: 'asset.create',
          note_id: '__assets__',
          asset: {id: big, size, meta: {name: 'big.png', mime: 'image/png', w: 40, h: 30, size}},
        },
      ],
    },
  });
  const {document} = reader;
  const source = await newNote(document, `Trip:\n\n![big](/assets/${big})`);
  const image = () => document.querySelector(`#preview img[data-asset-id="${big}"]`);
  await until(() => expect(image()?.parentElement.dataset.status).toMatch(/^Uploading from /));
  const upload = await reader.fetchImpl(`/api/assets/${big}/upload`, {
    method: 'PATCH',
    headers: {'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream'},
    body: 'x'.repeat(size),
  });
  expect(upload.status).toBe(204);
  const load = () => all(image().parentElement, 'button', 'Download image (3 MB)')[0];
  await until(() => expect(load()?.dataset.text).toBe('Download (3 MB)'));
  expect(image().hasAttribute('src')).toBe(false);
  await reader.app.hooks.assets.backfillThumbs();
  expect((await assetRow(reader, big)).thumb).toBeUndefined();
  expect(reader.requests).not.toContain(`/api/assets/${big}`);

  await click(load());
  expect(image().getAttribute('src')).toBe(`/assets/${big}`);
  expect(load()).toBeUndefined();
  expect(image().parentElement.classList).not.toContain('is-held');

  // A large image added here and a large file of another kind show as they are.
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(document, source, [
    new File(['x'.repeat(size)], 'mine.png', {type: 'image/png'}),
  ]);
  const mine = await until(() => {
    const found = source.value.match(/mine\.png\]\(\/assets\/([a-z2-7]{26})/);
    expect(found).not.toBeNull();
    return found[1];
  });
  await saveNote(reader);
  await until(async () => expect((await assetRow(reader, mine))?.state).toBe('ready'));
  await until(() => expect(reader.app.hooks.assets.info(mine)?.local).toBe(false));
  const own = document.querySelector(`#preview img[data-asset-id="${mine}"]`);
  await until(() => expect(own.parentElement.dataset.status).toBeUndefined());
  expect(own.getAttribute('src')).toBe(`/assets/${mine}`);
});
