import {expect, test} from 'vitest';
import {
  afterKeys,
  checkEdits,
  createMarked,
  createZen,
  pressKeys,
  readMarked,
} from './zen-fixture.js';

// One rule per key, in every block. `¦` is the caret.

test('a block stays when its only text is deleted or replaced', () => {
  expect(afterKeys('- m¦', 'Backspace')).toBe('- ¦');
  expect(afterKeys('- [x] ¦m', 'Delete')).toBe('- [x] ¦');
  expect(afterKeys('> [!NOTE]\n> m¦', 'Backspace')).toBe('> [!NOTE]\n> ¦');
  expect(afterKeys('---\n\n¦m', 'Delete')).toBe('---\n\n¦');
  expect(afterKeys('# ¦Title¦', 'New')).toBe('# New¦');
  expect(createMarked('# ¦Title¦').copy().text).toBe('Title');
});

test('Select all takes the note with its blocks and dividers', () => {
  const zen = createZen('---\n\n# Title');
  pressKeys(zen, ['Ctrl+a']);
  expect(zen.copy().text).toBe('---\n\n# Title');
  pressKeys(zen, ['Backspace']);
  expect(zen.editor.value).toBe('');
});

test('an item that changes level takes the marker of the list it joins', () => {
  expect(afterKeys('1. a\n   - b\n   - ¦\n2. c', 'Enter')).toBe('1. a\n   - b\n2. ¦\n3. c');
  expect(afterKeys('- a\n  1. x\n- b¦', 'Tab')).toBe('- a\n  1. x\n  2. b¦');
  expect(afterKeys('- a\n  1. x\n     - y\n- b¦', 'Tab')).toBe('- a\n  1. x\n     - y\n  2. b¦');
  expect(afterKeys('1. a\n   - ¦b\n     - c', 'Backspace')).toBe('1. a\n2. ¦b\n   - c');
  expect(afterKeys('* a\n  - b¦\n  - c', 'Shift+Tab')).toBe('* a\n* b¦\n  - c');
  // An empty item becomes a task among tasks. A box is never lost.
  expect(afterKeys('- [x] a\n  - n\n  - ¦', 'Enter')).toBe('- [x] a\n  - n\n- [ ] ¦');
  expect(afterKeys('1. a\n   - [x] b¦', 'Shift+Tab')).toBe('1. a\n2. [x] b¦');
  expect(afterKeys('> 1. a\n>    - b¦', 'Shift+Tab')).toBe('> 1. a\n> 2. b¦');
});

test('Enter in an item keeps the items under it where they are', () => {
  expect(afterKeys('- a¦\n  - b\n- c', 'Enter')).toBe('- a\n  - ¦\n  - b\n- c');
  expect(afterKeys('- a¦a\n  1. b', 'Enter')).toBe('- a\n  1. ¦a\n  2. b');
  expect(afterKeys('- [x] a¦\n  - [x] b', 'Enter')).toBe('- [x] a\n  - [ ] ¦\n  - [x] b');
  expect(afterKeys('> 1. a¦\n>    - b', 'Enter')).toBe('> 1. a\n>    - ¦\n>    - b');
  expect(afterKeys('- a\n  more¦\n  - b', 'Enter')).toBe('- a\n  more\n  - ¦\n  - b');
  expect(afterKeys('- a¦\n\n  b', 'Enter')).toBe('- a\n  - ¦\n\n  b');
  expect(afterKeys('- a¦\n\n- b', 'Enter')).toBe('- a\n- ¦\n\n- b');
  expect(afterKeys('> - a¦\n>\n> - b', 'Enter')).toBe('> - a\n> - ¦\n>\n> - b');
});

test('a marker typed at the start of any block makes it that block', () => {
  expect(afterKeys('1. a\n2. ¦b', '[] ')).toBe('1. a\n2. [ ] ¦b');
  expect(afterKeys('## ¦h', '[x] ')).toBe('- [x] ¦h');
  expect(afterKeys('> ¦q', '[] ')).toBe('> - [ ] ¦q');
  expect(afterKeys('> [!TIP]\n> - ¦q', '[] ')).toBe('> [!TIP]\n> - [ ] ¦q');
  expect(afterKeys('> - ¦q\n>   - z', '1. ')).toBe('> 1. ¦q\n>    - z');
  expect(afterKeys('> - ¦q\n>   - z', '# ')).toBe('> # ¦q\n>\n> - z');
  expect(afterKeys('- ¦a\n  - b', '1. ')).toBe('1. ¦a\n   - b');
  expect(afterKeys('- a\n  - ¦b', '1. ')).toBe('- a\n  1. ¦b');
  expect(afterKeys('> # ¦q', '### ')).toBe('> ### ¦q');
  expect(afterKeys('a\n¦b\nc', '# ')).toBe('a\n# ¦b\nc');
  expect(afterKeys('> a\n> ¦b\n> c', '# ')).toBe('> a\n> # ¦b\n> c');
  expect(afterKeys('# ¦h\n- a', '## ')).toBe('## ¦h\n- a');
  expect(afterKeys('1. ¦a', '[x] ')).toBe('1. [x] ¦a');
  // A later line of an item nests a new one; so does every other marker.
  expect(afterKeys('- a\n  ¦more', '[] ')).toBe('- a\n  - [ ] ¦more');
  expect(afterKeys('> 1. a\n>    ¦more', '[] ')).toBe('> 1. a\n>    - [ ] ¦more');
});

test('a marker the block already has adds nothing', () => {
  expect(afterKeys('- [ ] a\n- [ ] ¦', '[ ] ')).toBe('- [ ] a\n- [ ] ¦');
  expect(afterKeys('- [ ] a\n- [ ] ¦', '- [ ] ')).toBe('- [ ] a\n- [ ] ¦');
  expect(afterKeys('- [x] ¦a', '[ ] ')).toBe('- [x] ¦a');
  expect(afterKeys('> - a\n> - ¦', '- ')).toBe('> - a\n> - ¦');
});

