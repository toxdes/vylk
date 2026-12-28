// Screen behaviour against the real server: preferences, dialogs, notes and motion.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {
  PASSWORD,
  newNote,
  open,
  openNoteID,
  renameNote,
  saveNote,
  startServer,
} from './app-session.js';
import {click, fill, press, select, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const openApp = (options = {}) => open(server, options);
const prefsModal = (document) => document.querySelector('#prefs-modal');
const setupModal = (document) => document.querySelector('#vault-setup-modal');
const editor = (document) => document.querySelector('#editor');
const dashboard = (document) => document.querySelector('#dashboard');

test('field errors sit under their field; other failures open an alert', async () => {
  let devicesDown = false;
  const session = await openApp({
    signIn: false,
    startupSync: false,
    intercept: (path, options, send) =>
      devicesDown && path.startsWith('/api/devices/')
        ? Response.json({error: 'Server down'}, {status: 500})
        : send(),
  });
  const {document} = session;
  await until(() =>
    expect(visible(document.querySelector('#login-form')), 'login form').toBe(true),
  );

  const field = document.querySelector('#login-password');
  fill(field, 'not the password');
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() =>
    expect(document.querySelector('#login-error').textContent).toBe('Wrong password'),
  );
  // The error sits under the password field, not in a dialog.
  expect(field.closest('.label-input').nextElementSibling.id).toBe('login-error');
  expect(visible(document.querySelector('#alert-modal'))).toBe(false);

  fill(field, PASSWORD);
  await click(document.querySelector('#login-form button[type="submit"]'));
  await until(() => expect(visible(dashboard(document)), 'dashboard after sign-in').toBe(true));

  devicesDown = true;
  // Another signed-in device, so sign-out targets a row that is not this browser.
  await openApp();
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-account'));
  const otherDevice = () =>
    [...document.querySelectorAll('#devices-list .device-row')].find(
      (row) => !row.textContent.includes('This device'),
    );
  await until(() => expect(otherDevice()).toBeDefined());
  await click(otherDevice().querySelector('.btn-secondary.danger'));
  await click(document.querySelector('#device-signout-confirm'));
  await until(() => expect(visible(document.querySelector('#alert-modal')), 'alert').toBe(true));
  expect(document.querySelector('#alert-message').textContent).not.toBe('');
  expect(document.activeElement).toBe(document.querySelector('#alert-ok'));
  await click(document.querySelector('#alert-ok'));
  await until(() => expect(visible(document.querySelector('#alert-modal'))).toBe(false));
});

test('preferences use a modal with a nested encryption dialog', async () => {
  const {app, document} = await openApp();
  await click(document.querySelector('#prefs-btn'));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
  await until(() => expect(document.activeElement).toBe(document.querySelector('#prefs-title')));

  const appearance = document.querySelector('#prefs-tab-appearance');
  appearance.focus();
  press(appearance, 'ArrowRight');
  const home = document.querySelector('#prefs-tab-home');
  await until(() => expect(document.activeElement).toBe(home));
  expect(home.getAttribute('aria-selected')).toBe('true');
  await until(() => expect(app.window.location.pathname).toBe('/preferences/home'));

  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(visible(setupModal(document))).toBe(true));
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption/setup'));
  // The preferences dialog stays underneath, inert, while its detail is on top.
  expect(prefsModal(document).getAttribute('aria-hidden')).toBe('true');
  expect(prefsModal(document).hasAttribute('inert')).toBe(true);
  expect(setupModal(document).getAttribute('aria-hidden')).toBe('false');
  // The preferences close button stays in its content header, visible under the detail.
  const close = document.querySelector('#prefs-modal .prefs-content-header #prefs-close');
  expect(close).not.toBeNull();
  expect(close.closest('[hidden], .hidden')).toBeNull();
  expect(document.querySelector('#prefs-title').textContent).toBe('Encryption');

  press(document.activeElement, 'Escape');
  await until(() => expect(visible(setupModal(document))).toBe(false));
  await until(() => expect(visible(prefsModal(document))).toBe(true));
  expect(prefsModal(document).getAttribute('aria-hidden')).toBe('false');
  await until(() =>
    expect(document.activeElement).toBe(document.querySelector('#vault-open-setup')),
  );
  await until(() => expect(app.window.location.pathname).toBe('/preferences/encryption'));

  press(document.activeElement, 'Escape');
  await until(() => expect(visible(prefsModal(document))).toBe(false));
  await until(() => expect(document.activeElement).toBe(document.querySelector('#prefs-btn')));
});

test('dashboard note actions are reachable as native controls', async () => {
  const session = await openApp();
  const {document} = session;
  await newNote(document);
  await renameNote(document, 'Keyboard note');
  fill(document.querySelector('#note-content'), 'Keyboard content');
  await saveNote(session);
  const noteID = openNoteID(session);
  await click(document.querySelector('#back-btn'));
  await until(() => expect(visible(dashboard(document))).toBe(true));

  const note = await until(() => {
    const found = document.querySelector(`.note-item[data-id="${noteID}"]`);
    expect(found).not.toBeNull();
    return found;
  });
  expect(note.tagName).toBe('BUTTON');
  expect(note.getAttribute('type')).toBe('button');
  note.focus();
  await until(() => expect(document.activeElement).toBe(note));
  // A pointer click on the filter must not steal focus from the row it re-renders.
  document.querySelector('.note-scope [data-scope="all"]').click();
  await until(() => expect(document.activeElement).toBe(note));
  await until(() => expect(visible(note)).toBe(true));
  note.click();
  await until(() => expect(visible(editor(document))).toBe(true));
});

