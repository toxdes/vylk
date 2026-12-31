import {expect, test} from 'vitest';
import {afterKeys, createMarked, createZen, readMarked} from './zen-fixture.js';

// Blocks made in a quote or callout. The block menu, the toolbar and a typed marker make the
// same. `¦` is the caret.

const table = '|  |  |\n| --- | --- |\n|  |  |\n|  |  |\n';

const LABELS = {
  bullet: 'Bulleted list',
  code: 'Code block',
  'heading-2': 'Heading 2',
  math: 'LaTeX math block',
  ordered: 'Numbered list',
  todo: 'Checklist',
};

// The note after a block is asked for from the menu, by its name typed at the caret, or
// from the toolbar. One undo brings back what was there.
function made(marked, kind, menu = true) {
  const zen = createMarked(marked);
  const {editor} = zen;
  if (menu) {
    const apart = /[^\s>-]¦/.test(marked) ? ' ' : '';
    zen.type(`${apart}/${LABELS[kind] || kind}`);
  }
  const before = readMarked(zen);
  if (menu) zen.key('Enter');
  else editor.setBlock(kind);
  editor.settle();
  const after = readMarked(zen);
  expect(zen.html(), 'drawn like the note opened again').toBe(createZen(editor.source).html());
  if (editor.history.length) editor.undo();
  expect(readMarked(zen), 'undone').toBe(before);
  return after;
}

const fromToolbar = (marked, kind) => made(marked, kind, false);

test('styles, lists, code and formulas are made in the quote or callout', () => {
  for (const [before, prefix] of [
    ['', '> '],
    ['> [!TIP]\n> x\n', '> '],
    ['> x\n', '> > '],
  ]) {
    const note = `${before}${prefix}¦`;
    expect(made(note, 'heading-2')).toBe(`${before}${prefix}## ¦`);
    expect(made(note, 'bullet')).toBe(`${before}${prefix}- ¦`);
    expect(made(note, 'todo')).toBe(`${before}${prefix}- [ ] ¦`);
    expect(made(note, 'code')).toBe(`${before}${prefix}\`\`\`\n${prefix}¦\n${prefix}\`\`\``);
    expect(made(note, 'math')).toBe(`${before}${prefix}\`\`\`math\n${prefix}¦\n${prefix}\`\`\``);
  }
  expect(afterKeys('> ¦', '$$', 'Enter', 'x', 'Enter', '$$', 'y')).toBe(
    '> ```math\n> x\n> ```\n> y¦',
  );
});

test('the toolbar changes selected lines inside their quote or callout', () => {
  expect(fromToolbar('> a\n> ¦b¦\n> c', 'heading-2')).toBe('> a\n> ## ¦b¦\n> c');
  expect(fromToolbar('> ¦a\n> b¦', 'ordered')).toBe('> 1. ¦a\n> 2. b¦');
  expect(fromToolbar('> [!TIP]\n> - ¦a\n> - b¦', 'todo')).toBe('> [!TIP]\n> - [ ] ¦a\n> - [ ] b¦');
  expect(fromToolbar('> [!TIP]\n> - ¦a\n> - b¦', 'bullet')).toBe('> [!TIP]\n> ¦a\n>\n> b¦');
  expect(fromToolbar('> - a\n>   - ¦b¦\n>     - c', 'ordered')).toBe(
    '> - a\n>   1. ¦b¦\n>      - c',
  );
  expect(fromToolbar('> ¦a\n> b¦', 'code')).toBe('> ```\n> a\n> b¦\n> ```');
  expect(fromToolbar('> # a¦', 'paragraph')).toBe('> a¦');
  expect(fromToolbar('> [!TIP]\n> - a\n>   - ¦b\n> - c', 'quote')).toBe(
    '> [!TIP]\n> - a\n>\n>   > ¦b\n> - c',
  );
  const {editor} = createMarked('> # ¦a');
  expect(editor.textStyle()).toBe('heading-1');
  // Lines of a callout and lines outside it have no block in common.
  expect(createMarked('¦a\n\n> [!TIP]\n> b¦').editor.canSetBlock()).toBe(false);
});

