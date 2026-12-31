import {expect, test} from 'vitest';
import {JSDOM} from 'jsdom';
import {createZen} from './zen-fixture.js';

// Opens the note with the caret at `|`, or the selection between two of them.
function open(source) {
  const [before, middle, after] = source.split('|');
  if (after === undefined) return createZen(before + middle, before.length);
  return createZen(before + middle + after, before.length, before.length + middle.length);
}

function pasted(html, source = '|', text = 'plain') {
  const zen = open(source);
  zen.paste(text, html);
  return zen.editor.value;
}

// The same, with a `^` typed after the paste to show where the caret is.
function typedAfter(html, source) {
  const zen = open(source);
  zen.paste('plain', html);
  zen.type('^');
  return zen.editor.value;
}

test.each([
  ['<p>One <b>two</b> <i>three</i></p>', 'One **two** *three*'],
  ['<p>a <strong><em>b</em></strong> <s>c</s> <u>d</u></p>', 'a ***b*** ~~c~~ <u>d</u>'],
  ['<p>a<b> b </b>c</p>', 'a **b** c'],
  ['<b>a</b><b>b</b>', '**ab**'],
  ['<p>run <code>a`b</code></p>', 'run ``a`b``'],
  ['<p>see <a href="https://a.test/x"><u>here</u></a></p>', 'see [here](https://a.test/x)'],
  ['<p><a href="https://a.test/x">https://a.test/x</a></p>', 'https://a.test/x'],
  ['<p>x <a href="javascript:alert(1)">y</a></p><p>z</p>', 'x y\n\nz'],
  ['<h2><b>Title</b></h2><p>Text</p>', '## Title\n\nText'],
  ['<h1>A<br>B</h1>', '# A B'],
  ['<p>a<br><b>b</b></p>', 'a\n**b**'],
  ['<b>a</b><br><br>b', '**a**\n\nb'],
  ['<blockquote><p>a</p><p>b</p></blockquote>', '> a\n>\n> b'],
  ['<p>a</p><hr><p>b</p>', 'a\n\n---\n\nb'],
  ['<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>', '- a\n  - b\n- c'],
  ['<ul><li>a</li><ul><li>b</li></ul></ul>', '- a\n  - b'],
  ['<ol start="3"><li><p>a</p></li><li>b<ol><li>c</li></ol></li></ol>', '3. a\n4. b\n   1. c'],
  [
    '<ul><li><input type="checkbox" checked> a</li><li><input type="checkbox"> b</li></ul>',
    '- [x] a\n- [ ] b',
  ],
  ['<ol><li><input type="checkbox" checked> a</li><li>b</li></ol>', '1. [x] a\n2. b'],
  [
    '<ul><li role="checkbox" aria-checked="true">a</li><li role="checkbox" aria-checked="false">b</li></ul>',
    '- [x] a\n- [ ] b',
  ],
  [
    '<p>a</p><pre><code class="language-js">let a;\n  b\n</code></pre>',
    'a\n\n```js\nlet a;\n  b\n```',
  ],
  [
    '<p>a</p><table><tr><th>x</th><th>y</th></tr><tr><td>1|2</td><td><b>3</b></td></tr></table>',
    null,
  ],
  ['<p>pic <img src="https://a.test/i.png" alt="A cat"></p>', 'pic ![A cat](https://a.test/i.png)'],
  // A picture inside the copy itself would put its data in the note.
  ['<p>pic <img src="data:image/png;base64,AA" alt="A"><b>x</b></p>', 'pic **x**'],
  ['<p>a</p><table><tr><th>x</th></tr><tr><td>1</td></tr></table>', 'a\n\n| x |\n| --- |\n| 1 |'],
  ['<p>pic <img src="/i.png" alt="A"><b>x</b></p>', 'pic **x**'],
  ['<p>a</p><script>bad()</script><style>p{}</style><p>b</p>', 'a\n\nb'],
  ['<table><tr><td><p>a</p></td></tr></table><p>b</p>', 'a\n\nb'],
])('formatted text pastes as Markdown: %s', (html, expected) => {
  if (expected) expect(pasted(html)).toBe(expected);
  else expect(pasted(html)).toContain('a\n\n| x | y |\n| --- | --- |\n| 1\\|2 | **3** ');
});

