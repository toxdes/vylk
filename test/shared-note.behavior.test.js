// A note with files open on two devices at once, against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {json, newNote, open, saveNote, startServer, syncSettled} from './app-session.js';
import {fakeImages, noteWithFiles, paste, relayXHR} from './asset-helpers.js';
import {chooseView, click, fill, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (options = {}) =>
  open(server, {
    preferences: {startView: 'split', interactivePreview: false},
    realMarked: true,
    realMerge: true,
    setupWindow: relayXHR,
    ...options,
  });

const textOf = ({document}) => document.querySelector('#note-content');
const text = (name) => new File([name], name, {type: 'text/plain'});

// The device without a connection: what it sends fails until it is back.
async function offlineDevice() {
  const network = {down: false};
  const session = await openApp({
    intercept: (_path, _options, send) => {
      if (network.down) throw new TypeError('offline');
      return send();
    },
  });
  return {session, network};
}

// The same note on both devices.
async function shared(first, content) {
  await newNote(first.document, content);
  await saveNote(first);
  await syncSettled(first.app);
  const url = first.app.window.location.href;
  const second = await openApp({url});
  await until(() => expect(textOf(second).value).toBe(content));
  return second;
}

async function edit(session, content) {
  fill(textOf(session), content);
  await saveNote(session);
}

test.each(['Markdown', 'Rich'])(
  'an edit from another device keeps the caret in its place in %s view',
  async (view) => {
    const here = await openApp();
    const there = await shared(here, 'alpha beta\n\ngamma');
    await chooseView(here.document, view);
    const editor = () => here.app.hooks.zenEditor();
    const caret = () =>
      view === 'Rich' ? editor().selection().start : textOf(here).selectionStart;
    const page = view === 'Rich' ? editor().element : textOf(here);
    page.scrollTop = 40;
    if (view === 'Rich') editor().setSelection(14);
    else textOf(here).setSelectionRange(14, 14);
    await edit(there, 'alpha NEW beta\n\ngamma');
    const now = () => (view === 'Rich' ? editor().value : textOf(here).value);
    await until(() => expect(now()).toBe('alpha NEW beta\n\ngamma'));
    expect([caret(), page.scrollTop]).toEqual([18, 40]);
  },
);

test("an edit from another device leaves the reader's place and the files alone in Rich view", async () => {
  const here = await openApp();
  const {document} = here;
  const lines = Array.from({length: 12}, (_, index) => `line ${index}`);
  const audio = `![talk.ogg](/assets/${'a'.repeat(26)})`;
  const content = [...lines, audio, 'end'].join('\n\n');
  const there = await shared(here, content);
  await chooseView(document, 'Rich');
  const page = here.app.hooks.zenEditor().element;
  // Every line is 20 tall in a view of 100.
  const {Element} = document.defaultView;
  const measure = Element.prototype.getBoundingClientRect;
  const drawn = () => [...page.querySelectorAll('[data-zen-line]')];
  const box = (top, bottom) => ({top, bottom, left: 0, right: 0, width: 0, height: bottom - top});
  Element.prototype.getBoundingClientRect = function () {
    if (this === page) return box(0, 100);
    if (this.matches('.zen-page')) return box(-page.scrollTop, 20 * drawn().length);
    const at = drawn().indexOf(this);
    return at < 0
      ? measure.call(this)
      : box(at * 20 - page.scrollTop, (at + 1) * 20 - page.scrollTop);
  };
  const topOf = (words) =>
    drawn()
      .find((line) => line.textContent === words)
      .getBoundingClientRect().top;
  const value = () => here.app.hooks.zenEditor().value;
  const receive = async (next) => {
    const {documentRevision} = here.app.hooks.zenEditor();
    await edit(there, next);
    await until(() => expect(value()).toBe(next));
    // It is no edit made here, and what still works on the text as it was can tell.
    expect(here.app.hooks.getState().isDirty).toBe(false);
    expect(here.app.hooks.zenEditor().documentRevision).toBeGreaterThan(documentRevision);
  };
  try {
    const file = page.querySelector('.asset-frame');
    expect(file).not.toBeNull();
    // Opening the view scrolls to the caret a frame later.
    await new Promise((resolve) => setTimeout(resolve, 50));
    page.scrollTop = 130;
    const before = topOf('line 5');
    // Two lines more above the view, then the line at its top goes.
    await receive(`new\n\n${content}`);
    expect(topOf('line 5')).toBe(before);
    await receive(`new\n\n${content.replace('line 3\n\n', '')}`);
    expect(topOf('line 5')).toBe(before);
    // The same element, so what it plays goes on.
    expect(page.querySelector('.asset-frame')).toBe(file);
    // At its top, the note shows what was added there.
    page.scrollTop = 0;
    await receive(`newer\n\n${value()}`);
    expect(page.scrollTop).toBe(0);
  } finally {
    Element.prototype.getBoundingClientRect = measure;
  }
});

// A device that takes a while to store a file.
async function slowDevice() {
  const ready = [];
  const session = await openApp({
    setupWindow: (window) => {
      fakeImages(window);
      const decode = window.createImageBitmap;
      window.createImageBitmap = async (blob) => {
        await new Promise((resolve) => ready.push(resolve));
        return decode(blob);
      };
    },
  });
  const pasteAt = async (offset) => {
    textOf(session).setSelectionRange(offset, offset);
    paste(session.document, textOf(session), [new File(['gif'], 'loop.gif', {type: 'image/gif'})]);
    await until(() => expect(ready).toHaveLength(1));
  };
  return {session, pasteAt, finish: () => ready[0]()};
}
const image = /!\[loop\.gif\]\(\/assets\/[a-z2-7]{26}\)/;

test('a file goes where it was pasted, though the note changed before it was stored', async () => {
  const {session: here, pasteAt, finish} = await slowDevice();
  const there = await shared(here, 'alpha beta\n\ngamma');
  await pasteAt(17);
  await edit(there, 'alpha NEW beta\n\ngamma');
  await until(() => expect(textOf(here).value).toBe('alpha NEW beta\n\ngamma'));
  finish();
  await until(() => expect(textOf(here).value).toMatch(image));
  expect(textOf(here).value.replace(image, 'IMAGE')).toBe('alpha NEW beta\n\ngamma\nIMAGE');
});

test('a file stored after its note was left goes to that note', async () => {
  const {session: here, pasteAt, finish} = await slowDevice();
  const there = await shared(here, 'First');
  await pasteAt(5);
  await click(here.document.querySelector('#back-btn'));
  await newNote(here.document, 'Second');
  finish();
  await until(() => expect(textOf(there).value.replace(image, 'IMAGE')).toBe('First\nIMAGE'));
  expect(textOf(here).value).toBe('Second');
});

test('a file whose note was deleted meanwhile says it was not linked', async () => {
  const {session: here, pasteAt, finish} = await slowDevice();
  await shared(here, 'First');
  await pasteAt(5);
  await click(here.document.querySelector('#note-options-btn'));
  await click(here.document.querySelector('#delete-btn'));
  await click(here.document.querySelector('#delete-note-confirm'));
  await until(() => expect(visible(here.document.querySelector('#new-note-btn'))).toBe(true));
  finish();
  await until(() =>
    expect(here.document.querySelector('#toast-region').textContent).toContain(
      'Could not link the added file in the note.',
    ),
  );
});

const used = async (session) => {
  const {assets} = await json(session.fetchImpl, '/api/assets');
  return Object.fromEntries(
    assets.map(({meta, notes, delete_after: deleted}) => [
      meta.name,
      deleted ? 'deleted' : notes.length,
    ]),
  );
};

// Both devices changed the same line and each added a file; this one was offline.
async function conflicting(names) {
  const {session: here, network} = await offlineDevice();
  await noteWithFiles(here, 'Shared', [text(names[0])]);
  await syncSettled(here.app);
  const there = await openApp({url: here.app.window.location.href});
  await until(() => expect(textOf(there).value).toBe(textOf(here).value));
  network.down = true;
  const add = async (session, name, title) => {
    const source = textOf(session);
    fill(source, source.value.replace('Shared', title));
    source.setSelectionRange(source.value.length, source.value.length);
    paste(session.document, source, [text(name)]);
    await until(() => expect(source.value).toContain(`[${name}]`));
    await saveNote(session);
  };
  await add(here, names[1], 'Here');
  await add(there, names[2], 'There');
  await until(async () => expect((await used(there))[names[2]]).toBe(1));
  network.down = false;
  here.app.hooks.scheduleSync();
  const modal = here.document.querySelector('#conflict-modal');
  await until(() => expect(visible(modal)).toBe(true));
  return {here, there, press: (id) => click(here.document.querySelector(`#conflict-${id}`))};
}

test.each([
  ['use-local', 'Here', [1, 1, 0]],
  ['use-remote', 'There', [1, 0, 1]],
])('a conflict resolved with %s keeps the files of both versions', async (side, title, counts) => {
  const names = ['both', 'here', 'there'].map((name) => `${name}-${side}.txt`);
  const {here, there, press} = await conflicting(names);
  await press(side);
  await press('save');
  await until(() => expect(textOf(there).value).toMatch(new RegExp(`^${title}`)));
  expect(textOf(here).value).toBe(textOf(there).value);
  await until(async () => {
    const files = await used(there);
    expect(names.map((name) => files[name])).toEqual(counts);
  });
});

test('a conflict kept as a copy uses the files in both notes', async () => {
  const names = ['both-copy.txt', 'here-copy.txt', 'there-copy.txt'];
  const {there, press} = await conflicting(names);
  await press('copy');
  await until(async () => {
    const files = await used(there);
    expect(names.map((name) => files[name])).toEqual([2, 1, 1]);
  });
});

test('a note kept after another device deleted it gets its file back', async () => {
  const {session: here, network} = await offlineDevice();
  const {
    assets: [kept],
  } = await noteWithFiles(here, 'Shared', [text('kept.txt')]);
  await syncSettled(here.app);
  const there = await openApp({url: here.app.window.location.href});
  await until(() => expect(there.app.hooks.assets.info(kept)?.notes).toHaveLength(1));
  await until(() => expect(textOf(there).value).toContain('kept.txt'));
  network.down = true;
  await edit(here, `${textOf(here).value}\nmore`);
  await click(there.document.querySelector('#note-options-btn'));
  await click(there.document.querySelector('#delete-btn'));
  await click(there.document.querySelector('#delete-note-confirm'));
  await until(async () => expect((await used(there))['kept.txt']).toBe('deleted'));
  network.down = false;
  here.app.hooks.scheduleSync();
  await until(() => expect(visible(here.document.querySelector('#conflict-modal'))).toBe(true));
  await click(here.document.querySelector('#conflict-copy'));
  await until(async () => expect((await used(there))['kept.txt']).toBe(1));
});