test('a block marker on an empty item takes its place', () => {
  expect(afterKeys('- a\n- ¦', '```')).toBe('- a\n\n```\n¦\n```');
  expect(afterKeys('- a\n- ¦', '---')).toBe('- a\n\n---\n¦');
  expect(afterKeys('1. ¦', '|--')).toMatch(/^\| {1,2}¦/);
  expect(afterKeys('- a\n- ¦b\n  - k', '```')).toBe('- a\n\n```\n¦b\n```\n- k');
  // Two dashes on an item are not a divider yet, here or in Markdown.
  expect(afterKeys('- ¦', '-- x')).toBe('- \\-- x¦');
});

test('Backspace at the start of a quoted heading makes it text', () => {
  expect(afterKeys('> # ¦H', 'Backspace')).toBe('> ¦H');
  expect(createZen('> ## H').element.querySelector('h2.zen-md-h2').textContent).toBe('H');
});

const table = (...rows) => ['| a | b |', '| --- | --- |', ...rows].join('\n');

test('Backspace takes a block’s own mark before it selects the block above', () => {
  const table = '| a | b |\n| --- | --- |\n| c | d |';
  for (const above of [table, '```\na\n```', '---', '> [!NOTE]\n> a', '![c](/x.png)']) {
    for (const mark of ['## ', '- ', '1. ', '- [ ] ', '> ']) {
      const zen = createMarked(`${above}\n\n${mark}¦b`);
      pressKeys(zen, ['Backspace']);
      expect(readMarked(zen)).toBe(`${above}\n\n¦b`);
      expect(zen.editor.nodeSelection).toBeNull();
      pressKeys(zen, ['Backspace']);
      expect(zen.editor.nodeSelection).not.toBeNull();
      expect(zen.editor.value).toBe(`${above}\n\nb`);
    }
  }
  expect(afterKeys('---\n\n- ¦\n  - b', 'Backspace')).toBe('---\n\n¦\n\n- b');
});

test('Enter after a row typed with its pipes starts a table', () => {
  expect(afterKeys('| a | b |¦', 'Enter')).toBe(`${table('| ¦ |  |')}\n`);
  expect(afterKeys('x\n| a | b |¦\ny', 'Enter')).toBe(`x\n\n${table('| ¦ |  |')}\n\ny`);
  expect(afterKeys('| a | b |¦\n\ny', 'Enter')).toBe(`${table('| ¦ |  |')}\n\ny`);
  expect(afterKeys('|x|¦', 'Enter')).toBe('|x|\n\n¦');
  expect(afterKeys('||x||¦', 'Enter')).toBe('||x||\n\n¦');
  expect(afterKeys('| a | ¦b |', 'Enter')).toBe('| a | \n\n¦b |');
  // Undo brings the text back, and Enter is then only Enter.
  const zen = createMarked('| a | b |¦');
  pressKeys(zen, ['Enter', 'Ctrl+z']);
  expect(readMarked(zen)).toBe('| a | b |¦');
  pressKeys(zen, ['Enter']);
  expect(readMarked(zen)).toBe('| a | b |\n\n¦');
});

test('rows typed with their pipes fill the table, and an empty last row goes on leaving', () => {
  const rows = ['| --- | ---: |', 'Enter', '| c | *d* |', 'Enter', '| e | f |', 'Enter'];
  const filled = '| a | b |\n| --- | ---: |\n| c | *d* |\n| e | f |';
  expect(afterKeys('| a | b |¦', 'Enter', ...rows)).toBe(`${filled}\n| ¦ |  |\n`);
  expect(afterKeys('| a | b |¦', 'Enter', ...rows, 'Enter', 'x')).toBe(`${filled}\n\nx¦`);
  expect(afterKeys(table('| ¦ |  |'), 'Enter')).toBe(`${table('|  |  |')}\n\n¦`);
  expect(afterKeys(table('| \\| x \\| y \\|¦ |  |'), 'Shift+Enter')).toBe(
    table('| \\| x \\| y \\|<br>¦ |  |'),
  );
  // Text in another cell of the row is never replaced.
  expect(afterKeys(table('| ¦ | c |', '| d | e |'), '| x | y |', 'Enter')).toBe(
    table('| \\| x \\| y \\|<br>¦ | c |', '| d | e |'),
  );
});

test('$$ opens and closes a formula, on an empty item too', () => {
  expect(afterKeys('¦', '$$', 'Enter', 'x', 'Enter', '$$', 'Enter', 'y')).toBe(
    '```math\nx\n```\n\ny¦',
  );
  expect(afterKeys('- a\n- ¦', '$$', 'Enter')).toBe('- a\n\n```math\n¦\n```');
  expect(afterKeys('```\n¦\n```', '$$')).toBe('```\n$$¦\n```');
  expect(afterKeys('- b $$¦', 'Enter')).toBe('- b $$\n- ¦');
});

test('Enter right after a typed divider adds no second line', () => {
  expect(afterKeys('¦', '---', 'Enter', 'x')).toBe('---\n\nx¦');
  expect(afterKeys('- a\n- ¦', '---', 'Enter', 'x')).toBe('- a\n\n---\nx¦');
  expect(afterKeys('¦', '---', 'Enter', 'Enter', 'x')).toBe('---\n\n\nx¦');
});