test('text from word processors keeps its formatting', () => {
  // Google Docs wraps a copy in a bold tag that is not bold and styles spans.
  expect(
    pasted(
      `<b style="font-weight:normal" id="docs-internal-guid-1"><p><span style="font-weight:400">a </span>
       <span style="font-weight:700">b</span><span style="font-style:italic"> c</span></p>
       <ul><li><p><span style="text-decoration:line-through">d</span></p></li></ul></b>`,
    ),
  ).toBe('a **b** *c*\n\n- ~~d~~');
  // Word writes list items as paragraphs that name their level.
  const item = (level, marker, text) =>
    `<p style="mso-list:l0 level${level} lfo1"><span style="mso-list:Ignore">${marker} </span>${text}</p>`;
  expect(pasted(`${item(1, '1.', 'a')}${item(2, 'o', 'b')}${item(1, '2.', 'c')}<p>d</p>`)).toBe(
    '1. a\n   - b\n2. c\n\nd',
  );
});

test('signs that would read as Markdown stay text, and others are left alone', () => {
  const text = (value) => pasted(`<p>${value}</p><p>end</p>`).replace('\n\nend', '');
  expect(text('*a* `b` [c](d) ~~e~~')).toBe('\\*a\\* \\`b\\` \\[c](d) \\~~e\\~~');
  expect(text('# a')).toBe('\\# a');
  expect(text('- a')).toBe('\\- a');
  expect(text('1. a')).toBe('1\\. a');
  expect(text('&lt;b&gt;')).toBe('\\<b>');
  expect(text('2 * 3, snake_case, a - b, 1.5, [x], a &amp; b')).toBe(
    '2 * 3, snake_case, a - b, 1.5, [x], a & b',
  );
});

test('formatted text with nothing to keep pastes its plain text', () => {
  expect(pasted('<span>plain</span>')).toBe('plain');
  expect(pasted('<meta charset="utf-8"><p>x</p>')).toBe('plain');
  // Code editors copy coloured text.
  expect(pasted('<div style="white-space: pre"><b>if</b></div>', '|', '  if (a)')).toBe('  if (a)');
  expect(pasted('<pre><b>if</b></pre>', '|', 'if')).toBe('if');
  // An editor's copy without plain text is still taken.
  expect(pasted('<pre><b>if</b></pre>', '|', '')).toBe('```\nif\n```');
  expect(pasted('<b>x</b>', '```\n|\n```', 'x *y*')).toBe('```\nx *y*\n```');
});

test('a clipboard with formatted text alone still pastes', () => {
  expect(pasted('<p>only html</p><p>b</p>', '|', '')).toBe('only html\n\nb');
  expect(pasted('<span>only html</span>', '|', '')).toBe('only html');
});

test('paste as plain text ignores formatting', () => {
  const zen = open('|');
  zen.key('v', {ctrlKey: true, shiftKey: true});
  zen.paste('plain', '<b>bold</b>');
  expect(zen.editor.value).toBe('plain');
  zen.paste('plain', '<b>bold</b>');
  expect(zen.editor.value).toBe('plain**bold**');
});

test('a pasted block gets its own lines and a paragraph joins the text', () => {
  expect(typedAfter('<p>x <b>y</b> z</p>', 'a|b')).toBe('ax **y** z^b');
  expect(typedAfter('<h2>T</h2>', 'a|b')).toBe('a\n\n## T^\n\nb');
  expect(typedAfter('<h2>T</h2><p>x</p>', 'a\n|')).toBe('a\n\n## T\n\nx^');
  expect(typedAfter('<p>x</p><ul><li>y</li></ul>', 'a|b')).toBe('ax\n\n- y^\n\nb');
  expect(typedAfter('<p>see <a href="https://a.test/x">it</a></p>', '|')).toBe(
    'see [it](https://a.test/x)^',
  );
  expect(typedAfter('<p>a</p><pre>x</pre>', '|')).toBe('a\n\n```\nx^\n```');
});

test('formatted text in a table cell stays on its line', () => {
  const table = '| a | b |\n| --- | --- |\n| c| | d '.replace('c| ', 'c¦ ');
  const at = table.indexOf('¦');
  const source = table.replace('¦', '');
  let zen = createZen(source, at);
  zen.paste('x', '<b>x</b>');
  expect(zen.editor.value).toBe(source.replace('c', 'c**x**'));
  zen = createZen(source, at);
  zen.paste('x y', '<p><b>x</b></p><p>y</p>');
  expect(zen.editor.value).toBe(source.replace('c', 'cx y'));
});

