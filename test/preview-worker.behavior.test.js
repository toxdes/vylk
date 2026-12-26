import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const staticDirectory = path.join(testDirectory, '..', 'internal', 'web', 'static');

function loadPreviewWorker() {
  const handlers = new Map();
  const messages = [];
  let context;
  const self = {
    addEventListener(type, handler) {
      handlers.set(type, handler);
    },
    postMessage(message) {
      messages.push(message);
    },
  };
  context = vm.createContext({self, console});
  context.importScripts = (...sources) => {
    for (const source of sources) {
      vm.runInContext(
        fs.readFileSync(path.join(staticDirectory, source.replace(/^\//, '')), 'utf8'),
        context,
      );
    }
  };
  vm.runInContext(
    fs.readFileSync(path.join(staticDirectory, 'js', 'workers', 'preview-worker.js'), 'utf8'),
    context,
  );
  return {handlers, messages, context};
}

test('renders Markdown and source metadata away from the app thread', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {id: 7, source: '# Heading\n\n- [ ] task\n- second\n\n<script>alert(1)</script>'},
  });

  expect(worker.messages).toHaveLength(1);
  expect(worker.messages[0]).toMatchObject({
    id: 7,
    blocks: [
      {tagName: 'H1', type: 'heading'},
      {tagName: 'UL', type: 'list', listItems: [{start: 11}, {start: 22}]},
    ],
  });
  expect(worker.messages[0]).not.toHaveProperty('source');
  const rendered = worker.messages[0].html || worker.messages[0].htmlChunks.join('');
  expect(rendered).toContain('<h1>Heading</h1>');
  expect(rendered).not.toContain('<script>');
  expect(rendered).toContain('&lt;script&gt;');
  expect(worker.messages[0].incrementalSafe).toBe(false);
});

test('produces independently renderable blocks for incremental preview updates', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {id: 8, source: '# Heading\n\nParagraph with **bold** text.\n\n1. first\n2. second'},
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  expect(result).not.toHaveProperty('source');
  expect(result).not.toHaveProperty('html');
  expect(result.blocks.map((block) => block.html).join('')).toContain('<h1>Heading</h1>');
});

test('renders one checkbox per task in loose Markdown lists', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {id: 9, source: '15. [ ] Keyboard thing\n\n16. [ ] Preference'},
  });

  const result = worker.messages[0];
  const rendered = result.html || result.blocks.map((block) => block.html).join('');
  expect(result.incrementalSafe).toBe(true);
  expect(rendered.match(/type="checkbox"/g)).toHaveLength(2);

  const document = new JSDOM(rendered).window.document;
  const items = [...document.querySelectorAll('ol > li')];
  expect(items.map((item) => item.querySelectorAll('input[type="checkbox"]').length)).toEqual([
    1, 1,
  ]);
  expect(items.map((item) => item.textContent.trim())).toEqual(['Keyboard thing', 'Preference']);
});

test('renders a collapsible section as one DETAILS block with its body Markdown', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {
      id: 40,
      source:
        '# Heading\n\n<details open>\n<summary>Title</summary>\n\n- [ ] task\n\n<details>\n<summary>Nested</summary>\n\nInside\n</details>\n</details>\n\nAfter',
    },
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  expect(result.blocks.map((block) => block.tagName)).toEqual(['H1', 'DETAILS', 'P']);
  const rendered = result.blocks.map((block) => block.html).join('');
  expect(rendered).toContain('<details open><summary>Title</summary>');
  expect(rendered).toContain('<details><summary>Nested</summary>');
  expect(rendered).toContain('type="checkbox"');
  expect(rendered).toContain('<p>After</p>');
  expect(worker.messages[0]).not.toHaveProperty('source');
});

test('renders a GFM table as one scroll block with alignment and breaks', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {
      id: 42,
      source: '# Data\n\n| a | b |\n| :--- | ---: |\n| x<br>y | z |\n\nAfter',
    },
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  expect(result.blocks.map((block) => block.tagName)).toEqual(['H1', 'DIV', 'P']);
  const rendered = result.blocks.map((block) => block.html).join('');
  expect(rendered).toContain('<th align="left">a</th>');
  expect(rendered).toContain('<td align="right">z</td>');
  expect(rendered).toContain('x<br>y');
  expect(rendered).toContain('<p>After</p>');
});

test('renders a GitHub alert as one BLOCKQUOTE callout block', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {
      id: 41,
      source: '# Callouts\n\n> [!TIP]\n> Body\n>\n> - [ ] task\n\nAfter',
    },
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  expect(result.blocks.map((block) => block.tagName)).toEqual(['H1', 'BLOCKQUOTE', 'P']);
  const rendered = result.blocks.map((block) => block.html).join('');
  expect(rendered).toContain('class="preview-callout preview-callout-tip"');
  expect(rendered).toContain('href="#icon-sparkles"');
  expect(rendered).toContain('type="checkbox"');
  expect(rendered).toContain('<p>After</p>');
  expect(worker.messages[0]).not.toHaveProperty('source');
});

