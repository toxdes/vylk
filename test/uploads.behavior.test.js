// The files this device is sending, against the real server: the status that counts them and
// the dialog that controls them.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {json, newNote, open, saveNote, startServer} from './app-session.js';
import {paste, relayXHR} from './asset-helpers.js';
import '../internal/web/static/js/ui/uploads-dialog.js';
import '../internal/web/static/js/core/assets.js';
import {click, get, menuItems, until, visible} from './user.js';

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
    preferences: {startView: 'split', interactivePreview: false},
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

const pill = (document) => document.querySelector('#editor .uploads-btn');
const rows = (document) =>
  [...document.querySelectorAll('#uploads-list li')].map((row) => ({
    name: row.querySelector('.upload-name').textContent,
    detail: row.querySelector('.upload-detail').textContent,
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
  const dialog = document.querySelector('#uploads-modal');
  await click(get(dialog, 'button', 'Pause: report.txt'));
  expect(rows(document)[0].detail).toBe('Paused, 1 KB of 4 KB');
  expect(held[0].ended).toBe(true);
  expect(pill(document).textContent.trim()).toBe('Upload paused');

  await click(get(dialog, 'button', 'Resume: report.txt'));
  await until(() => expect(held).toHaveLength(2));
  held[1].pass();
  await until(() => expect(rows(document)).toEqual([]));
  expect(visible(document.querySelector('#uploads-empty'))).toBe(true);
  expect(visible(pill(document))).toBe(false);
  await click(document.querySelector('#uploads-close'));
  await until(() => expect(visible(dialog)).toBe(false));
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
  await click(get(document.querySelector('#uploads-modal'), 'button', 'Cancel: plan.txt'));
  await until(() => expect(rows(document)).toEqual([]));
  // The server lets go of it too, although a note still links it.
  await until(async () => {
    const {assets} = await json(session.fetchImpl, '/api/assets');
    expect(assets.some((row) => row.id === id)).toBe(false);
  });
  await click(document.querySelector('#uploads-close'));
  expect(source.value).toBe(text);
  const link = document.querySelector(`#preview a[data-asset-id="${id}"]`);
  await until(() => expect(link.title).toBe('Deleted'));
  await click(link);
  expect(menuItems(document)).toEqual(['Replace with a file…', 'Remove from note']);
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
  await click(document.querySelector('.uploads-btn'));
  const marks = [...document.querySelectorAll('.upload-direct')];
  expect(marks.map(visible)).toEqual([true, false]);
  expect(marks[0].title).toBe('This file goes directly from your device to S3.');
});

test('says how long is left, and what stopped an upload', () => {
  const {describe, summary, timeLeft} = globalThis.VylkUploadsDialog;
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
  const copy = {...file, encrypts: 'a', checked: 0};
  expect(describe(copy, '6 min left')).toBe('Encrypting, 1.2 GB of 2.8 GB, 6 min left');
  expect(describe({...copy, sent: copy.size, checked: 2 ** 30}, '')).toBe(
    'Checking, 1 GB of 2.8 GB',
  );
  expect(describe({...copy, state: 'paused'}, '')).toBe('Paused, 1.2 GB of 2.8 GB');
  const states = (...list) =>
    summary(
      list.map((state) => ({state})),
      43,
    );
  expect(states()).toBeNull();
  expect(states('sending', 'failed', 'paused')).toEqual({state: 'uploading', percent: 43});
  expect(states('failed', 'waiting').state).toBe('failed');
  expect(states('paused').state).toBe('paused');
});
