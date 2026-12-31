// New images open in the image editor before they are added; images in a note can be removed.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {json, newNote, open, saveNote, startServer} from './app-session.js';
import {fakeImages, paste, pasteAndInsert} from './asset-helpers.js';
import {pointerEvent} from './frontend-test-context.js';
import {chooseItem, chooseView, click, fill, menuItems, openMenu, press, until} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer({VYLK_ASSET_MAX_SIZE: '1M'});
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (preferences = {}) =>
  open(server, {
    preferences: {
      startView: 'split',
      interactivePreview: false,
      imageQuality: 'compressed',
      ...preferences,
    },
    realMarked: true,
    setupWindow: fakeImages,
  });

const png = (name, size = 4000) => new File(['x'.repeat(size)], name, {type: 'image/png'});
const ids = (value) => [...value.matchAll(/\/assets\/([a-z2-7]{26})/g)].map((match) => match[1]);

function dialog(document) {
  const $ = (selector) => document.querySelector(selector);
  const checked = (name) => $(`input[name="${name}"]:checked`)?.value;
  return {
    modal: $('#image-edit-modal'),
    opened: () =>
      until(() => expect($('#image-edit-modal').classList.contains('hidden')).toBe(false)),
    state: () => ({
      title: $('#image-edit-title').textContent,
      insert: $('#image-edit-save').textContent,
      name: $('#image-edit-name').hidden ? null : $('#image-edit-name').textContent,
      all: $('#image-edit-all').hidden ? null : checked('image-edit-all'),
      quality: checked('image-edit-quality'),
      sameAsAll: !$('#image-edit-quality-all').hidden,
      hint: $('#image-edit-compress-hint').textContent,
      strip: [...$('#image-edit-strip').children].map(
        (button) =>
          `${button.getAttribute('aria-label')}${button.getAttribute('aria-current') ? '*' : ''}`,
      ),
    }),
    quality: (value) => click($(`input[name="image-edit-quality"][value="${value}"]`)),
    all: (value) => click($(`input[name="image-edit-all"][value="${value}"]`)),
    pick: (index) => click($('#image-edit-strip').children[index]),
  };
}

test('a pasted image opens in the editor first, and only Insert adds it', async () => {
  const writer = await openApp();
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const addFiles = vi.spyOn(assets, 'addFiles');
  const editor = dialog(document);
  const source = await newNote(document, 'Pier:');
  source.selectionStart = source.selectionEnd = source.value.length;

  paste(document, source, [png('pier.png')]);
  await editor.opened();
  await until(() =>
    expect(editor.state()).toEqual({
      title: 'Add image',
      insert: 'Insert',
      name: null,
      all: null,
      quality: 'compressed',
      sameAsAll: false,
      hint: 'Saves 2.7 KB (3.9 KB to 1.2 KB).',
      strip: [],
    }),
  );
  // Enter adds the image, also from the caption.
  expect(document.activeElement.id).toBe('image-edit-save');
  await click(document.querySelector('#image-edit-cancel'));
  await until(() => expect(editor.modal.classList).toContain('hidden'));
  expect(source.value).toBe('Pier:');
  expect(addFiles).not.toHaveBeenCalled();

  paste(document, source, [png('pier.png')]);
  await editor.opened();
  await editor.quality('original');
  expect(editor.state().hint).toBe('Original quality, 3.9 KB.');
  fill(document.querySelector('#image-edit-alt'), 'The pier');
  await click(document.querySelector('#image-edit-modal input[value="1:1"]'));
  press(document.querySelector('#image-edit-alt'), 'Enter');
  await until(() =>
    expect(source.value).toMatch(/^Pier:\n!\[The pier\]\(\/assets\/[a-z2-7]{26}\)$/),
  );
  await until(() => expect(editor.modal.classList).toContain('hidden'));
  expect(assets.info(ids(source.value)[0]).meta).toMatchObject({
    name: 'pier.png',
    w: 300,
    h: 300,
    compressed: false,
  });
});

