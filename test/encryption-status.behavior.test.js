// The header encryption status against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {open, startServer} from './app-session.js';
import {until} from './user.js';

vi.setConfig({testTimeout: 45000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server?.stop();
});

const shields = (session) => [...session.app.window.document.querySelectorAll('.e2e-status')];
const shown = (session) => shields(session).filter((button) => !button.hidden);

test('hiding the encryption status hides the "encryption is off" warning, and it stays hidden', async () => {
  const session = await open(server);
  await until(() => shown(session).length > 0);
  expect(shown(session).map((button) => button.dataset.state)).toEqual(
    shields(session).map(() => 'off'),
  );

  await session.app.hooks.savePref('showEncryptionStatus', false);
  expect(shown(session)).toEqual([]);

  await session.start();
  await until(() => shields(session)[0]?.dataset.state === 'off');
  expect(shown(session)).toEqual([]);

  await session.app.hooks.savePref('showEncryptionStatus', true);
  expect(shown(session)).toHaveLength(shields(session).length);
});