test('a line break in a cell has a place on both sides, as in other text', () => {
  const cell = (text) => table('| c | d |', `| ${text} |  |`);
  expect(afterKeys(cell('one¦<br>two'), 'x')).toBe(cell('onex¦<br>two'));
  expect(afterKeys(cell('one<br>¦<br>two'), 'x')).toBe(cell('one<br>x¦<br>two'));
  expect(afterKeys(cell('one<br>¦two'), 'Backspace')).toBe(cell('one¦two'));
  expect(afterKeys(cell('one¦<br>two'), 'Delete')).toBe(cell('one¦two'));
  expect(afterKeys(cell('one<br>¦two'), 'Ctrl+Backspace')).toBe(cell('one¦two'));
  expect(afterKeys(cell('one¦<br>two'), 'Ctrl+Delete')).toBe(cell('one¦two'));
  expect(afterKeys(cell('on¦e<br>tw¦o'), 'x')).toBe(cell('onx¦o'));
  const next = createMarked(cell('one<br>¦two'));
  expect(next.window.getSelection().focusNode.data).toBe('two');
  // A paragraph can hold one too, and one at the end shows a line for the caret.
  expect(afterKeys('one<br>¦two', 'Backspace')).toBe('one¦two');
  expect(afterKeys('one<br>¦', 'x')).toBe('one<br>x¦');
});

test('typing over selected cells puts the text in the first one', () => {
  const zen = createMarked(table('| c¦ | d |'));
  pressKeys(zen, ['Shift+ArrowRight', 'New']);
  expect(readMarked(zen)).toBe(table('| New¦ |  |'));
  pressKeys(zen, ['Ctrl+z']);
  expect(zen.editor.value).toBe(table('| c | d |'));
  // Text selected in one cell goes on to whole cells.
  const text = createMarked(table('| ¦c¦ | d |', '| e | f |'));
  pressKeys(text, ['Shift+ArrowDown', 'Backspace']);
  expect(text.editor.value).toBe(table('|  | d |', '|  | f |'));
  const last = createMarked(`${table('| ¦c¦ | d |')}\n\ne`);
  pressKeys(last, ['Shift+ArrowDown', 'Backspace']);
  expect(last.editor.value).toBe(`${table('|  | d |')}\n\ne`);
  const cleared = createMarked(table('| c¦ | d |'));
  pressKeys(cleared, ['Shift+ArrowRight', 'Enter']);
  expect(readMarked(cleared)).toBe(table('| ¦ |  |'));
});

test('Tab moves the selected lines of code, and only a caret gets spaces', () => {
  const code = (body) => `\`\`\`\n${body}\n\`\`\``;
  expect(afterKeys(code('a¦a\n\nb¦b'), 'Tab')).toBe(code('  a¦a\n\n  b¦b'));
  expect(afterKeys(code('a¦a¦'), 'Tab')).toBe(code('  a¦a¦'));
  expect(afterKeys(code('a¦'), 'Tab')).toBe(code('a  ¦'));
  expect(afterKeys(code('   a¦a\n b¦b'), 'Shift+Tab')).toBe(code(' a¦a\nb¦b'));
  expect(afterKeys('> ```\n> a¦a\n> b¦\n> ```', 'Tab')).toBe('> ```\n>   a¦a\n>   b¦\n> ```');
  expect(afterKeys('> ```\n>   a¦\n> ```', 'Shift+Tab')).toBe('> ```\n> a¦\n> ```');
  // A selection from the start of a line still holds all of it.
  expect(afterKeys(code('¦a\nb¦'), 'Tab')).toBe(code('¦  a\n  b¦'));
  expect(afterKeys('```math\na¦\n```', 'Tab')).toBe('```math\na¦\n```');
});

test('Ctrl+] and Ctrl+[ change the level of items and code, and leave other text alone', () => {
  expect(afterKeys('- a\n- b¦', 'Ctrl+]')).toBe('- a\n  - b¦');
  expect(afterKeys('> - a\n>   - b¦', 'Ctrl+[')).toBe('> - a\n> - b¦');
  expect(afterKeys('```\na¦\n```', 'Ctrl+]')).toBe('```\na  ¦\n```');
  const pressed = (marked, key, init = {ctrlKey: true}) =>
    createMarked(marked).key(key, init).defaultPrevented;
  expect(pressed('- a¦', '[')).toBe(true);
  expect(pressed('a¦', '[')).toBe(false);
  expect(pressed('- a¦', '[', {ctrlKey: true, metaKey: true})).toBe(false);
  expect(pressed('- a¦', '[', {metaKey: true})).toBe(false);
  expect(pressed(table('| c¦ | d |'), ']')).toBe(false);
});

test('Enter in a formula goes past it, as in a picture', () => {
  expect(afterKeys('a $x^¦2$ b', 'Enter')).toBe('a $x^2$\n\n¦ b');
  expect(afterKeys('- $¦x$', 'Enter')).toBe('- $x$\n- ¦');
  expect(afterKeys(table('| $x¦y$ |  |', '| c | d |'), 'Enter')).toBe(
    table('| $xy$<br>¦ |  |', '| c | d |'),
  );
});

test('a mark removed right below text leaves a paragraph of its own', () => {
  expect(afterKeys('x\n- ¦a', 'Backspace')).toBe('x\n\n¦a');
  expect(afterKeys('x\n# ¦a', 'Backspace')).toBe('x\n\n¦a');
  expect(afterKeys('x\n- ¦', 'Enter')).toBe('x\n\n¦');
});

test('code in a list item belongs to that item', () => {
  const code = (body) => `1. a\n   \`\`\`js\n${body}\n   \`\`\`\n2. b`;
  expect(afterKeys(code('   x¦'), 'Enter')).toBe(code('   x\n   ¦'));
  expect(afterKeys(code('   x\n   \n   ¦'), 'Enter')).toBe(
    `${code('   x').slice(0, -5)}\n   ¦\n2. b`,
  );
  expect(afterKeys(code('   x\n   ``¦'), '`')).toBe(`${code('   x').slice(0, -5)}\n   ¦\n2. b`);
  // The empty line below it is the item's, and Enter there starts the next item.
  expect(afterKeys(code('   x\n   \n   ¦'), 'Enter', 'Enter')).toBe(
    `${code('   x').slice(0, -5)}\n2. ¦\n3. b`,
  );
  expect(afterKeys(code('   x\n¦\n   y'), 'z')).toBe(code('   x\n   z¦\n   y'));
  expect(afterKeys('- ```js¦\n  x\n  ```', 'Enter')).toBe('- ```js\n  ¦\n  x\n  ```');
  expect(afterKeys('- ```\n  x¦\n  ```', 'Enter', 'Enter', 'Enter', 'y')).toBe(
    '- ```\n  x\n  ```\n  y¦',
  );
  expect(afterKeys('- a\n\n  ```math\n  x¦\n  ```', 'Enter', 'Enter')).toBe(
    '- a\n\n  ```math\n  x\n  ```\n  ¦',
  );
  expect(afterKeys('- a\n  ```¦\n  ```', 'x')).toBe('- a\n  ```\n  x¦\n  ```');
  // The item takes its code along, and Backspace leaves the code's text in the item.
  expect(afterKeys('- a\n- b¦\n  ```\n  x\n  ```', 'Tab')).toBe(
    '- a\n  - b¦\n    ```\n    x\n    ```',
  );
  expect(afterKeys('- a\n  ```\n  ¦x\n  ```', 'Backspace')).toBe('- a\n  ¦x');
});

