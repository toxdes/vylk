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

test('Preferences says that encryption is on while the server removes readable copies', async () => {
  const cleaning = {mode: 'cleaning', vault_id: 'AAAAAAAAAAAAAAAAAAAAAA', epoch: 1};
  const {document} = await open(server, {
    startupSync: false,
    intercept: async (path, options, send) => {
      if (path !== '/api/vault/bootstrap') return send();
      return Response.json({...(await (await send()).json()), ...cleaning});
    },
  });
  const text = (id) => document.querySelector(id).textContent;
  await until(() => expect(text('#vault-status-copy')).toBe('End-to-end encryption is on'));
  expect(text('#vault-overview-copy')).toBe(
    'The server is still removing readable copies of your notes.',
  );
  for (const actions of ['#vault-inactive', '#vault-active'])
    expect(document.querySelector(actions).hidden).toBe(true);
});