test('motion choices drive the rendered motion policy and survive reload', async () => {
  const session = await openApp({
    media: (query) => query.includes('prefers-reduced-motion'),
  });
  let {document} = session;
  const motion = () => document.documentElement.dataset.reduceMotion;
  expect(motion()).toBe('system');

  const choose = (value) => select(document.querySelector('#pref-reduce-motion'), value);
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-appearance'));
  await until(() => expect(document.querySelector('#pref-reduce-motion').value).toBe('system'));
  choose('never');
  await until(() => expect(motion()).toBe('never'));
  choose('always');
  await until(() => expect(motion()).toBe('always'));

  ({document} = await session.reload());
  await until(() => expect(motion()).toBe('always'));
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-appearance'));
  await until(() => expect(document.querySelector('#pref-reduce-motion').value).toBe('always'));
  choose('system');
  await until(() => expect(motion()).toBe('system'));
});

test('Preferences remembers each section scroll position', async () => {
  const {document} = await openApp();
  const content = document.querySelector('.prefs-content');
  // jsdom has no layout, so a pane it considers visible reports no box.
  content.getClientRects = () => [{width: 1, height: 1}];
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-editor'));
  content.scrollTop = 150;
  expect(content.scrollTop).toBe(150);

  await click(document.querySelector('#prefs-back'));
  await click(document.querySelector('#prefs-tab-appearance'));
  await until(() => expect(content.scrollTop).toBe(0));
  await click(document.querySelector('#prefs-back'));
  await click(document.querySelector('#prefs-tab-editor'));
  await until(() => expect(content.scrollTop).toBe(150));

  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(prefsModal(document))).toBe(false));
});

test('sign out confirms and returns to the login screen', async () => {
  const {document} = await openApp();
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-account'));
  const rows = () => document.querySelectorAll('#devices-list .device-row');
  const currentRow = () => [...rows()].find((row) => row.textContent.includes('This device'));
  await until(() => expect(currentRow()).toBeDefined());
  expect([...rows()].filter((row) => row.textContent.includes('This device'))).toHaveLength(1);
  expect(document.querySelectorAll('#devices-list .btn-secondary.danger')).toHaveLength(
    rows().length,
  );
  const signOut = () => currentRow().querySelector('.btn-secondary.danger');

  await click(signOut);
  await until(() => expect(visible(document.querySelector('#device-signout-modal'))).toBe(true));
  await until(() =>
    expect(document.activeElement).toBe(document.querySelector('#device-signout-cancel')),
  );
  press(document.activeElement, 'Escape');
  await until(() => expect(visible(document.querySelector('#device-signout-modal'))).toBe(false));
  await until(() => expect(visible(prefsModal(document))).toBe(true));

  await click(signOut);
  await click(document.querySelector('#device-signout-confirm'));
  await until(() => expect(visible(document.querySelector('#login-screen'))).toBe(true));
  await until(() => expect(visible(dashboard(document))).toBe(false));
  await until(() => expect(visible(prefsModal(document))).toBe(false));
});

test('reduced motion skips the screen exit and releases the outgoing screen', async () => {
  const session = await openApp({
    media: (query) => query.includes('prefers-reduced-motion'),
  });
  const {app, document} = session;
  for (const browserBack of [false, true]) {
    await newNote(document);
    await fill(document.querySelector('#note-content'), 'Navigation cleanup');
    await saveNote(session);
    if (browserBack) app.window.history.back();
    else await click(document.querySelector('#back-btn'));
    await until(() => expect(visible(dashboard(document))).toBe(true));
    // A reduced-motion navigation leaves no departing screen behind.
    expect(document.querySelectorAll('.screen-leaving')).toHaveLength(0);
    expect(document.querySelector('#editor').hasAttribute('inert')).toBe(false);
  }
});

test('Back leaves Preferences on a wide screen, however many sections were opened', async () => {
  const {app, document} = await openApp();
  await click(document.querySelector('#prefs-btn'));
  for (const section of ['editor', 'files']) {
    await click(document.querySelector(`#prefs-tab-${section}`));
    await until(() =>
      expect(document.querySelector(`#prefs-tab-${section}`).classList).toContain('active'),
    );
  }
  app.window.history.back();
  await until(() => expect(visible(prefsModal(document))).toBe(false));
});

test('mobile Preferences returns from a section to its list', async () => {
  const {app, document} = await openApp({media: (query) => query.includes('max-width: 640px')});
  const body = document.querySelector('.prefs-page-body');
  await click(document.querySelector('#prefs-btn'));
  expect(body.dataset.view).toBe('list');
  await click(document.querySelector('#prefs-tab-editor'));
  await until(() => expect(body.dataset.view).toBe('section'));
  expect(document.querySelector('#prefs-title').textContent).toBe('Editor');
  await click(document.querySelector('#prefs-back'));
  await until(() => expect(body.dataset.view).toBe('list'));
  await until(() =>
    expect(document.activeElement).toBe(document.querySelector('#prefs-tab-editor')),
  );

  // The Back button of the phone takes the same steps.
  for (const section of ['appearance', 'files']) {
    await click(document.querySelector(`#prefs-tab-${section}`));
    await until(() => expect(body.dataset.view).toBe('section'));
    app.window.history.back();
    await until(() => expect(body.dataset.view).toBe('list'));
    expect(visible(prefsModal(document))).toBe(true);
  }
  await click(document.querySelector('#prefs-tab-editor'));
  await click(document.querySelector('#prefs-close'));
  await until(() => expect(visible(prefsModal(document))).toBe(false));
  await click(document.querySelector('#prefs-btn'));
  expect(body.dataset.view).toBe('list');
  app.window.history.back();
  await until(() => expect(visible(prefsModal(document))).toBe(false));
});
