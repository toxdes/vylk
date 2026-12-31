// Every file has one menu, which shows the file and what can be done with it.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, startServer} from './app-session.js';
import {paste, relayXHR} from './asset-helpers.js';
import {
  chooseItem,
  chooseView,
  click,
  fill,
  get,
  menuItems,
  openMenu,
  press,
  until,
  visible,
} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

test('a file chip opens a menu to open, download, rename, copy or remove the file', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow: relayXHR,
  });
  const {document} = writer;
  const window = document.defaultView;
  const assets = writer.app.hooks.assets;
  const source = await newNote(document, 'Report:\n');
  source.selectionStart = source.selectionEnd = source.value.length;
  paste(document, source, [new File(['quarterly numbers'], 'q4.txt', {type: 'text/plain'})]);
  await until(() => expect(source.value).toMatch(/\[q4\.txt\]\(\/assets\/[a-z2-7]{26}\)$/));
  const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
  await until(() => expect(assets.info(id)).toMatchObject({state: 'ready', local: false}));
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  const chip = () => rich.querySelector('a.asset-file');
  await until(() => expect(chip()).not.toBeNull());
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
  const menu = () => document.querySelector('.zen-menu:not([hidden])');
  const show = (init = {}) =>
    chip().dispatchEvent(
      new window.MouseEvent('click', {bubbles: true, cancelable: true, ...init}),
    );
  const choose = (label) =>
    click([...menu().querySelectorAll('.menu-item')].find((item) => item.textContent === label));

  // Ctrl-click opens the file without the menu.
  show({ctrlKey: true});
  expect(opened).toHaveBeenCalledWith(chip().href, '_blank', 'noopener');
  expect(menu()).toBeNull();

  show();
  expect(menu().getAttribute('aria-label')).toBe('q4.txt actions');
  expect(menu().querySelector('.zen-menu-header strong').textContent).toBe('q4.txt');
  // Its size and type on one line, the date on the next.
  expect([...menu().querySelectorAll('.zen-menu-header small')].map((e) => e.textContent)).toEqual([
    '17 bytes, TXT',
    expect.stringMatching(/^Added \w.*\d$/),
  ]);
  expect(
    [...menu().querySelectorAll('.menu-item')].map(
      (item) => `${item.textContent}${item.disabled ? ' (off)' : ''}`,
    ),
  ).toEqual(['Open', 'Download', 'Rename', 'Copy link', 'Remove from note']);
  await choose('Open');
  expect(opened).toHaveBeenCalledTimes(2);

  let copied = null;
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: {writeText: async (text) => (copied = text)},
  });
  show();
  await choose('Copy link');
  await until(() => expect(copied).toBe(`${window.location.origin}/assets/${id}`));
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain('Link copied.'),
  );

  // The download carries the file's bytes, not a link that could skip the service worker.
  const made = [];
  window.URL.createObjectURL = (blob) => `blob:made/${made.push(blob)}`;
  window.URL.revokeObjectURL = () => {};
  const saved = [];
  const realClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () {
    if (this.download) saved.push([this.getAttribute('href'), this.download]);
    else realClick.call(this);
  };
  show();
  await choose('Download');
  await until(() => expect(saved).toEqual([['blob:made/1', 'q4.txt']]));
  expect(await made[0].text()).toBe('quarterly numbers');
  window.HTMLAnchorElement.prototype.click = realClick;

  const reading = vi.spyOn(assets, 'read').mockRejectedValue(new Error('offline'));
  show();
  await choose('Download');
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'Could not download q4.txt.',
    ),
  );
  reading.mockRestore();

  // Rename is for the file itself; the note stays as it is.
  show();
  await choose('Rename');
  const name = document.querySelector('#rename-file-name');
  expect(document.activeElement).toBe(name);
  expect(name.value).toBe('q4');
  fill(name, 'Numbers');
  await click(document.querySelector('#rename-file-confirm'));
  await until(() => expect(chip().getAttribute('aria-label')).toBe('Numbers.txt'));

  show();
  await choose('Remove from note');
  expect(chip()).toBeNull();
  await chooseView(document, 'Markdown');
  expect(source.value).toBe('Report:');
});

