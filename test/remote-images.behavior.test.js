// Images on other sites load only once someone asks for that site's images.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, saveNote, startServer} from './app-session.js';
import {chooseView, click, until} from './user.js';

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

test('images on another site wait for a press, which this device remembers', async () => {
  const preferences = {startView: 'split', interactivePreview: false};
  let session = await open(server, {preferences, realMarked: true});
  let {document} = session;
  const source = await newNote(document, note);
  const shown = (view) =>
    [...document.querySelectorAll(`${view} img[src]`)].map((img) => img.getAttribute('src'));
  const buttons = (view) =>
    [...document.querySelectorAll(`${view} .remote-load`)].map((button) => button.dataset.text);
  const pictures = 'Load from pictures.test';
  const badges = 'Load from badges.test';
  await until(() => expect(buttons('#preview')).toEqual([pictures, badges, pictures]));
  expect(shown('#preview')).toEqual(['/icon-192.png']);

  const rich = '#zen-source-editor';
  await chooseView(document, 'Rich');
  await until(() => expect(buttons(rich)).toEqual([pictures, badges, pictures]));
  expect(shown(rich)).toEqual(['/icon-192.png']);
  // The press loads that site's images everywhere, and is not a press on the text.
  const link = vi.spyOn(document.defaultView, 'open').mockImplementation(() => null);
  const button = document.querySelector(`${rich} .remote-load`);
  const pressed = new document.defaultView.MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
  });
  const seen = vi.fn();
  document.querySelector(rich).addEventListener('mousedown', seen);
  button.dispatchEvent(pressed);
  expect(seen).not.toHaveBeenCalled();
  await click(button);
  expect(document.querySelector(`${rich} .is-selected`)).toBeNull();
  for (const view of [rich, '#preview']) {
    expect(shown(view)).toEqual([first, second, '/icon-192.png']);
    expect(buttons(view)).toEqual([badges]);
  }
  expect(document.querySelectorAll('#preview .asset-frame')).toHaveLength(1);
  expect(source.value).toBe(note);

  // In a preview, the button within a link does not follow it.
  await chooseView(document, 'Split');
  const inLink = document.querySelector('#preview a .remote-load');
  const followed = vi.fn((event) => event.preventDefault());
  document.querySelector('#preview').addEventListener('click', followed);
  const follow = new document.defaultView.MouseEvent('click', {bubbles: true, cancelable: true});
  inLink.dispatchEvent(follow);
  expect(follow.defaultPrevented).toBe(true);
  expect(followed).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(shown('#preview')).toEqual([first, badge, second, '/icon-192.png']);
  await saveNote(session);

  session = await session.reload();
  document = session.document;
  await until(() => expect(document.querySelector('#preview, .note-item')).not.toBeNull());
  if (!document.querySelector('#preview img')) await click(document.querySelector('.note-item'));
  await until(() => expect(shown('#preview')).toEqual([first, badge, second, '/icon-192.png']));
  expect(buttons('#preview')).toEqual([]);
});