test('code ends with its item, and is set in like it', () => {
  const zen = createZen('- a\n  - ```\n    x\n- b\n\nc');
  expect(zen.editor.lines.map(({block}) => block.type)).toEqual([
    'bullet',
    'bullet',
    'code',
    'bullet',
    'blank',
    'paragraph',
  ]);
  const [, after] = createZen('- ```\nb').editor.lines;
  expect(after.block.type).toBe('paragraph');
  const depth = (marked, selector) =>
    createMarked(marked).element.querySelector(selector).style.getPropertyValue('--zen-list-depth');
  expect(depth('- a\n  - b\n\n    ```\n    x¦\n    ```', '.zen-code-group')).toBe('2');
  expect(depth('- a\n\n  ```math\n  x¦\n  ```', '.zen-math')).toBe('1');
  expect(depth('- a\n\n  x¦', '.zen-block-paragraph')).toBe('1');
  expect(depth('```\nx¦\n```', '.zen-code-group')).toBe('');
});

test('a paragraph of an item stays in it', () => {
  expect(afterKeys('- a\n\n  b¦c', 'Enter')).toBe('- a\n\n  b\n\n  ¦c');
  expect(afterKeys('- a\n\n  b¦c', 'Shift+Enter')).toBe('- a\n\n  b\n  ¦c');
});

test('three backticks in a quote or callout make code there', () => {
  expect(afterKeys('> ¦', '```', 'js', 'Enter', 'x', 'Enter', '```', 'y')).toBe(
    '> ```js\n> x\n> ```\n> y¦',
  );
  expect(afterKeys('> [!TIP]\n> ¦', '```', 'x')).toBe('> [!TIP]\n> ```\n> x¦\n> ```');
  expect(afterKeys('> ```\n> x¦\n> ```', 'Enter', 'Enter', 'Enter')).toBe('> ```\n> x\n> ```\n> ¦');
  expect(afterKeys('> ```¦\n> ```', 'x')).toBe('> ```\n> x¦\n> ```');
});

test('pasted lines stay in the quote, the item or the code they are put in', () => {
  const pasted = (marked, text) => {
    const zen = createMarked(marked);
    zen.paste(text);
    const after = readMarked(zen);
    expect(zen.html()).toBe(createZen(zen.editor.source).html());
    zen.editor.undo();
    expect(readMarked(zen)).toBe(marked);
    return after;
  };
  expect(pasted('> a¦', 'x\ny\n\nz')).toBe('> ax\n> y\n>\n> z¦');
  expect(pasted('> a¦b', 'x\n> y')).toBe('> ax\n> y¦b');
  expect(pasted('> a¦b', '- x\n- y')).toBe('> a\n>\n> - x\n> - y¦\n>\n> b');
  expect(pasted('> [!NOTE]\n> a¦', 'x\ny')).toBe('> [!NOTE]\n> ax\n> y¦');
  expect(pasted('> a\n> \n> ¦', '# T')).toBe('> a\n> \n> # T¦');
  expect(pasted('- a\n\n  b¦', 'x\ny')).toBe('- a\n\n  bx\n  y¦');
  expect(pasted('- a\n  ```\n¦\n  ```', 'x\n\n  y')).toBe('- a\n  ```\n  x\n\n    y¦\n  ```');
  expect(pasted('> ```\n> x¦\n> ```', 'p\n\nq')).toBe('> ```\n> xp\n>\n> q¦\n> ```');
  // Code between pasted lines makes no items.
  expect(pasted('> - a¦', 'x\n\n```\ny\n```')).toBe('> - ax\n>\n> ```\n> y¦\n> ```');
  expect(pasted('> ¦a¦', 'x\ny')).toBe('> x\n> y¦');
});

test('a copy leaves the quote or the item around it behind', () => {
  const copied = (marked) => createMarked(marked).copy().text;
  expect(copied('- a\n  ```\n  x¦y\n\n    z\n  w¦\n  ```')).toBe('y\n\n  z\nw');
  expect(copied('t\n\n> ```\n> ¦x\n> y¦\n> ```')).toBe('x\ny');
  expect(copied('- a\n  - ¦b\n    - c\n- d¦')).toBe('- b\n  - c\n- d');
  expect(copied('1. a\n   1. ¦b\n   2. c¦')).toBe('1. b\n2. c');
});

test('a quote in a quote is a block of its own, with a line per level', () => {
  const {editor, element} = createZen('> a\n> > b\n> > ```\n> > x\n> > ```\n>\n> c');
  const levels = editor.lines.map((line) => {
    let level = 0;
    for (let node = line.element; node !== element; node = node.parentNode)
      if (node.localName === 'blockquote') level++;
    return level;
  });
  expect(levels).toEqual([1, 2, 2, 2, 2, 1, 1]);
  expect(element.querySelectorAll('blockquote')).toHaveLength(2);
  expect(element.textContent).not.toContain('>');
  // Quoted text is no heading, although both have a level.
  expect(element.querySelector('.zen-block-heading')).toBeNull();
  // As in Preview, text right below a deeper quote goes on in it.
  const lazy = createZen('> > a\n> b').editor.lines;
  expect(lazy[1].element.parentNode).toBe(lazy[0].element.parentNode);
  expect(createZen('> # a\nb').editor.lines[1].block.type).toBe('paragraph');
  const [, , , marker] = createZen('> ```\n> x\n> ```\n> [!NOTE]\n> y').editor.lines;
  expect(marker.block.type).toBe('quote');
});

