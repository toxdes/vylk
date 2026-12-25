// The About page against the real server.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {open, startServer} from './app-session.js';
import {click, get, until, visible} from './user.js';

vi.setConfig({testTimeout: 30000});
let server;
beforeAll(async () => {
  server = await startServer();
});
afterAll(() => server?.stop());

test('About links to the licenses of the projects the app includes', async () => {
  const {document, fetchImpl} = await open(server);
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-about'));
  const panel = document.querySelector('#prefs-panel-about');
  await until(() => expect(visible(panel)).toBe(true));
  const link = get(panel, 'link', /^Open source licenses/);
  expect(link.getAttribute('href')).toBe('/licenses');
  expect(link.target).toBe('_blank');

  const response = await fetchImpl('/licenses');
  expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  const text = await response.text();
  expect(text).toMatch(/^Vylk is MIT licensed\./);
  expect(text).toContain('Project: github.com/yuin/goldmark/v2');
  expect(text).toContain('Project: marked');
});
