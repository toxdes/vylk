import {beforeAll, expect, test} from 'bun:test';

beforeAll(async () => {
  await import('./note-summary.js');
});

test('an excerpt is the first body line holding a term, as plain text', () => {
  const {excerpt} = globalThis.VylkNoteSummary;
  expect(excerpt('# Plan\n\n- **Buy** oat milk\n- oat bars', ['oat'])).toBe('Buy oat milk');
  // A long line starts shortly before the match.
  const long = `${'word '.repeat(30)}compost here`;
  expect(excerpt(long, ['compost'])).toMatch(/^….{0,40}compost here$/);
  expect(excerpt('nothing relevant', ['oat'])).toBe('');
});

test('collapsible tags stay out of snippets and excerpts', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  const content =
    '<details open>\n<summary>**Release** plan</summary>\n\nFirst body\n\n<details>\n<summary>Nested</summary>\n\nSecond\n</details>\n</details>';
  expect(snippet(content, 'Note')).toBe('Release plan · First body · Nested · Second');
  expect(excerpt(content, ['second'])).toBe('Second');
  expect(snippet('<details><summary>One</summary>\n\nBody\n</details>', 'Note')).toBe('One · Body');
});

test('callout markers and comment lines stay out of snippets and excerpts', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  const content =
    '<!-- callout icon=Heart -->\n> [!TIP]\n> Ship the editor\n>\n> - **Fast** typing';
  expect(snippet(content, 'Note')).toBe('Ship the editor · Fast typing');
  expect(excerpt(content, ['fast'])).toBe('Fast typing');
  expect(snippet('> [!NOTE]\n> Body', 'Note')).toBe('Body');
});

test('table header and delimiter rows stay out of snippets and excerpts', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  const content =
    '| Name | Status |\n| --- | :---: |\n| API | Done |\n| UI | In progress |\n\nAfter';
  expect(snippet(content, 'Note')).toBe('API · Done · UI · In progress · After');
  expect(excerpt(content, ['in progress'])).toBe('UI · In progress');
  expect(snippet('| a | b |\n| -- | --: |\n| c \\| d | e<br>f |', 'Note')).toBe('c | d · e f');
  expect(snippet('--', 'Note')).toBe('--');
  // A pipeless header above a delimiter row is still a header.
  expect(snippet('a | b\n--- | ---', 'Note')).toBe('');
});

test('a math fence keeps its delimiters out of snippets and shows the formula', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  const content = '```math\nE = mc^2\n```\n\nAfter';
  expect(snippet(content, 'Note')).toBe('E = mc^2 · After');
  expect(excerpt(content, ['mc'])).toBe('E = mc^2');
  expect(snippet('```latex\nx = 1\n```', 'Note')).toBe('x = 1');
});

test('tags that show as formatting leave their text in snippets and excerpts', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  const content =
    'Press <kbd>Ctrl</kbd> + <KBD>K</KBD>, H<sub>2</sub>O, x<sup>2</sup>, <mark>this **<u>matters</u>**</mark>';
  expect(snippet(content, 'Note')).toBe('Press Ctrl + K, H2O, x2, this matters');
  expect(excerpt(content, ['matters'])).toBe('Press Ctrl + K, H2O, x2, this matters');
  expect(snippet('| a |\n| --- |\n| <kbd>Tab</kbd> |', 'Note')).toBe('Tab');
  // What the editor shows as text stays.
  for (const text of ['a <kbd>b', 'a <mark class="x">b</mark>', 'a <b>c</b>'])
    expect(snippet(text, 'Note')).toBe(text);
  expect(snippet('Use `<kbd>Esc</kbd>` here', 'Note')).toBe('Use <kbd>Esc</kbd> here');
});

test('comments stay out of snippets and excerpts', () => {
  const {excerpt, snippet} = globalThis.VylkNoteSummary;
  expect(snippet('a<!-- x --> b\n<!-- y --> c <!-- z -->', 'Note')).toBe('a b · c');
  const content = 'Top\n\n<!--\nDescribe it\n\n- [ ] Tests\n--> after\n\nEnd';
  expect(snippet(content, 'Note')).toBe('Top · after · End');
  expect(excerpt(`${content}\nmore tests`, ['tests'])).toBe('more tests');
  expect(excerpt(content, ['describe'])).toBe('');
  // A long one before the text does not use up the snippet.
  expect(snippet(`<!--\n${'word '.repeat(600)}\n-->\nBody`, 'Note')).toBe('Body');
  // One that never closes is text, and so is one in code.
  expect(snippet('<!-- a\nb', 'Note')).toBe('<!-- a · b');
  expect(snippet('```\n<!--\na\n-->\n```\nb', 'Note')).toBe('<!-- · a · --> · b');
});