test('the quote button takes lines out of their quote, and quotes the lines of a callout', () => {
  expect(fromToolbar('> ¦a\n> b¦', 'quote')).toBe('¦a\nb¦');
  expect(fromToolbar('> a\n> ¦b¦\n> c', 'quote')).toBe('> a\n\n¦b¦\n\n> c');
  expect(fromToolbar('> - ¦a', 'quote')).toBe('- ¦a');
  expect(fromToolbar('> > ¦a', 'quote')).toBe('> ¦a');
  expect(fromToolbar('> b\n> > ¦a', 'quote')).toBe('> b\n>\n> ¦a');
  expect(fromToolbar('> [!TIP]\n> ¦a', 'quote')).toBe('> [!TIP]\n> > ¦a');
  expect(fromToolbar('> [!TIP]\n> > ¦a', 'quote')).toBe('> [!TIP]\n> ¦a');
  expect(fromToolbar('> [!TIP]\n> a\n> ¦b¦\n> c', 'quote')).toBe('> [!TIP]\n> a\n> > ¦b¦\n>\n> c');
});

test('the quote button quotes several lines as they are, and gives them back', () => {
  const again = (marked) => fromToolbar(marked, 'quote');
  const list = '¦## T\n\n1. a\n   - [x] b\n\nc¦\n\nd';
  const quoted = '> ## ¦T\n>\n> 1. a\n>    - [x] b\n>\n> c¦\n\nd';
  expect(again(list)).toBe(quoted);
  expect(again(quoted)).toBe(list.replace('¦## ', '## ¦'));
  // Nested items start at the margin of the quote, and nothing beside it joins it.
  expect(again('- a\n  - ¦b\n    - c¦\n- d')).toBe('- a\n  > - ¦b\n  >   - c¦\n- d');
  expect(again('¦a\nb¦\nc')).toBe('> ¦a\n> b¦\n\nc');
  expect(again('> x\n- ¦a\n- b¦\n> y')).toBe('> x\n\n> - ¦a\n> - b¦\n\n> y');
  expect(again('- a\n  - ¦b\n    - c\n- d¦')).toBe('- a\n> - ¦b\n>   - c\n> - d¦');
  expect(again('> [!TIP]\n> - a\n>   - ¦b\n>     - c¦')).toBe(
    '> [!TIP]\n> - a\n>   > - ¦b\n>   >   - c¦',
  );
  // A quote among them becomes a quote in the quote.
  expect(again('> ¦x\n\n- a¦')).toBe('> > ¦x\n>\n> - a¦');
  expect(again('> > ¦x\n>\n> - a¦')).toBe('> ¦x\n\n- a¦');
});

test('a block that a quote cannot hold splits it, and goes below a callout', () => {
  expect(made('> a\n> ¦\n> b', 'callout')).toBe('> a\n\n> [!NOTE]\n> ¦\n\n> b');
  expect(made('> a\n> - ¦\n> b', 'callout')).toBe('> a\n\n> [!NOTE]\n> ¦\n\n> b');
  expect(made('> [!TIP]\n> x\n> ¦\n> y', 'callout')).toBe('> [!TIP]\n> x\n> y\n\n> [!NOTE]\n> ¦');
  expect(made('> [!TIP]\n> ¦', 'callout')).toBe('> [!TIP]\n> \n\n> [!NOTE]\n> ¦');
});

test('a quote or callout holds tables and dividers', () => {
  const rows = (prefix) => table.replace('|  ', '| ¦ ').replace(/^/gm, prefix).trimEnd();
  expect(made('> - a¦', 'divider')).toBe('> - a\n>\n> ---\n> ¦');
  expect(made('> [!TIP]\n> x\n> ¦\n> y', 'divider')).toBe(
    '> [!TIP]\n> x\n>\n> ---\n>\n> ¦\n>\n> y',
  );
  expect(made('> [!TIP]\n> x¦\n\nz', 'table')).toBe(`> [!TIP]\n> x\n>\n${rows('> ')}\n\nz`);
  expect(made('> [!TIP]\n> ¦', 'table')).toBe(`> [!TIP]\n${rows('> ')}`);
  expect(fromToolbar('> [!TIP]\n> ¦a', 'divider')).toBe('> [!TIP]\n> a\n>\n> ---\n>\n> ¦');
  // The same typed.
  expect(afterKeys('> a\n> ¦\n> c', '-', '-', '-')).toBe('> a\n>\n> ---\n>\n> ¦\n>\n> c');
  expect(afterKeys('> [!TIP]\n> a\n> ¦', '-', '-', '-', 'Enter', 'x')).toBe(
    '> [!TIP]\n> a\n>\n> ---\n>\n> x¦',
  );
});

test('a list asked for on an item changes the item, as its typed marker does', () => {
  expect(made('- a\n- ¦', 'ordered')).toBe('- a\n1. ¦');
  expect(made('- a\n- ¦b', 'todo')).toBe('- a\n- [ ] ¦b');
  expect(made('- ¦a', 'bullet')).toBe('- ¦a');
});

