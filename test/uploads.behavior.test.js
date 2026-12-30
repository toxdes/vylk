// The files this device is sending, against the real server: the status that counts them and
// the dialog that controls them.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {json, newNote, open, saveNote, startServer, toasts} from './app-session.js';
import {paste, relayXHR} from './asset-helpers.js';
import {VAULT_PASSWORD, encryptVault, installVaultPlatform} from './vault-platform.js';
import '../internal/web/static/js/ui/pending-dialog.js';
import '../internal/web/static/js/core/assets.js';
import {click, fill, get, menuItems, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

// Holds the bytes of every upload that starts, until the test lets them go.
async function openHeld() {
  const held = [];
  const session = await open(server, {
    preferences: {startView: 'split', interactivePreview: false, autoSave: true},
    realMarked: true,
    setupWindow: (window) => {
      relayXHR(window);
      const Relay = window.XMLHttpRequest;
      window.XMLHttpRequest = class extends Relay {
        send(body) {
          if (this.method !== 'PATCH') return super.send(body);
          held.push(this);
          this.pass = () => super.send(body);
          return undefined;
        }
        abort() {
          this.ended = true;
          this.onabort?.();
        }
      };
    },
  });
  return {session, held};
}

async function attach(session, name, size) {
  const {document} = session;
  const source = await newNote(document, `Files ${name}:\n\n`);
  source.selectionStart = source.selectionEnd = source.value.length;
  paste(document, source, [new File(['x'.repeat(size)], name, {type: 'text/plain'})]);
  await until(() => expect(source.value).toContain('/assets/'));
  const id = source.value.match(/\/assets\/([a-z2-7]{26})/)[1];
  await saveNote(session);
  return id;
}

const pill = (document) => document.querySelector('#editor .pending-btn');
const rows = (document) =>
  [...document.querySelectorAll('#pending-list li')].map((row) => ({
    name: row.querySelector('.pending-name').textContent,
    detail: row.querySelector('.pending-detail').textContent,
  }));

test('the status counts uploads and opens their list, where one pauses and goes on', async () => {
  const {session, held} = await openHeld();
  const {document} = session;
  await attach(session, 'report.txt', 4096);
  await until(() => expect(held).toHaveLength(1));
  held[0].upload.onprogress({loaded: 1024});
  await until(() => expect(visible(pill(document))).toBe(true));
  expect(pill(document).textContent.trim()).toBe('Uploading 25%');

  await click(pill(document));
  expect(rows(document)).toEqual([{name: 'report.txt', detail: '1 KB of 4 KB'}]);
  const dialog = document.querySelector('#pending-modal');
  await click(get(dialog, 'button', 'Pause: report.txt'));
  expect(rows(document)[0].detail).toBe('Paused, 1 KB of 4 KB');
  expect(held[0].ended).toBe(true);
  expect(pill(document).textContent.trim()).toBe('Upload paused');

  await click(get(dialog, 'button', 'Resume: report.txt'));
  await until(() => expect(held).toHaveLength(2));
  held[1].pass();
  await until(() => expect(rows(document)).toEqual([]));
  expect(visible(document.querySelector('#pending-empty'))).toBe(true);
  expect(visible(pill(document))).toBe(false);
  await click(document.querySelector('#pending-close'));
  await until(() => expect(visible(dialog)).toBe(false));
});

test('manual sync counts notes and files together, and lists them until they are sent', async () => {
  let listing = null;
  const session = await open(server, {
    intercept: (path, options, send) =>
      listing && path.startsWith('/api/assets?') ? Response.json(listing) : send(),
    preferences: {startView: 'split', interactivePreview: false, autoSave: false},
    realMarked: true,
    setupWindow: relayXHR,
  });
  const {document} = session;
  const source = await newNote(document, 'Trip:\n\n');
  source.selectionStart = source.selectionEnd = source.value.length;
  const text = {type: 'text/plain'};
  paste(document, source, [
    new File(['x'.repeat(2048)], 'map.txt', text),
    new File(['y'.repeat(1024)], 'plan.txt', text),
  ]);
  await until(() => expect(source.value).toContain('plan.txt'));
  await until(() => expect(pill(document).textContent.trim()).toBe('3 pending'));
  // Longer than an upload takes to show: nothing is sent, and nothing says so.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(visible(pill(document))).toBe(true);
  expect(pill(document).textContent.trim()).toBe('3 pending');

  await click(pill(document));
  const dialog = await until(() => get(document, 'dialog', 'Pending changes'));
  const note = expect.stringMatching(/^Untitled, Trip:/);
  const shown = () => rows(document).map(({name, detail}) => `${name}, ${detail}`);
  expect(shown()).toEqual([note, 'map.txt, 2 KB', 'plan.txt, 1 KB']);
  await click(get(dialog, 'button', 'Cancel: plan.txt'));
  await until(() => expect(shown()).toEqual([note, 'map.txt, 2 KB']));
  expect(pill(document).textContent.trim()).toBe('2 pending');

  await click(get(dialog, 'button', 'Sync now'));
  await until(() => expect(visible(dialog)).toBe(false));
  await until(() => expect(visible(pill(document))).toBe(false));
  const listed = await json(session.fetchImpl, '/api/assets');
  expect(listed.assets.find(({meta}) => meta.name === 'map.txt')?.state).toBe('ready');

  // A new name for a file that is there is a change of its own.
  const id = source.value.match(/map\.txt\]\(\/assets\/([a-z2-7]{26})/)[1];
  await session.app.hooks.assets.rename(id, 'route.txt');
  await until(() => expect(pill(document).textContent.trim()).toBe('1 pending'));
  // The server lists the file again, still by its old name.
  listing = {...listed, sequence: listed.sequence + 1};
  await session.app.hooks.assets.refresh();
  await click(pill(document));
  await until(() => expect(shown()).toEqual(['route.txt, Renamed']));
});

test('a cancelled upload keeps its link, which can be replaced or removed', async () => {
  const {session, held} = await openHeld();
  const {document} = session;
  const id = await attach(session, 'plan.txt', 2048);
  const source = document.querySelector('#note-content');
  const text = source.value;
  await until(() => expect(held).toHaveLength(1));
  await until(() => expect(visible(pill(document))).toBe(true));
  await click(pill(document));
  await click(get(document.querySelector('#pending-modal'), 'button', 'Cancel: plan.txt'));
  await until(() => expect(rows(document)).toEqual([]));
  // The server lets go of it too, although a note still links it.
  await until(async () => {
    const {assets} = await json(session.fetchImpl, '/api/assets');
    expect(assets.some((row) => row.id === id)).toBe(false);
  });
  await click(document.querySelector('#pending-close'));
  expect(source.value).toBe(text);
  const link = document.querySelector(`#preview a[data-asset-id="${id}"]`);
  await until(() => expect(link.title).toBe('Deleted'));
  await click(link);
  expect(menuItems(document)).toEqual(['Replace with a file…', 'Remove from note']);
});

test.each([
  ['as they are', false],
  ['encrypted', true],
])('a file over the limit, stored %s, stays here and can be sent again', async (_, encrypted) => {
  const small = await startServer({VYLK_ASSET_MAX_SIZE: '1K'});
  try {
    // This device has not heard of the limit, as one that was offline from the start.
    let pushes = 0;
    const session = await open(small, {
      preferences: {startView: 'split', interactivePreview: false},
      realMarked: true,
      setupWindow: async (window) => {
        relayXHR(window);
        if (!encrypted) return;
        await installVaultPlatform(window);
        Object.assign(window, {Blob, Response, TransformStream});
      },
      intercept: async (path, options, send) => {
        if (path === '/api/sync/push' || path === '/api/vault/sync/push')
          pushes += options.body.includes('asset.create') ? 1 : 0;
        const response = await send();
        if (!/^\/api\/assets(\?|$)/.test(path) || !response.ok) return response;
        return Response.json({...(await response.json()), max_size: 0});
      },
    });
    if (encrypted) {
      await encryptVault(session);
      await session.reload();
      fill(session.document.querySelector('#login-password'), VAULT_PASSWORD);
      await click(session.document.querySelector('#login-form button[type="submit"]'));
      await until(() => expect(visible(session.document.querySelector('#dashboard'))).toBe(true));
    }
    const source = await newNote(session.document, 'Files:\n\n');
    source.selectionStart = source.selectionEnd = source.value.length;
    paste(session.document, source, [new File(['x'.repeat(2048)], 'big.txt')]);
    await until(() => expect(source.value).toContain('/assets/'));
    await saveNote(session);

    const refused = [{name: 'big.txt', detail: 'Larger than this server allows'}];
    await until(() =>
      expect(toasts(session.document)).toContain(
        'big.txt was not uploaded. Larger than this server allows.',
      ),
    );
    expect(toasts(session.document)).not.toContain('needs attention');

    // The page signs in again on its own.
    await session.reload();
    const before = pushes;
    const failed = () =>
      session.document.querySelector('#editor .pending-btn[data-state="failed"]:not([hidden])');
    await until(() => expect(failed()).not.toBeNull());
    await click(failed());
    expect(rows(session.document)).toEqual(refused);
    expect(pushes).toBe(before);

    await click(
      get(session.document.querySelector('#pending-modal'), 'button', 'Try again: big.txt'),
    );
    await until(() => expect(pushes).toBeGreaterThan(before));
    await until(() => expect(rows(session.document)).toEqual(refused));
  } finally {
    await small.stop();
  }
});

test('leaving the page asks first only while a file is still being saved here', async () => {
  const {session} = await openHeld();
  const {window} = session.app;
  const leave = () => {
    const event = new window.Event('beforeunload', {cancelable: true});
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const {assets} = session.app.hooks;
  expect(leave()).toBe(false);
  const added = assets.addFiles([new File(['x'], 'a.txt', {type: 'text/plain'})]);
  expect(leave()).toBe(true);
  await added;
  expect(leave()).toBe(false);
});

test('marks only the files that go straight to the bucket, and says what that means', async () => {
  const {session} = await openHeld();
  const {document} = session;
  const file = {meta: {name: 'a.zip'}, size: 10, sent: 5, error: '', state: 'sending'};
  vi.spyOn(session.app.hooks.assets, 'uploads').mockReturnValue([
    {...file, id: 'a', direct: true},
    {...file, id: 'b', direct: false},
  ]);
  // The status is drawn again after each sync.
  await session.app.hooks.syncNow({});
  await click(document.querySelector('.pending-btn'));
  const marks = [...document.querySelectorAll('.pending-direct')];
  expect(marks.map(visible)).toEqual([true, false]);
  expect(marks[0].title).toBe('This file goes directly from your device to S3.');
});

test('says how long is left, and what stopped an upload', () => {
  const {describe, summary, timeLeft} = globalThis.VylkPendingDialog;
  expect([30, 61, 360, 5000, 7200].map(timeLeft)).toEqual([
    'under 1 min left',
    '1 min left',
    '6 min left',
    '83 min left',
    '2 hr left',
  ]);
  const file = {state: 'sending', sent: 1.2 * 2 ** 30, size: 2.8 * 2 ** 30, error: ''};
  expect(describe(file, '6 min left')).toBe('1.2 GB of 2.8 GB, 6 min left');
  expect(describe({...file, state: 'waiting', sent: 0}, '')).toBe('Waiting, 2.8 GB');
  expect(describe({...file, state: 'failed', error: 'Not enough space'}, '')).toBe(
    'Not enough space',
  );
  const copy = {...file, encrypts: 'a'};
  expect(describe(copy, '6 min left')).toBe('Encrypting, 1.2 GB of 2.8 GB, 6 min left');
  expect(describe({...copy, state: 'paused'}, '')).toBe('Paused, 1.2 GB of 2.8 GB');
  const states = (...list) =>
    summary(
      list.map((state) => ({state})),
      43,
    );
  expect(states()).toBeNull();
  expect(states('sending', 'waiting', 'paused')).toEqual({state: 'uploading', percent: 43});
  expect(states('failed', 'sending').state).toBe('failed');
  expect(states('paused').state).toBe('paused');
});