test('Enter and Backspace leave a quote in a quote one level at a time', () => {
  expect(afterKeys('> > a¦', 'Enter')).toBe('> > a\n> > ¦');
  expect(afterKeys('> > a\n> > ¦', 'Enter')).toBe('> > a\n>\n> ¦');
  expect(afterKeys('> > a\n> > ¦', 'Enter', 'Enter')).toBe('> > a\n\n¦');
  expect(afterKeys('> [!NOTE]\n> x\n> > a\n> > ¦', 'Enter')).toBe('> [!NOTE]\n> x\n> > a\n>\n> ¦');
  expect(afterKeys('> > - a\n> > - ¦', 'Enter')).toBe('> > - a\n> >\n> > ¦');
  expect(afterKeys('> > ¦a\n> > b\n>\n> c', 'Backspace')).toBe('> ¦a\n> b\n>\n> c');
  expect(afterKeys('> x\n> > ¦a', 'Backspace')).toBe('> x\n>\n> ¦a');
  expect(afterKeys('> [!NOTE]\n> > ¦a', 'Backspace')).toBe('> [!NOTE]\n> ¦a');
  expect(afterKeys('> > a\n>\n> ¦b', 'Backspace')).toBe('> > a¦b');
  expect(afterKeys('> > a¦\n>\n> b', 'Delete')).toBe('> > a¦b');
  // What is in the quote comes out with it.
  expect(afterKeys('> ¦a\n> ```\n> x\n> ```', 'Backspace')).toBe('¦a\n```\nx\n```');
  expect(afterKeys('> ¦a\n> > b', 'Backspace')).toBe('¦a\n> b');
});

test('blocks in a quote in a quote stay in it', () => {
  expect(afterKeys('> ¦a', '>', ' ')).toBe('> > ¦a');
  // Between two lines of a quote it starts there too, and nothing else is quoted.
  expect(afterKeys('> a\n> ¦\n> b', '>', ' ', 'q')).toBe('> a\n> > q¦\n>\n> b');
  expect(afterKeys('> > ¦a', '[] ')).toBe('> > - [ ] ¦a');
  expect(afterKeys('> > - a\n> > - b¦', 'Tab')).toBe('> > - a\n> >   - b¦');
  expect(afterKeys('> > - a¦b', 'Shift+Enter')).toBe('> > - a\n> >   ¦b');
  expect(afterKeys('> - a\n> > - ¦b', 'Tab')).toBe('> - a\n> > - ¦b');
  expect(afterKeys('> > ¦', '```', 'x', 'Enter', '```', 'y')).toBe(
    '> > ```\n> > x\n> > ```\n> > y¦',
  );
});

test('Enter at the start of text puts one new line above it', () => {
  expect(afterKeys('> # ¦H', 'Enter')).toBe('> \n> # ¦H');
  expect(afterKeys('> > ¦a', 'Enter')).toBe('> > \n> > ¦a');
  // After a line break the text is on a line of its own already.
  expect(afterKeys('a\n¦b', 'Enter')).toBe('a\n\n¦b');
  expect(afterKeys('1. a\n   ¦b\n2. c', 'Enter')).toBe('1. a\n2. ¦b\n3. c');
  expect(afterKeys('- a\n  ¦b\n  - c', 'Enter')).toBe('- a\n  - ¦b\n  - c');
});

test('incremental rendering matches a fresh render of quotes, lists and code in each other', () => {
  const pieces = [
    '\n',
    'text\n',
    '> q\n',
    '> > r\n',
    '>\n',
    '> - i\n',
    '> > - j\n',
    '> # h\n',
    '> ```\n',
    '> > ```\n',
    '> [!NOTE]\n',
    '- a\n',
    '  - b\n',
    '  text\n',
    '  ```\n',
    '```\n',
    '- ```\n',
  ];
  checkEdits(pieces, {seed: 5, rounds: 60, steps: 8, span: 12, lines: true});
});

test('Ctrl+Home and Ctrl+End go to the first and last line there is to write on', () => {
  const at = (note, key) => {
    const zen = createZen(note, 1);
    pressKeys(zen, [key]);
    return readMarked(zen);
  };
  expect(at('Hi\n\n', 'Ctrl+End')).toBe('Hi\n\n¦');
  expect(at('- a\n- ', 'Ctrl+End')).toBe('- a\n- ¦');
  expect(at('Hi\n', 'Ctrl+End')).toBe('Hi¦\n');
  expect(at('Hi\n\n---', 'Ctrl+End')).toBe('Hi¦\n\n---');
  expect(at('Hi\n\n---\n', 'Ctrl+End')).toBe('Hi\n\n---\n¦');
  expect(at('```\nx\n```', 'Ctrl+End')).toBe('```\nx¦\n```');
  expect(at('\n\nHi', 'Ctrl+Home')).toBe('¦\n\nHi');
  expect(at('- \n- b', 'Ctrl+Home')).toBe('- ¦\n- b');
});

