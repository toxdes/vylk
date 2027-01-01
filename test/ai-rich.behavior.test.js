// AI beside the Rich editor and Split, against the real server and a fake model provider.
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {startProvider} from './ai-provider.js';
import {
  PASSWORD,
  json,
  newNote,
  open as openSession,
  openNoteID,
  preferences,
  saveRemote,
  startServer,
  storedNote,
  synced,
  toasts,
} from './app-session.js';
import {device} from './server-harness.js';
import {all, chooseView, click, fill, get, press, select, until, visible} from './user.js';

vi.setConfig({testTimeout: 60000});
let server;
let provider;
beforeAll(async () => {
  [server, provider] = await Promise.all([startServer(), startProvider()]);
});
afterAll(async () => {
  await Promise.all([server?.stop(), provider?.stop()]);
});

async function open(content, view = 'Rich') {
  const admin = device(server);
  await json(admin, '/api/login', {method: 'POST', body: {password: PASSWORD}});
  await preferences(admin, {aiEnabled: true, startView: 'editor'});
  for (const {id} of await json(admin, '/api/ai/configurations'))
    await json(admin, `/api/ai/configurations/${id}`, {method: 'DELETE'});
  const {id} = await json(admin, '/api/ai/configurations', {
    method: 'POST',
    body: {name: 'Test provider', url: provider.url, key: '', model: 'openrouter/free'},
  });
  await json(admin, `/api/ai/configurations/${id}/check`, {method: 'POST'});
  await json(admin, `/api/ai/configurations/${id}/default`, {method: 'POST'});
  const session = await openSession(server, {realMarked: true});
  await newNote(session.document, content);
  await synced(session.document);
  await chooseView(session.document, view);
  return {...session, admin};
}

const review = (document) => document.querySelector('.ai-note-review');
const changes = (document) => [...document.querySelectorAll('.ai-hunk-actions')];
const saved = async ({admin, app}) =>
  (await json(admin, `/api/notes/${openNoteID({app})}`)).content;

// Opens AI on the whole note and has it make `edits`, as [before, after].
async function ask(document, edits) {
  await click(document.querySelector('#ai-launch'));
  select(await until(() => get(document, 'combobox', 'Shared text')), 'note');
  const list = edits.map(([before, after]) => ({before, after}));
  fill(get(document, 'textbox', 'Message'), `edit ${JSON.stringify(list)}`);
  await click(() => get(document, 'button', 'Send'));
  await until(() => expect(review(document).querySelector('[data-hunk-id]')).toBeTruthy());
}

async function close(document) {
  await click(() => get(document, 'button', 'Close AI'));
  const dialog = all(document, 'dialog', 'Discard AI conversation?')[0];
  if (dialog) await click(get(dialog, 'button', 'Discard conversation'));
  await until(() => expect(document.querySelectorAll('.ai-review')).toHaveLength(0));
}

// What the lines of the review show: `-gone-` and `+new+`.
function shown(document) {
  const text = (node) => {
    if (node.nodeType === 3) return node.data.replaceAll('\u200b', '');
    if (node.matches('button, .ai-line-merged')) return '';
    const inner = [...node.childNodes]
      .filter((child) => !child.matches?.('[data-zen-line], .zen-list'))
      .map(text)
      .join('');
    if (!inner) return '';
    return node.localName === 'del'
      ? `-${inner}-`
      : node.localName === 'ins'
        ? `+${inner}+`
        : inner;
  };
  return [...review(document).querySelectorAll('[data-zen-line]')].map(text).filter(Boolean);
}

test('changes show in the text of the note, and each is accepted or rejected', async () => {
  const before = '# Friday\n\n- 9:00 rust book\n- 10:00 youtube\n\nI will start erlier.';
  const session = await open(before);
  const {document, app} = session;
  await ask(document, [
    ['rust book', 'rust book **45 minutes**'],
    ['youtube', 'videos'],
    ['erlier.', 'earlier.\n\n## Summary\n\n| P | W |\n| --- | --- |\n| 45 | 0 |'],
  ]);
  expect(shown(document)).toEqual([
    'Friday',
    '9:00 rust book+ ++45 minutes+',
    '10:00 -youtube-+videos+',
    'I will start -erlier-+earlier+.',
    '+Summary+',
    '+P++W+',
    '+45++0+',
  ]);
  // New text has the marks it will have in the note.
  expect(review(document).querySelector('li strong ins').textContent).toBe('45 minutes');
  expect(review(document).querySelector('h2.is-new')).toBeTruthy();
  // The note itself is as it was.
  expect(app.window.document.querySelector('#zen-source-editor').hidden).toBe(true);
  expect(await saved(session)).toBe(before);

  await click(() => get(changes(document)[1], 'button', 'Reject change'));
  await until(() => expect(changes(document)).toHaveLength(2));
  expect(shown(document)).toContain('10:00 youtube');
  await click(() => get(changes(document)[0], 'button', 'Accept change'));
  await until(() => expect(changes(document)).toHaveLength(1));
  expect(shown(document)).toContain('9:00 rust book 45 minutes');
  await click(() => get(document, 'button', 'Accept all'));
  await until(() => expect(changes(document)).toHaveLength(0));
  const after = before
    .replace('rust book', 'rust book **45 minutes**')
    .replace('erlier.', 'earlier.\n\n## Summary\n\n| P | W |\n| --- | --- |\n| 45 | 0 |');
  await until(async () => expect(await saved(session)).toBe(after));

  // Closing gives the editor back, with each accepted change to undo.
  await close(document);
  const editor = document.querySelector('#zen-source-editor');
  expect(editor.hidden).toBe(false);
  expect(document.activeElement).toBe(editor);
  expect(editor.querySelector('h2').textContent).toBe('Summary');
  press(editor, 'z', {ctrlKey: true});
  press(editor, 'z', {ctrlKey: true});
  await until(async () => expect(await saved(session)).toBe(before));
});

