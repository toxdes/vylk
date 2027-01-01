// Agents, from Preferences to a message that runs one, against the real server.
import {afterAll, afterEach, beforeAll, expect, test, vi} from 'vitest';
import {startProvider} from './ai-provider.js';
import {
  PASSWORD,
  json,
  newNote,
  open as openSession,
  preferences,
  startServer,
  synced,
  toasts,
} from './app-session.js';
import {device} from './server-harness.js';
import {all, click, disabled, fill, get, press, until, visible} from './user.js';

vi.setConfig({testTimeout: 60000});
let server;
let provider;
beforeAll(async () => {
  [server, provider] = await Promise.all([startServer(), startProvider()]);
});
afterAll(async () => {
  await Promise.all([server?.stop(), provider?.stop()]);
});
afterEach(() => {
  provider.calls.length = 0;
});

async function open({agents = []} = {}) {
  const admin = device(server);
  await json(admin, '/api/login', {method: 'POST', body: {password: PASSWORD}});
  await preferences(admin, {aiEnabled: true, startView: 'editor'});
  for (const list of ['/api/ai/configurations', '/api/ai/agents'])
    for (const {id} of await json(admin, list))
      await json(admin, `${list}/${id}`, {method: 'DELETE'});
  const {id} = await json(admin, '/api/ai/configurations', {
    method: 'POST',
    body: {name: 'Test provider', url: provider.url, key: '', model: 'openrouter/free'},
  });
  await json(admin, `/api/ai/configurations/${id}/check`, {method: 'POST'});
  await json(admin, `/api/ai/configurations/${id}/default`, {method: 'POST'});
  for (const body of agents) await json(admin, '/api/ai/agents', {method: 'POST', body});
  const session = await openSession(server);
  provider.calls.length = 0;
  return {...session, admin};
}

async function openAI(document, text = 'first\nsecond') {
  await newNote(document, text);
  await synced(document);
  await click(document.querySelector('#ai-launch'));
  const message = await until(() => get(document, 'textbox', 'Message'));
  await until(() => expect(get(document, 'combobox', 'AI provider').value).not.toBe(''));
  return message;
}

const rows = (document) =>
  all(document, 'listbox', 'Agents').flatMap((list) =>
    all(list, 'option').map((row) => row.textContent),
  );
const lastInput = () => JSON.parse(provider.calls.at(-1).messages.at(-1).content);
const scope = (document) => get(document, 'combobox', 'Shared text').value;

test('an agent is added, edited, deleted and restored in Preferences', async () => {
  const {document, admin} = await open();
  await click(() => get(document, 'button', 'Preferences'));
  await click(document.querySelector('#prefs-tab-ai'));
  await until(() =>
    expect(document.querySelector('#pref-ai-providers-summary').textContent).toBe(
      'In use: Test provider',
    ),
  );
  await click(get(document, 'button', 'Manage agents'));
  // With no agents, the form for the first one is what there is to do.
  const dialog = await until(() => get(document, 'dialog', 'Add agent'));
  const field = (name) => get(dialog, 'textbox', name);
  const save = () => get(dialog, 'button', 'Save');
  expect(disabled(save())).toBe(true);
  fill(field('Name'), 'Daily time');
  expect(disabled(save())).toBe(true);
  fill(field('Prompt'), 'Add the minutes.');

  // Closing by accident keeps what was typed.
  await click(get(dialog, 'button', 'Close'));
  await until(() => expect(all(document, 'dialog', 'Add agent')).toHaveLength(0));
  await click(get(document, 'button', 'Manage agents'));
  await until(() => get(document, 'dialog', 'Add agent'));
  expect(field('Prompt').value).toBe('Add the minutes.');

  await click(get(dialog, 'checkbox', /^Share the entire note/));
  await click(save());
  await until(() => expect(dialog.textContent).toContain('/daily-time'));
  expect(document.activeElement).toBe(get(dialog, 'button', 'Add agent'));
  const [saved] = await json(admin, '/api/ai/agents');
  expect(saved).toMatchObject({name: 'daily-time', prompt: 'Add the minutes.', share_note: true});

  await click(get(dialog, 'button', 'Add agent'));
  fill(field('Name'), 'daily-time');
  fill(field('Prompt'), 'Another one.');
  await click(save());
  await until(() => expect(dialog.textContent).toContain('Another agent has this name.'));
  await click(get(dialog, 'button', 'Cancel'));

  await click(get(dialog, 'button', 'Edit daily-time'));
  expect(field('Name').value).toBe('daily-time');
  fill(field('Prompt'), 'Add and total the minutes.');
  await click(save());
  await until(() => expect(dialog.textContent).toContain('Add and total the minutes.'));

  await click(get(dialog, 'button', 'Delete daily-time'));
  await until(() => expect(dialog.textContent).not.toContain('/daily-time'));
  await click(() => get(document, 'button', 'Undo'));
  await until(() => expect(dialog.textContent).toContain('/daily-time'));
  expect((await json(admin, '/api/ai/agents'))[0]).toMatchObject({
    prompt: 'Add and total the minutes.',
    share_note: true,
  });
});