test('the menu puts a block below the text it is asked for in', () => {
  expect(made('a¦', 'heading-2')).toBe('a\n\n## ¦');
  expect(made('a¦ b\nc\n\nd', 'todo')).toBe('a b\nc\n\n- [ ] ¦\n\nd');
  expect(made('- a¦\n  b\n- c', 'ordered')).toBe('- a\n  b\n1. ¦\n- c');
  expect(made('> a¦\n> b\n>\n> c', 'heading-2')).toBe('> a\n> b\n> ## ¦\n>\n> c');
  expect(made('# a¦\n\nb', 'quote')).toBe('# a\n\n> ¦\n\nb');
  expect(made('- a¦\n- b', 'bullet')).toBe('- a\n- ¦\n- b');
  expect(made('1. a¦\n2. b', 'heading-2')).toBe('1. a\n\n## ¦\n2. b');
  expect(made('1. a¦\n2. b', 'quote')).toBe('1. a\n\n> ¦\n\n2. b');
  expect(made('> a¦', 'code')).toBe('> a\n> ```\n> ¦\n> ```');
  expect(made('<details open>\n<summary>a¦</summary>\n\n</details>', 'bullet')).toBe(
    '<details open>\n<summary>a</summary>\n- ¦\n</details>',
  );
});

test('asked for in front of text, the menu makes that text the block', () => {
  expect(made('¦a', 'heading-2')).toBe('## ¦a');
  expect(made('- a\n- ¦b', 'heading-2')).toBe('- a\n\n## ¦b');
  expect(made('- a\n- ¦b\n- c', 'callout')).toBe('- a\n\n> [!NOTE]\n> ¦b\n\n- c');
  expect(made('- ¦b', 'code')).toBe('```\n¦b\n```');
  // A divider and a table hold no text, so it stays below them.
  expect(made('a\n\n¦b', 'divider')).toBe('a\n\n---\n\n¦b');
  expect(made('¦b', 'table')).toBe(`${table.replace('|  ', '| ¦ ')}\nb`);
  expect(fromToolbar('- ¦a\n- b¦', 'table')).toBe(`${table.replace('|  ', '| ¦ ')}\n- a\n- b`);
});

test('a style takes items out of their list, each to a paragraph of its own', () => {
  for (const quote of ['', '> ']) {
    const note = (text) => text.replace(/^/gm, quote).replace(/ +$/gm, '');
    const style = (marked, kind) => fromToolbar(note(marked), kind);
    expect(style('- a\n- ¦b\n- c', 'paragraph')).toBe(note('- a\n\n¦b\n\n- c'));
    expect(style('1. a\n2. ¦b¦\n3. c', 'heading-2')).toBe(note('1. a\n\n## ¦b¦\n\n2. c'));
    expect(style('- a\n  - ¦b\n    more\n  - c¦\n- d', 'paragraph')).toBe(
      note('- a\n\n  ¦b\n  more\n\n  c¦\n- d'),
    );
    expect(style('- ¦a\n\n- b¦', 'heading-1')).toBe(note('# ¦a\n\n# b¦'));
  }
  // Nothing is needed beside another quote.
  expect(fromToolbar('> a\n> > - ¦b\n> > > - c', 'paragraph')).toBe('> a\n> > ¦b\n> > > - c');
  expect(fromToolbar('- a\n- ¦b\n- c', 'quote')).toBe('- a\n\n> ¦b\n\n- c');
  // Text below the first line of an item stays in it.
  expect(fromToolbar('- a\n  ¦b\n- c', 'paragraph')).toBe('- a\n\n  ¦b\n- c');
  expect(fromToolbar('- a\n  ¦b\n- c', 'heading-2')).toBe('- a\n  ## ¦b\n- c');
});

test('a space after the name of a callout opens it', () => {
  expect(afterKeys('¦', '> ', '[!TIP]', ' ', 'a')).toBe('> [!TIP]\n> a¦');
  expect(afterKeys('> [!tip]¦ b', ' ')).toBe('> [!tip]\n> ¦b');
  expect(afterKeys('> [!TIP]¦', ' ', 'Ctrl+z', 'a')).toBe('> [!TIP] a¦');
  // Only at the start of a quote, and only the five names.
  expect(afterKeys('> a\n> [!TIP]¦', ' ')).toBe('> a\n> [!TIP] ¦');
  expect(afterKeys('> > [!TIP]¦', ' ')).toBe('> > [!TIP] ¦');
  expect(afterKeys('> [!FOO]¦', ' ')).toBe('> [!FOO] ¦');
});