// Holds back the compressed files the dialog asks for until they are let go, in order.
function holdCompression(window) {
  const canvas = window.HTMLCanvasElement.prototype;
  const encode = canvas.toBlob;
  const held = [];
  let count = 0;
  let holding = true;
  canvas.toBlob = function (done, type, ...rest) {
    if (type !== 'image/webp') return encode.call(this, done, type, ...rest);
    count++;
    const go = () => encode.call(this, done, type, ...rest);
    if (holding) held.push(go);
    else go();
  };
  return {
    held,
    count: () => count,
    release() {
      holding = false;
      for (const go of held.splice(0)) go();
    },
  };
}

test('an image is compressed once, by the estimate, and inserted as it was last cropped', async () => {
  const writer = await openApp();
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const editor = dialog(document);
  const source = await newNote(document, 'Once:');
  source.selectionStart = source.selectionEnd = source.value.length;
  const compression = holdCompression(document.defaultView);

  // Insert before the estimate is ready waits for it.
  paste(document, source, [png('once.png')]);
  await editor.opened();
  await until(() => expect(compression.held).toHaveLength(1));
  await editor.quality('original');
  await editor.quality('compressed');
  await click(document.querySelector('#image-edit-save'));
  expect(source.value).toBe('Once:');
  compression.release();
  await until(() => expect(source.value).toContain('/assets/'));
  expect(compression.count()).toBe(1);
  expect(assets.info(ids(source.value)[0]).meta).toMatchObject({w: 400, h: 300, compressed: true});
});

test('a crop made while the size is worked out is the one inserted', async () => {
  const writer = await openApp();
  const {document} = writer;
  const editor = dialog(document);
  const source = await newNote(document, 'Late:');
  source.selectionStart = source.selectionEnd = source.value.length;
  const compression = holdCompression(document.defaultView);

  paste(document, source, [png('late.png')]);
  await editor.opened();
  await until(() => expect(compression.held).toHaveLength(1));
  await editor.quality('original');
  await click(document.querySelector('#image-edit-modal input[value="1:1"]'));
  compression.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await editor.quality('compressed');
  await until(() => expect(editor.state().hint).toContain('to 900 bytes'));
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).toContain('/assets/'));
  expect(writer.app.hooks.assets.info(ids(source.value)[0]).meta).toMatchObject({w: 300, h: 300});
});

test('an image in a note is saved as cropped, from the file made for its size', async () => {
  const writer = await openApp({imageQuality: 'original'});
  const {document} = writer;
  const editor = dialog(document);
  const source = await newNote(document, 'Edit:');
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(document, source, [png('edit.png')]);
  await until(() => expect(source.value).toContain('/assets/'));
  const [before] = ids(source.value);
  await saveNote(writer);
  await until(() =>
    expect(writer.app.hooks.assets.info(before)).toMatchObject({state: 'ready', local: false}),
  );

  await click(() => document.querySelector('#preview .asset-more'));
  await chooseItem(document, 'Edit image…');
  await editor.opened();
  await click(document.querySelector('#image-edit-modal input[value="1:1"]'));
  await editor.quality('compressed');
  await until(() => expect(editor.state().hint).toContain('to 900 bytes'));
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(ids(source.value)[0]).not.toBe(before));
  expect(writer.app.hooks.assets.info(ids(source.value)[0]).meta).toMatchObject({
    w: 300,
    h: 300,
    compressed: true,
  });
});

