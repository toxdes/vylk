import {expect, test} from 'vitest';
import {
  afterKeys,
  checkEdits,
  createMarked,
  createZen,
  pressKeys,
  readMarked,
} from './zen-fixture.js';

// Tables, dividers, quotes, headings and code inside list items and quotes. `¦` is the caret.

const rows = '| b | c |\n| --- | --- |\n| d | e |';
const inside = (text, prefix) =>
  text.replace(/^.*$/gm, (row) => (row ? prefix + row : prefix.trimEnd()));
const table = inside(rows, '  ');
const selected = (editor) => editor.nodeSelection?.label;

test('a block typed on a line of an item or a quote is made there, apart from its text', () => {
  const dash = ['-', '-', '-'];
  expect(afterKeys('- a\n  ¦', ...dash)).toBe('- a\n\n  ---\n\n  ¦');
  expect(afterKeys('- a\n  1. b\n     ¦', ...dash)).toBe('- a\n  1. b\n\n     ---\n\n     ¦');
  expect(afterKeys('> - a\n>   ¦', ...dash)).toBe('> - a\n>\n>   ---\n>\n>   ¦');
  expect(afterKeys('- a\n  > b\n  > ¦', ...dash)).toBe('- a\n  > b\n  >\n  > ---\n  >\n  > ¦');
  expect(afterKeys('- a\n\n  b¦', 'Shift+Enter', ...dash, 'x')).toBe('- a\n\n  b\n\n  ---\n\n  x¦');
  expect(afterKeys('- a\n  ¦', '#', ' ', 'x')).toBe('- a\n  # x¦');
  expect(afterKeys('- a\n  ¦\n- b', '>', ' ', 'x')).toBe('- a\n  > x¦\n- b');
  const empty = '| ¦ |  |\n| --- | --- |\n|  |  |\n|  |  |';
  // Key by key, right below text.
  expect(afterKeys('a\n¦', '|', '-', '-')).toBe(`a\n\n${empty}\n`);
  expect(afterKeys('> a\n> ¦', '|', '-', '-')).toBe(`> a\n>\n${inside(empty, '> ')}\n>`);
  expect(afterKeys('a\n¦', ':', '-', ')')).toBe('a\n:-)¦');
  expect(afterKeys('- a\n  ¦\n- b', '|--')).toBe(`- a\n\n${inside(empty, '  ')}\n\n- b`);
  expect(afterKeys('> - a\n>   ¦', '|--')).toBe(`> - a\n>\n${inside(empty, '>   ')}\n>`);
});

test('Enter and Backspace leave a block in an item one level at a time', () => {
  const cell = table.replace('e', 'e¦');
  expect(afterKeys(`- a\n\n${cell}`, 'Enter', 'Enter', 'x')).toBe(`- a\n\n${table}\n\n  x¦`);
  expect(afterKeys(`- a\n\n${cell}\n- f`, 'ArrowDown')).toBe(`- a\n\n${table}\n- ¦f`);
  expect(afterKeys(`- a\n\n${table}\n\n  ¦f`, 'Backspace')).toBe(`- a\n\n${table}\n\n¦f`);
  expect(afterKeys('- a\n\n  > b¦', 'Enter', 'Enter', 'c')).toBe('- a\n\n  > b\n\n  c¦');
  expect(afterKeys('- a\n\n  > b¦', 'Enter', 'Enter', 'Enter', 'c')).toBe('- a\n\n  > b\n- c¦');
  expect(afterKeys('- a\n\n  > ¦b', 'Backspace')).toBe('- a\n\n  ¦b');
  expect(afterKeys('- a\n\n  ## ¦b', 'Backspace')).toBe('- a\n\n  ¦b');
  expect(afterKeys('- a\n\n  ## b¦', 'Enter', 'c')).toBe('- a\n\n  ## b\n\n  c¦');
});