test('three backticks take a language and the text after them', () => {
  expect(afterKeys('> a\n> ¦b', '`', '`', '`')).toBe('> a\n> ```\n> ¦b\n> ```');
  expect(afterKeys('1. a\n2. ¦', '`', '`', '`', 'sh', 'Enter')).toBe('1. a\n\n```sh\n¦\n```');
  expect(afterKeys('> a\n> - ¦', '`', '`', '`', 'sh', 'Enter')).toBe('> a\n>\n> ```sh\n> ¦\n> ```');
});

test('numbers go on after an item that becomes a bullet, a task or text', () => {
  expect(afterKeys('1. a\n2. ¦b\n3. c', '-', ' ')).toBe('1. a\n- ¦b\n2. c');
  expect(fromToolbar('1. a\n2. ¦b¦\n3. c', 'todo')).toBe('1. a\n- [ ] ¦b¦\n2. c');
  expect(afterKeys('1. a\n- ¦b\n2. c', '1', '.', ' ')).toBe('1. a\n2. ¦b\n3. c');
});

function pasted(marked, text) {
  const zen = createMarked(marked);
  zen.paste(text);
  const after = readMarked(zen);
  zen.editor.undo();
  expect(readMarked(zen), 'undone').toBe(marked);
  return after;
}

test('blank lines around pasted text are left out where they mean nothing', () => {
  expect(pasted('a\n\n¦\n\nb', '\n\nx\n\ny\n\n')).toBe('a\n\nx\n\ny¦\n\nb');
  expect(pasted('a¦', '\n\n1. b\n2. c')).toBe('a\n\n1. b\n2. c¦');
  expect(pasted('- a¦\n- c', '\n- b\n')).toBe('- a\n- b¦\n- c');
  expect(pasted('a ¦b', '\n- x\n\n')).toBe('a \n\n- x¦\n\nb');
  expect(pasted('> a¦', '\nb\n')).toBe('> a\n> b¦');
  expect(pasted('| a¦ | b |\n| --- | --- |', 'x\n')).toBe('| ax¦ | b |\n| --- | --- |');
  // Between two texts a line break is one, as in code, and alone it is what was copied.
  expect(pasted('a¦', '\nb')).toBe('a\nb¦');
  expect(pasted('a ¦b', 'x\n')).toBe('a x\n¦b');
  expect(pasted('a¦', ' x ')).toBe('a x ¦');
  expect(pasted('```\na¦\n```', '\nx\n')).toBe('```\na\nx\n¦\n```');
  expect(pasted('a¦', '\n')).toBe('a\n¦');
  expect(pasted('- a¦', '\n')).toBe('- a\n¦');
});

test('a block pasted on an empty item or heading takes its place', () => {
  expect(pasted('- a\n- ¦', '### b\n\nc')).toBe('- a\n\n### b\n\nc¦');
  expect(pasted('- a\n  - ¦\n- z', '# b')).toBe('- a\n\n  # b¦\n- z');
  expect(pasted('# ¦', '- a\n- b')).toBe('- a\n- b¦');
  expect(pasted('> a\n> - ¦\n> z', '# b\n\nc')).toBe('> a\n>\n> # b\n>\n> c¦\n>\n> z');
  expect(pasted('> [!TIP]\n> - ¦', '# b')).toBe('> [!TIP]\n> # b¦');
  // Text and items go into the item.
  expect(pasted('- a\n- ¦', 'b\n\nc')).toBe('- a\n- b\n- c¦');
  expect(pasted('- a\n- b¦', '# c')).toBe('- a\n- b\n\n# c¦');
  expect(pasted('- ¦\n  - b', '# c')).toBe('- \n  # c¦\n  - b');
  expect(pasted('- a\n- ¦', '- [x] b')).toBe('- a\n- [x] b¦');
  expect(pasted('> 1. ¦', '- b')).toBe('> - b¦');
  expect(pasted('- a\n  b¦', 'c\n\nd')).toBe('- a\n  bc\n\n  d¦');
  // So does one pasted on the empty next line of an item.
  expect(pasted('- a\n  ¦', '- b\n- c')).toBe('- a\n- b\n- c¦');
  expect(pasted('> - a\n>   ¦', '- b\n- c')).toBe('> - a\n> - b\n> - c¦');
  expect(pasted('- a\n  ¦', '- b\n')).toBe('- a\n- b¦');
  expect(pasted('- a\n  ¦', '# b')).toBe('- a\n\n  # b¦');
  expect(pasted('- a\n  ¦', 'b')).toBe('- a\n  b¦');
  expect(pasted('- a\n  b¦', '# c')).toBe('- a\n  b\n\n  # c¦');
});
