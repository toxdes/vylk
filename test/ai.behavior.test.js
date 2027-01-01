// AI Assist against the real server and a fake model provider.
import {afterAll, afterEach, beforeAll, expect, test, vi} from 'vitest';
import {startProvider} from './ai-provider.js';
import {
  PASSWORD,
  json,
  newNote,
  open as openSession,
  openNoteID,
  preferences,
  saveRemote,
  setOffline,
  startServer,
  storedNote,
  synced,
  toasts,
} from './app-session.js';
import {device} from './server-harness.js';
import {IDBObjectStore} from 'fake-indexeddb';
import {
  accessibleName,
  all,
  chooseView,
  click,
  disabled,
  fill,
  get,
  press,
  select,
  until,
  visible,
} from './user.js';

// Each test is a whole conversation against a real server; parallel files share the CPU.
vi.setConfig({testTimeout: 60000});
let server;
let provider;
beforeAll(async () => {
  [server, provider] = await Promise.all([startServer(), startProvider()]);
});
afterAll(async () => {
  await Promise.all([server?.stop(), provider?.stop()]);
});

// A signed-in device; `ai` saves, checks and defaults a provider configuration first.
async function open({ai = true, model = 'openrouter/free', media, intercept} = {}) {
  const admin = device(server);
  await json(admin, '/api/login', {method: 'POST', body: {password: PASSWORD}});
  // The AI API answers only while AI is enabled, so clear earlier configurations first.
  await preferences(admin, {aiEnabled: true, startView: 'editor'});
  for (const {id} of await json(admin, '/api/ai/configurations'))
    await json(admin, `/api/ai/configurations/${id}`, {method: 'DELETE'});
  if (!ai) await preferences(admin, {aiEnabled: false});
  else {
    const {id} = await json(admin, '/api/ai/configurations', {
      method: 'POST',
      body: {name: 'Test provider', url: provider.url, key: '', model},
    });
    await json(admin, `/api/ai/configurations/${id}/check`, {method: 'POST'});
    await json(admin, `/api/ai/configurations/${id}/default`, {method: 'POST'});
  }
  return openSession(server, {media, intercept});
}

async function send(document, prompt) {
  fill(await until(() => get(document, 'textbox', 'Message')), prompt);
  await click(() => get(document, 'button', 'Send'));
}

async function discardIfAsked(document) {
  const dialog = all(document, 'dialog', 'Discard AI conversation?')[0];
  if (dialog) await click(get(dialog, 'button', 'Discard conversation'));
}

async function shareNote(document) {
  select(await until(() => get(document, 'combobox', 'Shared text')), 'note');
  await discardIfAsked(document);
}

async function stageTwoEdits(document) {
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'two edits');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));
  return source;
}

async function closeAI(document) {
  await click(() => get(document, 'button', 'Close AI'));
  await discardIfAsked(document);
  await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
}

// The sync cursor the app has stored, read the way a second tab would.
async function storedSequence(indexedDB) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('vylk-offline');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const get = db.transaction('state', 'readonly').objectStore('state').get('syncSequence');
    return await new Promise((resolve) => {
      get.onsuccess = () => resolve(Number(get.result?.value || 0));
    });
  } finally {
    db.close();
  }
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

test('whole-note proofreading saves accepted hunks and leaves rejected text unchanged', async () => {
  const session = await open();
  const original = '# Draft\n\nHe go home yesterday.\n\nShe walk to work.\n';
  await newNote(session.document, original);
  await synced(session.document);
  const {document} = await session.reload();
  const source = document.querySelector('#note-content');
  await until(() => expect(source.value).toBe(original));

  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'fix grammar in the whole note');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));
  expect(document.querySelector('.ai-hunk del .ai-diff-word').textContent).toBe('go');
  expect(document.querySelector('.ai-hunk ins .ai-diff-word').textContent).toBe('went');
  expect(source.value).toBe(original);

  const proofread = '# Draft\n\nHe went home yesterday.\n\nShe walk to work.\n';
  await click(all(document, 'button', 'Accept change')[0]);
  await until(() => expect(source.value).toBe(proofread));
  await click(() => get(document, 'button', 'Reject change'));
  await until(() => expect(all(document, 'button', 'Reject change')).toHaveLength(0));
  expect(source.value).toBe(proofread);
  await closeAI(document);

  const reloaded = await session.reload();
  await until(() => expect(reloaded.document.querySelector('#note-content').value).toBe(proofread));
});

test('retries a failed local acceptance save before allowing further changes', async () => {
  const session = await open();
  const {document} = session;
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  source.focus();
  source.setSelectionRange(0, source.value.length);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'two edits');
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(2));

  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, ...rest) {
    if (this.name === 'notes' && value.content === 'FIRST\nsecond') {
      IDBObjectStore.prototype.put = put;
      throw new DOMException('Simulated storage failure', 'QuotaExceededError');
    }
    return put.call(this, value, ...rest);
  };
  try {
    await click(all(document, 'button', 'Accept change')[0]);
    const retry = await until(() => get(document, 'button', 'Retry save'));
    expect(source.value).toBe('first\nsecond');
    expect(disabled(get(document, 'button', 'Send'))).toBe(true);
    expect(disabled(get(document, 'button', 'Accept change'))).toBe(true);
    await click(retry);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  await until(() => expect(source.value).toBe('FIRST\nsecond'));
  expect(all(document, 'button', 'Retry save')).toHaveLength(0);
  await click(() => get(document, 'button', 'Accept change'));
  await until(() => expect(source.value).toBe('FIRST\nSECOND'));
  await closeAI(document);

  const reloaded = await session.reload();
  await until(() =>
    expect(reloaded.document.querySelector('#note-content').value).toBe('FIRST\nSECOND'),
  );
});

test('mobile prompt-only conversation renders untrusted answers as text', async () => {
  // A brand-new blank note has no remote record yet. Force a full snapshot while AI is
  // open; absence from that snapshot must not mean deletion.
  let snapshotArmed = false;
  let forcedSnapshot = false;
  const intercept = async (path, options, send) => {
    const response = await send();
    if (!snapshotArmed || forcedSnapshot || !path.startsWith('/api/sync?')) return response;
    forcedSnapshot = true;
    const data = await response.json();
    return Response.json({...data, resetRequired: true}, {status: response.status});
  };
  const {app, document, fetchImpl} = await open({
    media: (query) => query.includes('max-width: 640px'),
    intercept,
  });
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'Shared text').value).toBe('none'));

  // A new device's first sync, done by `open`, only learns the server's identity.
  // Advance the real server cursor instead of overwriting it during an active sync.
  await json(fetchImpl, '/api/notes', {
    method: 'POST',
    body: {title: 'Sync fixture', tags: '', content: 'Existing server note', base_revision: 0},
  });
  const {nextSequence} = await json(fetchImpl, '/api/sync?since=0&limit=100');
  expect(nextSequence).toBeGreaterThan(0);
  snapshotArmed = true;
  app.window.dispatchEvent(new app.window.Event('online'));
  await until(async () =>
    expect(await storedSequence(app.window.indexedDB)).toBeGreaterThanOrEqual(nextSequence),
  );
  expect(forcedSnapshot).toBe(true);
  expect(document.querySelectorAll('.ai-review')).toHaveLength(1);

  await send(document, 'give me ideas');
  const conversation = document.querySelector('.ai-conversation');
  await until(() =>
    expect(conversation.textContent).toContain('<script>alert("safe text")</script>'),
  );
  expect(conversation.querySelector('script')).toBeNull();
  expect(all(document, 'button', 'Accept changes')).toHaveLength(0);
  await closeAI(document);
  expect(document.querySelector('#note-content').readOnly).toBe(false);
});