test('a file that never finished uploading can be replaced or removed, but not opened', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
  });
  const {document} = writer;
  const window = document.defaultView;
  const assets = writer.app.hooks.assets;
  vi.spyOn(assets, 'info').mockImplementation((asked) => ({
    id: asked,
    state: 'abandoned',
    local: false,
    size: 4,
    meta: {name: 'gone.bin'},
    uploaderName: 'Old laptop',
  }));
  await newNote(document, `Draft:\n[gone.bin](/assets/ab3dkq7mzx2vlp5r6yfh4wncte)`);
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.querySelector('a.asset-file')).not.toBeNull());
  rich
    .querySelector('a.asset-file')
    .dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true}));
  const menu = document.querySelector('.zen-menu:not([hidden])');
  expect(menu.querySelector('.zen-menu-header small').textContent).toBe(
    'Upload incomplete on Old laptop',
  );
  expect(
    [...menu.querySelectorAll('.menu-item')]
      .filter((item) => !item.disabled)
      .map((item) => item.textContent),
  ).toEqual(['Replace with a file…', 'Remove from note']);
});

test('Open is offered only for a file the browser can show', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
  });
  const {document} = writer;
  const window = document.defaultView;
  const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
  const info = vi.spyOn(writer.app.hooks.assets, 'info');
  await newNote(document, `[report](/assets/${id})`);
  await chooseView(document, 'Rich');
  const chip = () => document.querySelector('#zen-source-editor a.asset-file');
  await until(() => expect(chip()).not.toBeNull());
  const offered = (name, mime) => {
    info.mockReturnValue({id, state: 'ready', local: false, size: 4, meta: {name, mime}});
    chip().dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true}));
    return [...document.querySelectorAll('.zen-menu:not([hidden]) .menu-item')]
      .map((item) => item.textContent)
      .slice(0, 2);
  };
  expect(offered('report.pdf', 'application/pdf')).toEqual(['Open', 'Download']);
  expect(offered('photos.zip', 'application/zip')).toEqual(['Download', 'Rename']);
});

test('a note that can’t be edited offers nothing that changes its files', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
  });
  const {document} = writer;
  const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
  vi.spyOn(writer.app.hooks.assets, 'info').mockReturnValue({
    id,
    state: 'ready',
    local: false,
    size: 4,
    meta: {name: 'report.pdf', mime: 'application/pdf'},
  });
  await newNote(document, `[report.pdf](/assets/${id})`);
  await until(() => expect(document.querySelector('#preview a.asset-file')).not.toBeNull());
  document.querySelector('#note-title').readOnly = true;
  await click(document.querySelector('#preview a.asset-file'));
  expect(menuItems(document)).toEqual(['Open', 'Download', 'Copy link']);
});

test('a file alone on its line is a row with its size and type; within text it is a chip', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
  });
  const {document} = writer;
  const window = document.defaultView;
  const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
  const link = `[photos.zip](/assets/${id})`;
  const ready = {id, state: 'ready', local: false, size: 3e6, meta: {name: 'photos.zip'}};
  const info = vi.spyOn(writer.app.hooks.assets, 'info').mockReturnValue(ready);
  const source = await newNote(
    document,
    `${link}\n\nBefore\n${link}\n${link}\nAfter\n\nSee ${link}\n${link} here\n\n# ${link}\n\n| a |\n| - |\n| ${link} |`,
  );
  const links = (view) => [...document.querySelectorAll(`${view} a.asset-file`)];
  const rows = (view) => links(view).map((found) => found.classList.contains('is-row'));
  const expected = [true, true, true, false, false, false, false];
  await until(() => expect(rows('#preview')).toEqual(expected));
  expect(links('#preview')[0].dataset.detail).toBe('2.9 MB, ZIP');

  // In a preview the row opens the same menu, and Ctrl-click follows the link.
  const tap = (init) => {
    const event = new window.MouseEvent('click', {bubbles: true, cancelable: true, ...init});
    links('#preview')[1].dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(tap({ctrlKey: true})).toBe(false);
  expect(openMenu(document)).toBeNull();
  links('#preview')[1].getBoundingClientRect = () => ({
    top: 10,
    bottom: 70,
    right: 500,
    height: 60,
  });
  expect(tap()).toBe(true);
  // Under the dots, not under the middle of the row.
  expect(openMenu(document).style.left).toBe('470px');
  expect(openMenu(document).querySelector('small').textContent).toBe('2.9 MB, ZIP');
  expect(menuItems(document)).toEqual(['Download', 'Rename', 'Copy link', 'Remove from note']);

  // The status takes the place of the details while there is one.
  info.mockReturnValue({...ready, state: 'pending', uploaderName: 'Phone'});
  window.VylkAssetView.refresh(document, [id]);
  expect(links('#preview')[0].dataset.detail).toBe('Uploading from Phone');
  info.mockReturnValue(ready);

  await chooseView(document, 'Rich');
  await until(() => expect(rows('#zen-source-editor')).toEqual(expected));
  // Text typed beside a file turns its row into a chip.
  const editor = writer.app.hooks.zenEditor();
  editor.replaceRange(0, 0, 'See ');
  expect(rows('#zen-source-editor')).toEqual([false, ...expected.slice(1)]);
  await chooseView(document, 'Split');
  await until(() => expect(rows('#preview')[0]).toBe(false));
  links('#preview')[0].dispatchEvent(
    new window.MouseEvent('click', {bubbles: true, cancelable: true}),
  );
  await chooseItem(document, 'Remove from note');
  // Only the one it was opened on.
  expect(source.value).toMatch(/^See photos\.zip\n/);
  expect(source.value.split(link)).toHaveLength(expected.length);
});