test('text on an empty line right below a block does not go into the block', () => {
  for (const block of [
    '- a',
    '> a',
    '> [!TIP]\n> a',
    '| a |\n| --- |\n| b |',
    '<details open>\n<summary>t</summary>\n\nb\n\n</details>',
  ]) {
    expect(afterKeys(`${block}\n¦`, 'xy')).toBe(`${block}\n\nxy¦`);
    expect(afterKeys(`${block}\n¦`, 'xy', 'Ctrl+z')).toBe(`${block}\n¦`);
    expect(afterKeys(`${block}\n¦\nz`, 'x')).toBe(`${block}\n\nx¦\n\nz`);
  }
  expect(afterKeys('a\n\n¦\nz', 'x')).toBe('a\n\nx¦\n\nz');
  expect(afterKeys('a\n¦', 'x')).toBe('a\nx¦');
  // A line break stays in the paragraph.
  expect(afterKeys('a¦\nz', 'Shift+Enter', 'x')).toBe('a\nx¦\nz');
});

test('a marker typed right below a list of its kind continues the list', () => {
  expect(afterKeys('- a\n¦', '- ', 'b')).toBe('- a\n- b¦');
  expect(afterKeys('- a¦', 'Enter', 'Enter', '- ', 'b')).toBe('- a\n- b¦');
  expect(afterKeys('1. a\n2. b\n\n¦', '1. ')).toBe('1. a\n2. b\n3. ¦');
  expect(afterKeys('> 1. a\n>\n> ¦', '1. ')).toBe('> 1. a\n> 2. ¦');
  expect(afterKeys('- a\n  - b\n\n¦', '- ')).toBe('- a\n  - b\n- ¦');
  expect(afterKeys('- a\n\n¦', '- ', 'Ctrl+z', 'Ctrl+z')).toBe('- a\n\n¦');
  // Another marker starts another list, and more empty lines were meant.
  expect(afterKeys('- a\n\n¦', '* ')).toBe('- a\n\n* ¦');
  expect(afterKeys('- a\n\n\n¦', '- ')).toBe('- a\n\n\n- ¦');
  // Words in an item leave the numbers alone.
  expect(afterKeys('1. a\n1. b¦', ' c')).toBe('1. a\n1. b c¦');
});

test('typing over a selection is one step with what it replaces', () => {
  for (const marked of ['a ¦b c¦ d', '¦a\n\nb¦', '- a¦a\n- b¦b', '# ¦a\n\n> b¦'])
    expect(afterKeys(marked, 'xyz', 'Ctrl+z')).toBe(marked);
});

test('a number in the middle of text starts no list, as in Preview', () => {
  const items = (marked) => createMarked(marked).element.querySelectorAll('li').length;
  expect(items('in\n1986. A¦ good year')).toBe(0);
  expect(items('- in\n  1986. A¦ good year')).toBe(1);
  expect(items('> in\n> 1986. A¦ good year')).toBe(0);
  expect(items('> - in\n>   1986. A¦ good year')).toBe(1);
  expect(items('in\n1. A¦ good year')).toBe(1);
  expect(items('- in\n5. A¦')).toBe(2);
  expect(items('> in\n5. A¦')).toBe(1);
  expect(items('> in\nmore\n5. A¦')).toBe(1);
  expect(items('# in\n5. A¦')).toBe(1);
  expect(items('> ---\n> 5. A¦')).toBe(1);
  expect(afterKeys('in\n¦', '5. A')).toBe('in\n5. A¦');
  const zen = createMarked('in\n\n¦\n5. A');
  zen.editor.replaceRange(2, 4, '');
  expect(zen.element.querySelectorAll('li')).toHaveLength(0);
});

test('a line without a mark goes on where Preview reads it', () => {
  const place = (marked) => {
    const {editor} = createMarked(marked);
    const {element, block} = editor.lines[editor.visibleLocation(editor.selection().start).line];
    const quote = element.closest('.zen-quote-group') ? 'quote' : '';
    return `${quote} ${(block.items || block.innerItems || []).length}`.trim();
  };
  expect(place('> a\nb¦')).toBe('quote 0');
  expect(place('> - a\nb¦')).toBe('quote 0');
  expect(place('> - \nb¦')).toBe('0');
  expect(place('> ---\nb¦')).toBe('0');
  expect(place('> # a\nb¦')).toBe('0');
  expect(place('- a\n\n  b\nc¦')).toBe('1');
  expect(place('- a\n\n  b\n\nc¦')).toBe('0');
  expect(createMarked('- a\n\n  b\n c¦').editor.lines[3].element.textContent).toBe('c');
  // A marker set in too far is text of the line above.
  expect(place('- a\n     - b¦')).toBe('2');
  expect(place('- a\n      - b¦')).toBe('1');
  expect(place('a\n   - b¦')).toBe('1');
  expect(place('a\n    - b¦')).toBe('0');
  expect(place('> a\n    - b¦')).toBe('quote 0');
  const levels = createMarked('> > a\n> 2. b¦').editor.lines.map(({block}) => block.quotes);
  expect(levels).toEqual([2, 1]);
});

test('a list stays a list when what stood above it goes', () => {
  expect(afterKeys('- a¦\n  1. b¦\n  2. c\n  3. d', 'Backspace')).toBe('- a¦\n  1. c\n  2. d');
  expect(afterKeys('in¦\n1. a¦\n2. b\n3. c', 'Backspace')).toBe('in¦\n1. b\n2. c');
  expect(afterKeys('> in¦\n> 1. a¦\n> 2. b', 'Backspace')).toBe('> in¦\n> 1. b');
  expect(afterKeys('- a\n  1. b¦\n  2. c\n     - x\n  3. d', 'Shift+Tab')).toBe(
    '- a\n- b¦\n  1. c\n     - x\n  2. d',
  );
  expect(afterKeys('- a\n\n  9. b¦\n  10. c\n      - x', 'Shift+Tab')).toBe(
    '- a\n\n- b¦\n  1. c\n     - x',
  );
  expect(afterKeys('- ¦\n  5. b\n  6. c', 'x')).toBe('- x¦\n  1. b\n  2. c');
  expect(afterKeys('- a¦\n  9. b\n  10. c\n      - x', 'Delete')).toBe(
    '- a¦9. b\n  10. c\n      - x',
  );
  // Code keeps its own numbers.
  const code = createZen('- a\n\n5. b\n```');
  code.editor.replaceRange(4, 4, '```\nx');
  code.editor.settle();
  expect(code.editor.value).toBe('- a\n```\nx\n5. b\n```');
  const nested = createZen('- a\n  - b\n    - c');
  nested.editor.replaceRange(4, 9, '```\nx');
  nested.editor.settle();
  expect(nested.editor.value).toBe('- a\n```\nx\n    - c');
  const zen = createMarked('- a¦\n  1. b¦\n  2. c');
  pressKeys(zen, ['Backspace']);
  zen.editor.undo();
  expect(readMarked(zen)).toBe('- a¦\n  1. b¦\n  2. c');
});