test('preferences test a configuration before Save', async () => {
  let testRoute = null;
  const {document} = await open({
    ai: false,
    intercept: async (path, options, send) => {
      const response = await send();
      return path === '/api/ai/configurations/test' && testRoute ? testRoute(response) : response;
    },
  });
  await click(() => get(document, 'button', 'Preferences'));
  await click(document.querySelector('#prefs-tab-ai'));
  await click(get(document, 'checkbox', /^Enable AI Assist/));
  await click(() => get(document, 'button', 'Manage providers'));
  await click(() => get(document, 'button', 'Add provider'));
  const form = await until(() => document.querySelector('.ai-config-form'));
  const field = (role, name) => get(form, role, name);
  const testButton = () => field('button', /^Test(ing)?$/);
  const save = () => field('button', 'Save');
  const contextWindow = field('spinbutton', 'Context window (tokens)');
  const parallel = field('spinbutton', 'Parallel requests');
  const result = form.querySelector('.ai-test-result');
  expect(visible(get(document, 'dialog', 'Add provider'))).toBe(true);
  // Limits unlock only once a test passes for the current connection.
  expect([testButton(), save(), contextWindow, parallel].map(disabled)).toEqual([
    true,
    true,
    true,
    true,
  ]);

  fill(field('textbox', 'Name'), 'UI configured provider');
  fill(field('textbox', 'Endpoint'), 'https://openrouter.ai/api/v1');
  fill(field('textbox', 'Model'), 'openrouter/free');
  expect(disabled(testButton())).toBe(true);
  // A hosted endpoint needs a key before it can be tested.
  fill(field('textbox', 'API Key'), 'test-key');
  expect(disabled(testButton())).toBe(false);
  fill(field('textbox', 'Endpoint'), provider.url);

  // A failed test is a connection failure, not one field's: it is an error toast.
  testRoute = () =>
    Response.json(
      {error: 'Provider rejected this API key.', code: 'ai_request_failed'},
      {status: 400},
    );
  await click(testButton());
  await until(() =>
    expect(document.querySelector('#toast-region .toast.error')?.textContent).toBe(
      'Provider rejected this API key.',
    ),
  );
  expect(form.querySelectorAll('.field-error')).toHaveLength(0);
  expect(disabled(save())).toBe(true);
  expect(result.textContent).toBe('');

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  testRoute = async (response) => {
    await gate;
    return response;
  };
  await click(testButton());
  await until(() => expect(testButton().textContent.trim()).toBe('Testing'));
  expect(disabled(testButton())).toBe(true);
  expect(disabled(save())).toBe(true);
  release();
  await until(() => expect(result.textContent).toBe('OK'));
  testRoute = null;
  expect(contextWindow.value).toBe('128000');
  expect([contextWindow, parallel, testButton(), save()].map(disabled)).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(document.activeElement).toBe(testButton());

  // Changing the connection invalidates the test.
  fill(field('textbox', 'Model'), '');
  expect([testButton(), save(), contextWindow].map(disabled)).toEqual([true, true, true]);
  expect(result.textContent).toBe('');
  fill(field('textbox', 'Model'), 'openrouter/free');
  expect(disabled(save())).toBe(true);
  await click(testButton());
  await until(() => expect(result.textContent).toBe('OK'));
  // Appearance changes keep the passed test, so saving never needs a quiet retest.
  for (const theme of ['default-dark', 'default-light']) {
    await click(document.querySelector('#ai-providers-close'));
    await click(() => document.querySelector('#prefs-tab-appearance'));
    select(get(document, 'combobox', /^Theme/), theme);
    await click(document.querySelector('#prefs-tab-ai'));
    await click(get(document, 'button', 'Manage providers'));
    await until(() => expect(result.textContent).toBe('OK'));
  }

  await click(save());
  const row = await until(() => {
    const found = [...document.querySelectorAll('.ai-configuration')].find((node) =>
      node.textContent.includes('UI configured provider'),
    );
    expect(found?.textContent).toContain('Ready');
    return found;
  });
  await click(get(row, 'button', 'More actions for UI configured provider'));
  await click(() => get(document, 'menuitem', 'Edit'));
  const key = await until(() =>
    get(document.querySelector('.ai-config-form'), 'textbox', 'API Key'),
  );
  expect(key.value).toBe('');
  expect(key.placeholder).toMatch(/^Saved\./);
  expect(disabled(get(document.querySelector('.ai-config-form'), 'button', 'Save'))).toBe(true);

  await click(document.querySelector('#ai-providers-close'));
  await click(() => get(document, 'checkbox', /^Enable AI Assist/));
  await until(() => expect(document.querySelector('#ai-settings').children).toHaveLength(0));
  await click(document.querySelector('#prefs-tab-shortcuts'));
  expect(document.querySelector('#shortcut-groups').textContent).not.toContain('Open AI');
});

test('AI Assist enable and disable propagate between devices', async () => {
  const devices = [await open({ai: false}), await open({ai: false})];
  const [first, second] = devices.map(({document}) => document);
  for (const document of [first, second]) {
    await click(() => get(document, 'button', 'Preferences'));
    await click(document.querySelector('#prefs-tab-ai'));
  }
  await click(get(first, 'checkbox', /^Enable AI Assist/));
  await until(() => expect(second.querySelector('#pref-ai-enabled').checked).toBe(true));
  await click(get(second, 'checkbox', /^Enable AI Assist/));
  await until(() => expect(first.querySelector('#pref-ai-enabled').checked).toBe(false));
  expect((await json(devices[0].fetchImpl, '/api/prefs')).aiEnabled).toBe(false);
});

test('a same-content remote save keeps the staged review', async () => {
  const session = await open();
  const {document} = session;
  const source = await newNote(document, '- [ ] Plan launch');
  await synced(document);
  const noteID = openNoteID(session);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'expand launch');
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(1));

  const current = await json(session.fetchImpl, `/api/notes/${noteID}`);
  const saved = await json(session.fetchImpl, '/api/notes', {
    method: 'POST',
    body: {
      id: current.id,
      title: current.title,
      tags: current.tags,
      content: current.content,
      base_revision: current.revision,
    },
  });
  expect(saved.revision).toBeGreaterThan(current.revision);
  await until(async () => {
    const note = await storedNote(session.indexedDB, noteID);
    expect(note?.revision === saved.revision || note?.base_revision === saved.revision).toBe(true);
  });

  expect(document.querySelectorAll('.ai-review')).toHaveLength(1);
  await click(() => get(document, 'button', 'Accept all'));
  await until(() =>
    expect(source.value).toBe('- [ ] Draft the launch outline\n- [ ] Review the launch outline'),
  );
});

test('a remote note edit keeps the AI conversation without overwriting that edit', async () => {
  const session = await open();
  const {document} = session;
  const source = await newNote(document, '- [ ] Plan launch');
  await synced(document);
  const noteID = openNoteID(session);
  source.focus();
  source.setSelectionRange(0, source.value.length);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'expand launch');
  await click(() => get(document, 'button', 'Accept all'));
  const accepted = '- [ ] Draft the launch outline\n- [ ] Review the launch outline';
  await until(() => expect(source.value).toBe(accepted));
  // Accepted changes sync without closing AI, so the remote edit builds on them.
  await until(async () =>
    expect((await json(session.fetchImpl, `/api/notes/${noteID}`)).content).toBe(accepted),
  );

  await saveRemote(session.fetchImpl, noteID, 'Changed on another device');
  await until(() => expect(source.value).toBe('Changed on another device'));
  expect(visible(get(document, 'textbox', 'Message'))).toBe(true);
  expect(document.querySelector('.ai-message--user p').textContent).toBe('expand launch');
});

