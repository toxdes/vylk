// Accessibility rules that need no layout, run by axe against the real server.
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {open, startServer} from './app-session.js';
import {click, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
  'utf8',
);
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(() => server?.stop());

// Colour contrast needs rendered colours, so the theme token test checks it instead.
async function violations(window, selector) {
  if (!window.axe) window.eval(axeSource);
  const {violations: found} = await window.axe.run(window.document.querySelector(selector), {
    rules: {'color-contrast': {enabled: false}},
  });
  return found
    .filter((violation) => ['critical', 'serious'].includes(violation.impact))
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(', ')}`,
    );
}

test('the dashboard and preferences have no serious accessibility violations', async () => {
  const {app, document} = await open(server);
  expect(visible(document.querySelector('#dashboard'))).toBe(true);
  expect(await violations(app.window, '#dashboard')).toEqual([]);

  await click(document.querySelector('#prefs-btn'));
  await until(() => expect(visible(document.querySelector('#prefs-modal'))).toBe(true));
  expect(await violations(app.window, '#prefs-modal')).toEqual([]);
});
