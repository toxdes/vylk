// Videos and audio play inside a note; large files are confirmed before they are added.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, saveNote, startServer} from './app-session.js';
import {fakeImages, paste} from './asset-helpers.js';
import {all, chooseItem, chooseView, click, fill, get, menuItems, until} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer({VYLK_ASSET_MAX_SIZE: '30M'});
});
afterAll(async () => {
  await server?.stop();
});

// jsdom has no media: elements here load at once, 40 seconds long, and videos are 960 × 540.
function fakeMedia(window) {
  const urls = fakeImages(window);
  const {prototype} = window.HTMLMediaElement;
  const state = new WeakMap();
  const of = (media) => {
    if (!state.has(media)) state.set(media, {paused: true, at: 0, ready: 0});
    return state.get(media);
  };
  const say = (media, ...types) =>
    queueMicrotask(() => types.forEach((type) => media.dispatchEvent(new window.Event(type))));
  const define = (name, get, set) =>
    Object.defineProperty(prototype, name, {configurable: true, get, set});
  window.mediaLoads = [];
  define(
    'src',
    function () {
      return this.getAttribute('src') || '';
    },
    function (value) {
      this.setAttribute('src', value);
      window.mediaLoads.push(value);
      if (window.brokenMedia) return say(this, 'error');
      of(this).ready = 1;
      say(this, 'loadedmetadata');
    },
  );
  define('paused', function () {
    return of(this).paused;
  });
  define('ended', () => false);
  define('readyState', function () {
    return of(this).ready;
  });
  define('duration', function () {
    return of(this).ready ? 40 : NaN;
  });
  define(
    'currentTime',
    function () {
      return of(this).at;
    },
    function (value) {
      of(this).at = value;
      say(this, 'timeupdate', 'seeked');
    },
  );
  Object.defineProperty(window.HTMLVideoElement.prototype, 'videoWidth', {get: () => 960});
  Object.defineProperty(window.HTMLVideoElement.prototype, 'videoHeight', {get: () => 540});
  prototype.load = function () {};
  prototype.play = async function () {
    of(this).paused = false;
    say(this, 'play');
  };
  prototype.pause = function () {
    if (of(this).paused) return;
    of(this).paused = true;
    say(this, 'pause');
  };
  window.OfflineAudioContext = class {
    decodeAudioData = async () => ({
      numberOfChannels: 1,
      length: 64,
      getChannelData: () => new Float32Array(64).fill(0.5),
    });
  };
  return urls;
}

const openApp = (preferences = {}) =>
  open(server, {
    preferences: {startView: 'split', interactivePreview: false, ...preferences},
    realMarked: true,
    setupWindow: fakeMedia,
  });

const MB = 1024 * 1024;
const file = (name, type, size = 2000) => new File(['x'.repeat(size)], name, {type});

async function noteWith(writer, files) {
  const source = await newNote(writer.document, 'Harbour:\n');
  source.selectionStart = source.selectionEnd = source.value.length;
  paste(writer.document, source, files);
  return source;
}

const player = (document, kind, view = '#preview') =>
  document.querySelector(`${view} .media-player.is-${kind}`);
const data = (element, selector) => element.querySelector(selector).dataset.text;