test('a same-line conflict keeps AI open and rebases onto the resolution', async () => {
  let holdPushes = false;
  let releasePush;
  const held = new Promise((resolve) => (releasePush = resolve));
  const session = await open({
    intercept: async (path, options, send) => {
      if (holdPushes && path === '/api/sync/push') await held;
      return send();
    },
  });
  const {document} = session;
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  const noteID = openNoteID(session);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'two edits');
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(2));

  // Hold pushes so the accepted change stays local while another device edits.
  holdPushes = true;
  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() => expect(source.value).toBe('FIRST\nsecond'));
  await saveRemote(session.fetchImpl, noteID, 'first edited elsewhere\nsecond');
  releasePush();
  await until(() => expect(visible(document.querySelector('#conflict-modal'))).toBe(true));
  expect(visible(get(document, 'textbox', 'Message'))).toBe(true);
  expect(document.querySelector('.ai-message--user p').textContent).toBe('two edits');
  await until(() => expect(source.value).toBe('first edited elsewhere\nsecond'));

  await click(() => get(document, 'button', 'Use this device'));
  await click(() => get(document, 'button', 'Save resolution'));
  await until(() => expect(visible(document.querySelector('#conflict-modal'))).toBe(false));
  await until(() => expect(source.value).toBe('FIRST\nsecond'));
  expect(all(document, 'button', 'Accept change')).toHaveLength(1);
  await click(() => get(document, 'button', 'Accept change'));
  await until(() => expect(source.value).toBe('FIRST\nSECOND'));
});

test('keyboard review keeps focus through a failed accept and saves the change', async () => {
  let failReview = true;
  const session = await open({
    intercept: (path, options, send) => {
      if (!failReview || !path.endsWith('/review')) return send();
      failReview = false;
      return Response.json(
        {error: 'Review failed; try again.', code: 'ai_request_failed'},
        {status: 400},
      );
    },
  });
  const {document} = session;
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  source.focus();
  source.setSelectionRange(0, source.value.length);
  press(source, 'e', {ctrlKey: true});
  press(source, 'a');
  const prompt = await until(() => get(document, 'textbox', 'Message'));
  await until(() => expect(document.activeElement).toBe(prompt));
  fill(prompt, 'two edits');
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(false));
  expect(document.activeElement).toBe(prompt);
  press(prompt, 'Enter');
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(2));

  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toBe(
      'Review failed; try again.',
    ),
  );
  // The failed attempt leaves the same control focused, so a retry is one key away.
  expect(document.activeElement).toBe(all(document, 'button', 'Accept change')[0]);
  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(1));
  expect(document.activeElement).toBe(all(document, 'button', 'Accept change')[0]);

  await click(() => get(document, 'button', 'Reject change'));
  await until(() => expect(all(document, 'button', 'Accept change')).toHaveLength(0));
  expect(document.activeElement).toBe(get(document, 'textbox', 'Message'));
  expect(document.querySelectorAll('.ai-review')).toHaveLength(1);
  expect(source.value).toBe('FIRST\nsecond');
});

test('sends a whole-note request directly and reviews combined diffs in the editor', async () => {
  const {document, requests} = await open();
  const original =
    '# Draft\n\n' +
    Array.from(
      {length: 360},
      (_, i) => `Paragraph ${i}: He go home after work. Keep this sentence.\n\n`,
    ).join('');
  const source = await newNote(document, original);
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  const before = provider.calls.length;
  const requestsBefore = requests.length;
  await send(document, 'chunk-proofread');

  const status = () => document.querySelector('.ai-query-status');
  await until(() => expect(status().textContent).toMatch(/^Working\d+s$/));
  expect(disabled(get(document, 'combobox', 'Shared text'))).toBe(true);
  await until(() => expect(visible(document.querySelector('.ai-hunk'))).toBe(true));
  // Suggested changes stay beside the note they change, never in the conversation.
  expect(document.querySelectorAll('.ai-review .ai-hunk')).toHaveLength(0);
  expect(visible(document.querySelector('.panel-editor .ai-note-review'))).toBe(true);
  expect(document.querySelector('.ai-source-text').textContent).toBe('# Draft\n\n');
  expect(visible(source)).toBe(false);
  expect(source.value).toBe(original);
  // One read of the finished job, not a poll per section.
  const polls = requests.slice(requestsBefore).filter((path) => /[?&]job=1/.test(path));
  expect(polls).toHaveLength(1);
  expect(polls[0]).toContain('wait=1');

  const sectionCalls = provider.calls.slice(before);
  expect(sectionCalls.length).toBeGreaterThan(1);
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
      'Suggested changes are ready to review.',
    ),
  );
  await until(() => expect(status().textContent).toBe(''));
  let covered = '';
  // Sections run in parallel, so arrival order is not source order.
  const contexts = sectionCalls
    .map((call) => JSON.parse(call.messages.at(-1).content))
    .sort((a, b) => a.section - b.section);
  for (const context of contexts) {
    expect(context.sections).toBe(sectionCalls.length);
    expect(context.read_only_before).toBeDefined();
    expect(context.read_only_after).toBeDefined();
    covered += context.blocks.map((block) => block.text).join('');
  }
  expect(covered).toBe(original);

  await click(() => get(document, 'button', 'Accept all'));
  await until(() => expect(visible(source)).toBe(true));
  await until(() => expect(source.value).toBe(original.replaceAll('He go', 'He goes')));
});

test('cancels a section job and starts another query without stale changes', async () => {
  const {document} = await open();
  const original = Array.from(
    {length: 240},
    (_, i) => `Paragraph ${i}: He go home after work.\n\n`,
  ).join('');
  const source = await newNote(document, original);
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'chunk-cancel');
  const status = () => document.querySelector('.ai-query-status');
  await until(() => expect(status().textContent).toMatch(/^Working\d+s$/));

  await click(() => get(document, 'button', 'Cancel request'));
  await until(() => expect(toasts(document)).toContain('Request cancelled.'));
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(0);
  expect(source.value).toBe(original);

  select(get(document, 'combobox', 'Shared text'), 'none');
  await discardIfAsked(document);
  await send(document, 'give me ideas');
  await until(() =>
    expect(document.querySelector('.ai-message--assistant').textContent).toContain(
      'Try a small prototype.',
    ),
  );
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(0);
});

test('selects unchanged text from editor diff review as a fresh context', async () => {
  const {document} = await open();
  const original = 'first\nsecond\nUntouched paragraph';
  const source = await newNote(document, original);
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'two edits');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));

  const lastSourceText = [...document.querySelectorAll('.ai-source-text')].at(-1);
  const text = lastSourceText.firstChild;
  const {defaultView: window} = document;
  const review = document.querySelector('.ai-note-review');
  review.getBoundingClientRect = () => new window.DOMRect(0, 80, 800, 400);
  review.querySelector('.ai-diff-header').getBoundingClientRect = () =>
    new window.DOMRect(0, 80, 800, 40);
  window.Range.prototype.getClientRects = () => [
    new window.DOMRect(50, 122 - review.scrollTop, 110, 20),
  ];
  const range = document.createRange();
  range.setStart(text, text.textContent.indexOf('Untouched'));
  range.setEnd(text, text.textContent.length);
  const selection = document.defaultView.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new document.defaultView.Event('selectionchange'));

  const useAI = await until(() => get(document, 'button', 'Use AI'));
  expect(parseFloat(useAI.parentElement.style.top)).toBeGreaterThan(142);
  review.scrollTop = 30;
  review.dispatchEvent(new window.Event('scroll'));
  await until(() => expect(visible(useAI)).toBe(false));
  review.scrollTop = 0;
  review.dispatchEvent(new window.Event('scroll'));
  await click(useAI);
  await discardIfAsked(document);
  await until(() =>
    expect(document.querySelector('.ai-context-mirror mark').textContent).toMatch(
      /^Untouched paragraph/,
    ),
  );
  expect(document.querySelectorAll('.ai-message')).toHaveLength(0);
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(0);
  expect(visible(source)).toBe(true);
  expect(source.value).toBe(original);
});