test('a caption is added, changed and removed from the menu, in Preview and in Rich', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow: relayXHR,
  });
  const {document} = writer;
  const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
  const image = (text) => `![${text}](/assets/${id})`;
  const info = writer.app.hooks.assets.info;
  vi.spyOn(writer.app.hooks.assets, 'info').mockImplementation((asset) =>
    asset === id
      ? {id, state: 'ready', size: 10, meta: {name: 'cat.gif', mime: 'image/gif'}}
      : info(asset),
  );
  const code = `\`${image('cat.gif')}\``;
  // An image from elsewhere, often a badge within text, shows no caption.
  const badge = '![Build passing](https://example.com/badge)';
  const source = await newNote(
    document,
    `${code}\n\n${image('cat.gif')}\n\n${badge} ${image('cat.gif')}`,
  );
  const frames = (view) =>
    [...document.querySelectorAll(`${view} .asset-frame`)].filter((frame) =>
      frame.querySelector('[data-asset-id]'),
    );
  const captions = () =>
    [...document.querySelectorAll('#preview .asset-caption')].map((element) => element.textContent);
  await until(() => expect(frames('#preview')).toHaveLength(2));
  expect(captions()).toEqual([]);
  const dialog = (name) => get(document, 'dialog', name);
  const field = () => get(document, 'textbox', 'Caption');
  const show = (view, index) => click(() => frames(view)[index].querySelector('.asset-more'));

  // Only the picture whose menu was used gets it.
  await show('#preview', 1);
  await chooseItem(document, 'Add caption');
  expect(field().value).toBe('');
  expect(document.activeElement).toBe(field());
  fill(field(), ' My [old] cat ');
  await click(get(dialog('Add caption'), 'button', 'Save caption'));
  const written = image('My \\[old\\] cat');
  expect(source.value).toBe(`${code}\n\n${image('cat.gif')}\n\n${badge} ${written}`);
  await until(() => expect(captions()).toEqual(['My [old] cat']));

  await chooseView(document, 'Rich');
  const rich = '#zen-source-editor';
  await until(() => expect(frames(rich)).toHaveLength(2));
  await show(rich, 1);
  await chooseItem(document, 'Edit caption');
  expect(field().value).toBe('My [old] cat');
  fill(field(), 'Never');
  press(field(), 'Escape');
  expect(visible(document.querySelector('#caption-text'))).toBe(false);
  expect(source.value).toContain(written);

  await show(rich, 0);
  await chooseItem(document, 'Add caption');
  fill(field(), 'First');
  await click(get(dialog('Add caption'), 'button', 'Save caption'));
  const editor = writer.app.hooks.zenEditor();
  expect(editor.value).toBe(`${code}\n\n${image('First')}\n\n${badge} ${written}`);
  expect(document.activeElement).toBe(document.querySelector(rich));

  // An empty caption takes it away again.
  await show(rich, 1);
  await chooseItem(document, 'Edit caption');
  fill(field(), '');
  await click(get(dialog('Edit caption'), 'button', 'Save caption'));
  expect(editor.value).toBe(`${code}\n\n${image('First')}\n\n${badge} ${image('')}`);
  expect(
    [...document.querySelectorAll(`${rich} .zen-md-image-alt`)].map((alt) => alt.textContent),
  ).toEqual(['First', 'Build passing']);
});

