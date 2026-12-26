import {expect, test} from 'bun:test';

await import('./source-highlight.js');

const {line} = globalThis.VylkSourceHighlight;

function lines(source) {
  let fence = null;
  return source.split('\n').map((text) => {
    const result = line(text, fence);
    fence = result.fence;
    return result.html;
  });
}

test('markers are muted and the text keeps its characters', () => {
  expect(line('## Title **bold**', null).html).toBe(
    '<span class="sh-mark">##</span><span class="sh-heading"> Title <span class="sh-mark">**</span>bold<span class="sh-mark">**</span></span>',
  );
  expect(line('- [x] done <b>', null).html).toBe(
    '<span class="sh-mark">-</span> <span class="sh-task">[x]</span> done <span class="sh-mark">&lt;b&gt;</span>',
  );
  expect(line('a < b & c', null).html).toBe('a &lt; b &amp; c');
});

test('dollars that are prices or names stay text', () => {
  for (const text of ['$5 and $10', '$HOME/$USER', 'US$5$'])
    expect(line(text, null).html).toBe(text);
  expect(line('$a$, $\\$b$', null).html).toBe(
    '<span class="sh-math">$a$</span>, <span class="sh-math">$\\$b$</span>',
  );
});

test('callouts, sections, tables and the widths comment', () => {
  expect(line('> [!warning] careful', null).html).toBe(
    '<span class="sh-mark">&gt; </span><span class="sh-callout sh-warning">[!warning]</span> careful',
  );
  expect(line('> [!OTHER]', null).html).toBe('<span class="sh-mark">&gt; </span>[!OTHER]');
  expect(line('<summary>Title</summary>', null).html).toBe(
    '<span class="sh-mark">&lt;summary&gt;</span>Title<span class="sh-mark">&lt;/summary&gt;</span>',
  );
  expect(line('| --- | :-: |', null).html).toBe('<span class="sh-mark">| --- | :-: |</span>');
  expect(line('| a | b |', null).html).toBe(
    '<span class="sh-mark">|</span> a <span class="sh-mark">|</span> b <span class="sh-mark">|</span>',
  );
  expect(line('<!-- vylk:columns 30 70 -->', null).html).toBe(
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
  expect(line('`code` and $x$ and [label](url)', null).html).toBe(
    '<span class="sh-code">`code`</span> and <span class="sh-math">$x$</span> and <span class="sh-mark">[</span><span class="sh-link">label</span><span class="sh-mark">](url)</span>',
  );
});