test('the crop area resizes from its corners and from anywhere along its edges', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const $ = (selector) => document.querySelector(selector);
  const source = await newNote(document, 'Crop:');
  paste(document, source, [png('wide.png')]);
  await dialog(document).opened();
  // The 400 × 300 test image is drawn at its own size.
  $('#image-edit-stage canvas').getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 400,
    height: 300,
  });
  const dimensions = () => $('#image-edit-dimensions').textContent;
  const drag = (handle, clientX, clientY) => {
    const target = $(`#image-edit-crop [data-handle="${handle}"]`);
    target.dispatchEvent(pointerEvent(window, 'pointerdown', {clientX, clientY}));
    target.dispatchEvent(pointerEvent(window, 'pointermove', {clientX, clientY}));
    target.dispatchEvent(pointerEvent(window, 'pointerup', {clientX, clientY}));
  };

  expect(document.querySelectorAll('#image-edit-crop [data-handle]')).toHaveLength(8);
  drag('e', 300, 999);
  expect(dimensions()).toBe('300 × 300 pixels');
  drag('n', 0, 100);
  expect(dimensions()).toBe('300 × 200 pixels');
  drag('w', 100, 0);
  expect(dimensions()).toBe('200 × 200 pixels');
  drag('se', 250, 250);
  expect(dimensions()).toBe('150 × 150 pixels');

  // The area and its size follow the pointer before it lets go.
  const corner = $('#image-edit-crop [data-handle="se"]');
  corner.dispatchEvent(pointerEvent(window, 'pointerdown', {clientX: 250, clientY: 250}));
  corner.dispatchEvent(pointerEvent(window, 'pointermove', {clientX: 260, clientY: 240}));
  await until(() => expect(dimensions()).toBe('160 × 140 pixels'));
  corner.dispatchEvent(pointerEvent(window, 'pointermove', {clientX: 250, clientY: 250}));
  corner.dispatchEvent(pointerEvent(window, 'pointerup', {clientX: 250, clientY: 250}));
  expect(dimensions()).toBe('150 × 150 pixels');

  // With a ratio, an edge grows the other side around the middle.
  await click($('#image-edit-modal input[value="1:1"]'));
  drag('e', 300, 0);
  expect(dimensions()).toBe('250 × 250 pixels');
  drag('s', 0, 300);
  expect(dimensions()).toBe('275 × 275 pixels');
  drag('n', 0, 100);
  expect(dimensions()).toBe('200 × 200 pixels');
});

test('several images share a quality that each can override, and other files keep their place', async () => {
  const writer = await openApp();
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const editor = dialog(document);
  const source = await newNote(document, 'Trip:');
  source.selectionStart = source.selectionEnd = source.value.length;

  paste(document, source, [
    png('a.png'),
    new File(['%PDF-1.7'], 'plan.pdf', {type: 'application/pdf'}),
    png('b.png'),
    png('c.png'),
  ]);
  await editor.opened();
  expect(source.value).toBe('Trip:');
  expect(editor.state()).toMatchObject({
    title: 'Add 3 images',
    insert: 'Insert 3 images',
    name: 'a.png',
    all: 'compressed',
    quality: 'all',
    sameAsAll: true,
    strip: ['a.png*', 'b.png', 'c.png'],
  });

  // Removing one leaves it out; the next image shows.
  await editor.pick(1);
  await click(document.querySelector('#image-edit-remove'));
  expect(editor.state()).toMatchObject({
    title: 'Add 2 images',
    name: 'c.png',
    strip: ['a.png', 'c.png*'],
  });

  // c keeps Original whatever all the images use; a follows them.
  await editor.quality('original');
  await editor.all('original');
  await editor.pick(0);
  expect(editor.state()).toMatchObject({
    name: 'a.png',
    quality: 'all',
    hint: 'Original quality, 3.9 KB.',
  });
  await editor.all('compressed');
  await until(() => expect(editor.state().hint).toBe('Saves 2.7 KB (3.9 KB to 1.2 KB).'));
  await editor.pick(1);
  expect(editor.state()).toMatchObject({quality: 'original', hint: 'Original quality, 3.9 KB.'});

  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(ids(source.value)).toHaveLength(3));
  const [a, , c] = ids(source.value);
  expect(source.value).toMatch(
    /^Trip:\n!\[a\.webp\]\(.*\)\n\[plan\.pdf\]\(.*\)\n!\[c\.png\]\(.*\)$/,
  );
  expect(assets.info(a).meta).toMatchObject({compressed: true});
  expect(assets.info(c).meta).toMatchObject({compressed: false});
});