test('a video and a sound show in place, and load only when they are played', async () => {
  // A thumbnail would take a frame from the copy on this device.
  const writer = await openApp({thumbnails: false});
  const {document} = writer;
  const window = document.defaultView;
  const assets = writer.app.hooks.assets;
  const source = await noteWith(writer, [
    file('walk.webm', 'video/webm'),
    file('talk.ogg', 'application/ogg'),
  ]);
  await until(() =>
    expect(source.value).toMatch(
      /^Harbour:\n!\[walk\.webm\]\(\/assets\/\w+\)\n!\[talk\.ogg\]\(\/assets\/\w+\)$/,
    ),
  );
  const [clip, talk] = [...source.value.matchAll(/assets\/(\w+)/g)].map((match) => match[1]);
  await until(() => expect(player(document, 'audio')).not.toBeNull());
  for (const id of [clip, talk])
    await until(() => expect(assets.info(id)).toMatchObject({state: 'ready', local: false}));

  const video = player(document, 'video');
  const audio = player(document, 'audio');
  const media = video.querySelector('video');
  expect([media.getAttribute('width'), media.getAttribute('height')]).toEqual(['960', '540']);
  expect(media.style.getPropertyValue('--asset-preview')).toMatch(/^url\("data:image/);
  expect(video.parentElement.dataset.name).toBe('walk.webm');
  expect(data(video, '.media-note')).toMatch(/^0:40, \d+ (bytes|KB)$/);
  expect(audio.parentElement.dataset.name).toBe('talk.ogg');
  expect(data(audio, '.media-time')).toBe('0:00 / 0:40');
  expect(audio.querySelector('.media-wave path').getAttribute('d')).toMatch(/^M0\.5 0V100M1\.5 0/);
  // The hidden image never fetches the file.
  for (const img of document.querySelectorAll('#preview .asset-frame img'))
    expect(img.hasAttribute('src')).toBe(false);
  const played = () => window.mediaLoads.filter((url) => url.startsWith('/assets/'));
  expect(played()).toEqual([]);

  await click(get(video, 'button', 'Play walk.webm'));
  await until(() => expect(video.classList).toContain('is-playing'));
  expect(played()).toEqual([`/assets/${clip}`]);
  expect(get(video.querySelector('.media-controls'), 'button', 'Pause')).toBe(
    document.activeElement,
  );

  // The position moves by hand and by key, and starts a sound that has not loaded.
  const seek = audio.querySelector('.media-seek');
  seek.value = '20';
  seek.dispatchEvent(new window.Event('input', {bubbles: true}));
  await until(() => expect(audio.querySelector('audio').currentTime).toBe(20));
  seek.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}));
  await until(() => expect(data(audio, '.media-time')).toBe('0:15 / 0:40'));
  const wave = audio.querySelector('.media-wave + .media-wave');
  expect(wave.style.getPropertyValue('--progress')).toBe('0.375');
  expect(seek.getAttribute('aria-valuetext')).toBe('0:15 of 0:40');

  // One plays at a time. Each file has its own volume, which starts at half.
  const setVolume = (element, value) => {
    const slider = element.querySelector('.media-volume');
    slider.value = value;
    slider.dispatchEvent(new window.Event('input', {bubbles: true}));
  };
  const shown = (element) => element.querySelector('.media-volume').value;
  const sound = audio.querySelector('audio');
  expect(shown(audio)).toBe('0.5');
  await click(get(audio, 'button', 'Play'));
  expect(sound.volume).toBe(0.5);
  await until(() => expect(audio.classList).toContain('is-playing'));
  await until(() => expect(video.classList).not.toContain('is-playing'));
  await click(get(audio, 'button', 'Mute'));
  expect([sound.muted, shown(audio)]).toEqual([true, '0']);
  expect([media.muted, shown(video)]).toEqual([false, '0.5']);
  await click(get(audio, 'button', 'Unmute'));
  expect([sound.muted, shown(audio)]).toEqual([false, '0.5']);
  // Turned down to nothing, Unmute brings the first volume back.
  setVolume(video, '0');
  await click(get(video, 'button', 'Unmute'));
  expect(media.volume).toBe(0.5);
  setVolume(video, '0.2');
  setVolume(audio, '0.8');
  expect([media.volume, sound.volume]).toEqual([0.2, 0.8]);

  // Locking lets go of what was playing.
  window.VylkMediaPlayer.release();
  await until(() => expect(video.classList).not.toContain('is-playing'));
  expect(media.hasAttribute('src')).toBe(false);

  // The same file has one volume wherever it shows.
  fill(source, `${source.value}\n\n![Again](/assets/${talk})`);
  const copies = () => [...document.querySelectorAll('#preview .media-player.is-audio')];
  await until(() => expect(copies().map(shown)).toEqual(['0.8', '0.8']));
  // A caption takes the place of the name below a player.
  expect(copies().map((copy) => copy.parentElement.dataset.name)).toEqual(['talk.ogg', undefined]);
  setVolume(copies()[1], '0.3');
  expect(copies().map(shown)).toEqual(['0.3', '0.3']);
  expect(shown(player(document, 'video'))).toBe('0.2');
});

