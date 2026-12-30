// What the header says is still on this device, and when it reads that again.
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {expect, test, vi} from 'vitest';
import {until} from './user.js';

await import('../internal/web/static/js/ui/icon.js');
await import('../internal/web/static/js/ui/pending-dialog.js');

const html = readFileSync('internal/web/static/index.html', 'utf8');

test('a failed upload is said before the changes that wait', () => {
  const {summary} = globalThis.VylkPendingDialog;
  const [failed, sending, paused] = ['failed', 'sending', 'paused'].map((state) => ({state}));
  expect(summary([sending, failed], 40, 2)).toEqual({state: 'failed'});
  expect(summary([sending], 40, 2)).toEqual({state: 'pending', count: 2});
  expect(summary([paused, sending], 40)).toEqual({state: 'uploading', percent: 40});
  expect(summary([paused], 40)).toEqual({state: 'paused'});
  expect(summary([], 100)).toBeNull();
});

test('a file added or cancelled in another tab changes the count', async () => {
  const {window} = new JSDOM(html, {url: 'https://vylk.test/'});
  const queue = {notes: new Set(['note']), files: new Set()};
  let uploads = [];
  let changed;
  const showPending = vi.fn();
  const dialog = globalThis.VylkPendingDialog.create({
    document: window.document,
    window,
    assets: {
      uploads: () => uploads,
      info: () => null,
      uploadPercent: () => 0,
      subscribe: (listener) => (changed = listener),
    },
    manualSync: () => true,
    pendingChanges: async () => ({notes: new Set(queue.notes), files: new Set(queue.files)}),
    showPending,
  });
  const says = (count) =>
    until(() => expect(showPending).toHaveBeenLastCalledWith({state: 'pending', count}));
  await dialog.refresh();
  await says(1);
  queue.files.add('file');
  uploads = [{id: 'file', state: 'waiting', sent: 0, size: 1}];
  changed();
  await says(2);
  queue.files.clear();
  uploads = [];
  changed();
  await says(1);
  window.close();
});
