// What a note shows when it links a deleted file, and the ways back from there.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, saveNote, startServer, syncSettled} from './app-session.js';
import {fakeImages, noteWithFiles} from './asset-helpers.js';
import {chooseView, click, fill, get, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const openApp = () =>
  open(server, {
    preferences: {startView: 'split', interactivePreview: false, autoSave: false},
    realMarked: true,
    setupWindow: fakeImages,
  });

const GONE = 'zz3dkq7mzx2vlp5r6yfh4wncte';
const photo = () => new File(['x'.repeat(5000)], 'hall.png', {type: 'image/png'});
const report = () => new File(['numbers'], 'q4.txt', {type: 'text/plain'});
const texts = (root) => [...root.querySelectorAll('[data-text]')].map((item) => item.dataset.text);
const menu = (document) => document.querySelector('.zen-menu:not([hidden])');
const choices = (document) =>
  [...menu(document).querySelectorAll('.menu-item')].map((item) => item.textContent);
const choose = (document, label) =>
  click(
    [...menu(document).querySelectorAll('.menu-item')].find((item) => item.textContent === label),
  );

// Answers the next file picker the page opens.
function pickNext(document, file) {
  const {HTMLInputElement, Event} = document.defaultView;
  const real = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type !== 'file') return real.call(this);
    HTMLInputElement.prototype.click = real;
    Object.defineProperty(this, 'files', {value: [file]});
    this.dispatchEvent(new Event('change'));
  };
}

// A saved note whose image and file were unlinked and then deleted, linked again unsaved.
async function relinkDeleted(writer) {
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const note = await noteWithFiles(writer, 'Venue\n', [photo(), report()]);
  const source = document.querySelector('#note-content');
  const linked = source.value;
  for (const id of note.assets)
    await until(() => expect(assets.info(id)).toMatchObject({state: 'ready', local: false}));
  fill(source, 'Venue');
  await saveNote(writer);
  for (const id of note.assets) {
    await until(() => expect(assets.info(id).notes).toEqual([]));
    await assets.remove(id);
  }
  expect(assets.list().filter((file) => note.assets.includes(file.id))).toEqual([]);
  fill(source, linked);
  const [image, file] = note.assets.toSorted((a) =>
    linked.includes(`![hall.webp](/assets/${a})`) ? -1 : 1,
  );
  return {...note, image, file, source};
}

test('a deleted file still in its day can be restored from the note', async () => {
  const writer = await openApp();
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const {image, file, source} = await relinkDeleted(writer);
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelector('.asset-frame.is-deleted')).not.toBeNull());
  const card = preview.querySelector('.asset-notice');
  // Its own actions stand in for the menu.
  expect(preview.querySelector('.asset-more')).toBeNull();
  expect(texts(card)).toEqual([
    'hall.webp was deleted',
    expect.stringMatching(/^Restore available until .*\d.*\.$/),
    'Restore',
    'Remove from note',
  ]);
  expect(card.textContent).toBe('');
  expect(preview.querySelector('.asset-frame img').hasAttribute('src')).toBe(false);

  await click(get(card, 'button', 'Restore'));
  await until(() => expect(assets.info(image).deleteAfter).toBe(''));
  expect(preview.querySelector('.asset-frame').classList).not.toContain('is-deleted');
  expect(preview.querySelector('.asset-notice')).toBeNull();
  expect(preview.querySelector('.asset-frame img').getAttribute('src')).toBe(`/assets/${image}`);

  // The file's chip offers it in a menu, in the preview and in Rich.
  const chip = preview.querySelector('a.asset-file');
  expect(chip.classList).toContain('is-deleted');
  expect(chip.title).toMatch(/^Deleted\. Restore available until /);
  await click(chip);
  expect(choices(document)).toEqual([
    'Restore',
    'Open',
    'Download',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.querySelector('a.asset-file')).not.toBeNull());
  await click(rich.querySelector('a.asset-file'));
  expect(choices(document)).toContain('Rename');
  await choose(document, 'Restore');
  await until(() => expect(assets.info(file).deleteAfter).toBe(''));
  expect(rich.querySelector('a.asset-file').classList).not.toContain('is-deleted');
  expect(source.value).toContain(`/assets/${file}`);
});