test('opening another note lets go of what the last one played', async () => {
  const writer = await openApp({thumbnails: false});
  const {document} = writer;
  await noteWith(writer, [file('talk.ogg', 'application/ogg')]);
  await until(() => expect(player(document, 'audio')).not.toBeNull());
  const audio = player(document, 'audio');
  await until(() => expect(get(audio, 'button', 'Play')).toBeTruthy());
  await click(get(audio, 'button', 'Play'));
  await until(() => expect(audio.classList).toContain('is-playing'));
  await click(document.querySelector('#back-btn'));
  await newNote(document, 'Another');
  expect(audio.isConnected).toBe(false);
  expect(audio.querySelector('audio').hasAttribute('src')).toBe(false);
});

test('a player stops once its note or its view is no longer shown', async () => {
  const writer = await openApp({thumbnails: false});
  const {document} = writer;
  await noteWith(writer, [file('talk.ogg', 'application/ogg')]);
  const play = async (view) => {
    await until(() => expect(player(document, 'audio', view)).not.toBeNull());
    const element = player(document, 'audio', view);
    await until(() => expect(get(element, 'button', 'Play')).toBeTruthy());
    await click(get(element, 'button', 'Play'));
    const sound = element.querySelector('audio');
    await until(() => expect(sound.paused).toBe(false));
    sound.currentTime = 17;
    return sound;
  };

  const preview = await play('#preview');
  await chooseView(document, 'Preview');
  expect(preview.paused).toBe(false);
  await chooseView(document, 'Rich');
  expect([preview.paused, preview.currentTime]).toEqual([true, 17]);
  const rich = await play('#zen-source-editor');
  await chooseView(document, 'Markdown');
  expect(rich.paused).toBe(true);
  await chooseView(document, 'Split');
  const again = await play('#preview');
  await click(document.querySelector('#back-btn'));
  await until(() => expect(again.paused).toBe(true));
});

test('in Rich view a player keeps playing through edits and keys stay out of the note', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const source = await noteWith(writer, [file('talk.ogg', 'audio/ogg')]);
  await until(() => expect(source.value).toContain('/assets/'));
  fill(source, source.value.replace('talk.ogg', 'My talk'));
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(player(document, 'audio', '#zen-source-editor')).not.toBeNull());
  const audio = player(document, 'audio', '#zen-source-editor');
  // Only the caption is editable text.
  expect(audio.textContent).toBe('');
  const toggle = await click(get(audio, 'button', 'Play'));
  await until(() => expect(audio.classList).toContain('is-playing'));
  const seen = vi.fn();
  rich.addEventListener('keydown', seen);
  rich.addEventListener('input', seen);
  toggle.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Backspace', bubbles: true}));
  const volume = audio.querySelector('.media-volume');
  volume.value = '0.8';
  volume.dispatchEvent(new window.Event('input', {bubbles: true}));
  expect(audio.querySelector('audio').volume).toBe(0.8);
  expect(seen).not.toHaveBeenCalled();
  toggle.dispatchEvent(
    new window.KeyboardEvent('keydown', {key: 'k', ctrlKey: true, bubbles: true}),
  );
  expect(seen).toHaveBeenCalledTimes(1);

  // Typing in the caption draws the line again around the same player.
  const editor = document.querySelector('#zen-source-editor .zen-md-image-alt');
  const range = document.createRange();
  range.setStart(editor.firstChild, 4);
  range.collapse(true);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const typed = new window.Event('beforeinput', {bubbles: true, cancelable: true});
  Object.defineProperties(typed, {inputType: {value: 'insertText'}, data: {value: 's'}});
  rich.dispatchEvent(typed);
  expect(rich.querySelector('.zen-md-image-alt').textContent).toBe('My tsalk');
  expect(player(document, 'audio', '#zen-source-editor')).toBe(audio);
  expect(audio.classList).toContain('is-playing');

  // Its menu opens, downloads or removes the file.
  await click(get(audio, 'button', 'File actions'));
  expect(menuItems(document)).toEqual([
    'Open',
    'Download',
    'Edit caption',
    'Show as link',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
  const id = audio.parentElement.querySelector('img').dataset.assetId;
  await chooseItem(document, 'Open');
  expect(opened).toHaveBeenCalledWith(
    `${window.location.origin}/assets/${id}`,
    '_blank',
    'noopener',
  );
  await click(get(audio, 'button', 'File actions'));
  await chooseItem(document, 'Remove from note');
  expect(player(document, 'audio', '#zen-source-editor')).toBeNull();
  await chooseView(document, 'Markdown');
  expect(source.value).toBe('Harbour:');
});