test('inline retry replans a failed section job against the same note', async () => {
  const {document} = await open();
  const original = Array.from(
    {length: 480},
    (_, i) => `Paragraph ${i}: He go home after work.\n\n`,
  ).join('');
  const source = await newNote(document, original);
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  const query = 'chunk-proofread multi-retry-once';
  await send(document, query);
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toContain(
      "Couldn't complete this request. Your note hasn't changed.",
    ),
  );

  const retried = () =>
    provider.calls.filter((call) => call.messages.at(-1).content.includes('multi-retry-once'))
      .length;
  const beforeRetry = retried();
  await click(() => get(document, 'button', 'retry'));
  await until(() => expect(visible(document.querySelector('.ai-hunk'))).toBe(true));
  expect(document.querySelector('.ai-message--user p').textContent).toBe(query);
  expect(source.value).toBe(original);
  expect(retried() - beforeRetry).toBe(
    JSON.parse(provider.calls.at(-1).messages.at(-1).content).sections,
  );
});

test('shows elapsed time beside Working and replaces it with the completed duration', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const session = await open({
    intercept: async (path, options, send) => {
      if (path.endsWith('/plan')) await held;
      return send();
    },
  });
  const {document} = session;
  await newNote(document, 'first\nsecond');
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'give me ideas');
  const status = document.querySelector('.ai-query-status');
  try {
    await until(() => expect(status.textContent).toMatch(/^Working\d+s$/));
    const elapsed = () =>
      [...status.querySelectorAll('span[aria-hidden="true"]')].find(
        (node) => !node.classList.contains('spinner'),
      );
    await until(() => expect(elapsed().textContent).toMatch(/^[1-9]\d*s$/));
    expect(visible(status.querySelector('.spinner'))).toBe(true);
  } finally {
    release();
  }
  await until(() => expect(status.textContent).toMatch(/^Took /));
  expect(status.querySelectorAll('.spinner')).toHaveLength(0);
  await closeAI(document);
});

test('thinking stays hidden when the provider cannot control reasoning', async () => {
  const session = await open();
  const {document} = session;
  await newNote(document);
  const calls = provider.calls.length;
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(visible(document.querySelector('.ai-review'))).toBe(true));
  expect(await json(session.fetchImpl, '/api/ai/capabilities')).toMatchObject({
    thinking_controllable: false,
  });
  expect(all(document, 'checkbox', 'Use thinking (slower)')).toHaveLength(0);
  expect(provider.calls).toHaveLength(calls);
  await closeAI(document);
});

test('optional thinking starts unchecked and sends the per-request choice', async () => {
  const plans = [];
  const session = await open({
    intercept: async (path, options, send) => {
      if (path === '/api/ai/capabilities') return Response.json({thinking_controllable: true});
      if (path === '/api/ai/sessions' && options?.method === 'POST') {
        const created = await (await send()).json();
        return Response.json({...created, thinking_controllable: true});
      }
      if (path.endsWith('/plan')) {
        plans.push(JSON.parse(options.body).thinking);
        return Response.json({error: 'Thinking request recorded'}, {status: 400});
      }
      return send();
    },
  });
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  const thinking = await until(() => get(document, 'checkbox', 'Use thinking (slower)'));
  expect(thinking.checked).toBe(false);

  await send(document, 'give me ideas');
  await until(() => expect(plans).toEqual([false]));
  await click(thinking);
  expect(thinking.checked).toBe(true);
  await send(document, 'give me ideas');
  await until(() => expect(plans).toEqual([false, true]));
  await click(thinking);
  expect(thinking.checked).toBe(false);
  await click(() => get(document, 'button', 'retry'));
  await until(() => expect(plans).toEqual([false, true, false]));
  await closeAI(document);

  await click(document.querySelector('#ai-launch'));
  expect((await until(() => get(document, 'checkbox', 'Use thinking (slower)'))).checked).toBe(
    false,
  );
  await closeAI(document);
});

test('recovers an accepted review after its response is lost without resubmitting it', async () => {
  let posts = 0;
  const session = await open({
    intercept: async (path, options, send) => {
      const response = await send();
      if (!path.endsWith('/review')) return response;
      posts++;
      throw new TypeError('lost response');
    },
  });
  const {document} = session;
  const source = await stageTwoEdits(document);

  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() => expect(source.value).toBe('FIRST\nsecond'));
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(1));
  expect(posts).toBe(1);
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(false));
  await closeAI(document);
});

test('recovers a lost poll response by resuming the existing job', async () => {
  let failed = false;
  const session = await open({
    intercept: async (path, options, send) => {
      const response = await send();
      if (failed || !/[?&]job=1/.test(path)) return response;
      failed = true;
      throw new TypeError('lost response');
    },
  });
  const {document} = session;
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  const before = provider.calls.length;
  await send(document, 'two edits');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));
  expect(failed).toBe(true);
  // The resumed job reuses its provider call instead of planning the turn again.
  expect(provider.calls.slice(before).filter((call) => !call.max_tokens)).toHaveLength(1);
  expect(source.value).toBe('first\nsecond');
  await closeAI(document);
});

test('unknown cancellation remains locked until stopping is acknowledged', async () => {
  let fail = true;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const session = await open({
    intercept: async (path, options, send) => {
      if (path.endsWith('/start')) {
        const response = await send();
        await held;
        return response;
      }
      if (path.endsWith('/cancel') && fail) throw new TypeError('lost response');
      if (fail && /^\/api\/ai\/sessions\/[^/?]+$/.test(path)) throw new TypeError('lost response');
      return send();
    },
  });
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'give me ideas');
  await until(() => expect(all(document, 'button', 'Cancel request')).toHaveLength(1));
  expect(get(document, 'button', 'Cancel request').querySelector('use').getAttribute('href')).toBe(
    '#icon-stop',
  );
  // Stopping needs the session the running request belongs to.
  await until(() => expect(session.requests.some((path) => path.endsWith('/start'))).toBe(true));

  await click(() => get(document, 'button', 'Cancel request'));
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toContain('status is unknown'),
  );
  expect(all(document, 'button', 'Send')).toHaveLength(0);
  expect(visible(get(document, 'button', 'Check status'))).toBe(true);

  fail = false;
  release();
  await click(() => get(document, 'button', 'Cancel request'));
  await until(() => expect(toasts(document)).toMatch(/Request (cancelled|completed)\./));
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(false));
  expect(get(document, 'button', 'Send').querySelector('use').getAttribute('href')).toBe(
    '#icon-arrow-up',
  );
  await closeAI(document);
});

test('mobile Note tab retains pending changes and reviews them without clearing the chat draft', async () => {
  const session = await open({media: (query) => query.includes('max-width: 640px')});
  const {document} = session;
  await newNote(document, 'first\nsecond');
  await click(document.querySelector('#ai-launch'));
  await shareNote(document);
  await send(document, 'two edits');
  await until(() => expect(visible(get(document, 'tab', 'Note (2)'))).toBe(true));
  expect(visible(document.querySelector('.ai-note-review'))).toBe(false);
  fill(get(document, 'textbox', 'Message'), 'keep this query');

  await click(() => get(document, 'tab', 'Note (2)'));
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2);
  expect(visible(document.querySelector('.ai-hunk'))).toBe(true);
  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() => expect(visible(get(document, 'tab', 'Note (1)'))).toBe(true));
  await click(() => get(document, 'tab', 'AI'));
  await until(() => expect(get(document, 'textbox', 'Message').value).toBe('keep this query'));
  expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);
  expect(disabled(get(document, 'combobox', 'Shared text'))).toBe(true);

  await click(() => get(document, 'tab', 'Note (1)'));
  await click(() => get(document, 'button', 'Reject change'));
  await until(() => expect(visible(get(document, 'tab', 'Note'))).toBe(true));
  await until(() => expect(document.querySelector('#note-content').value).toBe('FIRST\nsecond'));
  await closeAI(document);
});