test('turning AI off hides agents and providers, and closes their dialog', async () => {
  const {document, admin} = await open({agents: [{name: 'time', prompt: 'Add minutes.'}]});
  await click(() => get(document, 'button', 'Preferences'));
  await click(document.querySelector('#prefs-tab-ai'));
  await click(() => get(document, 'button', 'Manage agents'));
  await until(() => get(document, 'dialog', 'Agents'));
  // Another device turns it off.
  await preferences(admin, {aiEnabled: false});
  await until(() => expect(all(document, 'dialog', 'Agents')).toHaveLength(0));
  for (const name of ['Manage agents', 'Manage providers'])
    expect(all(document, 'button', name)).toHaveLength(0);
});

test('typing / lists agents, and the chosen one runs on the whole note', async () => {
  const {document} = await open({
    agents: [
      {name: 'daily-time', prompt: 'Make two edits.', share_note: true},
      {name: 'translate', prompt: 'Translate to French.'},
    ],
  });
  const message = await openAI(document);
  expect(scope(document)).toBe('none');
  message.focus();
  fill(message, '/');
  await until(() => expect(rows(document)).toEqual(['/daily-time', '/translate']));
  press(message, 'ArrowDown');
  expect(get(document, 'option', '/translate').getAttribute('aria-selected')).toBe('true');
  fill(message, '/ti');
  await until(() => expect(rows(document)).toEqual(['/daily-time']));

  // Escape closes the list and leaves AI and the text as they are.
  press(message, 'Escape');
  expect(rows(document)).toEqual([]);
  expect(message.value).toBe('/ti');
  expect(visible(message)).toBe(true);

  fill(message, '');
  fill(message, '/da');
  await until(() => expect(rows(document)).toEqual(['/daily-time']));
  press(message, 'Enter');
  expect(message.value).toBe('/daily-time ');
  expect(rows(document)).toEqual([]);
  expect(provider.calls).toHaveLength(0);
  // What will be sent shows before it is sent.
  expect(scope(document)).toBe('note');

  press(message, 'Enter');
  await until(() => expect(document.querySelectorAll('.ai-hunk')).toHaveLength(2));
  const input = lastInput();
  expect(input.instructions).toBe('Make two edits.');
  expect(input.request).not.toContain('daily-time');
  expect(input.blocks.map(({text}) => text).join('')).toBe('first\nsecond');
  expect(document.querySelector('.ai-message--user').textContent).toBe('/daily-time');
});

