import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {
  json,
  newNote,
  open,
  openNoteID,
  saveNote,
  startServer,
  syncSettled,
} from './app-session.js';
import {click, fill, get, press, until, visible} from './user.js';
import {encryptVault, installVaultPlatform, VAULT_PASSWORD} from './vault-platform.js';

vi.setConfig({testTimeout: 60000});
let server;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => server.stop());

const at = (session, selector) => session.document.querySelector(selector);
const card = (session) => at(session, '.note-item');
const lock = (session) => at(session, '.note-item .note-meta use[href="#icon-lock"]');
const modal = (session) => at(session, '#sensitive-note-modal');
const title = 'Albatross account';
const body = 'Orchid backup';

async function createSensitive(session) {
  await newNote(session.document, body);
  await click(at(session, '#note-options-btn'));
  fill(at(session, '#note-options-title'), title);
  fill(at(session, '#note-tags-entry'), 'penguin,');
  await click(at(session, '#note-options-sensitive'));
  await click(at(session, '#note-options-save'));
  await saveNote(session);
  const id = openNoteID(session);
  await syncSettled(session.app);
  await click(at(session, '#back-btn'));
  await until(() => expect(visible(lock(session))).toBe(true));
  return id;
}

test('sensitive notes mask every Home layout, skip search and ask on each open', async () => {
  const first = await open(server);
  const id = await createSensitive(first);
  const second = await open(server);
  await until(() => expect(visible(lock(second))).toBe(true));
  for (const layout of ['grid', 'split', 'list']) {
    await click(at(second, '.note-layout [data-layout="' + layout + '"]'));
    expect(visible(lock(second))).toBe(true);
    expect(at(second, '.note-item .note-title').textContent).toBe('Hidden for privacy');
    const home = at(second, '#dashboard').innerHTML;
    for (const privateText of [title, body, 'penguin']) expect(home).not.toContain(privateText);
    if (layout === 'split') {
      expect(at(second, '.note-reader-title').textContent).toBe('Hidden for privacy');
      expect(visible(at(second, '.note-reader-sensitive'))).toBe(true);
      expect(at(second, '.note-reader-body').textContent).toBe('');
      await click(at(second, '.note-reader-open'));
    } else await click(card(second));
    await until(() => expect(visible(modal(second))).toBe(true));
    expect(second.document.activeElement).toBe(at(second, '#sensitive-note-cancel'));
    expect(visible(at(second, '#editor'))).toBe(false);
    press(second.document.activeElement, 'Escape');
    await until(() => expect(visible(modal(second))).toBe(false));
  }
  const search = at(second, '#note-search');
  for (const term of ['albatross', 'orchid', 'penguin']) {
    fill(search, term);
    await until(() => expect(at(second, '.note-empty')?.textContent).toContain(term));
    expect(card(second)).toBeNull();
  }
  fill(search, '');
  await click(() => card(second));
  await click(() => at(second, '#sensitive-note-open'));
  await until(() => expect(at(second, '#note-content').value).toBe(body));
  expect(at(second, '#note-title').value).toBe(title);
  await second.reload();
  await until(() => expect(visible(modal(second))).toBe(true));
  expect(visible(at(second, '#editor'))).toBe(false);
  await click(at(second, '#sensitive-note-cancel'));
  await until(() => expect(openNoteID(second)).toBe(''));
  await until(() => expect(visible(modal(second))).toBe(false));
  await click(card(second));
  await click(() => at(second, '#sensitive-note-open'));
  await click(() => at(second, '#note-options-btn'));
  expect(at(second, '#note-options-sensitive').checked).toBe(true);
  await click(at(second, '#note-options-sensitive'));
  await click(at(second, '#note-options-save'));
  await saveNote(second);
  await until(async () =>
    expect((await json(second.fetchImpl, '/api/notes/' + id)).sensitive).toBeFalsy(),
  );
  await first.app.hooks.syncNow();
  await until(() => expect(card(first).textContent).toContain(title));
});

test('Hide sensitive notes follows the user to another device and can be undone', async () => {
  const first = await open(server);
  await createSensitive(first);
  async function toggleAndClose(session) {
    await click(at(session, '#pref-home-hide-sensitive'));
    await click(at(session, '#prefs-close'));
    await until(() => expect(visible(at(session, '#prefs-modal'))).toBe(false));
  }
  await click(at(first, '#prefs-btn'));
  await click(at(first, '#prefs-tab-home'));
  await toggleAndClose(first);
  await until(async () =>
    expect((await json(first.fetchImpl, '/api/prefs')).homeHideSensitive).toBe(true),
  );
  const second = await open(server);
  expect(card(second)).toBeNull();
  const list = at(second, '#note-list');
  expect(list.textContent).toBe('1 sensitive note hidden · Preferences');
  await click(get(list, 'link', 'Preferences'));
  const toggle = at(second, '#pref-home-hide-sensitive');
  await until(() => expect(second.document.activeElement).toBe(toggle));
  expect(second.app.window.location.pathname).toBe('/preferences/home');
  expect(visible(toggle)).toBe(true);
  expect(toggle.checked).toBe(true);
  expect(card(second)).toBeNull();
  await toggleAndClose(second);
  await until(() => expect(visible(lock(second))).toBe(true));
  expect(list.querySelector('.note-hidden-count')).toBeNull();
});

test('conversion and encrypted saves keep sensitivity inside the encrypted summary', async () => {
  const options = {setupWindow: installVaultPlatform};
  const first = await open(server, options);
  const id = await createSensitive(first);
  await encryptVault(first);
  const saves = [];
  async function unlock() {
    const session = await open(server, {
      ...options,
      signIn: false,
      startupSync: false,
      intercept(path, options, send) {
        if (path === '/api/sync/push')
          saves.push(
            ...JSON.parse(options.body).operations.filter((op) => op.type === 'note.save'),
          );
        return send();
      },
    });
    fill(at(session, '#login-password'), VAULT_PASSWORD);
    await click(at(session, '#login-form button[type="submit"]'));
    await until(() => expect(visible(lock(session))).toBe(true));
    await click(card(session));
    await click(() => at(session, '#sensitive-note-open'));
    await until(() => expect(visible(at(session, '#note-content'))).toBe(true));
    return session;
  }
  const second = await unlock();
  fill(at(second, '#note-content'), 'Edited after encryption');
  await saveNote(second);
  await until(() => expect(saves.some((op) => op.note_id === id)).toBe(true));
  await syncSettled(second.app);
  for (const save of saves) {
    expect(save.summary).toBeTruthy();
    expect(save).not.toHaveProperty('sensitive');
  }
  const third = await unlock();
  expect(at(third, '#note-content').value).toBe('Edited after encryption');
  // Opening a note ends with a read for conflicts; a write waits for it.
  await third.app.hooks.setOfflineState('test-note-opened', true);
});