test('Delete at the end of the title of a closed section leaves its hidden text', () => {
  for (const key of ['Delete', 'Ctrl+Delete']) {
    for (const body of ['m', '> m', '- m', '```\nm\n```', '---']) {
      const closed = `<details>\n<summary>a¦</summary>\n\n${body}\n\n</details>\n\nafter`;
      expect(afterKeys(closed, key, key)).toBe(closed);
    }
  }
});

test('the caret stays where a title and the text below it are joined', () => {
  const joined = '<details open>\n<summary>a¦b</summary>\n\n</details>';
  expect(afterKeys('<details open>\n<summary>a¦</summary>\n\nb\n\n</details>', 'Delete')).toBe(
    joined,
  );
  expect(afterKeys('<details open>\n<summary>a</summary>\n\n¦b\n\n</details>', 'Backspace')).toBe(
    joined,
  );
});

test('Backspace takes an empty item away from above what is nested in it', () => {
  const note = '- a\n- b¦\n  - c\n  - d';
  expect(afterKeys(note, 'Enter', 'Backspace', 'Backspace')).toBe(note);
  expect(afterKeys('- a\n  - z\n- ¦\n  - c', 'Backspace')).toBe('- a\n  - z¦\n  - c');
  expect(afterKeys('- a\n  - b\n  - ¦\n    - c', 'Backspace')).toBe('- a\n  - b¦\n    - c');
  expect(afterKeys('9. a\n10. ¦\n    - c\n11. d', 'Backspace')).toBe('9. a¦\n   - c\n10. d');
  expect(afterKeys('> - a\n>\n> - ¦\n>   - c', 'Backspace')).toBe('> - a¦\n>   - c');
  expect(afterKeys('- a\n  ```\n  x\n  ```\n- ¦\n  - c', 'Backspace')).toBe(
    '- a\n  ```\n  x¦\n  ```\n  - c',
  );
  expect(afterKeys(note.replace('b¦', '¦'), 'Backspace', 'Ctrl+z')).toBe(note.replace('b¦', '¦'));
  // With text, or nothing in it, the item loses its mark first.
  expect(afterKeys('- a\n- ¦b\n  - c', 'Backspace')).toBe('- a\n\n¦b\n\n- c');
  expect(afterKeys('- a\n- ¦\n- c', 'Backspace')).toBe('- a\n\n¦\n\n- c');
});

test('rows set in an item that goes move out with it', () => {
  const deep = (item, after = '') => `- a\n  1. b\n     - ${item}\n       - k${after}`;
  const after = '\n     - [x] e\n  2. f\n- g';
  const out = '\n     - k\n     - [x] e\n  2. f\n- g';
  expect(afterKeys(deep('¦', after), '# ')).toBe(`- a\n  1. b\n\n     # ¦\n${out}`);
  expect(afterKeys(deep('¦c', after), '```')).toBe(
    `- a\n  1. b\n\n     \`\`\`\n     ¦c\n     \`\`\`${out}`,
  );
  expect(afterKeys(deep('¦', after), '---')).toBe(`- a\n  1. b\n\n     ---\n     ¦${out}`);
  const quoted = '> - a\n>   1. b\n>      - ¦\n>      - e\n>   2. f\n> - g';
  expect(afterKeys(quoted, '# ')).toBe(
    '> - a\n>   1. b\n>\n>      # ¦\n>\n>      - e\n>   2. f\n> - g',
  );
  // Under an empty line they would be part of the item above.
  expect(afterKeys('- a\n- ¦\n  - k\n    - m\n- c', 'Enter')).toBe('- a\n\n¦\n\n- k\n  - m\n- c');
  expect(afterKeys('1. ¦a\n   ```\n   x\n   ```\n   - k', 'Backspace')).toBe(
    '¦a\n```\nx\n```\n- k',
  );
  // The numbered items below them count from 1, or they would be more of the text.
  expect(afterKeys('1. a\n2. ¦b\n   more\n3. c\n4. d', 'Backspace')).toBe(
    '1. a\n\n¦b\nmore\n1. c\n2. d',
  );
  // A deletion over items leaves the rest at the depth that is left.
  expect(afterKeys('x¦\n\n- a\n    - b\n        - c\n- d¦', 'z')).toBe('xz¦');
  expect(afterKeys('x¦\n\n- a¦\n    - b\n        - c\n- d', 'z')).toBe('xz¦\n- b\n    - c\n- d');
  expect(afterKeys('- a\n- b¦\n  - c\n    1. d\n  - e', 'Delete')).toBe(
    '- a\n- b¦c\n  1. d\n  - e',
  );
});

test('a to-do lifted out of a numbered list keeps its box and what is in it', () => {
  expect(
    afterKeys('- a\n  1. b\n     - [ ] c¦\n       - d\n     - [x] e\n  2. f', 'Shift+Tab'),
  ).toBe('- a\n  1. b\n  2. [ ] c¦\n     - d\n     - [x] e\n  3. f');
});