test('a line pointed at another file gets that file’s player', async () => {
  const writer = await openApp();
  const {document} = writer;
  const [one, two] = ['ab3dkq7mzx2vlp5r6yfh4wncte', 'zz3dkq7mzx2vlp5r6yfh4wncte'];
  const line = (id) => `![talk.mp3](/assets/${id})`;
  await newNote(document, line(one));
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  const audio = () => player(document, 'audio', '#zen-source-editor');
  await until(() => expect(audio()).not.toBeNull());
  await click(get(audio(), 'button', 'Play'));
  await until(() => expect(audio().classList).toContain('is-playing'));
  const [first, loads] = [audio(), document.defaultView.mediaLoads];
  // As an undone replacement would: the same line, with another link.
  const editor = writer.app.hooks.zenEditor();
  editor.replaceRange(0, editor.length, line(two));
  await until(() => expect(audio()).not.toBe(first));
  expect(first.querySelector('audio').paused).toBe(true);
  expect(rich.querySelectorAll('.media-player')).toHaveLength(1);
  await click(get(audio(), 'button', 'Play'));
  await until(() => expect(loads.at(-1)).toBe(`/assets/${two}`));
});

test('a video can be removed but not edited, and says when it cannot play', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const source = await noteWith(writer, [
    file('walk.webm', 'video/webm'),
    file('talk.ogg', 'audio/ogg'),
  ]);
  await until(() => expect(player(document, 'audio')).not.toBeNull());
  const frame = player(document, 'video').parentElement;
  // Each has one menu button: a video on its corner, a sound in its row.
  expect(all(frame, 'button', 'File actions')).toHaveLength(1);
  expect(all(player(document, 'audio').parentElement, 'button', 'File actions')).toHaveLength(1);

  window.brokenMedia = true;
  await click(get(player(document, 'video'), 'button', 'Play walk.webm'));
  await until(() =>
    expect(data(player(document, 'video'), '.media-note')).toBe('Could not play this file.'),
  );
  await click(get(frame, 'button', 'File actions'));
  expect(menuItems(document)).toEqual([
    'Open',
    'Download',
    'Add caption',
    'Show as link',
    'Rename',
    'Copy link',
    'Remove from note',
  ]);
  await chooseItem(document, 'Remove from note');
  expect(source.value).not.toContain('walk.webm');
  expect(source.value).toContain('talk.ogg');
});

test('a video from another device waits for its upload, then shows its thumbnail', async () => {
  const writer = await openApp({thumbnails: true});
  const {document} = writer;
  const assets = writer.app.hooks.assets;
  const source = await noteWith(writer, [file('walk.webm', 'video/webm')]);
  await until(() => expect(source.value).toContain('/assets/'));
  const id = source.value.match(/assets\/(\w+)/)[1];
  await saveNote(writer);
  await until(() => expect(assets.info(id)).toMatchObject({local: false, thumb: true}));
  await until(() =>
    expect(player(document, 'video').querySelector('video').getAttribute('poster')).toMatch(
      /^blob:/,
    ),
  );
  // The frame comes from the file's own URL, which reads only the parts around it.
  expect(document.defaultView.mediaLoads).toContain(`/assets/${id}`);
  const real = assets.info(id);
  const info = vi
    .spyOn(assets, 'info')
    .mockReturnValue({...real, state: 'pending', thumb: false, uploaderName: 'Phone'});
  document.defaultView.VylkAssetView.refresh(document, [id]);
  const video = player(document, 'video');
  expect(data(video, '.media-note')).toBe('Uploading from Phone');
  expect(get(video, 'button', 'Play walk.webm').disabled).toBe(true);
  // A deleted video leaves the notice an image leaves.
  info.mockReturnValue({...real, deleteAfter: new Date(Date.now() + 1e6).toISOString()});
  document.defaultView.VylkAssetView.refresh(document, [id]);
  expect(player(document, 'video')).toBeNull();
  expect(document.querySelector('#preview .asset-frame').classList).toContain('is-deleted');
});