// Cameras and phones add more after the picture: a motion photo's video, second copies, padding.
test('Original stores the file as it is, with what the camera added after the picture', async () => {
  const text = (value) => [...new TextEncoder().encode(value)];
  const video = [...text('ftypmp42 motion photo video'), 0, 0, 0];
  const files = {
    'motion.jpg': [
      ...[0xff, 0xd8, 0xff, 0xe2, 0, 13, ...text('MPF\0offsets'), 0xff, 0xda, 0, 2, 0x12, 0x34],
      ...[0xff, 0xd9, ...video],
    ],
    'padded.png': [
      0x89,
      ...text('PNG\r\n\x1a\n'),
      0,
      0,
      0,
      0,
      ...text('IEND'),
      0,
      0,
      0,
      0,
      ...video,
    ],
    'padded.webp': [...text('RIFF'), 4, 0, 0, 0, ...text('WEBP'), ...video],
  };
  const writer = await openApp({imageQuality: 'original'});
  const {document} = writer;
  const source = await newNote(document, 'Originals:');
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(
    document,
    source,
    Object.entries(files).map(
      ([name, bytes]) =>
        new File([Uint8Array.from(bytes)], name, {
          type: `image/${name.split('.')[1].replace('jpg', 'jpeg')}`,
        }),
    ),
  );
  await until(() => expect(ids(source.value)).toHaveLength(3));
  await saveNote(writer);
  const stored = ids(source.value);
  for (const [index, [name, bytes]] of Object.entries(files).entries())
    await until(async () => {
      const response = await writer.fetchImpl(`/assets/${stored[index]}`);
      expect(response.status, name).toBe(200);
      expect([...new Uint8Array(await response.arrayBuffer())], name).toEqual(bytes);
    });
});

test('closing the image dialog still adds the other files picked', async () => {
  const writer = await openApp();
  const {document} = writer;
  const editor = dialog(document);
  const source = await newNote(document, 'Trip:');
  source.selectionStart = source.selectionEnd = source.value.length;
  const plan = () => new File(['%PDF-1.7'], 'plan.pdf', {type: 'application/pdf'});
  paste(document, source, [png('a.png'), plan()]);
  await editor.opened();
  await click(document.querySelector('#image-edit-cancel'));
  await until(() =>
    expect(source.value).toMatch(/^Trip:\n\[plan\.pdf\]\(\/assets\/[a-z2-7]{26}\)$/),
  );
});

test('when an image is too large, the ones before it are inserted and it stays to change', async () => {
  const writer = await openApp({imageQuality: 'original'});
  const {document} = writer;
  const editor = dialog(document);
  await until(async () =>
    expect(await json(writer.fetchImpl, '/api/assets')).toMatchObject({max_size: 1 << 20}),
  );
  await writer.app.hooks.assets.refresh();
  const source = await newNote(document, '');

  paste(document, source, [png('small.png'), png('big.png', (1 << 20) + 1)]);
  await editor.opened();
  await click(document.querySelector('#image-edit-save'));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'big.png is larger than 1 MB, the limit on this server.',
    ),
  );
  expect(source.value).toMatch(/^!\[small\.png\]\(\/assets\/[a-z2-7]{26}\)$/);
  expect(editor.modal.classList).not.toContain('hidden');
  expect(editor.state()).toMatchObject({title: 'Add image', insert: 'Insert', strip: []});

  await editor.quality('compressed');
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(ids(source.value)).toHaveLength(2));
});