test('incremental block output matches full rendering for supported Markdown structures', () => {
  const sources = [
    '# Heading\n\nParagraph with **bold**, *emphasis*, and [a reference][ref].\n\n[ref]: https://example.com',
    '> A quote\n> over two lines\n\n```js\nconst value = 1;\n```',
    '| Name | Value |\n| --- | ---: |\n| alpha | 1 |\n\n---',
    '1. first\n2. second\n   - nested\n\n- [ ] task\n- [x] complete',
    '<details open>\n<summary>**Section**</summary>\n\nBody *text*\n\n<details>\n<summary>In</summary>\n\nx\n</details>\n</details>\n\nAfter',
    '> [!IMPORTANT]\n> Alert **body**\n>\n> - [ ] task\n\n> plain quote\n\n> [!FOO]\n> unknown',
    '```math\nE = mc^2\n```\n\n```latex\nx\n```',
  ];

  sources.forEach((source, index) => {
    const worker = loadPreviewWorker();
    worker.handlers.get('message')({data: {id: index + 20, source}});
    const result = worker.messages[0];
    expect(result.incrementalSafe).toBe(true);
    const marked = worker.context.marked;
    const options = {
      breaks: true,
      gfm: true,
      extensions: worker.context.VylkPreviewMarkdown.extensions(),
    };
    options.renderer = new marked.Renderer();
    options.renderer.html = (token) =>
      String(token.text ?? token.raw ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
    expect(result.blocks.map((block) => block.html).join('')).toBe(marked.parse(source, options));
  });
});

// The app draws the blocks, so a block that rendered differently on its own would show.
test('the blocks of any note make up its whole rendering', () => {
  const lines = [
    ...['', '', '', '\t', 'text', 'text  ', '- item', '- [ ] todo', '  - [x] sub', '1. one'],
    ...[
      '<details open>',
      '<summary>T</summary>',
      '</details>',
      '> [!NOTE]',
      '> body',
      '<!-- c -->',
    ],
    ...['```', '```math', '| a | b |', '| - | - |', '# head', '---', '===', '    code', '<div>'],
    ...['[ref]: /x', '[ref]', '<u>x</u>', 'line\\'],
  ];
  const worker = loadPreviewWorker();
  const {marked, VylkPreviewMarkdown} = worker.context;
  const options = VylkPreviewMarkdown.optionsFor(marked, (text) =>
    String(text || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;'),
  );
  let seed = 7;
  const random = (limit) => (seed = (seed * 48271) % 0x7fffffff) % limit;
  for (let round = 0; round < 1500; round++) {
    const source = Array.from({length: 1 + random(10)}, () => lines[random(lines.length)]).join(
      '\n',
    );
    worker.handlers.get('message')({data: {id: round, source}});
    const {html, htmlChunks, blocks} = worker.messages.pop();
    expect(html ?? (htmlChunks || blocks.map((block) => block.html)).join(''), source).toBe(
      marked.parse(source, options),
    );
  }
});

test('sections and callouts are found at every place one may start', () => {
  const worker = loadPreviewWorker();
  const {marked, VylkPreviewMarkdown} = worker.context;
  const types = (source) =>
    marked
      .lexer(source, VylkPreviewMarkdown.optionsFor(marked, String))
      .filter((token) => token.type !== 'space')
      .map((token) => token.type);
  expect(types('text\n<details>\n<summary>T</summary>\n</details>')).toEqual([
    'paragraph',
    'details',
  ]);
  expect(types('text\n> [!TIP]\n> a\n\nb')).toEqual(['paragraph', 'callout', 'paragraph']);
  expect(types('text\n\t\n<details>\n<summary>T</summary>\n</details>')).toEqual([
    'paragraph',
    'details',
  ]);
  expect(types('text\n  \nmore\n<details>\n<summary>T</summary>\n</details>')).toEqual([
    'paragraph',
    'paragraph',
    'details',
  ]);
});

test('renders a math fence as one DIV block and keeps latex as code', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {
      id: 43,
      source: '# Formula\n\n```math\nE = mc^2\n```\n\n```latex\nx\n```\n\nAfter',
    },
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  expect(result.blocks.map((block) => block.tagName)).toEqual(['H1', 'DIV', 'PRE', 'P']);
  expect(result.blocks[1].html).toContain('<div class="preview-math"><math display="block"');
  expect(result.blocks[2].html).toContain('<pre><code class="language-latex">');
  expect(result).not.toHaveProperty('source');
});

test('keeps blank lines past the first as empty lines on the next block', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {
      id: 9,
      source:
        '\n\nTop\n\nNormal\n\n\n\nTwo\n\n\nOne\n\n# Title\n\n\nUnder\n\n| a |\n|---|\n| 1 |\n<!-- vylk:columns 100 -->',
    },
  });

  const result = worker.messages[0];
  expect(result.incrementalSafe).toBe(true);
  const html = result.blocks.map((block) => block.html).join('');
  expect(html).toContain('<p data-empty-lines="1" data-empty-flush="">Top</p>');
  expect(html).toContain('<p>Normal</p>');
  expect(html).toContain('<p data-empty-lines="1" data-empty-closed="">Two</p>');
  expect(html).toContain('<p data-empty-lines="1">One</p>');
  expect(html).toContain('<h1>Title</h1>');
  expect(html).toContain('<p data-empty-lines="1" data-empty-flush="">Under</p>');
  expect(html).not.toContain('vylk:columns');
});

test('a table takes the column widths stored after it', () => {
  const worker = loadPreviewWorker();
  worker.handlers.get('message')({
    data: {id: 10, source: '| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- vylk:columns 30 50 -->'},
  });
  const result = worker.messages[0];
  const html =
    result.html || result.htmlChunks?.join('') || result.blocks.map((b) => b.html).join('');
  expect(html).toContain('<table data-widths="30 50">');
  expect(html).not.toContain('vylk:columns');

  worker.handlers.get('message')({
    data: {id: 11, source: '| a | b |\n| --- | --- |\n<!-- vylk:columns 30 50 20 -->'},
  });
  const other = worker.messages[1];
  expect(
    other.html || other.htmlChunks?.join('') || other.blocks.map((b) => b.html).join(''),
  ).toContain('<table>');
});