test('a copy holds Markdown and formatted text, and pastes back as it was', () => {
  const source = '# T\n\na **b** <u>c</u> <i>d</i>\n\n- [x] e\n- f';
  const zen = createZen(source, 0, source.length);
  const {text, html} = zen.copy();
  expect(text).toBe(source);
  expect(html).toContain('<h1>T</h1>');
  expect(html).toContain('a <strong>b</strong> <u>c</u> &lt;i&gt;d&lt;/i&gt;');
  expect(html).toMatch(/<input[^>]*type="checkbox"/);
  const other = open('|');
  other.paste(text, html);
  expect(other.editor.value).toBe(source);
});

test('copied formatted text carries no unsafe address, attribute or private file', () => {
  const source =
    '[a](javascript:alert(1)) <u onclick="x()">b</u> ![alt](/files/1) ![web](https://a.test/i.png)';
  const {text, html} = createZen(source, 0, source.length).copy();
  expect(text).toBe(source);
  expect(html).not.toMatch(/javascript:|onclick|\/files\/1/);
  expect(html).toContain('alt');
  expect(html).toContain('src="https://a.test/i.png"');
});

test('a selection past its first line copies that line with its marker', () => {
  let zen = open('- |one\n- tw|o');
  expect(zen.copy().text).toBe('- one\n- tw');
  zen = open('- [x] |one\n- tw|o');
  expect(zen.copy().text).toBe('- [x] one\n- tw');
  // Part of one line is only its text.
  expect(open('- |one|\n- two').copy().text).toBe('one');
  expect(open('- o|ne\n- tw|o').copy().text).toBe('ne\n- tw');
});

test('part of a link or an image caption copies as text, and all of it with its address', () => {
  const source = 'see [the page](https://a.test) and ![a cat](https://a.test/i.png) end';
  const copy = (from, to) => {
    const start = source.indexOf(from);
    return createZen(source, start, source.indexOf(to) + to.length).copy().text;
  };
  expect(copy('page', 'and')).toBe('page and');
  expect(copy('the', 'page')).toBe('[the page](https://a.test)');
  expect(copy('see', 'the')).toBe('see the');
  expect(copy('a cat', ' end')).toBe('![a cat](https://a.test/i.png) end');
  expect(copy('cat', ' end')).toBe('cat end');
});

test('all of a note copies with its hidden Markdown', () => {
  const source = '```js\nlet a;\n```';
  const zen = createZen(source);
  zen.key('a', {ctrlKey: true});
  zen.key('a', {ctrlKey: true});
  expect(zen.copy().text).toBe(source);
  const link = '[the page](https://a.test)';
  expect(createZen(link, 0, link.length).copy().text).toBe(link);
});

test('text copied inside a code block is code', () => {
  const zen = open('```js\n|if (a < b)\n  c|\n```\n\nafter');
  const {text, html} = zen.copy();
  expect(text).toBe('if (a < b)\n  c');
  expect(html).toMatch(/^<pre[^>]*><code>if \(a &lt; b\)\n {2}c<\/code><\/pre>$/);
});

test('a cut removes what it copied', () => {
  const zen = open('a |**b**| c');
  expect(zen.copy('cut').text).toBe('**b**');
  expect(zen.editor.value).toBe('a  c');
});