test('an agent follows a message, keeps the conversation, and respects shared text', async () => {
  const {document} = await open({
    agents: [
      {name: 'quiet', prompt: 'Say little.'},
      {name: 'whole', prompt: 'Read it all.', share_note: true},
    ],
  });
  const message = await openAI(document);
  const send = async (text, replies) => {
    fill(message, text);
    await click(get(document, 'button', 'Send'));
    await until(() =>
      expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(replies),
    );
  };
  await send('/quiet hi', 1);
  expect(lastInput()).toMatchObject({instructions: 'Say little.', request: 'hi', scope: 'none'});
  await send('hi', 2);
  expect(lastInput().instructions).toBeUndefined();

  // Typed in full, without the list; the earlier messages stay.
  await send('/whole hi', 3);
  expect(lastInput()).toMatchObject({instructions: 'Read it all.', scope: 'note'});
  expect(document.querySelectorAll('.ai-message--user')).toHaveLength(3);
});

test('the name of an agent is coloured in the message, once sent, and in the answer', async () => {
  const {document} = await open({agents: [{name: 'time', prompt: 'Add minutes.'}]});
  const message = await openAI(document);
  const named = (element) =>
    [...element.querySelectorAll('.ai-agent-mention')].map((mark) => mark.textContent);
  const field = message.parentElement;
  const copy = field.querySelector('[aria-hidden=true]');
  for (const [typed, names] of [
    ['/time', ['/time']],
    ['/time name agents\n', ['/time']],
    ['/tim', []],
    ['/times', []],
    ['ask /time', []],
    ['/time/log', []],
  ]) {
    fill(message, typed);
    await until(() => expect(named(field)).toEqual(names));
    // The box shows its own text, or the coloured copy of all of it.
    expect(copy.textContent).toBe(names.length ? `${typed}\u200b` : '');
  }

  fill(message, '/time name agents, not /time');
  await click(get(document, 'button', 'Send'));
  const answer = await until(() => {
    const found = document.querySelector('.ai-message--assistant');
    expect(found).not.toBeNull();
    return found;
  });
  expect(named(field)).toEqual([]);
  expect(named(document.querySelector('.ai-message--user'))).toEqual(['/time']);
  expect(named(answer)).toEqual(['/Time', '/time']);
  expect(answer.textContent).toBe(
    'Ask /Time or (/time), not /times, /time/log, /time.md or a/time.',
  );
});

test('an agent leaves a chosen selection as the shared text', async () => {
  const {document} = await open({agents: [{name: 'whole', prompt: 'Read.', share_note: true}]});
  const source = await newNote(document, 'first\nsecond');
  await synced(document);
  source.focus();
  source.setSelectionRange(0, 5);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(scope(document)).toBe('selection'));
  await click(() => get(document, 'button', '/whole'));
  expect(get(document, 'textbox', 'Message').value).toBe('/whole ');
  expect(scope(document)).toBe('selection');
});

test('an unknown agent is not sent, and the first agent can be added from the message', async () => {
  const {document} = await open();
  const message = await openAI(document);
  fill(message, '/nobody hi');
  await click(get(document, 'button', 'Send'));
  await until(() => expect(toasts(document)).toContain('No agent is named nobody.'));
  expect(message.value).toBe('/nobody hi');
  // A path is not a name.
  fill(message, '/etc/hosts hi');
  await click(get(document, 'button', 'Send'));
  await until(() => expect(document.querySelectorAll('.ai-message--assistant')).toHaveLength(1));

  message.focus();
  fill(message, '/');
  await until(() => expect(rows(document)).toEqual(['Add agent…']));
  press(message, 'Enter');
  const dialog = await until(() => get(document, 'dialog', 'Add agent'));
  fill(get(dialog, 'textbox', 'Name'), 'time');
  fill(get(dialog, 'textbox', 'Prompt'), 'Add minutes.');
  await click(get(dialog, 'button', 'Save'));
  await until(() => expect(dialog.textContent).toContain('/time'));
  await click(get(dialog, 'button', 'Close'));
  await until(() => expect(all(document, 'dialog', 'Agents')).toHaveLength(0));
  message.focus();
  fill(message, '/t');
  await until(() => expect(rows(document)).toEqual(['/time']));
});