test('Backspace and Delete select a block in an item before they remove it', () => {
  for (const [note, key, label, after] of [
    [`- a¦\n\n${table}\n\n- f`, 'Delete', 'Table', '- a¦\n- f'],
    [`> a¦\n>\n${inside(rows, '> ')}`, 'Delete', 'Table', '> a¦'],
    ['- a\n\n  ---\n\n¦f', 'Backspace', 'Divider', '- a¦\n\nf'],
  ]) {
    const zen = createMarked(note);
    pressKeys(zen, [key]);
    expect(selected(zen.editor), note).toBe(label);
    pressKeys(zen, [key]);
    expect(readMarked(zen)).toBe(after);
  }
});

test('text typed beside a block in an item or a quote is a paragraph of its own', () => {
  const quoted = inside(rows, '> ');
  for (const [before, after] of [
    ['- a\n\n  ---\n  ¦\n  b', '- a\n\n  ---\n\n  x¦\n\n  b'],
    [`- a\n\n${table}\n  ¦`, `- a\n\n${table}\n\n  x¦`],
    [`${quoted}\n> ¦`, `${quoted}\n>\n> x¦`],
    ['> a\n> > b\n> ¦', '> a\n> > b\n>\n> x¦'],
    ['- a\n  > b\n  ¦', '- a\n  > b\n\n  x¦'],
    [`${rows}\n¦\na`, `${rows}\n\nx¦\n\na`],
    ['---\n¦\n1. a', '---\n\nx¦\n\n1. a'],
    // A line of its item's text stays that.
    ['- a\n  ¦\n  b', '- a\n  x¦\n  b'],
  ])
    expect(afterKeys(before, 'x')).toBe(after);
});

test('blocks stay what they are when what is above them goes', () => {
  expect(afterKeys('¦a¦\n---\nb', 'Backspace')).toBe('¦\n---\nb');
  expect(afterKeys('> ¦a¦\n\n---', 'Backspace')).toBe('> ¦\n\n---');
  // A block does not stay set in without its item.
  expect(afterKeys(`¦a\n\n- b¦\n\n${table}`, 'Backspace')).toBe(`¦\n\n${rows}`);
  const nested = '- a\n- ¦b¦\n\n  > c\n\n  d';
  expect(afterKeys(nested, 'Backspace')).toBe('- a\n- ¦\n  > c\n\n  d');
  expect(afterKeys(nested, 'Backspace', 'Backspace')).toBe('- a¦\n  > c\n\n  d');
});

test('a selection that ends in a table takes all of it, and leaves the text beside it', () => {
  const cell = rows.replace('e', 'e¦');
  expect(afterKeys(`¦a\n\n${cell}\n\nf`, 'Backspace')).toBe('¦\n\nf');
  expect(afterKeys(`${cell}\n\nf¦g`, 'Backspace')).toBe(`${rows}\n\n¦g`);
  expect(afterKeys(`- a¦\n\n${table}\n\n  ¦f`, 'Backspace')).toBe('- a¦f');
  // What is left stays in its item or quote.
  expect(afterKeys(`- a\n\n${table}\n\n  f¦`, 'Shift+ArrowUp', 'Backspace')).toBe('- a\n\n  ¦');
  expect(afterKeys(`> a\n>\n> ¦${inside(rows, '> ').slice(2)}\n>\n> f¦g`, 'x')).toBe(
    '> a\n>\n> x¦g',
  );
});

test('code selected to its end goes, and cut in two it stays code in its item or quote', () => {
  expect(afterKeys('```\na\n¦b\nc¦\n```', 'Backspace')).toBe('```\na\n¦\n```');
  expect(afterKeys('a¦b\n\n```\nc¦\n```\n\nd', 'Backspace')).toBe('a¦\n\nd');
  expect(afterKeys('- a¦b\n\n  ```\n  c¦d\n  ```\n- e', 'Backspace')).toBe(
    '- a¦\n\n  ```\n  d\n  ```\n- e',
  );
  expect(afterKeys('> a¦b\n>\n> ```\n> c¦d\n> ```\n> e', 'Backspace')).toBe(
    '> a¦\n>\n> ```\n> d\n> ```\n> e',
  );
});

