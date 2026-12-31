import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import * as marked from '../../vendor/marked.min.js';

const temml = new Function(
  `${readFileSync(new URL('../../vendor/temml.min.js', import.meta.url), 'utf8')}; return temml;`,
)();
globalThis.marked = marked;
globalThis.temml = temml;

await import('./zen-callout-types.js');
await import('./math-render.js');
await import('./preview-markdown.js');

const extension = globalThis.VylkPreviewMarkdown.extensions();
const tokenizer = globalThis.VylkPreviewMarkdown.tokenizer();

function options() {
  const renderer = new marked.Renderer();
  renderer.html = (token) =>
    String(token.text ?? token.raw ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  return {breaks: true, gfm: true, extensions: extension, tokenizer, renderer};
}

const parse = (source) => marked.parse(source, options());
const tokens = (source) => marked.lexer(source, options());

test('a section renders as one details block with parsed body Markdown', () => {
  const html = parse('<details open>\n<summary>**Bold**</summary>\n\nBody *one*\n</details>');
  expect(html).toBe(
    '<details open><summary><strong>Bold</strong></summary>\n<p>Body <em>one</em></p>\n</details>\n',
  );
  const [token] = tokens('<details open>\n<summary>Title</summary>\n\nBody\n</details>');
  expect(token).toMatchObject({type: 'details', open: true});
});

test('closed, combined, nested and code fences in the body', () => {
  expect(parse('<details>\n<summary>T</summary>\n\nB\n</details>')).toBe(
    '<details><summary>T</summary>\n<p>B</p>\n</details>\n',
  );
  expect(parse('<details open><summary>T</summary>\n\nB\n</details>')).toBe(
    '<details open><summary>T</summary>\n<p>B</p>\n</details>\n',
  );
  expect(
    parse(
      '<details>\n<summary>Outer</summary>\n\n<details open>\n<summary>Inner</summary>\n\nx\n</details>\n</details>',
    ),
  ).toBe(
    '<details><summary>Outer</summary>\n<details open><summary>Inner</summary>\n<p>x</p>\n</details>\n</details>\n',
  );
  expect(
    parse('<details open>\n<summary>T</summary>\n\n```\n<details>\n```\n</details>'),
  ).toContain('&lt;details&gt;');
});

test('a GitHub alert renders as a tinted callout with its Markdown body', () => {
  const html = parse('> [!TIP]\n> Hello **world**\n>\n> - one\n> - [x] done');
  expect(html).toContain('<blockquote class="preview-callout preview-callout-tip">');
  expect(html).toContain('<p class="preview-callout-title">');
  expect(html).toContain('href="#icon-sparkles"');
  expect(html).toContain('Tip</p>');
  expect(html).toContain('<p>Hello <strong>world</strong></p>');
  expect(html).toContain('<li>one</li>');
  expect(html).toMatch(/<li><input checked="" disabled="" type="checkbox"> done<\/li>/);
});

test('plain quotes, unknown alerts and body-less markers stay visible text', () => {
  expect(parse('> plain quote')).toBe('<blockquote>\n<p>plain quote</p>\n</blockquote>\n');
  expect(parse('> [!FOO]\n> body')).toContain('[!FOO]');
  expect(parse('> [!NOTE]')).toContain('[!NOTE]');
  expect(parse('> [!NOTE] text\n> body')).toContain('[!NOTE] text');
  expect(parse('> plain\n> [!NOTE]\n> body')).not.toContain('preview-callout');
});

test('the body of a callout keeps its nested items and the indentation of code', () => {
  expect(parse('> [!TIP]\n> - a\n>   - b')).toMatch(/<li>a\s*<ul>\s*<li>b/);
  expect(parse('> [!TIP]\n> ```\n>   x\n> ```')).toContain('  x');
});

test('a callout or a section in a list item holds paragraphs', () => {
  expect(parse('- a\n  > [!NOTE]\n  > b')).toContain('<p>b</p>');
  const section = '<details>\n  <summary>b</summary>\n\n  c\n\n  </details>';
  expect(parse(`- a\n  ${section}\n- d`)).toContain('<p>c</p>');
  // The item's own text stays as tight as before.
  expect(parse('- > [!NOTE]\n  > b\n  # c\n  d')).not.toContain('<p>d</p>');
});

test('one dash below text does not make it a heading', () => {
  expect(parse('a\n-')).not.toContain('<h2');
  expect(parse('a\n- ')).not.toContain('<h2');
  expect(parse('a\n--')).toContain('<h2');
  expect(parse('a\n=')).toContain('<h1');
});

test('one dash with a pipe or a colon below text does not make it a table', () => {
  for (const row of ['|-', ':-', '-:', '-|', '| -'])
    expect(parse(`a\n${row}\nb`)).not.toContain('<table');
  for (const row of ['|--', ':--', '|-|', '--|']) expect(parse(`a\n${row}`)).toContain('<table');
});

test('a callout is one renderable block with nested quotes and code', () => {
  const source = '# Heading\n\n> [!WARNING]\n> > nested\n>\n> ```\n> code\n> ```\n\nAfter';
  const lexed = tokens(source);
  expect(lexed.filter((token) => token.type !== 'space').map((token) => token.type)).toEqual([
    'heading',
    'callout',
    'paragraph',
  ]);
  const calloutToken = lexed.find((token) => token.type === 'callout');
  const html = marked.parser([calloutToken], options());
  expect(html).toContain('preview-callout-warning');
  expect(html).toContain('<blockquote>\n<p>nested</p>\n</blockquote>');
  expect(html).toContain('<pre><code>code\n</code></pre>');
  expect(html).toBe(parse('> [!WARNING]\n> > nested\n>\n> ```\n> code\n> ```'));
});

test('a table keeps column alignment and renders <br> inside a cell', () => {
  const html = parse('| a | b |\n| :--- | ---: |\n| x<br>y | z |');
  expect(html).toContain('<th align="left">a</th>');
  expect(html).toContain('<th align="right">b</th>');
  expect(html).toContain('<td align="left">x<br>y</td>');
  expect(html).toContain('<td align="right">z</td>');
  const [token] = tokens('| a | b |\n| :-: | --- |\n| c | d |');
  expect(token).toMatchObject({type: 'table', align: ['center', null]});
  expect(parse('| a |\n| --- |\n| b |')).toBe(
    '<div class="preview-table-scroll"><table>\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody><tr>\n<td>b</td>\n</tr>\n</tbody></table></div>\n',
  );
});

test('the plain inline tags render with the Markdown inside them, and other HTML does not', () => {
  expect(parse('a <u>b **c**</u> <kbd>Esc</kbd> H<sub>2</sub>O x<sup>2</sup> <mark>d</mark>')).toBe(
    '<p>a <u>b <strong>c</strong></u> <kbd>Esc</kbd> H<sub>2</sub>O x<sup>2</sup> <mark>d</mark></p>\n',
  );
  for (const source of ['<u onclick="x">b</u>', '<u>b', '<b>b</b>', 'a <img src="x">'])
    expect(parse(source)).toContain('&lt;');
  expect(parse('`<u>b</u>`')).toBe('<p><code>&lt;u&gt;b&lt;/u&gt;</code></p>\n');
});

test('comments do not show', () => {
  expect(parse('a <!-- note --> b')).toBe('<p>a  b</p>\n');
  const {renderer} = globalThis.VylkPreviewMarkdown.optionsFor(marked, (text) => `[${text}]`);
  expect(renderer.html({raw: '<!-- one -->\n<!-- two\nlines -->\n'})).toBe('');
  expect(renderer.html({raw: '<!-- one --><form>'})).toBe('[<!-- one --><form>]');
  expect(renderer.html({raw: '<!-- one'})).toBe('[<!-- one]');
  // Forty comments took minutes with a pattern that could split them in many ways.
  const many = `${'<!--a-->'.repeat(40)}x`;
  expect(renderer.html({raw: many})).toBe(`[${many}]`);
});

test('a formula within text renders in its place, in any inline text', () => {
  const html = parse('So $x^2$, **bold $y$** and\n\n- [a $z$](/b)\n\n| $w$ |\n| --- |');
  expect(html.match(/<span class="preview-math-inline"><math/g)).toHaveLength(4);
  expect(html).toContain('<p>So <span class="preview-math-inline"><math');
  expect(parse('US$5 or `$x$` or \\$y$, $5 and $10')).toBe(
    '<p>US$5 or <code>$x$</code> or $y$, $5 and $10</p>\n',
  );
  expect(parse('$\\frac{<$')).toContain(
    '<span class="preview-math-inline preview-math-error" title="Unexpected end of input',
  );
  expect(parse('$\\frac{<$')).toContain('>$\\frac{&lt;$</span>');
});

test('a formula between $$ on lines of its own reads as a math fence', () => {
  for (const [note, text] of [
    ['$$x^2$$', 'x^2'],
    ['$$\n  a\n\nb\n$$\n', '  a\n\nb'],
    ['a\n$$ x\ny $$\nb', 'x\ny'],
  ]) {
    const block = tokens(note).find((token) => token.type === 'code');
    expect(block, note).toMatchObject({lang: 'math', text});
  }
  for (const note of ['$$\nx', '$$x$$ y', 'a $$x$$', '$$ $$', '$$5 and $$6'])
    expect(
      tokens(note).map((token) => token.type),
      note,
    ).toEqual(['paragraph']);
  const quote = parse('> a\n> $$x$$');
  expect(quote).toContain('<p>a</p>\n<div class="preview-math"><math');
});

test('a math fence renders one preview block with MathML', () => {
  const html = parse('Before\n\n```math\nE = mc^2\n```\n\nAfter');
  expect(html).toContain('<p>Before</p>');
  expect(html).toContain('<div class="preview-math"><math display="block"');
  expect(html).toContain('<msup>');
  expect(html).toContain('<p>After</p>');
  expect(html).not.toContain('```math');
  const [token] = tokens('```math\nE = mc^2\n```');
  expect(token).toMatchObject({type: 'code', lang: 'math'});
});

test('latex and other fences keep the default code output', () => {
  expect(parse('```latex\nE = mc^2\n```')).toBe(
    '<pre><code class="language-latex">E = mc^2\n</code></pre>\n',
  );
  expect(parse('```js\nconst x = 1;\n```')).toBe(
    '<pre><code class="language-js">const x = 1;\n</code></pre>\n',
  );
  expect(parse('```\nplain &amp; <text>\n```')).toBe(
    '<pre><code>plain &amp;amp; &lt;text&gt;\n</code></pre>\n',
  );
});

test('invalid LaTeX renders a readable error with escaped source', () => {
  const html = parse('```math\n\\frac{<\n```');
  expect(html).toContain('class="preview-math preview-math-error"');
  expect(html).toContain('class="preview-math-source"');
  expect(html).toContain('&lt;');
  expect(html).not.toContain('<math');
  expect(html).toContain('Unexpected end of input in a macro argument, expected &#39;}&#39;');
});

test('a math fence inside a details section and a quote renders in place', () => {
  const details = parse('<details open>\n<summary>Math</summary>\n\n```math\nx^2\n```\n</details>');
  expect(details).toContain('<details open><summary>Math</summary>');
  expect(details).toContain('<div class="preview-math"><math');
  const quote = parse('> ```math\n> x^2\n> ```');
  expect(quote).toContain('<blockquote>');
  expect(quote).toContain('<div class="preview-math"><math');
});