test('switching mobile tabs during generation leaves the request running', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let starts = 0;
  const session = await open({
    media: (query) => query.includes('max-width: 640px'),
    intercept: async (path, options, send) => {
      if (!path.endsWith('/start')) return send();
      starts++;
      await held;
      return send();
    },
  });
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(disabled(get(document, 'combobox', 'AI provider'))).toBe(false));
  await send(document, 'hi');
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toContain('Working'),
  );
  try {
    await click(() => get(document, 'tab', 'Note'));
    expect(visible(document.querySelector('#note-content'))).toBe(true);
  } finally {
    release();
  }
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
      'Hi! How can I help?',
    ),
  );
  expect(get(document, 'tab', 'Note').getAttribute('aria-selected')).toBe('true');
  await click(() => get(document, 'tab', 'AI'));
  expect(visible(document.querySelector('.ai-message--assistant p'))).toBe(true);
  expect(starts).toBe(1);
  await closeAI(document);
});

test('AI launch and shortcuts stay disabled offline and recover after reconnecting', async () => {
  const session = await open();
  const {app, document} = session;
  await newNote(document);
  const launch = () => get(document, 'button', 'Open AI');
  await until(() => expect(disabled(launch())).toBe(false));
  const calls = provider.calls.length;

  setOffline(app, true);
  await until(() => expect(disabled(launch())).toBe(true));
  expect(launch().title).toBe('AI is unavailable offline');
  press(document.body, 'e', {ctrlKey: true});
  press(document.body, 'a');
  expect(document.querySelectorAll('.ai-review')).toHaveLength(0);
  expect(provider.calls).toHaveLength(calls);

  setOffline(app, false);
  await until(() => expect(disabled(launch())).toBe(false));
  await click(launch);
  await until(() => expect(visible(document.querySelector('.ai-review'))).toBe(true));
  await closeAI(document);
});

test('offline AI keeps the conversation and draft while blocking new requests', async () => {
  const session = await open();
  const {app, document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'hi');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));
  expect(document.querySelector('.ai-query-status').textContent).toBe('');
  const prompt = get(document, 'textbox', 'Message');
  fill(prompt, 'keep this draft');
  const calls = provider.calls.length;

  setOffline(app, true);
  await until(() => expect(visible(document.querySelector('.ai-offline-notice'))).toBe(true));
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(true));
  press(prompt, 'Enter');
  expect(provider.calls).toHaveLength(calls);
  expect(prompt.value).toBe('keep this draft');

  setOffline(app, false);
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(false));
  await until(() => expect(visible(document.querySelector('.ai-offline-notice'))).toBe(false));
  expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);
  expect(prompt.value).toBe('keep this draft');
  await closeAI(document);
});

test('closing pending AI edits asks before discarding and keeps work on cancellation', async () => {
  const {document} = await open();
  const source = await stageTwoEdits(document);
  fill(get(document, 'textbox', 'Message'), 'unsent query');

  await click(() => get(document, 'button', 'Close AI'));
  const dialog = await until(() => get(document, 'dialog', 'Discard AI conversation?'));
  expect(dialog.textContent).toContain('2 pending suggestions');
  expect(document.activeElement).toBe(get(dialog, 'button', 'Keep conversation'));

  press(document.activeElement, 'Escape');
  await until(() => expect(all(document, 'dialog', 'Discard AI conversation?')).toHaveLength(0));
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2);
  expect(get(document, 'textbox', 'Message').value).toBe('unsent query');

  await click(() => get(document, 'button', 'Close AI'));
  const again = await until(() => get(document, 'dialog', 'Discard AI conversation?'));
  await click(() => get(again, 'button', 'Discard conversation'));
  await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
  expect(source.value).toBe('first\nsecond');
});

test('closing during generation preserves the request until discard is confirmed', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let starts = 0;
  const session = await open({
    intercept: async (path, options, send) => {
      if (!path.endsWith('/start')) return send();
      starts++;
      await held;
      return send();
    },
  });
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'hi');
  try {
    await until(() => expect(session.requests.some((path) => path.endsWith('/start'))).toBe(true));
    await until(() =>
      expect(document.querySelector('.ai-query-status').textContent).toContain('Working'),
    );
    await click(() => get(document, 'button', 'Close AI'));
    const dialog = await until(() => get(document, 'dialog', 'Discard AI conversation?'));
    expect(dialog.textContent).toContain('active request');
    await click(() => get(dialog, 'button', 'Keep conversation'));
    await until(() =>
      expect(document.querySelector('.ai-query-status').textContent).toContain('Working'),
    );

    await click(() => get(document, 'button', 'Close AI'));
    const second = await until(() => get(document, 'dialog', 'Discard AI conversation?'));
    await click(() => get(second, 'button', 'Discard conversation'));
    await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
    expect(starts).toBe(1);
  } finally {
    release();
  }
});

test('leaving the note and changing writing view require AI discard approval', async () => {
  const session = await open();
  const {app, document} = session;
  await newNote(document, 'Saved note');
  await synced(document);
  const url = app.window.location.href;
  await click(document.querySelector('#ai-launch'));
  fill(await until(() => get(document, 'textbox', 'Message')), 'keep this query');
  const keep = () => click(() => get(document, 'button', 'Keep conversation'));

  await click(document.querySelector('#back-btn'));
  await keep();
  await until(() => expect(app.window.location.href).toBe(url));
  expect(get(document, 'textbox', 'Message').value).toBe('keep this query');

  app.window.history.back();
  await keep();
  await until(() => expect(app.window.location.href).toBe(url));
  expect(get(document, 'textbox', 'Message').value).toBe('keep this query');

  await chooseView(document, 'Preview');
  await keep();
  await until(() =>
    expect(
      document.querySelector('#view-controls [data-panel="editor"]').getAttribute('aria-pressed'),
    ).toBe('true'),
  );

  await chooseView(document, 'Preview');
  await click(() => get(document, 'button', 'Discard conversation'));
  await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
  await until(() =>
    expect(
      document.querySelector('#view-controls [data-panel="preview"]').getAttribute('aria-pressed'),
    ).toBe('true'),
  );
});

test('desktop sharing reset and disabling AI preserve the conversation when cancelled', async () => {
  const session = await open();
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'hi');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));

  select(get(document, 'combobox', 'Shared text'), 'note');
  await click(() => get(document, 'button', 'Keep conversation'));
  await until(() => expect(get(document, 'combobox', 'Shared text').value).toBe('none'));
  expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);

  const toggle = () => get(document, 'checkbox', /^Enable AI Assist/);
  await click(() => get(document, 'button', 'Preferences'));
  await click(document.querySelector('#prefs-tab-ai'));
  // The settings render once the AI module has loaded its configurations.
  await until(() => expect(toggle().checked).toBe(true));
  await click(toggle);
  await click(() => get(document, 'button', 'Keep conversation'));
  await until(() => expect(toggle().checked).toBe(true));

  await click(toggle);
  await click(() => get(document, 'button', 'Discard conversation'));
  await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
  await until(() => expect(toggle().checked).toBe(false));
  await until(async () =>
    expect((await json(session.fetchImpl, '/api/prefs')).aiEnabled).toBe(false),
  );
  await click(document.querySelector('#prefs-close'));
});

test('empty conversation suggestions fill and focus the query without sending', async () => {
  const session = await open();
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  const empty = await until(() => {
    const node = document.querySelector('.ai-empty-state');
    expect(visible(node)).toBe(true);
    return node;
  });
  expect(empty.textContent).toContain('Suggestions');
  const prompt = get(document, 'textbox', 'Message');
  const before = provider.calls.length;
  for (const [label, query] of [
    ['Fix grammar and typos', 'Fix grammar and typos in the shared text.'],
    ['Break this task into actionable subtasks', 'Break this task down into actionable subtasks.'],
    ['Insert a quote', 'Insert a quote.'],
  ]) {
    await click(() => get(empty, 'button', label));
    expect(prompt.value).toBe(query);
    expect(document.activeElement).toBe(prompt);
    expect(document.querySelectorAll('.ai-message')).toHaveLength(0);
    expect(provider.calls).toHaveLength(before);
  }

  await send(document, 'hi');
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
      'Hi! How can I help?',
    ),
  );
  expect(visible(empty)).toBe(false);
  await closeAI(document);

  await click(document.querySelector('#ai-launch'));
  await until(() => expect(visible(document.querySelector('.ai-empty-state'))).toBe(true));
  await closeAI(document);
});