test('the arrow keys pass the space between blocks and stop on every empty line', () => {
  for (const mark of ['', '> ']) {
    const note = (text) => text.replace(/^/gm, mark).replace(/ +(¦?)$/gm, '$1');
    const move = (text, key) => {
      const zen = createMarked(note(text));
      pressKeys(zen, [key]);
      return readMarked(zen);
    };
    expect(move('a¦\n\nb', 'ArrowDown')).toBe(note('a\n\n¦b'));
    expect(move('a\n\n¦b', 'ArrowLeft')).toBe(note('a¦\n\nb'));
    expect(move('a\n\n¦b', 'ArrowUp')).toBe(note('a¦\n\nb'));
    // Of two empty lines the first is the space, of three the first and the last.
    expect(move('a\n\n\n¦b', 'ArrowLeft')).toBe(note('a\n\n¦\nb'));
    expect(move('a\n\n¦\n\nb', 'ArrowRight')).toBe(note('a\n\n\n\n¦b'));
    expect(move('a\n\n\n\n¦b', 'ArrowLeft')).toBe(note('a\n\n¦\n\nb'));
  }
});

test('a selected divider is left on either side', () => {
  const note = 'a\n\n---\n\nb';
  const press = (marked, ...keys) => {
    const zen = createMarked(marked);
    pressKeys(zen, keys);
    return selected(zen.editor) || readMarked(zen);
  };
  const below = note.replace('b', '¦b');
  expect(press(below, 'ArrowLeft')).toBe('Divider');
  expect(press(below, 'ArrowLeft', 'ArrowLeft')).toBe(note.replace('a', 'a¦'));
  expect(press(note.replace('a', 'a¦'), 'ArrowRight', 'ArrowRight')).toBe(below);
  expect(press(below, 'ArrowLeft', 'Ctrl+Home')).toBe(`¦${note}`);
  expect(press(below, 'ArrowLeft', 'Ctrl+End')).toBe(`${note}¦`);
});

test('a range from text over a table covers it in one press', () => {
  const {editor, element, key} = createMarked(`a¦\n\n${rows}\n\nf`);
  key('ArrowDown', {shiftKey: true});
  expect(readMarked({editor})).toBe(`a¦\n\n${rows.replace('e', 'e¦')}\n\nf`);
  expect(element.querySelector('.zen-table').closest('.is-range-selected')).not.toBe(null);
  key('ArrowDown', {shiftKey: true});
  expect(editor.selection().end).toBe(editor.source.indexOf('f'));
});

test('the space between the blocks of a quote is the space between blocks', () => {
  const gaps = (note) => {
    const {editor} = createZen(note);
    return editor.lines.map(({element}) => element.dataset.zenGap ?? '');
  };
  expect(gaps('> a\n>\n> b\n>\n> ## c\n>\n> d')).toEqual([
    '',
    'block',
    '',
    'heading',
    '',
    'none',
    '',
  ]);
  expect(gaps('> a\n>\n>\n> b')).toEqual(['', 'block', 'line', '']);
  // An empty line at the end is where the quote goes on.
  expect(gaps('> a\n>\n> ')).toEqual(['', 'block', '']);
  expect(gaps('> [!TIP]\n> ')).toEqual(['', '']);
  const zen = createMarked('> a\n>\n> ¦b');
  pressKeys(zen, ['Backspace']);
  expect(zen.html()).toBe(createZen(zen.editor.source).html());
});

test('a numbered list counts on when an item of it goes, and a list ends with its callout', () => {
  const numbers = ({element}) =>
    [...element.querySelectorAll('ol')].map((list) => Number(list.getAttribute('start') || 1));
  expect(numbers(createZen('3. a\n4. b'))).toEqual([3]);
  const zen = createMarked('1. a\n\nx¦\n\n5. b');
  pressKeys(zen, ['Backspace', 'Backspace']);
  expect(zen.html()).toBe(createZen(zen.editor.source).html());
  const {editor} = createZen('> [!TIP]\n> a\n- b');
  expect(editor.lines[2].block.callout ?? null).toBe(null);
});

