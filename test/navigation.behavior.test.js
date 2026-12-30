// Navigation behaviour against the real server: panels, history and the delete dialog.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {newNote, open, openNoteID, renameNote, saveNote, startServer} from './app-session.js';
import {chooseView, click, fill, press, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

// The browser fixtures saved a split start view and local fonts before every test.
const openApp = (options = {}) =>
  open(server, {preferences: {startView: 'split', interactivePreview: false}, ...options});

const editor = (document) => document.querySelector('#editor');
const dashboard = (document) => document.querySelector('#dashboard');
const prefsModal = (document) => document.querySelector('#prefs-modal');
// An open dialog below another one is inert, so `visible` would call it hidden.
const dialogOpen = (element) => !element.classList.contains('hidden');

for (const [width, media] of [
  [1440, () => false],
  [390, (query) => query.includes('max-width: 640px')],
]) {
  test(`view controls focus the visible writing pane at ${width}px`, async () => {
    const {document} = await openApp({media});
    await click(document.querySelector('#new-note-btn'));
    const source = document.querySelector('#note-content');
    const preview = document.querySelector('#preview');
    const zen = document.querySelector('#zen-source-editor');
    fill(source, Array.from({length: 100}, (_, i) => `Paragraph ${i + 1}.`).join('\n\n'));

    for (const [key, view, target] of [
      ['3', 'Preview', preview],
      // A phone has no room for Split, and shows its Markdown pane.
      ['4', 'Split', source],
      ['1', 'Rich', zen],
      ['2', 'Markdown', source],
    ]) {
      if (view !== 'Split' || width > 640) {
        await chooseView(document, view);
        await until(() => expect(document.activeElement).toBe(target));
      }
      press(document.body, key, {ctrlKey: true});
      await until(() => expect(document.activeElement).toBe(target));
    }

    // Zen keeps the view it wraps, and its controls return to the last editing view.
    press(document.body, '1', {ctrlKey: true});
    press(document.body, '5', {ctrlKey: true});
    await until(() => expect(document.activeElement).toBe(zen));
    await chooseView(document, 'Preview');
    await until(() => expect(document.activeElement).toBe(preview));
    await chooseView(document, 'Rich');
    await until(() => expect(document.activeElement).toBe(zen));
    press(document.body, 'Escape');
    await until(() =>
      expect(document.querySelector('.zen-toggle').getAttribute('aria-pressed')).toBe('false'),
    );
    expect(document.activeElement).toBe(zen);
    press(document.body, '2', {ctrlKey: true});
    press(document.body, '5', {ctrlKey: true});
    await until(() => expect(document.activeElement).toBe(source));
    expect(document.querySelector('#editor').classList.contains('zen-mode')).toBe(true);
  });
}

test('Split shows its Markdown pane on a phone, and both panes once the window is wider', async () => {
  let narrow = true;
  const {document, app} = await openApp({
    media: (query) => /max-width: (640px|40em)/.test(query) && narrow,
  });
  await click(document.querySelector('#new-note-btn'));
  const panes = () =>
    ['editor', 'preview'].filter(
      (name) => !document.querySelector(`.panel-${name}`).classList.contains('panel-hidden'),
    );
  await until(() => expect(panes()).toEqual(['editor']));
  const resize = (value) => {
    narrow = value;
    app.mediaChanged();
  };
  resize(false);
  expect(panes()).toEqual(['editor', 'preview']);
  resize(true);
  expect(panes()).toEqual(['editor']);
  // A view chosen on the phone stays.
  await chooseView(document, 'Preview');
  resize(false);
  expect(panes()).toEqual(['preview']);

  // The dashboard's split layout is a list there too, and says so.
  await click(document.querySelector('#back-btn'));
  await click(() => document.querySelector('.note-layout [data-layout="split"]'));
  const layout = () => document.querySelector('.note-layout [aria-pressed="true"]').dataset.layout;
  expect(layout()).toBe('split');
  resize(true);
  expect(layout()).toBe('list');
});

test('deleting a note asks first, then removes it', async () => {
  const session = await openApp();
  const {document} = session;
  await newNote(document);
  await renameNote(document, 'Note to delete');
  fill(document.querySelector('#note-content'), 'Delete only after confirmation');
  await saveNote(session);
  const noteID = openNoteID(session);
  const noteStatus = async () => (await session.fetchImpl(`/api/notes/${noteID}`)).status;
  await until(async () => expect(await noteStatus()).toBe(200));

  await click(document.querySelector('#note-options-btn'));
  await click(document.querySelector('#delete-btn'));
  await until(() => expect(visible(document.querySelector('#delete-note-modal'))).toBe(true));
  await click(document.querySelector('#delete-note-cancel'));
  await until(() => expect(visible(document.querySelector('#delete-note-modal'))).toBe(false));
  expect(document.activeElement).toBe(document.querySelector('#delete-btn'));
  expect(document.querySelector('#note-title').value).toBe('Note to delete');

  await click(document.querySelector('#delete-btn'));
  await click(document.querySelector('#delete-note-confirm'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  expect(visible(document.querySelector('#note-options-modal'))).toBe(false);
  expect(document.querySelector(`.note-item[data-id="${noteID}"]`)).toBeNull();
  await until(async () => expect(await noteStatus()).toBe(404));
});

test('two in-app Back clicks leave the dashboard and no stale note entry', async () => {
  const session = await openApp();
  const {app, document} = session;
  await newNote(document);
  await renameNote(document, 'History test note');
  fill(document.querySelector('#note-content'), 'History test content');
  await saveNote(session);
  const noteID = openNoteID(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));

  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(visible(editor(document))).toBe(true));
  const noteURL = app.window.location.href;
  const back = document.querySelector('#back-btn');
  back.click();
  back.click();
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await until(() => expect(app.window.location.pathname).toBe('/'));
  expect(app.window.history.state).toMatchObject({app: 'vylk', screen: 'dashboard'});

  app.window.history.back();
  await until(() => expect(app.window.location.href).not.toBe(noteURL));
});

test('browser Back saves the edited note before returning to the dashboard', async () => {
  const session = await openApp();
  const {app, document} = session;
  await newNote(document);
  await renameNote(document, 'Browser Back save test');
  fill(document.querySelector('#note-content'), 'Saved before browser navigation');
  await saveNote(session);
  const noteURL = app.window.location.href;
  const noteID = openNoteID(session);

  fill(document.querySelector('#note-content'), 'Saved before browser navigation and Back');
  app.window.history.back();
  await until(() => expect(app.window.location.pathname).toBe('/'));
  await until(() => expect(visible(dashboard(document))).toBe(true));

  await click(() => document.querySelector(`.note-item[data-id="${noteID}"]`));
  await until(() => expect(app.window.location.href).toBe(noteURL));
  expect(document.querySelector('#note-content').value).toBe(
    'Saved before browser navigation and Back',
  );
});

test('Back returns through linked notes, one note at a time, to the dashboard', async () => {
  const session = await openApp({realMarked: true});
  const {app, document} = session;
  const title = () => document.querySelector('#note-title').value;
  const follow = (name) =>
    click(() =>
      [...document.querySelectorAll('#preview .wiki-link')].find(
        (link) => link.textContent.trim() === name,
      ),
    );
  await newNote(document);
  await renameNote(document, 'Linked B');
  fill(document.querySelector('#note-content'), 'On to [[Linked C]]');
  await saveNote(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await newNote(document);
  await renameNote(document, 'Linked A');
  fill(document.querySelector('#note-content'), 'See [[Linked B]]');
  await saveNote(session);
  const first = app.window.location.pathname;

  await follow('Linked B');
  await until(() => expect(title()).toBe('Linked B'));
  const second = app.window.location.pathname;
  expect(second).not.toBe(first);
  // Following a link to a missing note creates it, one step further on.
  await follow('Linked C');
  await until(() => expect(title()).toBe('Linked C'));
  await until(() => expect([first, second, '/']).not.toContain(app.window.location.pathname));

  await click(document.querySelector('#back-btn'));
  await until(() => expect(app.window.location.pathname).toBe(second));
  await until(() => expect(title()).toBe('Linked B'));
  app.window.history.back();
  await until(() => expect(title()).toBe('Linked A'));
  expect(app.window.location.pathname).toBe(first);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  expect(app.window.location.pathname).toBe('/');
});

test('browser Back closes Preferences and returns to the edited note', async () => {
  const session = await openApp();
  const {app, document} = session;
  await newNote(document);
  await renameNote(document, 'Preferences history test');
  await saveNote(session);
  const noteURL = app.window.location.href;

  await click(document.querySelector('#editor-prefs-btn'));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
  await until(() => expect(app.window.location.pathname).toBe('/preferences'));

  app.window.history.back();
  await until(() => expect(app.window.location.href).toBe(noteURL));
  await until(() => expect(visible(editor(document))).toBe(true));
  await until(() => expect(visible(prefsModal(document))).toBe(false));

  app.window.history.forward();
  await until(() => expect(app.window.location.pathname).toBe('/preferences'));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
});

test('closing note Preferences leaves one Back step to the dashboard', async () => {
  const session = await openApp();
  const {app, document} = session;
  await newNote(document);
  await renameNote(document, 'Preferences close history test');
  await saveNote(session);

  await click(document.querySelector('#editor-prefs-btn'));
  await until(() => expect(app.window.location.pathname).toBe('/preferences'));
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(app.window.location.pathname).not.toBe('/preferences'));

  await click(document.querySelector('#back-btn'));
  await until(() => expect(app.window.location.pathname).toBe('/'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
});

test('closing Preferences from an unsaved note returns to that note', async () => {
  const session = await openApp();
  const {app, document} = session;
  await click(document.querySelector('#new-note-btn'));
  fill(document.querySelector('#note-content'), 'A note in progress');
  await click(document.querySelector('#editor-prefs-btn'));
  await until(() => expect(app.window.location.pathname).toBe('/preferences'));
  await click(document.querySelector('#prefs-tab-editor'));
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(prefsModal(document))).toBe(false));
  await until(() => expect(visible(editor(document))).toBe(true));
  expect(document.querySelector('#note-content').value).toBe('A note in progress');
  await until(() => expect(app.window.location.pathname).toMatch(/^\/[A-Za-z0-9_-]+$/));
});

test('a direct Preferences section URL opens that section', async () => {
  const {app, document} = await openApp({url: 'http://localhost:8080/preferences/encryption'});
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));
  await until(() => expect(visible(dashboard(document))).toBe(true));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
  expect(document.querySelector('#prefs-title').textContent).toBe('Encryption');
  expect(document.querySelector('#prefs-tab-encryption').getAttribute('aria-selected')).toBe(
    'true',
  );
});

