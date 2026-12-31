// Where a file goes in a note when it is ready later, or when the note has it more than once.
import {afterAll, beforeAll, expect, onTestFinished, test, vi} from 'vitest';
import {
  backToNotes,
  json,
  newNote,
  open,
  openNoteID,
  otherDevice,
  saveNote,
  saveRemote,
  startServer,
  storedNote,
  syncSettled,
  toasts,
} from './app-session.js';
import {paste, relayXHR} from './asset-helpers.js';
import {chooseView, click, fill, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => server?.stop());

const GONE = 'zz3dkq7mzx2vlp5r6yfh4wncte';
const OTHER = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const report = () => new File(['numbers'], 'q4.txt', {type: 'text/plain'});
// Large enough that the app asks first, and asks the server for room.
const large = () => new File(['z'.repeat(6 << 20)], 'new.txt', {type: 'text/plain'});
const broken = (session) => [...session.document.querySelectorAll('#preview a.asset-file.is-gone')];
const onServer = async (session, id) => (await json(session.fetchImpl, `/api/notes/${id}`)).content;

// `ready()` lets go of the files that wait for the server's answer.
async function openApp({view = 'split'} = {}) {
  let ready;
  let waiting = false;
  const gate = new Promise((done) => (ready = done));
  onTestFinished(() => ready());
  const session = await open(server, {
    preferences: {startView: view, interactivePreview: false, autoSave: true},
    realMarked: true,
    setupWindow: relayXHR,
    intercept: async (path, options, send) => {
      if (path.startsWith('/api/assets/room?')) {
        waiting = true;
        await gate;
      }
      return send();
    },
  });
  const confirm = async () => {
    const button = session.document.querySelector('#large-file-confirm');
    await until(() => expect(visible(button)).toBe(true));
    await click(button);
    await until(() => expect(waiting).toBe(true));
  };
  return {session, confirm, ready: () => ready()};
}

async function choose(document, label, file) {
  const {HTMLInputElement, Event} = document.defaultView;
  const real = HTMLInputElement.prototype.click;
  if (file)
    HTMLInputElement.prototype.click = function () {
      if (this.type !== 'file') return real.call(this);
      HTMLInputElement.prototype.click = real;
      Object.defineProperty(this, 'files', {value: [file]});
      return this.dispatchEvent(new Event('change'));
    };
  const items = [...document.querySelectorAll('.zen-menu:not([hidden]) .menu-item')];
  await click(items.find((item) => item.textContent === label));
}

const second = `\n\n[second.txt](/assets/${GONE})\n`;
test.each([
  ['a plain address', `[first.txt](/assets/${GONE})`],
  ['dots', `[first.txt](/assets/./${GONE})`],
  ['folders left again', `[first.txt](/assets/a/b/../../${GONE})`],
  ['folders left in turn', `[first.txt](/assets/a/./../${GONE})`],
  ['no first slash', `[first.txt](assets/${GONE})`],
  ['the whole address', `[first.txt](http://localhost:8080/assets/${GONE})`],
  ['a title', `[first.txt](/assets/${GONE} "label")`],
  ['angle brackets', `[first.txt](</assets/${GONE}>)`],
  ['brackets in its text', `[first [1].txt](/assets/${GONE})`],
  ['a definition', `[first.txt][file]`, `\n[file]: /assets/${GONE}\n`],
])('the link that was chosen changes, not a later one: %s', async (_, first, definition = '') => {
  const {session} = await openApp();
  const source = await newNote(session.document, first + second + definition);
  await until(() => expect(broken(session)).toHaveLength(2));
  await click(broken(session)[0]);
  await choose(session.document, 'Replace with a file…', report());
  await until(() => expect(source.value).toContain('q4.txt'));
  expect(source.value.endsWith(second + definition)).toBe(true);
  expect(source.value.match(/q4\.txt/g)).toHaveLength(1);

  // The later one can be chosen as well.
  await until(() => expect(broken(session)).toHaveLength(1));
  await click(broken(session)[0]);
  await choose(session.document, 'Remove from note');
  await until(() => expect(source.value).not.toContain('[second.txt]'));
  expect(source.value).toContain('q4.txt');
  await saveNote(session);
  await until(async () => expect(await onServer(session, openNoteID(session))).toBe(source.value));
});

test('a replacement that is ready later goes to the note it was chosen in', async () => {
  const {session, confirm, ready} = await openApp();
  const {document} = session;
  const link = `\n\n[missing.txt](/assets/${GONE})\n`;
  const source = await newNote(document, `First${link}`);
  await saveNote(session);
  await syncSettled(session.app);
  const first = openNoteID(session);
  await until(() => expect(broken(session)).toHaveLength(1));
  await click(broken(session)[0]);
  await choose(document, 'Replace with a file…', large());
  await confirm();
  await backToNotes(document);
  await newNote(document, `Other${link}`);
  await saveNote(session);
  await syncSettled(session.app);
  const other = openNoteID(session);

  ready();
  const added = await until(async () => {
    const text = (await storedNote(session.indexedDB, first)).content;
    expect(text).toMatch(/^First\n\n\[new\.txt\]\(\/assets\/[a-z2-7]{26}\)\n$/);
    return text;
  });
  expect(source.value).toBe(`Other${link}`);
  await session.app.hooks.syncNow({upload: true});
  await until(async () => expect(await onServer(session, first)).toBe(added));
  expect(await onServer(session, other)).toBe(`Other${link}`);
});