test('incremental rendering matches a fresh render of blocks in items and quotes', () => {
  const pieces = [
    ...['- ', '  ', '    ', '> ', '  > ', '1. ', '   ', '- [ ] ', '\n', '', 'a', '# '],
    ...['---', '| b | c |', '| --- | --- |', '```', '> [!TIP]\n', '  - '],
  ];
  checkEdits(pieces, {seed: 23, rounds: 24, steps: 12, lines: true});
});

test('an item that starts with a block draws its marker beside it', () => {
  const lead = (note) =>
    createZen(note).editor.lines.map(({element}) => element.dataset.zenLead || '');
  expect(lead('- \n  # a')).toEqual(['h1', '']);
  expect(lead('- \n  > a')).toEqual(['block', '']);
  expect(lead('- \n  > ')).toEqual(['block', '']);
  expect(lead(`- \n${table}`)[0]).toBe('table');
  expect(lead('- \n  ```\n  a\n  ```')[0]).toBe('code');
  expect(lead('- \n  - \n    ### a')).toEqual(['item', 'h3', '']);
  expect(lead('> 1. \n>    > a')).toEqual(['block', '']);
  for (const note of ['- a\n  # b', '- \n  a', '- \n\n  a', '- \n- a', '- [ ] \n  > a'])
    expect(lead(note)[0], note).toBe('');
  // It follows edits below it.
  const zen = createMarked('- \n  > a¦');
  zen.editor.setBlock('heading-2');
  expect(zen.editor.lines[0].element.dataset.zenLead).toBe('block');
  // The marker's own line holds no text, so the arrows pass it.
  expect(afterKeys('- ¦a\n- \n  > b', 'ArrowDown')).toBe('- a\n- \n  > ¦b');
  expect(afterKeys('- a\n- \n  > ¦b', 'ArrowLeft')).toBe('- a¦\n- \n  > b');
  expect(afterKeys('- a¦\n- \n  > b', 'ArrowRight')).toBe('- a\n- \n  > ¦b');
});

test('text left of the block that starts an item goes on the line of its marker', () => {
  expect(afterKeys('- a\n- \n  > ¦b', 'Backspace')).toBe('- a\n- ¦b');
  expect(afterKeys('- \n  > ¦b\n  > c', 'Backspace')).toBe('- ¦b\n  c');
  expect(afterKeys('> - \n>   # ¦b', 'Backspace')).toBe('> - ¦b');
  expect(afterKeys('- \n  ```\n  ¦b\n  ```', 'Backspace')).toBe('- ¦b');
  expect(afterKeys('- \n  > ¦', 'Backspace')).toBe('- ¦');
  expect(afterKeys('- \n  > ¦', 'Enter')).toBe('- ¦');
  expect(afterKeys('- a\n- \n  ---\n\n  ¦b', 'ArrowLeft', 'Backspace')).toBe('- a\n- ¦b');
  expect(afterKeys('- ¦\n  1. a\n- \n  ¦# b', 'Enter')).toBe('- \n- ¦b');
  // Without any left the item is empty, and what is below it stays.
  for (const [note, after] of [
    ['- \n  ---\n- b', '- ¦\n- b'],
    ['- \n  ---\n\nb', '- ¦\n\nb'],
    ['- a\n  - \n    ---\n  b', '- a\n  - ¦\n\n  b'],
  ]) {
    const zen = createZen(note);
    const at = zen.editor.lines.findIndex(({block}) => block.type === 'divider');
    zen.editor.selectNodeUnit({first: at, last: at});
    pressKeys(zen, ['Backspace']);
    expect(readMarked(zen)).toBe(after);
  }
  // Text on the next line of an item stays there.
  expect(afterKeys('- \n  ¦', 'b')).toBe('- \n  b¦');
  // The first item in one without text takes its place.
  expect(afterKeys('1. a\n2. \n   - ¦b\n3. c', 'Shift+Tab')).toBe('1. a\n2. ¦b\n3. c');
  expect(afterKeys('- a\n- \n  - ¦b\n  - c', 'Backspace')).toBe('- a\n- ¦b\n  - c');

  const styled = (marked, kind) => {
    const zen = createMarked(marked);
    zen.editor.setBlock(kind);
    zen.editor.settle();
    const after = readMarked(zen);
    zen.editor.undo();
    expect(readMarked(zen), 'undone').toBe(marked);
    return after;
  };
  expect(styled('- \n  # ¦b', 'paragraph')).toBe('- ¦b');
  expect(styled('- \n  > ¦b', 'quote')).toBe('- ¦b');
  expect(styled('- \n  # ¦b', 'bullet')).toBe('- ¦b');
  expect(styled('- \n  # ¦b\n- c', 'ordered')).toBe('1. ¦b\n- c');
  expect(styled('- \n  # ¦b', 'heading-2')).toBe('- \n  ## ¦b');
  expect(styled('- \n  > ¦b', 'bullet')).toBe('- \n  > - ¦b');
});