test('formatted text turned into Markdown renders as the same formatted text', () => {
  const {window} = createZen('');
  const {toHTML, toMarkdown} = window.VylkZenClipboard;
  const words =
    'one|two *x|a_b|3 < 4|**b**|*i*|***bi***|~~s~~|`c d`|<u>u</u>|[l *k*](https://a.test/x_y)|\\*z\\*|# no|1. no|&amp;amp;|`` a`b ``|**b *n* b**|![al](https://a.test/i.png)|\\[q](r)|end.'.split(
      '|',
    );
  let seed = 7;
  const random = (limit) => (seed = (seed * 48271) % 0x7fffffff) % limit;
  const text = () =>
    Array.from({length: 1 + random(4)}, () => words[random(words.length)]).join(' ');
  const kinds = [
    text,
    () => `${'#'.repeat(1 + random(6))} T ${text()}`,
    () => `- ${text()}\n  1. ${text()}\n  2. ${text()}\n- [x] ${text()}`,
    () => '```js\na *b*\n  c `d`\n```',
    () => '---',
    () => `| ${text()} | b |\n| --- | --- |\n| c | ${text()} |`,
    () => `> ${text()}\n>\n> ${text()}`,
  ];
  const html = (markdown) => toHTML(window.document, markdown).replace(' data-vylk-copy', '');
  // Neighbouring lists read as one spaced list; Rich writes lists without spacing.
  const same = (text) => text.replace(/\s+/g, ' ').replace(/<li><p>(.*?)<\/p> ?/g, '<li>$1');
  for (let round = 0; round < 200; round++) {
    const blocks = Array.from({length: 1 + random(4)}, () => kinds[random(kinds.length)]());
    const copied = html(blocks.join('\n\n'));
    expect(same(html(toMarkdown(window.document, copied, true)))).toBe(same(copied));
  }
});

test.each([
  // As a block of its own, also below text.
  ['|', '$$E = mc^2$$', '```math\nE = mc^2\n```'],
  ['a|', ' $$ x $$ ', 'a\n\n```math\nx\n```'],
  ['|', '$$\na\n$$\n\n$$\nb\n$$', '```math\na\n```\n\n```math\nb\n```'],
  [
    '|',
    '+++ s\nh\n===\n$$x$$\n+++',
    '<details open>\n<summary>s</summary>\n# h\n```math\nx\n```\n</details>',
  ],
  ['|', 'h\r\n===\r\nb', '# h\nb'],
  ['|', 'a\n\n    b\n    c', 'a\n\n```\nb\nc\n```'],
  // As text.
  ['|', 'a $$x$$ b', 'a $$x$$ b'],
  ['|', '$$\nx', '$$\nx'],
  ['|', '~~~\n$$\nx\n$$\n~~~', '~~~\n$$\nx\n$$\n~~~'],
  ['a |', '    b', 'a     b'],
])('plain text pasted at %j: %j', (source, text, expected) => {
  expect(pasted('', source, text)).toBe(expected);
});

test('lines pasted into a numbered task become numbered tasks', () => {
  const source = '1. [x] a|\n2. [ ] z';
  expect(pasted('', source, 'b\nc')).toBe('1. [x] ab\n2. [ ] c\n3. [ ] z');
  expect(pasted('', source, '1. [x] b\n2. c')).toBe('1. [x] a\n2. [x] b\n3. c\n4. [ ] z');
});