test('browser history moves between Preferences and its encryption dialog', async () => {
  const session = await openApp();
  const {app, document} = session;
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption/setup'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(true));

  app.window.history.back();
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(false));
  await until(() => expect(visible(prefsModal(document))).toBe(true));

  app.window.history.forward();
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(true));
  await click(document.querySelector('#password-cancel'));
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
});

test('a public demo offers no change of its password or encryption', async () => {
  const demo = await startServer({VYLK_DISABLE_VAULT_CHANGES: 'true'});
  try {
    const {app, document} = await open(demo, {
      url: 'http://localhost:8080/preferences/encryption/setup',
    });
    await until(() => expect(dialogOpen(prefsModal(document))).toBe(true));
    await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));
    expect(visible(document.querySelector('#starting-password-notice'))).toBe(false);
    expect(visible(document.querySelector('#password-modal'))).toBe(false);
    expect(visible(document.querySelector('#vault-status-copy'))).toBe(true);
    expect(visible(document.querySelector('#vault-open-setup'))).toBe(false);
    await click(document.querySelector('#prefs-tab-account'));
    expect(visible(document.querySelector('#prefs-restore-defaults'))).toBe(true);
    expect(visible(document.querySelector('#account-password-row'))).toBe(false);
    await click(document.querySelector('#prefs-tab-files'));
    expect(document.querySelector('#files-encryption-state').textContent).toBe('Off');
    expect(document.querySelector('#files-encryption-setup').hidden).toBe(true);
  } finally {
    await demo.stop();
  }
});

test('closing a directly linked encryption dialog returns to Preferences', async () => {
  const {app, document} = await openApp({
    url: 'http://localhost:8080/preferences/encryption/setup',
  });
  await until(() => expect(dialogOpen(prefsModal(document))).toBe(true));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(true));
  await click(document.querySelector('#password-cancel'));
  await until(() => expect(visible(document.querySelector('#password-modal'))).toBe(false));
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
});