test('Tab moves an item from any text in it', () => {
  expect(afterKeys('- a\n- \n  # ¦b', 'Tab')).toBe('- a\n  - \n    # ¦b');
  expect(afterKeys('- a\n  - \n    > ¦b', 'Shift+Tab')).toBe('- a\n- \n  > ¦b');
  expect(afterKeys('- a\n- b\n\n  > ¦c', 'Tab')).toBe('- a\n  - b\n\n    > ¦c');
  // The innermost item is the one that moves.
  expect(afterKeys('- a\n- b\n  > - c\n  > - ¦d', 'Tab')).toBe('- a\n- b\n  > - c\n  >   - ¦d');
  expect(afterKeys('- a\n- b\n  > - c\n\n  ¦d', 'Tab')).toBe('- a\n  - b\n    > - c\n\n    ¦d');
  expect(afterKeys('> a¦', 'Tab')).toBe('> a¦');
  expect(afterKeys('- a\n\n  ```\n  ¦b\n  ```', 'Tab')).toBe('- a\n\n  ```\n    ¦b\n  ```');
});

test('a selection that ends in code further in leaves that code whole beside what is left', () => {
  const code = '- c\n  1. d\n\n     ```\n     x\n     ¦y\n     ```\n- e';
  expect(afterKeys(`- a¦\n${code}`, 'Backspace')).toBe('- a¦\n\n  ```\n  y\n  ```\n- e');
  expect(afterKeys(`¦a\n\n${code}`, 'Backspace')).toBe('¦\n\n```\ny\n```\n- e');
  expect(afterKeys('¦a\n\n> ```\n> x\n> ¦y\n> ```', 'Backspace')).toBe('¦\n\n> ```\n> y\n> ```');
  const quoted =
    '> - a\n>\n>   ```\n>   b¦\n>   ```\n> - c\n>   - d\n>\n>     ```\n>     ¦e\n>     ```';
  expect(afterKeys(quoted, 'x')).toBe(
    '> - a\n>\n>   ```\n>   bx¦\n>   ```\n>\n>   ```\n>   e\n>   ```',
  );
  expect(afterKeys('```\na¦b\n```\n\nc¦\n\nd', 'x')).toBe('```\nax¦\n```\n\nd');
  // An item under the last line of the selection is drawn in a list of its own.
  expect(afterKeys('- a\n\n  ```\n  ¦b\n  ```\n- ¦\n  1. c', 'x')).toBe(
    '- a\n\n  ```\n  x¦\n  ```\n\n  1. c',
  );
});

test('an empty line in an item does not take the numbered items below it for text', () => {
  const {editor} = createZen('1. a\n   1. b\n\n   ---\n   \n   2. c');
  expect(editor.lines.at(-1).block.type).toBe('ordered');
});

