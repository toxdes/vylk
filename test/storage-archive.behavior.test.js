// Files a vault reset left behind, as Preferences lists them, against the real server.
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {open, startServer} from './app-session.js';
import {relayXHR} from './asset-helpers.js';
import {click, until, visible} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

test('Preferences lists the files a vault reset left, and deletes them when asked twice', async () => {
  // An archive as a reset writes it: the old vault's blob, listed with what it held.
  const created = Math.floor(Date.now() / 1000);
  const archive = path.join(server.notesDir, '.vylk-vault-archives', `archive-${created}-test`);
  mkdirSync(archive, {recursive: true});
  const key = 'ar3dkq7mzx2vlp5r6yfh4wncte';
  writeFileSync(
    path.join(archive, 'assets.json'),
    JSON.stringify({keys: [key], files: 2, bytes: 3 * 1024 * 1024}),
  );
  const blob = path.join(server.notesDir, '.vylk-assets', key.slice(0, 2), key);
  mkdirSync(path.dirname(blob), {recursive: true});
  writeFileSync(blob, 'sealed');

  const writer = await open(server, {setupWindow: relayXHR});
  const {document} = writer;
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-files'));
  const row = document.querySelector('#storage-archived-row');
  const summary = () => document.querySelector('#storage-archived-summary').textContent;
  const date = new Date((created + 30 * 24 * 3600) * 1000).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
  });
  await until(() => expect(visible(row)).toBe(true));
  expect(summary()).toBe(`2 files (3 MB). They can't be opened, and are deleted on ${date}.`);

  await click(document.querySelector('#storage-archived-delete'));
  expect(summary()).toBe("Delete 2 files (3 MB) now? This can't be undone.");
  await click(document.querySelector('#storage-archived-cancel'));
  expect(summary()).toMatch(/^2 files \(3 MB\)\. They can't be opened/);
  expect(existsSync(blob)).toBe(true);

  await click(document.querySelector('#storage-archived-delete'));
  await click(document.querySelector('#storage-archived-confirm-delete'));
  await until(() => expect(visible(row)).toBe(false));
  expect(existsSync(blob)).toBe(false);
  // The old notes stay archived until it expires.
  expect(existsSync(archive)).toBe(true);
});