// Deletes from `start` to `end`, as a person does in the view.
async function erase(session, view, start, end) {
  const {InputEvent} = session.app.window;
  const init = {bubbles: true, cancelable: true, inputType: 'deleteContentBackward'};
  if (view === 'Rich') {
    const zen = session.app.hooks.zenEditor();
    zen.setSelection(start, end);
    zen.element.dispatchEvent(new InputEvent('beforeinput', init));
    return;
  }
  const field = session.document.querySelector('#note-content');
  field.setRangeText('', start, end, 'start');
  field.dispatchEvent(new InputEvent('input', init));
}

const same = `[Report](/assets/${GONE})\n\n`;
test.each([
  ['Markdown', 'first', 'first'],
  ['Markdown', 'first', 'second'],
  ['Markdown', 'second', 'first'],
  ['Rich', 'first', 'first'],
  ['Rich', 'first', 'second'],
])(
  '%s: a replacement for the %s of two equal links, with the %s deleted meanwhile',
  async (...at) => {
    const [view, chosen, deleted] = at;
    const {session, confirm, ready} = await openApp();
    const {document} = session;
    await newNote(document, same + same);
    await until(() => expect(broken(session)).toHaveLength(2));
    await chooseView(document, view);
    const zen = session.app.hooks.zenEditor();
    const text = () =>
      view === 'Rich' ? zen.value : document.querySelector('#note-content').value;
    const links = () => [
      ...(view === 'Rich' ? zen.element : document).querySelectorAll('a.asset-file.is-gone'),
    ];
    if (view === 'Markdown') await chooseView(document, 'Split');
    await until(() => expect(links()).toHaveLength(2));
    await click(links()[chosen === 'first' ? 0 : 1]);
    await choose(document, 'Replace with a file…', large());
    await confirm();
    const start = deleted === 'first' ? 0 : same.length;
    await erase(session, view, start, start + same.length);
    await until(() => expect(text().trimEnd()).toBe(same.trimEnd()));
    // The note is redrawn and stored before the file is ready.
    await new Promise((done) => setTimeout(done, 700));

    ready();
    if (chosen === deleted) {
      await until(() => expect(toasts(document)).toContain('Could not change the file'));
      expect(text().trimEnd()).toBe(same.trimEnd());
    } else await until(() => expect(text()).toMatch(/^\[new\.txt\]\(\/assets\/[a-z2-7]{26}\)\s*$/));
    await saveNote(session);
    await until(async () =>
      expect((await onServer(session, openNoteID(session))).trimEnd()).toBe(text().trimEnd()),
    );
  },
);

test.each([
  ['another file', `[ref]: /assets/${OTHER}`],
  ['nothing', ''],
])('a replacement leaves a link whose definition now names %s', async (_, definition) => {
  const {session, confirm, ready} = await openApp();
  const {document} = session;
  const body = `[Report][ref]\n\n[ref]: /assets/${GONE}`;
  const source = await newNote(document, body);
  await until(() => expect(broken(session)).toHaveLength(1));
  await click(broken(session)[0]);
  await choose(document, 'Replace with a file…', large());
  await confirm();
  const changed = `[Report][ref]\n\n${definition}`;
  fill(source, changed);
  ready();
  await until(() => expect(toasts(document)).toContain('Could not change the file'));
  expect(source.value).toBe(changed);
});

test('a replacement goes nowhere when another device deletes one of two equal links', async () => {
  const {session, confirm, ready} = await openApp();
  const {document} = session;
  const source = await newNote(document, same + same);
  await saveNote(session);
  await syncSettled(session.app);
  const id = openNoteID(session);
  await until(() => expect(broken(session)).toHaveLength(2));
  await click(broken(session)[0]);
  await choose(document, 'Replace with a file…', large());
  await confirm();
  await saveRemote(await otherDevice(server), id, same);
  await session.app.hooks.syncNow();
  await until(() => expect(source.value).toBe(same));
  ready();
  await until(() => expect(toasts(document)).toContain('Could not change the file'));
  expect(source.value).toBe(same);
});

test.each(['Markdown', 'Rich'])(
  '%s: a pasted file that is ready later takes none of the words typed meanwhile',
  async (view) => {
    const {session, confirm, ready} = await openApp();
    const {document} = session;
    const source = await newNote(document, 'Start draft end');
    await chooseView(document, view);
    const zen = session.app.hooks.zenEditor();
    const target = view === 'Rich' ? zen.element : source;
    const text = () => (view === 'Rich' ? zen.value : source.value);
    await until(() => expect(text()).toBe('Start draft end'));
    if (view === 'Rich') zen.setSelection(6, 11);
    else source.setSelectionRange(6, 11);
    paste(document, target, [large()]);
    await confirm();

    const words = 'the words typed since';
    const {InputEvent} = session.app.window;
    if (view === 'Rich')
      target.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: words,
        }),
      );
    else fill(source, `Start ${words} end`);
    await until(() => expect(text()).toBe(`Start ${words} end`));

    ready();
    await until(() => expect(text()).toContain('new.txt'));
    expect(
      text()
        .replace(/\n*\[new\.txt\]\(\/assets\/[a-z2-7]{26}\)\n*/, ' ')
        .replace(/ +/g, ' '),
    ).toContain(words);
    expect(text()).toContain('Start');
    expect(text()).toContain('end');
    await saveNote(session);
    await until(async () => expect(await onServer(session, openNoteID(session))).toBe(text()));
  },
);

test('a pasted file replaces the words that were selected when nothing was typed since', async () => {
  const {session, confirm, ready} = await openApp();
  const source = await newNote(session.document, 'Start draft end');
  source.setSelectionRange(6, 11);
  paste(session.document, source, [large()]);
  await confirm();
  ready();
  await until(() => expect(source.value).toContain('new.txt'));
  expect(source.value).not.toContain('draft');
});