test('a player becomes a link and comes back from its menu, in Preview and in Rich', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow: relayXHR,
  });
  const {document} = writer;
  const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
  const {info} = writer.app.hooks.assets;
  const talk = {id, state: 'ready', size: 10, meta: {name: 'talk.mp3', mime: 'audio/mpeg'}};
  const shown = vi
    .spyOn(writer.app.hooks.assets, 'info')
    .mockImplementation((asset) => (asset === id ? talk : info(asset)));
  const player = `![talk.mp3](/assets/${id})`;
  const source = await newNote(document, `Listen to ${player} now\n\n${player}`);
  const menuOf = (view, selector) => click(() => document.querySelector(`${view} ${selector}`));

  await menuOf('#preview', '.media-more');
  await chooseItem(document, 'Show as link');
  expect(source.value).toBe(`Listen to ${player.slice(1)} now\n\n${player}`);
  await menuOf('#preview', 'a.asset-file');
  expect(menuItems(document)).toEqual([
    'Open',
    'Download',
    'Show player',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
  await chooseItem(document, 'Show player');
  expect(source.value).toBe(`Listen to ${player} now\n\n${player}`);

  await chooseView(document, 'Rich');
  const rich = '#zen-source-editor';
  const editor = writer.app.hooks.zenEditor();
  await menuOf(rich, '.media-more');
  await chooseItem(document, 'Show as link');
  expect(editor.value).toBe(`Listen to ${player.slice(1)} now\n\n${player}`);
  expect(document.activeElement).toBe(document.querySelector(rich));
  await menuOf(rich, 'a.asset-file');
  await chooseItem(document, 'Show player');
  expect(editor.value).toBe(`Listen to ${player} now\n\n${player}`);

  // Words of your own stay, and the card of the link brings the player back.
  editor.replaceRange(0, editor.length, `Listen to [my talk](/assets/${id}) now`);
  await until(() => expect(document.querySelector(`${rich} a.is-words`)).not.toBeNull());
  editor.setSelection(13);
  document.dispatchEvent(new document.defaultView.Event('selectionchange'));
  await click(() => get(document.querySelector('#hover-card'), 'button', 'Show player'));
  expect(editor.value).toBe(`Listen to ![my talk](/assets/${id}) now`);

  // Any other file, and one that is deleted, only link.
  for (const other of [
    {...talk, meta: {name: 'q4.pdf', mime: 'application/pdf'}},
    {...talk, deleteAfter: '2030-01-01T00:00:00Z'},
  ]) {
    shown.mockImplementation(() => other);
    expect(document.defaultView.VylkAssetView.showLabel(id)).toBe('');
  }
});

test('New file in the list for links puts a link in the text, also for a sound', async () => {
  const writer = await open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    setupWindow: relayXHR,
  });
  const {document} = writer;
  const window = document.defaultView;
  await newNote(document, 'Listen to  now');
  await chooseView(document, 'Rich');
  const editor = writer.app.hooks.zenEditor();
  editor.setSelection(10);
  const picker = document.querySelector('input[type=file][multiple]');
  const opened = vi.spyOn(picker, 'click').mockImplementation(() => {});
  const ask = (action) =>
    editor.element.dispatchEvent(
      new window.CustomEvent('zen-slash-action', {bubbles: true, detail: {action}}),
    );
  ask('link-file');
  expect(opened).toHaveBeenCalledOnce();
  expect(picker.multiple).toBe(false);
  vi.spyOn(writer.app.hooks.assets, 'addFiles').mockResolvedValue([
    '![talk.mp3](/assets/ab3dkq7mzx2vlp5r6yfh4wncte)',
  ]);
  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: [new File(['x'], 'talk.mp3', {type: 'audio/mpeg'})],
  });
  picker.dispatchEvent(new window.Event('change'));
  await until(() =>
    expect(editor.value).toBe('Listen to [talk.mp3](/assets/ab3dkq7mzx2vlp5r6yfh4wncte) now'),
  );
  ask('attach-files');
  expect(picker.multiple).toBe(true);
});
