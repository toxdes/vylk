import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const staticRoot = join(root, 'internal', 'web', 'static');

function markdownFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(path));
    else if (entry.name.endsWith('.md')) files.push(path);
  }
  return files;
}

const realNotes = [
  ...markdownFiles(join(root, 'docs')),
  join(root, 'README.md'),
  join(root, 'releases.md'),
].map((path) => ({path, source: readFileSync(path, 'utf8')}));

const fixtures = {
  'all blocks with prose': [
    '# Heading',
    '',
    'A paragraph with **bold**, a [[wiki link]] and trailing space   ',
    '',
    '- one',
    '- [x] done',
    '',
    '> quote',
    '',
    '| a | b |',
    '| :--- | ---: |',
    '| x<br>y | z |',
    '',
    '> [!WARNING]',
    '> Careful',
    '>',
    '> - inside',
    '',
    '<details open>',
    '<summary>Section</summary>',
    '',
    'Body with <u>raw HTML</u>.',
    '',
    '```js',
    'const x = 1;',
    '```',
    '</details>',
    '',
    '```math',
    'E = mc^2',
    '```',
    '',
    '$$',
    'a + b',
    '$$',
  ].join('\n'),
  'nested callout fences': [
    '> [!NOTE]',
    '> Before',
    '>',
    '> ```',
    '> code',
    '> ```',
    '>',
    '> ```math',
    '> x^2',
    '> ```',
    '>',
    '> After',
  ].join('\n'),
  'ragged table and escapes': [
    '| a | b | c |',
    '| --- | :---: | ---: |',
    '| one | two |',
    '| `a\\|b` | <br> | three | four |',
  ].join('\n'),
  'nested sections': [
    '<details>',
    '<summary>Outer</summary>',
    '',
    '<details open>',
    '<summary>Inner</summary>',
    '',
    '- item',
    '</details>',
    '</details>',
  ].join('\n'),
  'crlf line endings': [
    '<details open>',
    '<summary>Windows</summary>',
    '',
    'Body',
    '</details>',
    '',
    '> [!TIP]',
    '> Tip body',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```math',
    'x',
    '```',
    '',
  ].join('\r\n'),
  'trailing whitespace and tabs': [
    '# Title\t',
    '',
    '- item\t ',
    '',
    '<details>  ',
    '<summary>Title</summary>  ',
    '',
    'body\t',
    '',
    '</details>  ',
  ].join('\n'),
};

function preview(source, window) {
  const options = {
    breaks: true,
    gfm: true,
    extensions: window.VylkPreviewMarkdown.extensions(),
  };
  const renderer = new window.marked.Renderer();
  renderer.html = (token) =>
    String(token.text ?? token.raw ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  options.renderer = renderer;
  return window.marked.parse(source, options);
}

function setup() {
  const zen = createZen();
  zen.window.eval(readFileSync(join(staticRoot, 'js', 'editor', 'preview-markdown.js'), 'utf8'));
  zen.window.eval(readFileSync(join(staticRoot, 'js', 'editor', 'preview-content.js'), 'utf8'));
  const policy = zen.window.VylkPreviewContent.create({
    document: zen.window.document,
    escapeHTML(value) {
      const element = zen.window.document.createElement('div');
      element.textContent = value;
      return element.innerHTML;
    },
    getMarked: () => zen.window.marked,
    location: zen.window.location,
  });
  return {...zen, policy};
}

function sanitizedPreview(source, window, policy) {
  const fragment = policy.parseHTML(preview(source, window));
  policy.sanitize(fragment);
  policy.linkifyWikiLinks(fragment);
  return fragment;
}

test('every documentation note round-trips through the Rich model unchanged', () => {
  const {editor, window, policy} = setup();
  for (const {path, source} of realNotes) {
    editor.setValue(source);
    expect(editor.lines.map((line) => line.text).join('\n'), path).toBe(source);
    editor.refresh({force: true});
    expect(editor.lines.map((line) => line.text).join('\n'), path).toBe(source);
    expect(() => sanitizedPreview(source, window, policy), path).not.toThrow();
  }
});

test('hand-written fixtures mixing every block round-trip byte-for-byte', () => {
  const {editor, window, policy} = setup();
  for (const [name, source] of Object.entries(fixtures)) {
    editor.setValue(source);
    expect(editor.lines.map((line) => line.text).join('\n'), name).toBe(source);
    editor.refresh({force: true});
    expect(editor.lines.map((line) => line.text).join('\n'), name).toBe(source);
    expect(() => sanitizedPreview(source, window, policy), name).not.toThrow();
  }
});

test('Rich recognises the blocks in the mixed fixture', () => {
  const {editor} = setup();
  editor.setValue(fixtures['all blocks with prose']);
  const types = editor.lines.map((line) => line.block.type);
  expect(types).toContain('table');
  expect(types).toContain('callout');
  expect(types).toContain('details-open');
  expect(types).toContain('details-summary');
  expect(types).toContain('math-open');
  expect(types).toContain('math');
});

test('Rich recognises CRLF notes containing every block', () => {
  const {editor} = setup();
  editor.setValue(fixtures['crlf line endings']);
  const types = editor.lines.map((line) => line.block.type);
  expect(types).toContain('details-open');
  expect(types).toContain('details-summary');
  expect(types).toContain('callout');
  expect(types.filter((type) => type === 'table')).toHaveLength(3);
  expect(types).toContain('math-open');
});

test('Preview renders every block in the mixed fixture', () => {
  const {window, policy} = setup();
  const fragment = sanitizedPreview(fixtures['all blocks with prose'], window, policy);
  expect(fragment.querySelector('details')).not.toBeNull();
  expect(fragment.querySelector('blockquote.preview-callout')).not.toBeNull();
  expect(fragment.querySelector('.preview-table-scroll > table')).not.toBeNull();
  expect(fragment.querySelector('.preview-math math')).not.toBeNull();
});