test('the text below the first line of an item follows the rules of the item', () => {
  for (const gap of ['\n', '\n\n']) {
    const item = (text, inset = '  ') => `- a\n${inset}- b${gap}${inset}  ${text}\n- c`;
    expect(afterKeys(item('m¦', ''), 'Tab')).toBe(item('m¦'));
    expect(afterKeys(item('m¦'), 'Shift+Tab', 'Shift+Tab')).toBe(item('m¦', ''));
    const text = (rest) => `1. a${gap}   ${rest}\n2. c`;
    expect(afterKeys(text('¦m'), '```')).toBe(text('```\n   ¦m\n   ```'));
    expect(afterKeys(text('¦m'), '- ')).toBe(text('- ¦m'));
    expect(afterKeys(text('¦m'), '# ')).toBe(text('# ¦m'));
    expect(afterKeys(text('¦m'), '> ')).toBe('1. a\n\n   > ¦m\n2. c');
    expect(afterKeys(text('¦m'), '# ', 'Backspace')).toBe('1. a\n\n   ¦m\n2. c');
    expect(afterKeys(text('¦m'), '> ', 'Backspace')).toBe('1. a\n\n   ¦m\n2. c');
    expect(afterKeys(text('¦m'), '# ', 'Backspace', 'Backspace')).toBe('1. a\n\n¦m\n\n2. c');
  }
  expect(afterKeys('- z\n- a\n  - b\n\n  p¦', 'Tab')).toBe('- z\n  - a\n    - b\n\n    p¦');
  expect(afterKeys('> - a\n> - b\n>   m¦', 'Tab')).toBe('> - a\n>   - b\n>     m¦');
  const {editor} = createMarked('1. a\n   m¦\n2. c');
  editor.setBlock('bullet');
  expect(editor.value).toBe('1. a\n   - m\n2. c');
  expect(afterKeys('1. a\n\n   ¦\n2. c', '# ')).toBe('1. a\n\n   # ¦\n2. c');
  expect(afterKeys('1. a\n\n   > x¦\n2. c', 'Enter', 'y')).toBe('1. a\n\n   > x\n   > y¦\n2. c');
});

test('a selection dragged into the space between two blocks ends at the text', () => {
  const dragged = (marked) => {
    const zen = createMarked(marked);
    zen.editor.pointerSelecting = true;
    zen.window.document.dispatchEvent(new zen.window.Event('pointerup'));
    return zen;
  };
  const ends = (marked, expected, typed) => {
    const zen = dragged(marked);
    expect(readMarked(zen)).toBe(expected);
    expect(afterKeys(expected, 'x')).toBe(typed);
    expect(afterKeys(marked, 'x')).toBe(typed);
  };
  ends('¦one\n¦\ntwo', '¦one¦\n\ntwo', 'x¦\n\ntwo');
  ends('one\n¦\n# two¦', 'one\n\n# ¦two¦', 'one\n\n# x¦');
  ends('> ¦one\n>¦\n> two', '> ¦one¦\n>\n> two', '> x¦\n>\n> two');
  ends('- one\n¦\n  two¦', '- one\n\n  ¦two¦', '- one\n\n  x¦');
  ends('a\n\n¦one\n\n---\n¦\ntwo', 'a\n\n¦one\n\n---\n¦\ntwo', 'a\n\nx¦\n\ntwo');
  ends('one\n¦\n---\n\ntwo¦', 'one\n¦\n---\n\ntwo¦', 'one\n\nx¦');
  ends('one\n\n¦---\n\ntwo¦', 'one\n\n---\n\n¦two¦', 'one\n\n---\n\nx¦');
  ends('a\n\n¦one\n\n---¦\n\ntwo', 'a\n\n¦one¦\n\n---\n\ntwo', 'a\n\nx¦\n\n---\n\ntwo');
  const section = (text) => `<details open>\n<summary>${text}\n\n</details>`;
  ends(
    section('¦one</summary>\n\n¦two'),
    section('¦one¦</summary>\n\ntwo'),
    section('x¦</summary>\n\ntwo'),
  );
  const {editor} = createMarked('¦one\n¦\n# two');
  expect(editor.copySource(editor.selection())).toBe('one');
  // Further empty lines are lines of their own.
  expect(readMarked(dragged('¦one\n\n¦\ntwo'))).toBe('¦one\n\n¦\ntwo');
  expect(readMarked(dragged('one¦\n¦\ntwo'))).toBe('one¦\n\ntwo');
  expect(readMarked(dragged('¦one\n\n¦two'))).toBe('¦one\n\n¦two');
});

test('text typed between two paragraphs of a quote is a paragraph of its own', () => {
  expect(afterKeys('> a\n>¦\n> b', 'x')).toBe('> a\n>\n> x¦\n>\n> b');
  expect(afterKeys('> - a\n>   - b\n>¦\n>     - c', '# ')).toBe(
    '> - a\n>   - b\n>\n> # ¦\n>\n> - c',
  );
  expect(afterKeys('> a\n>¦\n> b', ' ', 'x')).toBe('> a\n>\n>  x¦\n>\n> b');
  expect(afterKeys('> a\n> ¦\n> b', 'x')).toBe('> a\n> x¦\n> b');
});

test('a pipe typed on an item right below text does not make a table', () => {
  expect(afterKeys('b\n- ¦', '| x')).toBe('b\n- | x¦');
});

test('text typed in an empty cell is one step', () => {
  const zen = createMarked('| a | b |\n| --- | --- |\n| ¦ | d |');
  zen.type('ok');
  zen.editor.undo();
  expect(readMarked(zen)).toBe('| a | b |\n| --- | --- |\n| ¦ | d |');
});

test('a numbered task keeps its number and its box', () => {
  expect(afterKeys('1. [x] a¦\n2. [ ] b', 'Enter')).toBe('1. [x] a\n2. [ ] ¦\n3. [ ] b');
  expect(afterKeys('1. a\n2. [ ] b¦\n3. c', 'Ctrl+Enter')).toBe('1. a\n2. [x] b¦\n3. c');
  expect(afterKeys('1. [ ] a\n2. [x] b¦', 'Tab')).toBe('1. [ ] a\n   1. [x] b¦');
  expect(afterKeys('1. [ ] ¦a', 'Backspace')).toBe('¦a');
});