test('Enter sends and Ctrl+Enter inserts a newline', async () => {
  const {document} = await open();
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  const prompt = await until(() => get(document, 'textbox', 'Message'));
  expect(prompt.rows).toBe(3);
  expect(get(document, 'button', 'Send').querySelector('use').getAttribute('href')).toBe(
    '#icon-arrow-up',
  );

  fill(prompt, 'give me');
  press(prompt, 'Enter', {ctrlKey: true});
  expect(prompt.value).toBe('give me\n');
  fill(prompt, 'give me\ni');
  expect(document.querySelectorAll('.ai-message--user')).toHaveLength(0);

  await send(document, 'give me ideas');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));
  await closeAI(document);
});

test('composer provider picker persists the default and keeps pending suggestions', async () => {
  const session = await open();
  const {document} = session;
  const {id} = await json(session.fetchImpl, '/api/ai/configurations', {
    method: 'POST',
    body: {name: 'Local preview', url: provider.url, key: '', model: 'fast-local'},
  });
  await json(session.fetchImpl, `/api/ai/configurations/${id}/check`, {method: 'POST'});
  await newNote(document, 'first\nsecond');
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  const picker = await until(() => {
    const node = get(document, 'combobox', 'AI provider');
    expect(disabled(node)).toBe(false);
    return node;
  });
  expect(picker.options).toHaveLength(2);

  await shareNote(document);
  const warning = document.querySelector('#ai-sharing-warning');
  await click(get(document, 'button', 'How text is shared'));
  expect(visible(warning)).toBe(true);
  expect(warning.textContent).toBe(
    'The entire note goes to your server first, then to Test provider.',
  );
  expect(warning.querySelector('strong').textContent).toBe('Test provider');
  await send(document, 'two edits');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));
  expect(disabled(picker)).toBe(false);
  select(picker, id);
  await until(async () =>
    expect(
      (await json(session.fetchImpl, '/api/ai/configurations')).find(
        (configuration) => configuration.is_default,
      ).id,
    ).toBe(id),
  );
  expect(picker.value).toBe(id);
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2);

  await until(() => expect(disabled(picker)).toBe(false));
  await click(get(document, 'button', 'How text is shared'));
  expect(warning.querySelector('strong').textContent).toBe('Local preview');
  const before = provider.calls.length;
  await send(document, 'give me ideas');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(2));
  const generation = provider.calls.slice(before).filter((call) => !call.max_tokens);
  expect(generation.length).toBeGreaterThan(0);
  expect(generation.every((call) => call.model === 'fast-local')).toBe(true);
  expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2);
  await closeAI(document);

  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'AI provider').value).toBe(id));
  await closeAI(document);
});

test('the AI button still works when news of a provider switch overtakes its answer', async () => {
  const switched = Promise.withResolvers();
  let switching = false;
  let listed = false;
  let answered = false;
  const session = await open({
    intercept: async (path, options, send) => {
      if (path.endsWith('/default')) {
        switching = true;
        const response = await send();
        // The event about the switch starts a new list before this answer arrives.
        await until(() => expect(listed).toBe(true));
        return response;
      }
      const response = await send();
      if (switching && path === '/api/ai/configurations' && !listed) {
        listed = true;
        await switched.promise;
        answered = true;
      }
      return response;
    },
  });
  const {document} = session;
  const {id} = await json(session.fetchImpl, '/api/ai/configurations', {
    method: 'POST',
    body: {name: 'Other provider', url: provider.url, key: '', model: 'fast-local'},
  });
  await json(session.fetchImpl, `/api/ai/configurations/${id}/check`, {method: 'POST'});
  await newNote(document, 'Text to share');
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  const picker = await until(() => {
    const node = get(document, 'combobox', 'AI provider');
    expect(disabled(node)).toBe(false);
    return node;
  });
  select(picker, id);
  await until(() => expect(listed).toBe(true));
  await until(() => expect(disabled(picker)).toBe(false));
  switched.resolve();
  await until(() => expect(answered).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await closeAI(document);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'AI provider').value).toBe(id));
});

test('provider picker lists unchecked providers and restores selection after a failed switch', async () => {
  let failDefault = false;
  let failList = false;
  const session = await open({
    intercept: (path, options, send) => {
      if (failDefault && path.endsWith('/default'))
        return Response.json({error: 'Switch failed'}, {status: 400});
      if (failList && path === '/api/ai/configurations') throw new TypeError('lost response');
      return send();
    },
  });
  const {document} = session;
  const {id} = await json(session.fetchImpl, '/api/ai/configurations', {
    method: 'POST',
    body: {name: 'Other provider', url: provider.url, key: '', model: 'fast-local'},
  });
  await newNote(document, 'Text to share');
  await click(document.querySelector('#ai-launch'));
  const picker = await until(() => {
    const node = get(document, 'combobox', 'AI provider');
    expect(disabled(node)).toBe(false);
    return node;
  });
  const option = () => [...picker.options].find((candidate) => candidate.value === id);
  expect(disabled(option())).toBe(true);

  // Checking a provider is what makes it selectable in the composer.
  await json(session.fetchImpl, `/api/ai/configurations/${id}/check`, {method: 'POST'});
  await until(() => expect(disabled(option())).toBe(false));
  const original = picker.value;
  await shareNote(document);
  const warning = document.querySelector('#ai-sharing-warning');
  await until(() => expect(warning.textContent).toContain('Test provider'));

  failDefault = true;
  select(picker, id);
  await until(() => expect(toasts(document)).toContain('Switch failed'));
  await until(() => expect(picker.value).toBe(original));
  await until(() => expect(disabled(picker)).toBe(false));
  expect(warning.textContent).toContain('Test provider');

  failDefault = false;
  failList = true;
  select(picker, id);
  await until(() => expect(picker.value).toBe(id));
  await until(() => expect(disabled(picker)).toBe(false));
  expect(warning.textContent).toContain('Other provider');
  expect(
    (await json(session.fetchImpl, '/api/ai/configurations')).find(
      (configuration) => configuration.is_default,
    ).id,
  ).toBe(id);
  await closeAI(document);
});

test('keeps an ambiguous review locked until Check status recovers its accepted draft', async () => {
  let armed = false;
  let posts = 0;
  let unreadable = true;
  const session = await open({
    intercept: async (path, options, send) => {
      if (armed && unreadable && /^\/api\/ai\/sessions\/[^/?]+$/.test(path))
        throw new TypeError('lost response');
      const response = await send();
      if (armed && path.endsWith('/review')) {
        posts++;
        throw new TypeError('lost response');
      }
      return response;
    },
  });
  const {document} = session;
  const source = await stageTwoEdits(document);

  armed = true;
  await click(() => all(document, 'button', 'Accept change')[0]);
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toContain('status is unknown'),
  );
  expect(all(document, 'button', 'Send')).toHaveLength(0);
  await until(() => expect(disabled(get(document, 'button', 'Accept all'))).toBe(true));
  expect(source.value).toBe('first\nsecond');

  unreadable = false;
  await click(() => get(document, 'button', 'Check status'));
  await until(() => expect(source.value).toBe('FIRST\nsecond'));
  // The note updates before the review re-renders its remaining change.
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(1));
  expect(posts).toBe(1);
  await until(() => expect(disabled(get(document, 'button', 'Send'))).toBe(false));
  await closeAI(document);
});

