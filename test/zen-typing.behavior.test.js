import {describe, expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';
import {after, becomes, open, pipes, press, shown} from './zen-marked.js';

const enter = (zen) => zen.press('insertParagraph');
const back = (zen) => zen.press('deleteContentBackward');
const del = (zen) => zen.press('deleteContentForward');
const type = (text) => (zen) => zen.type(text);
const key = (name, options) => (zen) => zen.key(name, options);
const bold = (zen) => zen.editor.applyFormat('strong');
const moved = ({window}) => window.document.dispatchEvent(new window.Event('selectionchange'));

const selects = (action, before, label) => {
  const zen = open(before);
  const source = zen.editor.value;
  action(zen);
  expect(zen.editor.nodeSelection?.label, before).toBe(label);
  expect(zen.editor.value, before).toBe(source);
  return zen;
};

const blocks = {
  Table: '¦ a ¦\n¦ - ¦\n¦ c ¦',
  'Code block': '```\nx\n```',
  Callout: '> [!NOTE]\n> x',
  Section: '<details open>\n<summary>T</summary>\n\nb\n\n</details>',
  Divider: '---',
  Image: '![pic](/a.png)',
};

describe('typing beside formatting', () => {
  const gives = (before, actions, expected) =>
    expect(after(before, ...[actions].flat()).editor.value, before).toBe(expected);

  test('text goes on in the marks of the character before it', () => {
    gives('**bold|** end', type('X'), '**boldX** end');
    gives('**bold**| end', type('X'), '**boldX** end');
    gives('*it|* end', type('X'), '*itX* end');
    gives('~~out|~~', type('X'), '~~outX~~');
    gives('<u>line|</u> end', type('X'), '<u>lineX</u> end');
    gives('a |**bold**', type('X'), 'a X**bold**');
    // At the start of a line it is plain.
    gives('|**bold** x', type('A'), 'A**bold** x');
  });

  test('a link and inline code end where they end', () => {
    gives('see [label|](https://e.com)', type('X'), 'see [label](https://e.com)X');
    gives('see `code|`', type('X'), 'see `code`X');
    // Correcting the end of one stays in it.
    gives('see [labl|](https://e.com)', [back, type('el')], 'see [label](https://e.com)');
    gives('see `codd|`', [back, type('e')], 'see `code`');
  });

  test('turning a mark off at its end types plain text', () => {
    gives('**bold|** x', [bold, type('Y')], '**bold**Y x');
    gives('a |', [bold, type('one'), bold, type('two')], 'a **one**two');
  });

  test('deleting the text between two bold words joins them', () => {
    gives('**one**x|**two**', back, '**onetwo**');
  });
});

describe('Backspace and Delete at the edge of a line', () => {
  test('one press joins two paragraphs', () => {
    press(back, 'One\n\n|Two', 'One|Two');
    press(del, 'One|\n\nTwo', 'One|Two');
    press(back, 'One\n|Two', 'One|Two');
    press(back, '# One\n\n|Two', '# One|Two');
    press(del, 'One|\n\n## Two', 'One|Two');
    press(back, '**One**\n\n**|Two**', '**One|Two**');
  });

  test('empty lines go one at a time', () => {
    becomes('One\n\n\n\n|Two', back, 'One\n\n\n|Two');
    becomes('One\n\n\n\n|Two', [back, back], 'One\n\n|Two');
    becomes('One\n\n\n\n|Two', [back, back, back], 'One|Two');
    becomes('One|\n\n\n\nTwo', [del, del], 'One|\n\nTwo');
    press(back, 'One\n\n|\n\nTwo', 'One|\n\nTwo');
    press(del, 'One\n\n|\n\nTwo', 'One\n\n|Two');
    press(del, '|\n\n# Two', '# |Two');
  });

  test('joining a list keeps its nesting', () => {
    press(del, '- a|\n- b\n  - k', '- a|b\n  - k');
    press(back, '- a\n- b\n\n|Two\n\n- c', '- a\n- b|Two\n- c');
  });

  test('Backspace at the start of a block makes it text', () => {
    press(back, 'One\n\n## |Two', 'One\n\n|Two');
    press(back, 'One\n\n\n\n## |Two', 'One\n\n\n\n|Two');
    press(back, '> |a\n> b', '|a\nb');
    press(back, '> [!NOTE]\n> |a\n> b', '|a\nb');
    press(back, '```\n|x\n```', '|x');
    press(back, '<details open>\n<summary>|T</summary>\n\nb\n\n</details>\n\nx', '|T\n\nb\n\nx');
    // A list item in a quote loses its marker first.
    press(back, '> a\n> - |b', '> a\n>\n> |b');
  });

  test('inside a quote it joins two of its lines', () => {
    press(back, '> a\n> |b', '> a|b');
    press(back, '> a\n>\n> |b', '> a|b');
    press(del, '> a|\n> b', '> a|b');
  });

  test('a block that is not text is selected first', () => {
    for (const [label, source] of Object.entries(blocks)) {
      const above = selects(back, `${source}\n\n|After`, label);
      back(above);
      expect(shown(above), label).toBe('|After');
      const below = selects(del, `Up|\n\n${source}`, label);
      del(below);
      expect(shown(below), label).toBe('Up|');
      // An empty line in between goes before the block does.
      becomes(`${source}\n\n\n|After`, back, `${source}\n\n|After`);
    }
  });

  test('an empty line beside a block goes, and the caret moves into the block', () => {
    const ends = {
      Table: ['¦ |a ¦\n¦ - ¦\n¦ c ¦', '¦ a ¦\n¦ - ¦\n¦ c|¦'],
      'Code block': ['```\n|x\n```', '```\nx|\n```'],
      Callout: ['> [!NOTE]\n> |x', '> [!NOTE]\n> x|'],
      Section: [
        '<details open>\n<summary>|T</summary>\n\nb\n\n</details>',
        '<details open>\n<summary>T</summary>\n\nb|\n\n</details>',
      ],
    };
    for (const [label, [first, last]] of Object.entries(ends)) {
      const source = blocks[label];
      const table = label === 'Table' ? ' ' : '';
      const end = last.replace('c|', `c|${table}`);
      press(back, `${source}\n\n|`, end);
      press(back, `${source}\n\n|\n\nnext`, `${end}\n\nnext`);
      press(del, `|\n\n${source}`, first);
      press(del, `up\n\n|\n\n${source}`, `up\n\n${first}`);
    }
    // One blank line stays between two blocks.
    press(back, `${blocks.Callout}\n\n|\nnext`, `${ends.Callout[1]}\n\nnext`);
    becomes(`${blocks.Callout}\n|\nnext`, back, `${ends.Callout[1]}\n\nnext`);
    press(back, `${blocks.Callout}\n|`, ends.Callout[1]);
    const divider = after('---\n\n|', back);
    expect(divider.editor.value).toBe('---');
    expect(divider.editor.nodeSelection.label).toBe('Divider');
  });
});

describe('sections', () => {
  const section = (title, body) =>
    `<details open>\n<summary>${title}</summary>\n\n${body}</details>`;

  test('the first text of the body joins the title', () => {
    press(back, section('T', '|b\n\nc\n\n'), section('T|b', 'c\n\n'));
    press(del, section('T|', '- b\n- c\n\n'), section('T|b', '- c\n\n'));
    // A block becomes text first.
    press(back, section('T', '- |b\n\n'), section('T', '|b\n\n'));
    selects(del, section('T|', '```\nb\n```\n\n'), 'Code block');
  });

  test('leaving one keeps blank lines around its tags', () => {
    const typed = after('|', type('/collapsible'), key('Enter'), type('T'), enter);
    type('one')(typed);
    enter(typed);
    enter(typed);
    type('out')(typed);
    expect(shown(typed)).toBe(`${section('T', 'one\n\n')}\n\nout|`);
    becomes(`${section('T', '|\n')}\n\nNext`, enter, `${section('T', '')}\n\n|\n\nNext`);
  });

  test('a deletion across its edge leaves whole sections', () => {
    press(back, `H|i\n\n${section('Ti|tle', 'body\n\n')}\n\nx`, 'H|tle\n\nbody\n\nx');
    press(back, `${section('T', 'bo|dy\n\nmore\n\n')}\n\nx|y`, section('T', 'bo|y\n\n'));
    press(back, section('Ti|tle', 'bo|dy\n\n'), section('Ti|dy', ''));
    // From the start of the title to past the end, all of it goes.
    press(back, `a\n\n${section('|Title', 'body\n\n')}\n\nx|y`, 'a\n\n|y');
  });
});

describe('arrows', () => {
  test('Left and Right pass over blank lines and hidden rows', () => {
    becomes('One|\n\nTwo', key('ArrowRight'), 'One\n\n|Two');
    becomes('One\n\n|Two', key('ArrowLeft'), 'One|\n\nTwo');
    becomes('One|\n\n```\nx\n```', key('ArrowRight'), 'One\n\n```\n|x\n```');
    becomes('```\nx\n```\n\n|Two', key('ArrowLeft'), '```\nx|\n```\n\nTwo');
    becomes('One|\n\n¦ a ¦\n¦ - ¦', key('ArrowRight'), 'One\n\n¦ |a ¦\n¦ - ¦');
    becomes('One|\n\n', key('ArrowRight'), 'One\n\n|');
    selects(key('ArrowRight'), 'One|\n\n---\n\nTwo', 'Divider');
  });

  test('a paragraph opens beside a block at the edge of the note, for typing', () => {
    for (const source of [blocks.Table, blocks['Code block'], blocks.Callout, blocks.Section]) {
      const above = after(`|${source}`);
      const first = above.editor.lines.findIndex((line) => !above.editor.hiddenLine(line.index));
      if (source === blocks.Table) above.editor.cellCaret(0, 0, 0);
      else above.editor.setSelection(above.editor.sourceForVisible(first, 0));
      key('ArrowUp')(above);
      // It is not part of the note until something is typed.
      expect(above.editor.value).toBe(pipes(source));
      type('Top')(above);
      expect(shown(above)).toBe(`Top|\n\n${pipes(source)}`);
      above.editor.undo();
      expect(above.editor.value).toBe(pipes(source));
    }
    const left = after('```\n|x\n```', key('ArrowUp'), key('ArrowDown'), moved);
    expect(shown(left)).toBe('```\n|x\n```');
  });
});

describe('undo', () => {
  test('takes back a burst of typing, not a letter', () => {
    const zen = after('|', type('Hello world'));
    zen.editor.undo();
    expect(zen.editor.value).toBe('');
    zen.editor.redo();
    expect(shown(zen)).toBe('Hello world|');
  });

  test('typing after another command is a step of its own', () => {
    const zen = after('One|', type(' two'), enter, type('three'));
    zen.editor.undo();
    expect(zen.editor.value).toBe('One two\n\n');
    zen.editor.undo();
    expect(zen.editor.value).toBe('One two');
    zen.editor.undo();
    expect(zen.editor.value).toBe('One');
  });
});

describe('Enter in code', () => {
  test('keeps the indentation', () => {
    press(enter, '```\n  if x:|\n```', '```\n  if x:\n  |\n```');
  });

  test('a third Enter at the end leaves the block without its empty lines', () => {
    becomes('```\nx|\n```', [enter, enter], '```\nx\n\n|\n```');
    becomes('```\nx|\n```', [enter, enter, enter], '```\nx\n```\n\n|');
    becomes('```\nx|\n```\n\nNext', [enter, enter, enter], '```\nx\n```\n\n|\n\nNext');
    becomes('```\nx|\n```\nNext', [enter, enter, enter], '```\nx\n```\n\n|\n\nNext');
    // Empty lines within the code stay.
    becomes('```\nx|\ny\n```', [enter, enter, enter], '```\nx\n\n\n|\ny\n```');
  });

  test('a language typed after the backticks becomes the language', () => {
    becomes('|', [type('```'), type('python'), enter, type('x')], '```python\nx|\n```');
    becomes('|', [type('```'), enter, type('x')], '```\nx|\n```');
  });
});

test('Ctrl+Enter ticks the tasks of the selection', () => {
  const tick = key('Enter', {ctrlKey: true});
  press(tick, '- [ ] a|b', '- [x] a|b');
  becomes('- [ ] |a\n- [x] b|', tick, '- [x] |a\n- [x] b|');
  becomes('- [ ] |a\n- [x] b|', [tick, tick], '- [ ] |a\n- [ ] b|');
});

test('text typed after a file goes below it, and nothing is added without it', () => {
  const image = '![cat](/assets/ab3dkq7mzx2vlp5r6yfh4wncte)';
  for (const [source, expected] of [
    [image, `${image}\n\nx`],
    [`${image}\n\nnext`, `${image}\n\nx\n\nnext`],
    [`${image}\nnext`, `${image}\n\nx\n\nnext`],
  ]) {
    const zen = createZen(source, source.indexOf(')') + 1);
    zen.editor.startParagraphBelow(0);
    expect(zen.editor.value).toBe(source);
    zen.type('x');
    expect(zen.editor.value).toBe(expected);
    zen.editor.undo();
    expect(zen.editor.value).toBe(source);

    const left = createZen(source, source.indexOf(')') + 1);
    left.editor.startParagraphBelow(0);
    left.editor.setSelection(2);
    left.window.document.dispatchEvent(new left.window.Event('selectionchange'));
    expect(left.editor.source).toBe(source);
  }
});

test('a line of spaced dashes, stars or underscores is a divider', () => {
  for (const source of ['* * *', '- - -', '_ _ _', ' ** * '])
    expect(createZen(source).editor.lines[0].block.type).toBe('divider');
  expect(createZen('- -').editor.lines[0].block.type).toBe('bullet');
  expect(createZen('* * a').editor.lines[0].block.type).toBe('bullet');
});

test('common words find their block in the slash menu', () => {
  for (const [word, label] of [
    ['image', 'Attach files…'],
    ['video', 'Attach files…'],
    ['ol', 'Numbered list'],
    ['ul', 'Bulleted list'],
    ['tip', 'Callout'],
    ['line', 'Divider'],
  ]) {
    const {window, type} = createZen('');
    type(`/${word}`);
    const selected = window.document.querySelector('.zen-suggest-row.is-selected');
    expect(selected.querySelector('.zen-suggest-label').textContent).toBe(label);
  }
});

describe('a selection', () => {
  test('Enter replaces it, and one undo brings it back', () => {
    press(enter, 'one |two| three', 'one \n\n| three');
    press(enter, '- one |two| three', '- one \n-  |three');
    press(enter, 'a **|bo| ld** c', 'a \n\n| **ld** c');
    press(key('Enter', {shiftKey: true}), 'one |two|', 'one |two|');
    press((zen) => zen.press('insertLineBreak'), 'one |two| three', 'one \n| three');
  });
});

describe('a code block', () => {
  test('its closing backticks end it', () => {
    becomes('|', type('```a\n```b'), '```\na\n```\n\nb|');
    press(type('`'), '```\na\n``|\n```\n\nnext', '```\na\n```\n\n|\n\nnext');
    press(type('`'), '```\na\n``|\n```\nnext', '```\na\n```\n\n|\n\nnext');
    press(type('`'), '```\n``|\n```', '```\n\n```\n\n|');
    press(type('~'), '~~~~\na\n~~~|\n~~~~', '~~~~\na\n~~~~\n\n|');
    // Enter after them goes to the line that is there.
    becomes('```\na\n``|\n```', [type('`'), enter, type('b')], '```\na\n```\n\nb|');
    becomes('```\na\n``|\n```', [type('`b'), enter], '```\na\n```\n\nb\n\n|');
  });

  test('closing it before other code keeps that as code', () => {
    press(
      type('`'),
      '```js\na\n``|\n\nb\n```\n\nnext',
      '```js\na\n```\n\n|\n\n```js\nb\n```\n\nnext',
    );
  });

  test('backticks that do not close it are code', () => {
    press(type('`'), '````\na\n``|\n````', '````\na\n```|\n````');
    press(type('`'), '```\na``|\n```', '```\na```|\n```');
    press(type('`'), '```\n``|b\n```', '```\n```|b\n```');
  });

  test('Enter in quoted code stays in the quote', () => {
    press(enter, '> ```\n>   a|\n> ```', '> ```\n>   a\n>   |\n> ```');
  });
});

test('Enter on an empty heading makes it a paragraph', () => {
  press(enter, 'a\n\n# |', 'a\n\n|');
  press(enter, '## |\n\nb', '|\n\nb');
});

describe('removing a block', () => {
  const remove = (zen) => {
    const line = zen.editor.lines.find(({text}) => text === '---' || text.startsWith('!'));
    zen.editor.selectNodeUnit(zen.editor.blockUnitAt(line.index));
    back(zen);
  };
  const left = (source) => shown(after(`|${source}`, remove));

  test('leaves its neighbours as far apart as they were', () => {
    for (const block of ['---', '![pic](/a.png)']) {
      expect(left(`a\n\n${block}\n\nb`)).toBe('a|\n\nb');
      expect(left(`a\n\n${block}\nb`)).toBe('a|\n\nb');
      expect(left(`a\n\n\n${block}\n\nb`)).toBe('a|\n\n\nb');
      expect(left(`a\n${block}\n\n\nb`)).toBe('a|\n\n\nb');
      expect(left(`${block}\n\nb`)).toBe('|b');
      expect(left(`a\n\n${block}\n`)).toBe('a|\n');
      expect(left(`a\n\n${block}`)).toBe('a|');
    }
    expect(left('a\n![pic](/a.png)\n![pic](/b.png)')).toBe('a|\n![pic](/b.png)');
    // Text on both sides of a divider is two paragraphs.
    expect(left('- a\n---\nb')).toBe('- a|\n\nb');
  });
});

test('text typed on a selected picture is one undo step with its paragraph', () => {
  const {editor, element, type: write, press: send} = open('![pic](/a.png)\n\nb|');
  editor.selectImage(element.querySelector('.zen-image'));
  write('cap');
  expect(editor.value).toBe('![pic](/a.png)\n\ncap\n\nb');
  editor.undo();
  expect(editor.value).toBe('![pic](/a.png)\n\nb');

  // Enter makes the paragraph on its own.
  editor.selectImage(element.querySelector('.zen-image'));
  send('insertParagraph');
  write('cap');
  editor.undo();
  expect(editor.value).toBe('![pic](/a.png)\n\n\n\nb');
});

test('a divider between paragraphs keeps them from becoming a list', () => {
  const source = 'a\n\n---\n\nb';
  for (const kind of ['ordered', 'todo', 'quote', 'heading-1'])
    expect(after(`|${source}|`, ({editor}) => editor.setBlock(kind)).editor.value).toBe(source);
});

test('Enter on a slash command that does not exist starts a new line', () => {
  const zen = open('|');
  zen.type('/nothing');
  const event = zen.key('Enter');
  expect(event.defaultPrevented).toBe(false);
});
