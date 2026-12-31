// Images on other sites load only once someone asks for them.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, renameNote, saveNote, startServer} from './app-session.js';
import {
  accessibleName,
  chooseItem,
  chooseView,
  click,
  fill,
  menuItems,
  openMenu,
  press,
  until,
  visible,
} from './user.js';
import '../internal/web/static/js/editor/remote-images.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const first = 'https://pictures.test/first.png';
const second = 'https://pictures.test/second.png';
const badge = 'https://badges.test/build.svg';
// The formula makes the preview build this block another way.
const note = `![One](${first})

Build [![passing](${badge})](https://builds.test/) and ![Two](${second}) beside $x^2$

![Own](/icon-192.png)
`;

test('an image whose address cannot load offers nothing and leaves the rest of the note', async () => {
  const {document} = await open(server, {preferences, realMarked: true});
  await newNote(
    document,
    'Before\n\n![Draft](https://)\n\n![Plain](http://plain.test/a.png)\n\nAfter',
  );
  await until(() => expect(document.querySelector('#preview').textContent).toContain('After'));
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(rich.textContent).toMatch(/Before.*After/s));
  expect(document.querySelector('.remote-load')).toBeNull();
});

const preferences = {startView: 'split', interactivePreview: false};
const shownIn = (document, view) =>
  [...document.querySelectorAll(`${view} img[src]`)].map((img) => img.getAttribute('src'));
const waitingIn = (document, view) =>
  [...document.querySelectorAll(`${view} .remote-load`)].map((button) => button.dataset.text);
const line = (document, area = '#editor') => document.querySelector(`${area} .remote-images`);
const lineText = (document, area) => {
  const found = line(document, area);
  return found.hidden ? null : found.querySelector('[role="status"]').textContent;
};
const pictures = 'Image from pictures.test';
const badges = 'Image from badges.test';
const rich = '#zen-source-editor';

async function writeNote(session, text = note) {
  const {document} = session;
  const source = await newNote(document, text);
  await until(() => expect(lineText(document)).toMatch(/hidden\.$/));
  return source;
}

const pick = async (document, name) => {
  await click(document.querySelector('#editor .remote-images [aria-haspopup="menu"]'));
  await chooseItem(document, name);
};

test('images on other sites stay hidden until they are loaded for this visit', async () => {
  let session = await open(server, {preferences, realMarked: true});
  let {document} = session;
  const source = await writeNote(session);
  const shown = (view) => shownIn(document, view);
  const waiting = (view) => waitingIn(document, view);
  expect(waiting('#preview')).toEqual([pictures, badges, pictures]);
  expect(shown('#preview')).toEqual(['/icon-192.png']);
  expect(lineText(document)).toBe('3 images from other sites are hidden.');

  await chooseView(document, 'Markdown');
  await until(() => expect(lineText(document)).toBeNull());
  await chooseView(document, 'Rich');
  await until(() => expect(waiting(rich)).toEqual([pictures, badges, pictures]));
  await until(() => expect(lineText(document)).toBe('3 images from other sites are hidden.'));
  expect(shown(rich)).toEqual(['/icon-192.png']);

  // A press on one is not a press on the text, and does what the line's button does.
  const button = document.querySelector(`${rich} .remote-load`);
  const seen = vi.fn();
  document.querySelector(rich).addEventListener('mousedown', seen);
  button.dispatchEvent(
    new document.defaultView.MouseEvent('mousedown', {bubbles: true, cancelable: true}),
  );
  expect(seen).not.toHaveBeenCalled();
  await click(button);
  expect(document.querySelector(`${rich} .is-selected`)).toBeNull();
  for (const view of [rich, '#preview']) {
    expect(shown(view)).toEqual([first, badge, second, '/icon-192.png']);
    expect(waiting(view)).toEqual([]);
  }
  await until(() => expect(lineText(document)).toBeNull());
  expect(document.querySelectorAll('#preview .asset-frame')).toHaveLength(0);
  expect(source.value).toBe(note);
  expect(document.defaultView.localStorage.getItem('vylk-image-sites')).toBeNull();

  // A site that was not in the note when it was loaded still waits.
  await chooseView(document, 'Split');
  fill(source, `![New](https://new.test/a.png)\n\n${note}`);
  await until(() => expect(lineText(document)).toBe('1 image from another site is hidden.'));
  expect(waiting('#preview')).toEqual(['Image from new.test']);
  fill(source, note);
  await until(() => expect(lineText(document)).toBeNull());
  await saveNote(session);

  // Leaving the note hides them again.
  await click(document.querySelector('#back-btn'));
  await click(() => document.querySelector('.note-item'));
  await until(() => expect(lineText(document)).toBe('3 images from other sites are hidden.'));
  session = await session.reload();
  document = session.document;
  await until(() => expect(document.querySelector('#preview img, .note-item')).not.toBeNull());
  if (!document.querySelector('#preview img')) await click(document.querySelector('.note-item'));
  await until(() => expect(lineText(document)).toBe('3 images from other sites are hidden.'));
});