test('stopping a new plan does not report a previous job as completed', async () => {
  let holdPlans = false;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const session = await open({
    intercept: async (path, options, send) => {
      if (holdPlans && path.endsWith('/plan')) await held;
      return send();
    },
  });
  const {document} = session;
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  await send(document, 'give me ideas');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));

  holdPlans = true;
  try {
    await send(document, 'give me ideas again');
    await click(() => get(document, 'button', 'Cancel request'));
    await until(() => expect(toasts(document)).toContain('Request cancelled.'));
    expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);
  } finally {
    release();
  }
  await closeAI(document);
});

test('shares only the chosen text and returns focus from its preview', async () => {
  const session = await open();
  const {document} = session;
  const original =
    'Plan launch\n\n' +
    Array.from({length: 40}, (_, index) => `Private detail ${index + 1}.`).join('\n');
  const source = await newNote(document, original);
  await synced(document);
  measureNoteSelection(source);
  source.focus();
  source.setSelectionRange(0, 'Plan launch'.length);
  await click(() => get(document, 'button', 'Use AI'));

  const scope = () => get(document, 'combobox', 'Shared text');
  await until(() => expect(scope().value).toBe('selection'));
  const warning = document.querySelector('#ai-sharing-warning');
  const info = await until(() => get(document, 'button', 'How text is shared'));
  expect(visible(warning)).toBe(false);
  expect(warning.getAttribute('role')).toBe('tooltip');
  expect(info.getAttribute('aria-describedby')).toBe(warning.id);
  expect(info.querySelector('use').getAttribute('href')).toBe('#icon-info-circle');
  expect(info.previousElementSibling.classList.contains('ai-context-open')).toBe(true);
  expect(info.nextElementSibling).toBe(get(document, 'button', 'Remove shared selection'));
  info.focus();
  expect(visible(warning)).toBe(true);
  expect(warning.textContent).toBe(
    'The selected text goes to your server first, then to Test provider.',
  );
  press(info, 'Escape');
  expect(visible(warning)).toBe(false);
  expect(document.activeElement).toBe(info);
  expect(get(document, 'textbox', 'Message').getAttribute('aria-describedby')).toBe(warning.id);
  expect(document.querySelector('.ai-context-count').textContent).toBe('2 words');
  expect(document.querySelector('.ai-context-mirror mark').textContent).toBe('Plan launch');
  expect(visible(document.querySelector('.ai-note-review'))).toBe(false);

  const chip = () => get(document, 'button', /^View shared text/);
  const quote = () => chip().querySelector('.ai-context-prefix');
  expect(visible(quote())).toBe(true);
  expect(quote().textContent).toBe('Plan launch');
  expect(chip().querySelector('use').getAttribute('href')).toBe('#icon-quote');
  expect(chip().textContent).not.toContain('Private detail');
  await click(chip);
  const dialog = await until(() => get(document, 'dialog', 'Shared selection'));
  expect(document.querySelector('.ai-context-preview').textContent).toBe('Plan launch');
  expect(dialog.textContent).not.toContain('Private detail');

  press(document.activeElement, 'Escape');
  await until(() => expect(all(document, 'dialog', 'Shared selection')).toHaveLength(0));
  expect(document.activeElement).toBe(chip());

  await click(chip);
  await until(() => get(document, 'dialog', 'Shared selection'));
  await click(document.querySelector('#ai-context-dialog .modal-backdrop'));
  await until(() => expect(all(document, 'dialog', 'Shared selection')).toHaveLength(0));
  expect(document.activeElement).toBe(chip());

  const message = get(document, 'textbox', 'Message');
  fill(message, 'Review this');
  await click(get(document, 'button', 'Remove shared selection'));
  await until(() => expect(scope().value).toBe('none'));
  expect(document.activeElement).toBe(message);
  expect(message.value).toBe('Review this');
  expect(document.querySelector('.ai-context-chip').textContent).not.toContain('Plan launch');
  expect(visible(warning)).toBe(false);
  expect(warning.textContent).toBe('');
  expect(visible(document.querySelector('.ai-context-bar'))).toBe(false);
  expect(visible(document.querySelector('.ai-context-mirror'))).toBe(false);
  expect(source.selectionStart).toBe(source.selectionEnd);

  select(scope(), 'selection');
  await until(() =>
    expect(document.querySelector('.ai-context-mirror mark').textContent).toBe('Plan launch'),
  );
  expect(document.querySelector('.ai-review').textContent).not.toContain('Private detail');

  await shareNote(document);
  await until(() =>
    expect(document.querySelector('.ai-context-mirror mark').textContent).toBe(original),
  );
  expect(quote().textContent).toMatch(/^Plan launch Private detail 1\..*…$/);
  expect(quote().textContent).not.toContain('Private detail 40');
  await click(chip);
  const noteDialog = await until(() => get(document, 'dialog', 'Shared note'));
  const preview = noteDialog.querySelector('.ai-context-preview');
  expect(preview.textContent).toBe(original);
  press(document.activeElement, 'Tab', {shiftKey: true});
  expect(document.activeElement).toBe(preview);
  press(document.activeElement, 'Tab');
  expect(document.activeElement).toBe(get(noteDialog, 'button', 'Close shared text'));
  await click(get(noteDialog, 'button', 'Close shared text'));
  await until(() => expect(all(document, 'dialog', 'Shared note')).toHaveLength(0));
  expect(document.activeElement).toBe(chip());
  expect(document.querySelector('.ai-query-status').textContent).toBe('');

  await click(get(document, 'button', 'Remove shared note'));
  await until(() => expect(scope().value).toBe('none'));
  expect(visible(document.querySelector('.ai-context-mirror'))).toBe(false);
  expect(visible(document.querySelector('.ai-context-bar'))).toBe(false);
  expect(visible(document.querySelector('.ai-note-review'))).toBe(false);
  await closeAI(document);
  expect(document.querySelector('.ai-context-mirror')).toBeNull();
  expect(document.querySelector('#ai-context-dialog')).toBeNull();
  expect(warning.isConnected).toBe(false);
});

function measureNoteSelection(source) {
  const window = source.ownerDocument.defaultView;
  source.getBoundingClientRect = () => new window.DOMRect(20, 100, 920, 400);
  window.Range.prototype.getClientRects = () => [new window.DOMRect(40, 100, 80, 20)];
}

test('Use AI follows the selection and attaches text only on request', async () => {
  const {document} = await open();
  const source = await newNote(document, 'first\nsecond');
  await click(document.querySelector('#ai-launch'));
  const message = await until(() => get(document, 'textbox', 'Message'));
  const {defaultView: window} = document;
  measureNoteSelection(source);
  source.focus();
  source.setSelectionRange(0, 5);
  const useAI = await until(() => get(document, 'button', 'Use AI'));
  expect(useAI.querySelector('use').getAttribute('href')).toBe('#icon-sparkles');
  const toolbar = useAI.parentElement;
  Object.defineProperties(toolbar, {offsetWidth: {value: 80}, offsetHeight: {value: 32}});
  const scroll = (top) => {
    source.scrollTop = top;
    source.dispatchEvent(new window.Event('scroll'));
  };
  scroll(5);
  await until(() => expect(parseFloat(toolbar.style.left) + toolbar.offsetWidth / 2).toBe(100));
  expect(parseFloat(toolbar.style.top) + toolbar.offsetHeight).toBeLessThan(195);
  scroll(100);
  await until(() => expect(parseFloat(toolbar.style.top)).toBeGreaterThan(120));
  scroll(140);
  await until(() => expect(visible(useAI)).toBe(false));
  scroll(0);
  await until(() => expect(visible(useAI)).toBe(true));
  source.setSelectionRange(5, 5);
  await until(() => expect(visible(useAI)).toBe(false));
  expect(get(document, 'combobox', 'Shared text').value).toBe('none');
  source.setSelectionRange(6, 12);
  await click(useAI);
  await until(() => expect(document.activeElement).toBe(message));
  expect(document.querySelector('.ai-context-prefix').textContent).toBe('second');
  await until(() => expect(visible(useAI)).toBe(false));
  await closeAI(document);
  expect(toolbar.isConnected).toBe(false);
});