test('in Rich view a file added right after a player goes on the next line', async () => {
  const writer = await openApp();
  const {document} = writer;
  const window = document.defaultView;
  const source = await noteWith(writer, [file('talk.ogg', 'audio/ogg')]);
  await until(() => expect(source.value).toContain('/assets/'));
  await chooseView(document, 'Rich');
  const rich = document.querySelector('#zen-source-editor');
  await until(() => expect(player(document, 'audio', '#zen-source-editor')).not.toBeNull());
  // The caret at the player; its file name does not show as a caption.
  expect(rich.querySelector('.zen-md-image-alt')).toBeNull();
  window.getSelection().collapse(rich.querySelector('.zen-image-place').firstChild, 1);
  paste(document, rich, [file('more.txt', 'text/plain')]);
  const added = () => rich.querySelector('a.asset-file');
  await until(() => expect(added()?.getAttribute('aria-label')).toBe('more.txt'));
  const lines = [...rich.querySelectorAll('[data-zen-line]')].map((line) => line.textContent);
  expect(lines.slice(1, 3)).toEqual(['\ufffc', '\ufffc']);
});

test('a large file is confirmed before it is added, unless the image editor opens', async () => {
  const writer = await openApp();
  const {document} = writer;
  const addFiles = vi.spyOn(writer.app.hooks.assets, 'addFiles');
  const modal = document.querySelector('#large-file-modal');
  const opened = () => until(() => expect(modal.classList).not.toContain('hidden'));
  const text = (id) => document.querySelector(id).textContent.trim();

  const source = await noteWith(writer, [file('scan.zip', 'application/zip', 6 * MB)]);
  await opened();
  expect(text('#large-file-title')).toBe('Add large file?');
  expect(text('#large-file-copy')).toBe(
    'scan.zip is 6 MB. It will be uploaded to your server and count towards its storage.',
  );
  expect([text('#large-file-cancel'), text('#large-file-confirm')]).toEqual(['Cancel', 'Add']);
  expect(addFiles).not.toHaveBeenCalled();
  await click(document.querySelector('#large-file-cancel'));
  await until(() => expect(modal.classList).toContain('hidden'));

  // Several are asked about once; Cancel adds none, not even the small file or the image.
  paste(document, source, [
    file('a.webm', 'video/webm', 6 * MB),
    file('notes.txt', 'text/plain'),
    file('b.gif', 'image/gif', 7 * MB),
    file('small.png', 'image/png'),
  ]);
  await opened();
  expect(text('#large-file-title')).toBe('Add 2 large files?');
  expect(text('#large-file-copy')).toMatch(/^They are 13 MB in total\. They will be uploaded/);
  expect(text('#large-file-cancel')).toBe('Cancel');
  await click(document.querySelector('#large-file-cancel'));
  await until(() => expect(modal.classList).toContain('hidden'));

  // Adding stops at a file over the server's limit, so only those before it are asked about.
  const limit = vi.spyOn(writer.app.hooks.assets, 'limit').mockReturnValue(10 * MB);
  paste(document, source, [
    file('first.zip', 'application/zip', 6 * MB),
    file('over.zip', 'application/zip', 11 * MB),
    file('last.zip', 'application/zip', 6 * MB),
  ]);
  await opened();
  expect(text('#large-file-copy')).toMatch(/^first\.zip is 6 MB\./);
  await click(document.querySelector('#large-file-cancel'));
  await until(() => expect(modal.classList).toContain('hidden'));
  limit.mockRestore();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(addFiles).not.toHaveBeenCalled();
  expect(document.querySelector('#image-edit-modal').classList).toContain('hidden');

  paste(document, source, [file('scan.zip', 'application/zip', 6 * MB)]);
  await opened();
  await click(document.querySelector('#large-file-confirm'));
  await until(() => expect(source.value).toContain('[scan.zip]'));
  await until(() => expect(modal.classList).toContain('hidden'));

  // Exactly 5 MB is not large, a file over the server's limit is refused outright, and an
  // image has its own dialog.
  paste(document, source, [file('five.zip', 'application/zip', 5 * MB)]);
  await until(() => expect(source.value).toContain('[five.zip]'));
  paste(document, source, [file('huge.zip', 'application/zip', 31 * MB)]);
  await until(() =>
    expect(document.querySelector('#toast-region').textContent).toContain(
      'huge.zip is larger than 30 MB',
    ),
  );
  paste(document, source, [file('big.png', 'image/png', 6 * MB)]);
  await until(() =>
    expect(document.querySelector('#image-edit-modal').classList).not.toContain('hidden'),
  );
  expect(modal.classList).toContain('hidden');
});
