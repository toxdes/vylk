// Thumbnails against the real server: made on devices, stored beside the file, shown in lists.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {json, newNote, open, openNoteID, saveNote, startServer} from './app-session.js';
import {fakeImages, pasteAndInsert} from './asset-helpers.js';
import {all, click, fill, until, visible} from './user.js';
import {VAULT_PASSWORD, encryptVault, installVaultPlatform} from './vault-platform.js';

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

// jsdom draws no pictures, so a test says when one would have loaded.
async function drawn(session, id) {
  const image = await until(() => {
    const found = session.document.querySelector(`#preview img[data-asset-id="${id}"]`);
    expect(found?.getAttribute('src')).toBe(`/assets/${id}`);
    return found;
  });
  image.dispatchEvent(new session.app.window.Event('load'));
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

  await turnOnThumbnails(writer);

  // A new image's preview comes from the copy this device uploaded, not a download.
  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(openNoteID(writer)).toBe(noteID));
  // An image already stored gets one from the picture that the note shows.
  await drawn(writer, older);
  await until(async () => expect((await assetRow(writer, older)).thumb).toBe(true));
  const newer = await pasteImage(writer, document.querySelector('#note-content'), 'newer.png');
  await until(async () => expect((await assetRow(writer, newer))?.thumb).toBe(true));
  expect(writer.requests).not.toContain(`/api/assets/${older}`);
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

test('opening a note downloads no image: it shows the thumbnail with a Download button', async () => {
  const {session: writer} = await openWithImages();
  const source = await newNote(writer.document, 'Mixed');
  const image = await pasteImage(writer, source, 'plain.png');
  await until(async () => expect((await assetRow(writer, image))?.state).toBe('ready'));
  const noteID = openNoteID(writer);

  // Another device with thumbnails on downloads nothing to make the missing one.
  const {session: reader} = await openWithImages(server, () => {}, true);
  await click(() => reader.document.querySelector(`.note-item[data-id="${noteID}"]`));
  const shown = () => reader.document.querySelector(`#preview img[data-asset-id="${image}"]`);
  const load = () => all(shown().parentElement, 'button', /^Download image \(.+\)$/)[0];
  await until(() => expect(load()?.dataset.text).toMatch(/ (KB|bytes)$/));
  expect(shown().getAttribute('src')).not.toBe(`/assets/${image}`);
  await reader.app.hooks.assets.refresh();
  expect((await assetRow(reader, image)).thumb).toBeUndefined();
  expect(reader.requests.filter((path) => path.startsWith(`/api/assets/${image}`))).toEqual([]);

  // The one who asks to see it makes it, for every device.
  await click(load());
  expect(load()).toBeUndefined();
  expect(shown().parentElement.classList).not.toContain('is-held');
  await drawn(reader, image);
  await until(async () => expect((await assetRow(reader, image)).thumb).toBe(true));

  const {session: later, urls: laterURLs} = await openWithImages(server, () => {}, true);
  await click(() => later.document.querySelector(`.note-item[data-id="${noteID}"]`));
  const small = () => later.document.querySelector(`#preview img[data-asset-id="${image}"]`);
  await until(() => expect(small()?.getAttribute('src')).toMatch(/^blob:/));
  expect(await jpeg(laterURLs().get(small().getAttribute('src')))).toEqual(thumbJPEG);
  expect(small().parentElement.classList).toContain('is-held');

  // Turned off, thumbnails show nowhere, even those that exist.
  await openStorage(later.document);
  await click(later.document.querySelector('#pref-thumbnails'));
  await click(later.document.querySelector('#prefs-close'));
  expect(later.app.hooks.assets.info(image).thumb).toBe(false);
  await click(() => later.document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(small()?.getAttribute('src') || '').not.toMatch(/^blob:/));
  expect(small().parentElement.classList).toContain('is-held');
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
    fill(writer.document.querySelector('#login-password'), VAULT_PASSWORD);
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
    await drawn(writer, older);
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