test('saving a note that links a deleted file brings the file back', async () => {
  const writer = await openApp();
  const assets = writer.app.hooks.assets;
  const {image, file, id} = await relinkDeleted(writer);
  await saveNote(writer);
  await syncSettled(writer.app);
  for (const asset of [image, file])
    await until(() => expect(assets.info(asset)).toMatchObject({deleteAfter: '', notes: [id]}));
});

test('a restore that comes too late says so', async () => {
  const writer = await openApp();
  const {document} = writer;
  await relinkDeleted(writer);
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.querySelector('.asset-frame.is-deleted')).not.toBeNull());
  vi.spyOn(writer.app.hooks.assets, 'restore').mockRejectedValue(
    Object.assign(new Error('file not found'), {code: 'asset_not_found'}),
  );
  await click(get(preview.querySelector('.asset-notice'), 'button', 'Restore'));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'This file can no longer be restored.',
    ),
  );
});

test('a link to a file that no longer exists can be replaced or removed', async () => {
  const writer = await openApp();
  const {document} = writer;
  const source = await newNote(
    document,
    `![Main hall](/assets/${GONE})\n\n[old.pdf](/assets/${GONE})\n`,
  );
  const preview = document.querySelector('#preview');
  await until(() =>
    expect(texts(preview.querySelector('.asset-frame.is-gone'))).toEqual(['Image deleted']),
  );
  // Its caption names it.
  expect(preview.querySelector('.asset-caption').textContent).toBe('Main hall');
  expect(preview.querySelector('a.asset-file').classList).toContain('is-gone');

  // An image takes the picked image and keeps its text; a file's link takes the new name.
  const frame = preview.querySelector('.asset-frame.is-gone');
  expect(frame.getAttribute('aria-label')).toBe('Main hall (deleted)');
  frame.dispatchEvent(
    new document.defaultView.KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(choices(document)).toEqual(['Replace with a file…', 'Remove from note']);
  pickNext(document, photo());
  await choose(document, 'Replace with a file…');
  await until(() => expect(visible(document.querySelector('#image-edit-modal'))).toBe(true));
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).not.toContain(`![Main hall](/assets/${GONE})`));
  const [, id] = source.value.match(/\/assets\/([a-z2-7]{26})/);
  expect(source.value).toBe(`![Main hall](/assets/${id})\n\n[old.pdf](/assets/${GONE})\n`);

  // The other link to the file is replaced on its own.
  await until(() => expect(preview.querySelectorAll('.is-gone')).toHaveLength(1));
  await click(preview.querySelector('a.asset-file.is-gone'));
  pickNext(document, photo());
  await choose(document, 'Replace with a file…');
  await until(() => expect(visible(document.querySelector('#image-edit-modal'))).toBe(true));
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).not.toContain(GONE));
  expect(source.value).toMatch(
    new RegExp(
      `^!\\[Main hall\\]\\(/assets/${id}\\)\n\n!\\[hall\\.webp\\]\\(/assets/[a-z2-7]{26}\\)\n$`,
    ),
  );

  // Rich: the image and the chip open the same menu.
  fill(source, `![Main hall](/assets/${GONE})\n\n[old.pdf](/assets/${GONE})\n\nEnd`);
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.querySelector('a.asset-file.is-gone')).not.toBeNull());
  expect(texts(rich.querySelector('.asset-frame.is-gone'))).toEqual(['Image deleted']);
  const opened = vi.spyOn(document.defaultView, 'open').mockImplementation(() => null);
  rich.querySelector('a.asset-file').dispatchEvent(
    new document.defaultView.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
    }),
  );
  expect(opened).not.toHaveBeenCalled();
  expect(choices(document)).toEqual(['Replace with a file…', 'Remove from note']);
  await choose(document, 'Remove from note');
  expect(rich.querySelector('a.asset-file')).toBeNull();
  await click(rich.querySelector('.asset-frame.is-gone'));
  await choose(document, 'Remove from note');
  expect(rich.querySelector('.asset-frame')).toBeNull();
  await chooseView(document, 'Markdown');
  expect(source.value).not.toContain('/assets/');
  expect(source.value).toContain('End');
});