test('a hidden image within a link does not follow it', async () => {
  const session = await open(server, {preferences, realMarked: true});
  const {document} = session;
  await writeNote(session);
  const link = vi.spyOn(document.defaultView, 'open').mockImplementation(() => null);
  const followed = vi.fn((event) => event.preventDefault());
  document.querySelector('#preview').addEventListener('click', followed);
  const follow = new document.defaultView.MouseEvent('click', {bubbles: true, cancelable: true});
  document.querySelector('#preview a .remote-load').dispatchEvent(follow);
  expect(follow.defaultPrevented).toBe(true);
  expect(followed).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(waitingIn(document, '#preview')).toEqual([]);
});

test('the menu allows one site or all of them for good, on this device', async () => {
  let session = await open(server, {preferences, realMarked: true});
  let {document} = session;
  await writeNote(session);
  const more = document.querySelector('#editor .remote-images [aria-haspopup="menu"]');
  await click(more);
  const names = [...openMenu(document).querySelectorAll('[role="menuitem"]')].map(accessibleName);
  expect(names).toEqual([
    'Load this time',
    'Always allow pictures.test',
    'Always allow badges.test',
    'Always allow both sites',
    'Manage allowed sites…',
  ]);
  await chooseItem(document, 'Always allow badges.test');
  await until(() => expect(lineText(document)).toBe('2 images from another site are hidden.'));
  // The keyboard stays where it was while images remain.
  expect(document.activeElement).toBe(more);
  await click(more);
  expect(menuItems(document)).toEqual([
    'Load this time',
    'Always allow pictures.test',
    'Manage allowed sites…',
  ]);
  await chooseItem(document, 'Load this time');
  await until(() => expect(lineText(document)).toBeNull());
  expect(document.activeElement).toBe(document.querySelector('#preview'));
  await saveNote(session);

  session = await session.reload();
  document = session.document;
  await until(() => expect(document.querySelector('#preview img, .note-item')).not.toBeNull());
  if (!document.querySelector('#preview img')) await click(document.querySelector('.note-item'));
  await until(() => expect(waitingIn(document, '#preview')).toEqual([pictures, pictures]));
  expect(shownIn(document, '#preview')).toEqual([badge, '/icon-192.png']);
});

test('the menu allows every site in the note at once', async () => {
  const session = await open(server, {preferences, realMarked: true});
  const {document} = session;
  await writeNote(session);
  await pick(document, 'Always allow both sites');
  await until(() => expect(lineText(document)).toBeNull());
  expect(document.querySelector('#pref-image-sites-summary').textContent).toBe(
    'Hidden until you load them. 2 sites always allowed.',
  );
});

test('Manage keeps the list of allowed sites, or allows them all', async () => {
  const session = await open(server, {preferences, realMarked: true});
  const {document} = session;
  const $ = (selector) => document.querySelector(selector);
  await writeNote(session);
  await pick(document, 'Always allow pictures.test');
  await pick(document, 'Manage allowed sites…');
  await until(() => expect(visible($('#image-sites-modal'))).toBe(true));
  const listed = () => [...$('#image-sites-list').children].map((row) => row.textContent);
  expect(listed()).toEqual(['pictures.test']);
  const add = async (text) => {
    fill($('#image-sites-name'), text);
    await click($('#image-sites-form button[type="submit"]'));
  };
  await add('not a site');
  expect(visible($('#image-sites-error'))).toBe(true);
  expect(listed()).toEqual(['pictures.test']);
  await add('https://Badges.test/build.svg');
  await add('*.example.com');
  await add('pictures.test');
  expect(visible($('#image-sites-error'))).toBe(false);
  expect(listed()).toEqual(['pictures.test', 'badges.test', 'example.com and its subdomains']);
  await until(() => expect(lineText(document)).toBeNull());
  expect($('#pref-image-sites-summary').textContent).toBe(
    'Hidden until you load them. 3 sites always allowed.',
  );
  await click($('#image-sites-list button[aria-label="Remove badges.test"]'));
  expect(listed()).toEqual(['pictures.test', 'example.com and its subdomains']);

  const from = (site) => `![New](https://${site}/a.png)\n\n`;
  fill($('#note-content'), ['example.com', 'a.example.com', 'an-example.com'].map(from).join(''));
  await until(() => expect(lineText(document)).toBe('1 image from another site is hidden.'));
  expect(waitingIn(document, '#preview')).toEqual(['Image from an-example.com']);
  await click($('input[name="image-sites-policy"][value="always"]'));
  await until(() => expect(lineText(document)).toBeNull());
  expect(visible($('#image-sites-allowed'))).toBe(false);
  expect($('#pref-image-sites-summary').textContent).toBe('Always load.');
  await click($('#image-sites-done'));
  await until(() => expect(visible($('#image-sites-modal'))).toBe(false));
});