test('keeps the note read-only and starts a fresh query from a new selection', async () => {
  let holdStart = false;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const session = await open({
    intercept: async (path, options, send) => {
      if (holdStart && path.endsWith('/start')) await held;
      return send();
    },
  });
  const {document} = session;
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  source.focus();
  source.setSelectionRange(0, 0);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(source.readOnly).toBe(true));

  const scope = () => get(document, 'combobox', 'Shared text');
  const selectionOption = scope().options[2];
  expect(selectionOption.disabled).toBe(true);
  source.focus();
  source.setSelectionRange(0, 5);
  document.dispatchEvent(new document.defaultView.Event('selectionchange'));
  await until(() => expect(selectionOption.disabled).toBe(false));
  expect(scope().value).toBe('none');

  press(source, 'x');
  await until(() => expect(toasts(document)).toContain('Close AI to edit the note.'));
  expect(source.value).toBe('first\nsecond');

  select(scope(), 'selection');
  await until(() => expect(scope().value).toBe('selection'));
  expect(document.querySelector('.ai-context-mirror mark').textContent).toMatch(/^first/);
  expect(document.querySelector('.ai-context-count').textContent).toBe('1 word');

  holdStart = true;
  await send(document, 'give me ideas');
  await until(() =>
    expect(document.querySelector('.ai-message--user p').textContent).toBe('give me ideas'),
  );
  measureNoteSelection(source);
  const selectButton = () => get(document, 'button', 'Use AI');
  // A new selection made while the request runs waits its turn.
  source.focus();
  source.setSelectionRange(6, 12);
  document.dispatchEvent(new document.defaultView.Event('selectionchange'));
  await until(() => expect(disabled(selectButton())).toBe(true));
  expect(disabled(get(document, 'button', 'Remove shared selection'))).toBe(true);
  release();
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toContain(
      'Try a small prototype.',
    ),
  );
  await until(() => expect(disabled(selectButton())).toBe(false));
  await click(selectButton);
  await until(() => get(document, 'dialog', 'Discard AI conversation?'));
  expect(document.querySelector('.ai-context-prefix').textContent).toBe('first');
  await discardIfAsked(document);
  await until(() =>
    expect(document.querySelector('.ai-context-mirror mark').textContent).toMatch(/^second/),
  );
  expect(document.querySelector('.ai-context-prefix').textContent).toBe('second');
  expect(document.querySelector('.ai-context-count').textContent).toBe('1 word');
  expect(document.querySelectorAll('.ai-message')).toHaveLength(0);
  expect(get(document, 'textbox', 'Message').value).toBe('');

  await send(document, 'give me ideas again');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));
  const messages = provider.calls.at(-1).messages;
  expect(messages).toHaveLength(2);
  expect(
    JSON.parse(messages.at(-1).content)
      .blocks.map((block) => block.text)
      .join(''),
  ).toBe('second');

  await closeAI(document);
  expect(all(document, 'separator', 'Resize AI sidebar')).toHaveLength(0);
  expect(document.querySelector('.ai-select-text')).toBeNull();
});

test('mobile tabs keep the draft and conversation while a new selection starts a query', async () => {
  const session = await open({media: (query) => query.includes('max-width: 640px')});
  const {document} = session;
  const source = await newNote(document, 'first\nsecond\n' + 'More note text.\n'.repeat(100));
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  const prompt = await until(() => get(document, 'textbox', 'Message'));
  const noteTab = () => get(document, 'tab', 'Note');
  const aiTab = () => get(document, 'tab', 'AI');
  const useAI = () => get(document, 'button', 'Use AI with selected text');
  await until(() => expect(aiTab().getAttribute('aria-selected')).toBe('true'));
  expect(visible(source)).toBe(false);
  expect(document.activeElement).not.toBe(prompt);

  fill(prompt, 'draft to keep');
  await click(noteTab);
  await until(() => expect(visible(source)).toBe(true));
  expect(all(document, 'button', 'Use AI with selected text')).toHaveLength(0);

  source.focus();
  source.setSelectionRange(0, 5);
  document.dispatchEvent(new document.defaultView.Event('select'));
  await click(useAI);
  await until(() => expect(aiTab().getAttribute('aria-selected')).toBe('true'));
  expect(prompt.value).toBe('draft to keep');
  expect(document.querySelector('.ai-context-mirror mark').textContent).toMatch(/^first/);
  expect(get(document, 'combobox', 'Shared text').value).toBe('selection');

  await send(document, 'hi');
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
      'Hi! How can I help?',
    ),
  );
  fill(prompt, 'another draft');
  const sent = provider.calls.length;
  for (let index = 0; index < 3; index++) {
    await click(noteTab);
    await click(aiTab);
  }
  expect(prompt.value).toBe('another draft');
  expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);
  expect(provider.calls).toHaveLength(sent);

  await click(noteTab);
  source.focus();
  source.setSelectionRange(6, 12);
  document.dispatchEvent(new document.defaultView.Event('select'));
  await click(useAI);
  await until(() => expect(aiTab().getAttribute('aria-selected')).toBe('true'));
  expect(prompt.value).toBe('another draft');
  expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1);

  await send(document, 'give me ideas');
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(2));
  const last = provider.calls.at(-1);
  expect(
    last.messages.some(
      (message) => message.role === 'assistant' && message.content === 'Hi! How can I help?',
    ),
  ).toBe(true);
  expect(
    JSON.parse(last.messages.at(-1).content)
      .blocks.map((block) => block.text)
      .join(''),
  ).toBe('second');

  await closeAI(document);
  expect(document.querySelectorAll('.ai-mobile-tabs')).toHaveLength(0);
  expect(source.readOnly).toBe(false);
});

test('a greeting gets a conversational reply from the selected provider', async () => {
  const {document} = await open();
  await newNote(document);
  await click(document.querySelector('#ai-launch'));
  const picker = await until(() => get(document, 'combobox', 'AI provider'));
  await until(() => expect(disabled(picker)).toBe(false));
  expect(picker.selectedOptions[0].textContent).toBe('Test provider');

  await send(document, 'hi');
  await until(() =>
    expect(document.querySelector('.ai-message--assistant p').textContent).toBe(
      'Hi! How can I help?',
    ),
  );
  await closeAI(document);
});

test('keeps AI out of Zen mode', async () => {
  const {document} = await open();
  await newNote(document, 'Plan launch\n\nA second line');
  await synced(document);
  await chooseView(document, 'Rich');
  await click(document.querySelector('.zen-toggle'));
  const zenButton = () => document.querySelector('.zen-toggle');
  await until(() => expect(zenButton().getAttribute('aria-pressed')).toBe('true'));

  const zen = document.querySelector('#zen-source-editor');
  zen.focus();
  // The selection toolbar offers formatting but no AI action. It shows only over a
  // selection, which jsdom cannot lay out, so read its buttons directly.
  const toolbar = document.querySelector('[role="toolbar"][aria-label="Format selected text"]');
  const actions = [...toolbar.querySelectorAll('button:not([hidden])')].map(accessibleName);
  expect(actions).toContain('Bold');
  expect(actions.filter((name) => /\bAI\b/i.test(name))).toEqual([]);

  press(zen, 'e', {ctrlKey: true});
  press(zen, 'a');
  expect(document.querySelectorAll('.ai-review')).toHaveLength(0);
  // Zen keeps its own writing surface instead of an AI review taking the note over.
  expect(document.querySelector('#zen-source-editor').contentEditable).toBe('true');
  expect(document.querySelector('#note-content').readOnly).toBe(false);
});