const wrapped = 'style="white-space:pre-wrap"';
test.each([
  // Text laid out with line breaks and spaces, as code editors copy it.
  [
    `<div ${wrapped}><b>if</b> ok:\n    work()\n<b>else:</b>\n    wait()</div>`,
    'if ok:\n    work()\nelse:\n    wait()',
    'if ok:\n    work()\nelse:\n    wait()',
  ],
  // Words with formatting keep it when only their lines matter.
  [`<div ${wrapped}><b>a</b>\nb</div>`, 'a\nb', '**a**\nb'],
  // Beside a heading or a list, it is a code block of its own.
  [
    `<h2>Run</h2><div ${wrapped}>if ok:\n    work()</div>`,
    'Run\nif ok:\n    work()',
    '## Run\n\n```\nif ok:\n    work()\n```',
  ],
  // The same with `<br>` for its line breaks.
  [
    `<div ${wrapped}><b>if</b> ok:<br>    work()<br><b>else:</b><br>    wait()</div>`,
    'if ok:\n    work()\nelse:\n    wait()',
    'if ok:\n    work()\nelse:\n    wait()',
  ],
  [
    `<h2>Run</h2><div ${wrapped}><b>if</b> ok:<br>    work()</div>`,
    'Run\nif ok:\n    work()',
    '## Run\n\n```\nif ok:\n    work()\n```',
  ],
  // Prose keeps its formatting, with a stray space or without.
  [
    `<p ${wrapped}><b>Hi</b> Ana,<br> see you.  Bye</p>`,
    'Hi Ana,\n see you.  Bye',
    '**Hi** Ana,\nsee you.  Bye',
  ],
  // Spaces within a line, columns and the first line's indentation, with either line break.
  ...['\n', '<br>'].flatMap((br) =>
    [
      ['<b>print</b>("a    b")', 'print("end")'],
      ['<b>name</b>    qty', 'work    1'],
      ['<b>name</b>  qty', 'work  1'],
      ['  <b>work</b>()', 'next()'],
    ].map((lines) => {
      const text = lines.join('\n').replace(/<\/?b>/g, '');
      return [`<div ${wrapped}>${lines.join(br)}</div>`, text, text];
    }),
  ),
  [
    `<div ${wrapped}><div><b>name</b>    qty</div><div>work    1</div></div>`,
    'name    qty\nwork    1',
    'name    qty\nwork    1',
  ],
  // Without a layout the formatting stays, and so do the spaces.
  [`<div ${wrapped}><b>print</b>("a    b")</div>`, 'print("a    b")', '**print**("a    b")'],
  [
    `<ul><li ${wrapped}><b>print</b>("a    b")</li></ul>`,
    'print("a    b")',
    '- **print**("a    b")',
  ],
  // No-break spaces show anywhere.
  ['<p><b>print</b>("a&nbsp; &nbsp; b")</p>', 'print("a    b")', '**print**("a    b")'],
  ['<p><b>if</b> ok:<br>&nbsp; &nbsp; work()</p>', 'if ok:\n    work()', 'if ok:\n    work()'],
  ['<p><b>a</b>&nbsp;b<br>&nbsp;c</p>', 'a b\n c', '**a** b\nc'],
  ['<p><b>a</b><br>      b</p>', 'a\nb', '**a**\nb'],
  // White space that the page does not show stays out.
  ['<p><b>a</b>\n      b</p>', 'a b', '**a** b'],
])('laid out text keeps its lines: %s', (html, text, expected) => {
  expect(pasted(html, '|', text)).toBe(expected);
});

test.each([
  ['<ol start="0"><li>draft</li><li>send</li></ol>', '0. draft\n1. send'],
  ['<ol start="7"><li>a</li><li>b</li></ol>', '7. a\n8. b'],
  ['<ol><li value="3">a</li><li>b</li></ol>', '3. a\n4. b'],
  // Another list starts where the numbers jump, so each keeps the number it had.
  ['<ol><li>one</li><li value="5">five</li></ol>', '1) one\n5. five'],
  ['<ol reversed><li>a</li><li>b</li><li>c</li></ol>', '3. a\n2) b\n1. c'],
])('a pasted list keeps its numbers: %s', (html, expected) => {
  const markdown = pasted(html, '|', 'plain');
  expect(markdown).toBe(expected);
  const {document} = new JSDOM(html).window;
  const shown = [...document.querySelectorAll('li')].map((item) => item.textContent);
  expect(markdown.split('\n').map((line) => line.replace(/^\d+[.)] /, ''))).toEqual(shown);
});

test.each([
  ['<ol><li>one</li><li value="5">five</li><li>six</li></ol>', [1, 5, 6]],
  ['<ol reversed><li>a</li><li>b</li><li>c</li></ol>', [3, 2, 1]],
  ['<ol start="0"><li>a</li><li>b</li></ol>', [0, 1]],
])(
  'Rich shows the numbers of a pasted list, also when the note opens again: %s',
  (html, numbers) => {
    const shown = (element) =>
      [...element.querySelectorAll('ol')].flatMap((list) =>
        [...list.children].map((_, index) => list.start + index),
      );
    const zen = createZen('', 0);
    const event = new zen.window.Event('paste', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type) => (type === 'text/html' ? html : 'plain'),
        types: ['text/html', 'text/plain'],
      },
    });
    zen.element.dispatchEvent(event);
    expect(shown(zen.element)).toEqual(numbers);
    expect(shown(createZen(zen.editor.value, 0).element)).toEqual(numbers);
  },
);

test('numbers that Markdown cannot write paste as the plain text', () => {
  const html = '<ol start="-1"><li>a</li><li>b</li></ol>';
  expect(pasted(html, '|', '-1. a\n0. b')).toBe('-1. a\n0. b');
});