test('a block dropped beside a block in an item goes into that item', () => {
  const {editor, window} = createZen('- a\n\n  > b\n- c\n\n# d');
  const entries = editor.blockEntries();
  const entryAt = (text) => entries.find((entry) => editor.value.startsWith(text, entry.start));
  const [heading, quote] = [entryAt('# d'), entryAt('  > b')];
  const moved = window.VylkInteractive.moveMarkdownUnit(
    editor.value,
    entries,
    heading.start,
    heading.scope,
    quote.start,
    quote.scope,
    'after',
  );
  expect(moved.source).toBe('- a\n\n  > b\n\n  # d\n- c');
});

test('a pasted table takes the place of an empty item and goes below a filled one', () => {
  for (const [note, after] of [
    ['- a\n- ¦', '- a\n\n| ¦b | c |'],
    ['- ¦\n- f', '| ¦b | c |'],
    ['- a¦\n- f', '- a\n\n| ¦b | c |'],
    ['> ¦', '> | ¦b | c |'],
  ]) {
    const zen = createMarked(note);
    zen.paste(`${rows}\n`);
    expect(readMarked(zen).split('\n| ---')[0].split('\n> | ---')[0], note).toBe(after);
  }
});

test('removing a selected block says which one went', () => {
  for (const [block, label] of [
    [rows, 'Table'],
    ['---', 'Divider'],
  ]) {
    const zen = createMarked(`a\n\n${block}\n\n¦f`);
    const said = () => zen.window.document.querySelector('[aria-live]').textContent;
    pressKeys(zen, ['Backspace']);
    expect(said()).toBe(`${label} selected`);
    pressKeys(zen, ['Backspace']);
    expect(said()).toBe(`${label} removed`);
  }
});

test('opening another note forgets the code block that was just started', () => {
  const zen = createMarked('¦');
  pressKeys(zen, ['`', '`', '`']);
  zen.editor.setValue('```\njs\n```');
  zen.editor.setSelection('```\njs'.length);
  pressKeys(zen, ['Enter']);
  expect(readMarked(zen)).toBe('```\njs\n¦\n```');
});

test('a block that goes next to a quote takes the empty line it was asked for on along', () => {
  const chosen = (note, name) => {
    const zen = createMarked(note);
    pressKeys(zen, ['/']);
    const items = [...zen.window.document.querySelectorAll('[role=option]')];
    items.find((item) => item.textContent.includes(name)).click();
    return readMarked(zen);
  };
  const callout = '> [!NOTE]\n> ¦';
  expect(chosen('> a\n>\n> ¦', 'Callout')).toBe(`> a\n\n${callout}`);
  expect(chosen('> a\n>\n> ¦\n>\n> b', 'Callout')).toBe(`> a\n\n${callout}\n\n> b`);
  expect(chosen('> [!TIP]\n> a\n>\n> ¦', 'Callout')).toBe(`> [!TIP]\n> a\n\n${callout}`);
  const section = '<details open>\n<summary>¦</summary>\n\n</details>';
  expect(chosen('> a\n>\n> ¦', 'Collapsible')).toBe(`> a\n\n${section}`);
});

test('a block asked for in front of list markup in an item takes that text', () => {
  const ask = (name, note) => afterKeys(note, ...`/${name}`, 'Enter');
  expect(ask('Divider', '- ¦- b')).toBe('---\n\n- ¦b');
  expect(ask('Quote', '- a\n- ¦1. b\n- c')).toBe('- a\n\n> 1. ¦b\n\n- c');
  expect(ask('Collapsible', '- ¦- b')).toBe(
    '<details open>\n<summary>¦- b</summary>\n\n</details>',
  );
});

test('a callout asked for in one with only empty lines goes below it', () => {
  expect(afterKeys('> [!NOTE]\n> \n> ¦', ...'/Callout', 'Enter')).toBe(
    '> [!NOTE]\n> \n\n> [!NOTE]\n> ¦',
  );
});
