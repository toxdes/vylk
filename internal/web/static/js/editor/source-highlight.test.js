import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./source-highlight.js');

// The coloured copy's lines for `source`, as shown under the Markdown view's text.
function lines(source) {
  const {window} = new JSDOM('<div><textarea></textarea></div>');
  const frames = [];
  window.requestAnimationFrame = (run) => frames.push(run);
  window.ResizeObserver = class {
    constructor(sized) {
      this.observe = () => sized([{contentRect: {width: 100}}]);
    }
  };
  const textarea = window.document.querySelector('textarea');
  globalThis.VylkSourceHighlight.create({window, textarea, wrap: textarea.parentElement});
  textarea.value = source;
  while (frames.length) frames.shift()();
  return [...window.document.querySelectorAll('.source-highlight > div > div > div')].map(
    (line) => line.innerHTML,
  );
}
const line = (source) => lines(source)[0];

test('markers are muted and the text keeps its characters', () => {
  expect(line('## Title **bold**')).toBe(
    '<span class="sh-mark">##</span><span class="sh-heading"> Title <span class="sh-mark">**</span>bold<span class="sh-mark">**</span></span>',
  );
  expect(line('- [x] done <b>')).toBe(
    '<span class="sh-mark">-</span> <span class="sh-task">[x]</span> done <span class="sh-mark">&lt;b&gt;</span>',
  );
  expect(line('a < b & c')).toBe('a &lt; b &amp; c');
});

test('dollars that are prices or names stay text', () => {
  for (const text of ['$5 and $10', '$HOME/$USER', 'US$5$']) expect(line(text)).toBe(text);
  expect(line('$a$, $\\$b$')).toBe(
    '<span class="sh-math">$a$</span>, <span class="sh-math">$\\$b$</span>',
  );
});

test('callouts, sections, tables and the widths comment', () => {
  expect(line('> [!warning] careful')).toBe(
    '<span class="sh-mark">&gt; </span><span class="sh-callout sh-warning">[!warning]</span> careful',
  );
  expect(line('> [!OTHER]')).toBe('<span class="sh-mark">&gt; </span>[!OTHER]');
  expect(line('<summary>Title</summary>')).toBe(
    '<span class="sh-mark">&lt;summary&gt;</span>Title<span class="sh-mark">&lt;/summary&gt;</span>',
  );
  expect(line('| --- | :-: |')).toBe('<span class="sh-mark">| --- | :-: |</span>');
  expect(line('| a | b |')).toBe(
    '<span class="sh-mark">|</span> a <span class="sh-mark">|</span> b <span class="sh-mark">|</span>',
  );
  expect(line('<!-- vylk:columns 30 70 -->')).toBe(
    '<span class="sh-mark">&lt;!-- vylk:columns 30 70 --&gt;</span>',
  );
});

test('fences carry their state across lines', () => {
  expect(lines('```math\nE = mc^2\n```\n````js\n```\n**x**\n````\n*y*')).toEqual([
    '<span class="sh-mark">```</span><span class="sh-info">math</span>',
    '<span class="sh-math">E = mc^2</span>',
    '<span class="sh-mark">```</span>',
    '<span class="sh-mark">````</span><span class="sh-info">js</span>',
    '<span class="sh-code">```</span>',
    '<span class="sh-code">**x**</span>',
    '<span class="sh-mark">````</span>',
    '<span class="sh-mark">*</span>y<span class="sh-mark">*</span>',
  ]);
  expect(line('`code` and $x$ and [label](url)')).toBe(
    '<span class="sh-code">`code`</span> and <span class="sh-math">$x$</span> and <span class="sh-mark">[</span><span class="sh-link">label</span><span class="sh-mark">](url)</span>',
  );
});

test('marks that never close stay text and do not slow a long line down', () => {
  for (const text of [
    '**a',
    '__a',
    '~~a',
    '*a',
    '`a',
    '[a',
    '[a](b',
    '![a',
    '[[a',
    '<!-- a',
    '<a',
    '$a',
  ])
    expect(line(text)).toBe(text.replaceAll('<', '&lt;'));
  expect(line('**a `b')).toBe('**a `b');
  expect(line('**a *b*')).toBe('**a <span class="sh-mark">*</span>b<span class="sh-mark">*</span>');
  const started = performance.now();
  for (const mark of ['**bold ', '__b ', '~~s ', '[a', '![a](', '[[w', '<!-- ', '``` a `` b ` '])
    line(mark.repeat(100_000 / mark.length));
  expect(performance.now() - started).toBeLessThan(1500);
});

test('code in two backticks can hold one', () => {
  expect(line('``a`b`` c')).toBe('<span class="sh-code">``a`b``</span> c');
});