test.each([
  ['```python\n|\n```', 'if ready:\n\treturn total'],
  ['```python\n|\n```', 'a\tb\nc\td'],
  ['```\n|\n```', '| A | B |\n|---|---|\n| 1 | 2 |'],
  ['~~~\nx\n|\n~~~', 'a\tb'],
])('a table is text within code: %j, %j', (source, text) => {
  const html = '<table><tr><td>a</td><td>b</td></tr></table>';
  for (const copy of ['', html]) expect(pasted(copy, source, text)).toBe(source.replace('|', text));
});

test.each([
  ['if ok:\n\twork()\nreturn result'],
  ['type A struct {\n\tName\tstring\n}'],
  // Markdown reads a text that starts with a tab as code.
  ['\ta()\n\tb()', '```\na()\nb()\n```'],
])('indented lines are no table: %j', (text, expected = text) => {
  const wrappedText = `<div ${wrapped}>${text.replaceAll('\n', '<br>')}</div>`;
  for (const html of ['', wrappedText, `<b>x</b>${wrappedText}`])
    expect(pasted(html, '|', text)).toBe(expected);
});

test.each([
  ['\tQ1\tQ2\nA\t1\t2', '|  | Q1 | Q2 |'],
  ['\tQ1\nA\t1', '|  | Q1 |'],
  ['A\tB\nC', '| A | B |'],
])('a table with empty cells is still one: %j', (text, row) => {
  expect(pasted('', '|', text)).toContain(row);
});

test.each([
  ['Run `x|y` here', 'Run `xplainy` here'],
  ['Run `|x|y` here', 'Run `plainy` here'],
  // The caret here is in the code, where plain text goes too.
  ['Run |`xy` here', 'Run `plainxy` here'],
  ['Sum $x|y$ here', 'Sum $xplainy$ here'],
  ['Sum $x|y|$ here', 'Sum $xplain$ here'],
])('formatted text goes into inline code and formulas as plain text: %s', (source, expected) => {
  for (const html of ['<b>plain</b>', '<a href="https://example.org">plain</a>'])
    expect(pasted(html, source)).toBe(expected);
});

test.each([
  ['Run `xy`| here', 'Run `xy`**plain** here'],
  ['Run |`xy` a|nd', 'Run **plain**nd'],
  ['Sum $xy$| here', 'Sum $xy$**plain** here'],
])(
  'formatted text beside inline code and formulas keeps its formatting: %s',
  (source, expected) => {
    expect(pasted('<b>plain</b>', source)).toBe(expected);
  },
);

test.each([
  ['`x^y`', '`xplainy`'],
  ['$x^y$', '$xplainy$'],
  ['a^b', 'a**plain**b'],
])('formatted text pasted in a cell: %s', (cell, expected) => {
  const table = (text) => `| L | R |\n| --- | --- |\n| ${text} | two |`;
  const zen = createZen(table(cell.replace('^', '')), table(cell).indexOf('^'));
  zen.paste('plain', '<b>plain</b>');
  expect(zen.editor.value).toBe(table(expected));
});

test('a table still pastes as one outside code', () => {
  const table = '| a | b |\n| --- | --- |\n| c | d |';
  expect(pasted('', '|', 'a\tb\nc\td')).toContain(table);
  expect(pasted('', '```\nx\n```\n\n|', 'a\tb\nc\td')).toContain(table);
});

test('a pasted table keeps each value under its header', () => {
  const table = `<table><tr><th>Name</th><th>Start</th><th>End</th></tr>
    <tr><td rowspan="2">Alice</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>`;
  const rows = '| Alice | 1 | 2 |\n|  | 3 | 4 |';
  const text = 'Name\tStart\tEnd\nAlice\t1\t2\n\t3\t4';
  expect(pasted(table, '|', text)).toContain(rows);
  expect(pasted(`<p>Before</p>${table}<p>After</p>`, '|', text)).toContain(rows);
});

test('paragraphs in a pasted cell stay apart', () => {
  const cell = '<td><p>12</p><p>34</p></td>';
  const table = `<table><tr><th>Item</th><th>Value</th></tr><tr><td>A</td>${cell}</tr></table>`;
  expect(pasted(table, '|', 'Item\tValue\nA\t12 34')).toContain('| A | 12 34 |');
  expect(pasted(`<p>x</p>${table}`, '|', 'x')).toMatch(/\| A \| 12(<br>| )34 \|/);
});