test('a change that one line cannot show has the old version above the new one', async () => {
  const {document} = await open(
    [
      'Call the bank',
      'See [docs](https://a.example) now',
      'plain words stay',
      'not needed',
      '```js\nlet a;\n```',
      'code to be',
    ].join('\n\n'),
  );
  await ask(document, [
    ['Call the bank', '- [ ] Call the bank'],
    ['a.example', 'b.example'],
    ['words', '**words**'],
    ['not needed', ''],
    ['```js', '```ts'],
    ['code to be', '```\ncode to be\n```'],
  ]);
  const lines = shown(document);
  // Another kind of block.
  expect(lines.slice(0, 2)).toEqual(['-Call the bank-', '+Call the bank+']);
  expect(review(document).querySelector('li.is-new input[type=checkbox]')).toBeTruthy();
  // Its address is all that changes in the link, so the Markdown shows it.
  expect(lines).toContain('-See [docs](https://a.example) now-');
  expect(lines).toContain('+See [docs](https://b.example) now+');
  // Only marks change.
  expect(lines).toContain('-plain words stay-');
  expect(lines).toContain('+plain ++words++ stay+');
  expect(lines).toContain('-not needed-');
  // The fences that Rich hides.
  expect(lines).toContain('-```js-');
  expect(lines).toContain('+```ts+');
  // Every change can be settled, and says what it is.
  for (const change of changes(document)) {
    const accept = get(change, 'button', 'Accept change');
    const description = document.getElementById(accept.getAttribute('aria-describedby'));
    expect(description.textContent).toMatch(/^@\d+: ?/);
  }
});

test('a change in a closed section opens it, and a numbered list keeps its count', async () => {
  const {document} = await open(
    '<details>\n<summary>More</summary>\n\nhidden words in here\n\n</details>\n\n1. one\n2. two\n3. three',
  );
  await ask(document, [
    ['in here', 'in there'],
    ['2. two\n', '2. another thing\n'],
  ]);
  const line = [...review(document).querySelectorAll('p')].find((p) =>
    /hidden/.test(p.textContent),
  );
  expect(line.closest('.zen-details-hidden')).toBeNull();
  const numbers = [...review(document).querySelectorAll('ol > li')].map(
    (item) => `${item.value} ${item.textContent}`,
  );
  expect(numbers).toEqual(['1 one', '2 two', '2 another thing', '3 three']);
});

test('selected Rich text is shared as whole Markdown and the note cannot be typed in', async () => {
  const {document, app} = await open('alpha beta\n\none **two** three');
  const editor = document.querySelector('#zen-source-editor');
  const strong = editor.querySelector('strong').firstChild;
  editor.focus();
  // From within the bold word to the end of the line.
  app.window
    .getSelection()
    .setBaseAndExtent(strong, 1, strong.parentNode.nextSibling, ' three'.length);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'Shared text').value).toBe('selection'));
  await click(document.querySelector('.ai-context-open'));
  const shared = get(document, 'dialog', 'Shared selection');
  expect(shared.querySelector('pre').textContent).toBe('**two** three');
  await click(get(shared, 'button', 'Close shared text'));

  press(review(document), 'x');
  await until(() => expect(toasts(document)).toContain('Close AI to edit the note.'));
  await close(document);
  expect(editor.textContent).toContain('alpha beta');
});

test('another device editing the note keeps the changes in Rich', async () => {
  const session = await open('first\n\nsecond');
  const {document, admin, app, indexedDB} = session;
  await ask(document, [['second', 'second thing']]);
  const id = openNoteID(session);
  await saveRemote(admin, id, 'zero\n\nfirst\n\nsecond');
  await until(() => expect(shown(document)).toEqual(['zero', 'first', 'second+ thing+']));
  await click(() => get(document, 'button', 'Accept change'));
  await until(async () =>
    expect((await storedNote(indexedDB, id)).content).toBe('zero\n\nfirst\n\nsecond thing'),
  );
  expect(app.window.document.querySelectorAll('.ai-review')).toHaveLength(1);
});

test('in Split, AI takes the place of Preview until it closes', async () => {
  const {document} = await open('first line', 'Split');
  const preview = document.querySelector('#preview');
  await until(() => expect(preview.textContent).toContain('first line'));
  expect(visible(document.querySelector('#ai-launch'))).toBe(true);
  await ask(document, [['first', 'FIRST']]);
  expect(document.querySelector('#editor').classList.contains('has-ai-review')).toBe(true);
  await click(() => get(document, 'button', 'Accept change'));
  await until(() => expect(document.querySelector('#note-content').value).toBe('FIRST line'));
  await close(document);
  await until(() => expect(preview.textContent).toContain('FIRST line'));

  await chooseView(document, 'Preview');
  expect(visible(document.querySelector('#ai-launch'))).toBe(false);
});