test('going straight to another note hides its images again', async () => {
  const session = await open(server, {
    preferences: {...preferences, homeDefaultLayout: 'split'},
    realMarked: true,
  });
  const {document} = session;
  const hidden = '3 images from other sites are hidden.';
  const load = (area) => click(line(document, area).querySelector('button'));
  await writeNote(session);
  await renameNote(document, 'Pictures');
  await saveNote(session);
  await click(document.querySelector('#back-btn'));
  await writeNote(session, `[[Pictures]]\n\n${note}`);
  await renameNote(document, 'Links');
  await saveNote(session);

  await load();
  await until(() => expect(lineText(document)).toBeNull());
  await click(document.querySelector('#preview .wiki-link, #preview [data-note-id]'));
  await until(() => expect(lineText(document)).toBe(hidden));

  await load();
  await until(() => expect(lineText(document)).toBeNull());
  press(document.body, 'e', {ctrlKey: true});
  press(document.body, 'n');
  await until(() => expect(visible(document.querySelector('#shortcut-confirm-modal'))).toBe(true));
  await click(document.querySelector('#shortcut-confirm-continue'));
  await until(() => expect(document.querySelector('#note-content').value).toBe(''));
  fill(document.querySelector('#note-content'), note);
  await until(() => expect(lineText(document)).toBe(hidden));
});

test('the reader beside the list has the same line, for its own note', async () => {
  const session = await open(server, {
    preferences: {...preferences, homeDefaultLayout: 'split'},
    realMarked: true,
  });
  const {document} = session;
  const reader = '#note-reader';
  const item = (title) =>
    [...document.querySelectorAll('.note-item')].find((n) => n.textContent.includes(title));
  const read = async (title) => {
    await click(item(title));
    await until(() => {
      expect(document.querySelector(`${reader} .note-reader-title`).textContent).toBe(title);
      expect(lineText(document, reader)).toBe('3 images from other sites are hidden.');
    });
  };
  for (const title of ['Older', 'Newer']) {
    await writeNote(session);
    await renameNote(document, title);
    await saveNote(session);
    await click(document.querySelector('#back-btn'));
    await until(() => expect(item(title)).toBeDefined());
  }
  await read('Newer');
  await click(line(document, reader).querySelector('button'));
  await until(() => expect(lineText(document, reader)).toBeNull());
  expect(shownIn(document, reader)).toEqual([first, badge, second, '/icon-192.png']);
  // Another note is another visit.
  await read('Older');
  await click(line(document, reader).querySelector('button'));
  await until(() => expect(lineText(document, reader)).toBeNull());
  // Opening the note it shows goes on with the visit.
  await click(document.querySelector('.note-reader-open'));
  await until(() => expect(shownIn(document, '#preview')).toHaveLength(4));
  expect(lineText(document)).toBeNull();
});

test.each([
  ['example.com', 'example.com'],
  [' https://Example.com:8443/a?b ', 'example.com:8443'],
  ['*.example.com', '*.example.com'],
  ['bücher.example', 'xn--bcher-kva.example'],
  ['*.com', null],
  ['a.*.com', null],
  ['example', null],
  ['me@example.com', null],
  ['', null],
])('reads %j as the site %j', (text, site) => {
  expect(globalThis.VylkRemoteImages.parseSite(text)).toBe(site);
});
