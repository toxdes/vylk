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

async function open(content, view = 'Rich', options = {}) {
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
  const session = await openSession(server, {realMarked: true, ...options});
  await newNote(session.document, content);
  await synced(session.document);
  await chooseView(session.document, view);
  return {...session, admin};
}

const review = (document) => document.querySelector('.ai-note-review');
const changes = (document) => [...document.querySelectorAll('.ai-hunk-actions')];
const names = (document) =>
  [...review(document).querySelectorAll('.ai-hunk-ref')].map((name) => name.firstChild.data);
const message = (document) => get(document, 'textbox', 'Message');
async function send(document, text) {
  fill(message(document), text);
  await click(() => get(document, 'button', 'Send'));
}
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

test('an address that a change adds is shown, and no image loads before it is accepted', async () => {
  const session = await open(
    'See [docs](https://known.test/a).\n\none\n\ntwo\n\nthree\n\nfour\n\nfive\n\n![old](https://known.test/old.png)',
  );
  const {document, app} = session;
  app.window.VylkRemoteImages.save([], true);
  await ask(document, [
    ['one', 'one ![chart](https://new.test/p.png?q=secret)'],
    ['two', 'two [docs](https://new.test/?q=secret)'],
    ['three', 'three [again](https://known.test/a)'],
    ['four', 'four https://new.test/plain'],
    ['five', 'five ![short](//new.test/e.png)'],
  ]);
  const images = () => [...review(document).querySelectorAll('img')].map((img) => img.src);
  expect(images()).toEqual(['https://known.test/old.png']);
  const lines = shown(document);
  expect(lines).toContain('+one ![chart](https://new.test/p.png?q=secret)+');
  expect(lines).toContain('+two [docs](https://new.test/?q=secret)+');
  expect(lines).toContain('+five ![short](//new.test/e.png)+');
  // The note has this address already, and the other one is all there is to read.
  expect(lines).toContain('three+ ++again+');
  expect(lines).toContain('four+ ++https://new.test/plain+');

  await click(() => get(changes(document)[0], 'button', 'Accept change'));
  await until(() =>
    expect(images()).toEqual(['https://new.test/p.png?q=secret', 'https://known.test/old.png']),
  );

  // While the review finds out what a change adds, its images have no address to load.
  const {decorate, withhold} = app.window.VylkRemoteImages;
  const [held, allowed] = ['held', 'allowed'].map((name) => {
    const img = document.createElement('img');
    img.setAttribute('src', `https://new.test/${name}.png`);
    return img;
  });
  withhold(() => decorate(held));
  decorate(allowed);
  expect([held, allowed].map((img) => img.hasAttribute('src'))).toEqual([false, true]);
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

test('each change shows its name, and a message can ask to revise one by it', async () => {
  const session = await open('first task\n\nsecond task');
  const {document} = session;
  await ask(document, [
    ['first task', 'first actionable task'],
    ['second task', 'second actionable task'],
  ]);
  expect(names(document)).toEqual(['@1', '@2']);
  expect(get(changes(document)[1], 'button', 'Accept change').title).toBe('Accept change (@2)');
  await send(document, 'make @2 shorter');
  await until(() => expect(names(document)).toEqual(['@1', '@2.1']));
  expect(shown(document)).toEqual(['first +actionable +task', 'second- task-']);
});

test('the view changes between Rich and Markdown with AI open', async () => {
  const before = '# Plan\n\nfirst task\n\nsecond task\n\nthird task';
  const session = await open(before);
  const {document} = session;
  const textarea = document.querySelector('#note-content');
  const rich = document.querySelector('#zen-source-editor');
  await ask(document, [
    ['first task', 'task one'],
    ['second task', 'task two'],
    ['third task', 'task three'],
  ]);
  fill(message(document), 'a draft');
  await chooseView(document, 'Markdown');
  // The same suggestions, in the note's Markdown.
  expect(document.querySelectorAll('.ai-message')).toHaveLength(2);
  expect(message(document).value).toBe('a draft');
  expect(names(document)).toEqual(['@1', '@2', '@3']);
  expect(review(document).textContent).toContain('# Plan');
  expect(review(document).querySelector('[data-zen-line]')).toBe(null);
  expect(visible(textarea)).toBe(false);
  await click(() => all(review(document), 'button', 'Accept change')[0]);
  await until(async () => expect(await saved(session)).toContain('task one'));
  expect(textarea.readOnly).toBe(true);

  await chooseView(document, 'Split');
  expect(names(document)).toEqual(['@2', '@3']);
  await chooseView(document, 'Rich');
  expect(names(document)).toEqual(['@2', '@3']);
  expect(shown(document).slice(0, 2)).toEqual(['Plan', 'task one']);
  await click(() => get(changes(document)[0], 'button', 'Accept change'));
  await until(() => expect(names(document)).toEqual(['@3']));
  await click(() => get(document, 'button', 'Reject all'));
  await until(() => expect(names(document)).toEqual([]));
  const after = '# Plan\n\ntask one\n\ntask two\n\nthird task';
  await until(async () => expect(await saved(session)).toBe(after));

  // With nothing to review, the editor of the view shows, and cannot be typed in.
  await chooseView(document, 'Markdown');
  expect(visible(textarea)).toBe(true);
  expect(textarea.value).toBe(after);
  expect(textarea.readOnly).toBe(true);
  expect(message(document).value).toBe('a draft');
  await close(document);
  expect(textarea.readOnly).toBe(false);
  expect(document.activeElement).toBe(textarea);
  await chooseView(document, 'Rich');
  expect(visible(rich)).toBe(true);
  expect(rich.textContent).toContain('task two');
});

test('a request goes on while the view changes, also where Rich writes the note otherwise', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  // Rich has both headings with `#`, which moves the text between them and after them.
  const before = 'Top\n===\n\nkeep this\n\nsecond task\n\nEnd\n---\n\nlast';
  const session = await open(before, 'Markdown', {
    realMerge: true,
    intercept: async (path, options, next) => {
      if (path.endsWith('/start')) await held;
      return next();
    },
  });
  const {document} = session;
  const textarea = document.querySelector('#note-content');
  const at = before.indexOf('second');
  textarea.focus();
  textarea.setSelectionRange(at, at + 'second task'.length);
  await click(document.querySelector('#ai-launch'));
  await until(() => expect(get(document, 'combobox', 'Shared text').value).toBe('selection'));
  await send(document, 'edit [{"before": "task", "after": "job"}]');
  await until(() =>
    expect(document.querySelector('.ai-query-status').textContent).toContain('Working'),
  );
  await chooseView(document, 'Rich');
  expect(document.querySelector('.ai-query-status').textContent).toContain('Working');
  release();
  await until(() => expect(shown(document)).toContain('second -task-+job+'));
  await click(document.querySelector('.ai-context-open'));
  const shared = get(document, 'dialog', 'Shared selection');
  expect(shared.querySelector('pre').textContent).toBe('second task');
  await click(get(shared, 'button', 'Close shared text'));

  // Looking at it in Rich changes nothing in the note.
  await chooseView(document, 'Markdown');
  await until(() => expect(review(document).textContent).toContain('==='));
  await click(() => get(document, 'button', 'Accept change'));
  await until(async () => expect(await saved(session)).toBe(before.replace('task', 'job')));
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
