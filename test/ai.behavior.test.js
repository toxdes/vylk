// AI Assist against the real server and a fake model provider.
import {afterAll, afterEach, beforeAll, expect, test, vi} from 'vitest';
import {startProvider} from './ai-provider.js';
import {createApp} from './app-harness.js';
import {installAppLifecycle} from './frontend-test-context.js';
import {PASSWORD, device, startServer} from './server-harness.js';
import {all, click, fill, get, until, visible} from './user.js';

// Each test is a whole conversation against a real server; parallel files share the CPU.
vi.setConfig({testTimeout: 60000});
const track = installAppLifecycle();
let server;
let provider;
beforeAll(async () => {
  [server, provider] = await Promise.all([startServer(), startProvider()]);
});
afterAll(async () => {
  await Promise.all([server?.stop(), provider?.stop()]);
});

async function json(fetchImpl, path, options = {}) {
  const response = await fetchImpl(path, {
    ...options,
    headers: {'Content-Type': 'application/json', ...options.headers},
    body: options.body && JSON.stringify(options.body),
  });
  expect(response.ok, `${options.method || 'GET'} ${path} -> ${response.status}`).toBe(true);
  return response.status === 204 ? null : response.json();
}

async function preferences(fetchImpl, values) {
  const current = await json(fetchImpl, '/api/prefs');
  await json(fetchImpl, '/api/prefs', {
    method: 'PATCH',
    headers: {'If-Match': String(current.revision)},
    body: {...current, ...values},
  });
}

// A signed-in device; `ai` saves, checks and defaults a provider configuration first.
async function open({ai = true, model = 'openrouter/free', media} = {}) {
  const fetchImpl = device(server);
  await json(fetchImpl, '/api/login', {method: 'POST', body: {password: PASSWORD}});
  // The AI API answers only while AI is enabled, so clear earlier configurations first.
  await preferences(fetchImpl, {aiEnabled: true, startView: 'editor'});
  for (const {id} of await json(fetchImpl, '/api/ai/configurations'))
    await json(fetchImpl, `/api/ai/configurations/${id}`, {method: 'DELETE'});
  if (!ai) await preferences(fetchImpl, {aiEnabled: false});
  if (ai) {
    const {id} = await json(fetchImpl, '/api/ai/configurations', {
      method: 'POST',
      body: {name: 'Test provider', url: provider.url, key: '', model},
    });
    await json(fetchImpl, `/api/ai/configurations/${id}/check`, {method: 'POST'});
    await json(fetchImpl, `/api/ai/configurations/${id}/default`, {method: 'POST'});
  }
  const requests = [];
  const app = track(
    await createApp({
      fetchImpl: (input, options) => {
        requests.push(String(input));
        return fetchImpl(input, options);
      },
      media,
      preferences: {},
    }),
  );
  await app.hooks.init();
  const {document} = app.window;
  await until(() => expect(visible(document.querySelector('#dashboard'))).toBe(true));
  return {app, document, fetchImpl, requests};
}

async function newNote(document, content) {
  await click(() => get(document, 'button', 'New note'));
  const source = document.querySelector('#note-content');
  await until(() => expect(visible(source)).toBe(true));
  if (content !== undefined) fill(source, content);
  return source;
}

async function send(document, prompt) {
  fill(document.querySelector('#ai-prompt'), prompt);
  await click(() => get(document, 'button', 'Send'));
}

afterEach(() => {
  provider.calls.length = 0;
  provider.routeCalls.length = 0;
});

test('disabled AI stays out of the editor and loads no AI code or API', async () => {
  const {document, requests} = await open({ai: false});
  await newNote(document);
  expect(visible(document.querySelector('#ai-launch'))).toBe(false);
  await click(() => get(document, 'button', 'Preferences'));
  await click(document.querySelector('#prefs-tab-shortcuts'));
  expect(document.querySelector('#shortcut-groups').textContent).not.toContain('Open AI');
  await click(document.querySelector('#prefs-tab-ai'));
  expect(document.querySelector('#pref-ai-enabled').checked).toBe(false);
  expect(document.querySelector('#ai-settings').children).toHaveLength(0);
  expect(requests.filter((path) => path.startsWith('/api/ai/'))).toEqual([]);
});

test('accepting a selection edit saves it and keeps the review open for follow-ups', async () => {
  const {document} = await open();
  const original = '# Private heading\n\n- [ ] Plan launch\n\nUnshared details';
  const source = await newNote(document, original);
  const start = original.indexOf('- [ ]');
  source.setSelectionRange(start, start + '- [ ] Plan launch'.length);
  source.focus();
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'Shared text').value).toBe('selection'));

  await send(document, 'expand launch');
  await until(() => get(document, 'button', 'Accept change'));
  expect(document.querySelector('.ai-message--user p').textContent).toBe('expand launch');
  expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
    'Here is a practical first step.',
  );
  // Only the selection is shared with the provider.
  const request = JSON.stringify(provider.calls.at(-1));
  expect(request).not.toContain('Unshared details');
  expect(request).not.toContain('Private heading');
  expect(source.value).toBe(original);

  // A follow-up question keeps the pending change.
  const pending = document.querySelector('.ai-hunk').dataset.hunkId;
  await send(document, 'which model are you?');
  await until(() =>
    expect([...document.querySelectorAll('.ai-message--assistant p')].at(-1).textContent).toBe(
      'I am an AI language model.',
    ),
  );
  expect(document.querySelector('.ai-hunk').dataset.hunkId).toBe(pending);

  await click(() => get(document, 'button', 'Accept change'));
  const expanded = original.replace(
    '- [ ] Plan launch',
    '- [ ] Draft the launch outline\n- [ ] Review the launch outline',
  );
  await until(() => expect(source.value).toBe(expanded));
  expect(all(document, 'button', 'Undo last acceptance')).toHaveLength(0);

  // The next request shares the accepted text.
  await send(document, 'make it shorter');
  await until(() =>
    expect(document.querySelector('.ai-hunk ins')?.textContent).toBe(
      '- [ ] Draft and review the launch outline',
    ),
  );
  expect(provider.calls.at(-1).messages.at(-1).content).toContain('Draft the launch outline');
  await click(() => get(document, 'button', 'Accept all'));
  await until(() =>
    expect(source.value).toBe(
      original.replace('- [ ] Plan launch', '- [ ] Draft and review the launch outline'),
    ),
  );
  expect(document.querySelectorAll('.ai-review')).toHaveLength(1);
});