test('an image in a note is edited and removed from its menu', async () => {
  const writer = await openApp();
  const {document} = writer;
  const source = await newNote(document, 'Shot:');
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(document, source, [png('shot.png')]);
  await until(() => expect(source.value).toContain('/assets/'));
  const [id] = ids(source.value);
  const link = `![shot.webp](/assets/${id})`;
  await saveNote(writer);
  await until(() =>
    expect(writer.app.hooks.assets.info(id)).toMatchObject({state: 'ready', local: false}),
  );

  await click(() => document.querySelector('#preview .asset-more'));
  expect(openMenu(document).querySelector('strong').textContent).toBe('shot.webp');
  expect(menuItems(document)).toEqual([
    'Open',
    'Download',
    'Edit image…',
    'Add caption',
    'Show as link',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
  await chooseItem(document, 'Edit image…');
  await dialog(document).opened();
  await until(() =>
    expect(document.querySelector('#image-edit-title').textContent).toBe('Edit image'),
  );
  // A compressed image cannot go back to its original.
  expect(dialog(document).state()).toMatchObject({
    quality: 'compressed',
    hint: 'Already compressed.',
  });
  expect(
    document.querySelector('input[name="image-edit-quality"][value="original"]').disabled,
  ).toBe(true);
  await click(document.querySelector('#image-edit-remove'));
  expect(source.value).toBe('Shot:\n');
  await until(() => expect(dialog(document).modal.classList).toContain('hidden'));

  // In Rich, Remove takes out the very image, not every copy of it. Opening its menu neither
  // selects the image nor starts to drag it.
  source.value = `${link}\n\nBetween\n\n${link}`;
  source.dispatchEvent(new document.defaultView.Event('input'));
  await chooseView(document, 'Rich');
  const second = await until(() => {
    const buttons = document.querySelectorAll('#zen-source-editor .zen-image .asset-more');
    expect(buttons).toHaveLength(2);
    return buttons[1];
  });
  const pressed = vi.fn();
  for (const type of ['pointerdown', 'mousedown', 'click', 'keydown'])
    document.querySelector('#zen-source-editor').addEventListener(type, pressed);
  second.dispatchEvent(pointerEvent(document.defaultView, 'pointerdown', 0, 0));
  // The browser turns the key into a click; the editor must not take it as typing.
  expect(press(second, 'Enter')).toBe(true);
  await click(second);
  expect(pressed).not.toHaveBeenCalled();
  expect(document.querySelector('.zen-image.is-node-selected')).toBeNull();
  await chooseItem(document, 'Remove from note');
  await chooseView(document, 'Markdown');
  expect(source.value).toBe(`${link}\n\nBetween`);
});

test('editing an image changes that one, not its copies or code', async () => {
  const writer = await openApp();
  const {document} = writer;
  const source = await newNote(document, 'Shot:');
  source.selectionStart = source.selectionEnd = source.value.length;
  await pasteAndInsert(document, source, [png('shot.png')]);
  await until(() => expect(source.value).toContain('/assets/'));
  const [id] = ids(source.value);
  await saveNote(writer);
  await until(() =>
    expect(writer.app.hooks.assets.info(id)).toMatchObject({state: 'ready', local: false}),
  );
  const image = (alt) => `![${alt}](/assets/${id})`;
  const text = (first, second) =>
    `\`${image('Code')}\`\n\n    ${image('Code')}\n\n${first}\n\n${second}\n\nEnd`;
  const edit = async (view, index, change) => {
    await until(() =>
      expect(document.querySelectorAll(`${view} .asset-more`).length).toBeGreaterThan(index),
    );
    await click(document.querySelectorAll(`${view} .asset-more`)[index]);
    await chooseItem(document, 'Edit image…');
    await dialog(document).opened();
    await change();
    await until(() => expect(dialog(document).modal.classList).toContain('hidden'));
  };
  const rename = (alt) => async () => {
    fill(document.querySelector('#image-edit-alt'), alt);
    await click(document.querySelector('#image-edit-save'));
  };
  fill(source, text(image('One'), image('Two')));
  await edit('#preview', 1, rename('2'));
  expect(source.value).toBe(text(image('One'), image('2')));
  await edit('#preview', 0, () => click(document.querySelector('#image-edit-remove')));
  expect(source.value).toBe(text('', image('2')));

  fill(source, text(image('One'), image('Two')).replace(/ {4}.*\n\n/, ''));
  await chooseView(document, 'Rich');
  await edit('#zen-source-editor', 1, rename('2'));
  await edit('#zen-source-editor', 0, () => click(document.querySelector('#image-edit-remove')));
  await chooseView(document, 'Markdown');
  expect(source.value).toBe(`\`${image('Code')}\`\n\n${image('2')}\n\nEnd`);
});

test('in Rich view, an image on its own line drags like its block; a touch still scrolls', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const link = '![pic](/assets/ab3dkq7mzx2vlp5r6yfh4wncte)';
  const source = await newNote(document, `Top\n\nSee ${link}\n\n${link}`);
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.querySelectorAll('.zen-image')).toHaveLength(2));
  // Blocks 40 pixels apart in a 600 pixel high editor.
  const layOut = () => {
    const box = (top, height) => ({
      top,
      bottom: top + height,
      left: 0,
      right: 600,
      width: 600,
      height,
    });
    rich.getBoundingClientRect = () => box(0, 600);
    [...rich.querySelectorAll(':scope > .zen-page > *')].forEach((block, index) => {
      block.getBoundingClientRect = () => box(index * 40, 26);
    });
  };
  const drag = async (target, pointerType = 'mouse') => {
    const at = (type, clientY) =>
      pointerEvent(window, type, {pointerType, button: 0, clientX: 60, clientY});
    target.dispatchEvent(at('pointerdown', 130));
    document.dispatchEvent(at('pointermove', 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    document.dispatchEvent(at('pointerup', 5));
  };
  layOut();
  const [inline, alone] = [...rich.querySelectorAll('.zen-image img')];
  // A finger on the image scrolls the note instead of holding to drag.
  const touch = new window.Event('touchstart', {bubbles: true, cancelable: true});
  alone.dispatchEvent(touch);
  const press = pointerEvent(window, 'pointerdown', {pointerType: 'touch', button: 0});
  alone.dispatchEvent(press);
  expect([touch.defaultPrevented, press.defaultPrevented]).toEqual([false, false]);
  document.dispatchEvent(pointerEvent(window, 'pointercancel', {pointerType: 'touch'}));
  await drag(inline);
  await chooseView(document, 'Markdown');
  expect(source.value).toBe(`Top\n\nSee ${link}\n\n${link}`);

  await chooseView(document, 'Rich');
  layOut();
  await drag(rich.querySelectorAll('.zen-image img')[1]);
  await chooseView(document, 'Markdown');
  expect(source.value).toBe(`${link}\n\nTop\n\nSee ${link}`);
});

test('a file that is too large is left out, and the images after it stay to add', async () => {
  const writer = await openApp({imageQuality: 'original'});
  const {document} = writer;
  const editor = dialog(document);
  await writer.app.hooks.assets.refresh();
  const source = await newNote(document, '');
  const plan = new File([new Uint8Array((1 << 20) + 1)], 'plan.pdf', {type: 'application/pdf'});
  paste(document, source, [png('a.png'), plan, png('b.png')]);
  await editor.opened();
  await click(document.querySelector('#image-edit-save'));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain('plan.pdf is larger'),
  );
  expect(source.value).toMatch(/^!\[a\.png\]\(\S+\)$/);
  await click(document.querySelector('#image-edit-save'));
  await until(() => expect(source.value).toMatch(/^!\[a\.png\]\(\S+\)\n!\[b\.png\]\(\S+\)$/));
  await until(() => expect(editor.modal.classList).toContain('hidden'));
});
