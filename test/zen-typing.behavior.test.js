import {describe, expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';

// `|` marks the caret in a note's source, and two of them a selection. A pipe of
// the note itself is written `¦`.
const pipes = (text) => text.replaceAll('¦', '|');

function open(marked) {
  const start = marked.indexOf('|');
  const end = marked.lastIndexOf('|');
  return createZen(pipes(marked.replaceAll('|', '')), start, end > start ? end - 1 : start);
}

function shown({editor}) {
  const {start, end} = editor.selection();
  const {value} = editor;
  const middle = start === end ? '' : `${value.slice(start, end)}|`;
  return `${value.slice(0, start)}|${middle}${value.slice(end)}`;
}

const enter = (zen) => zen.press('insertParagraph');
const back = (zen) => zen.press('deleteContentBackward');
const del = (zen) => zen.press('deleteContentForward');
const type = (text) => (zen) => zen.type(text);
const key = (name, options) => (zen) => zen.key(name, options);
const bold = (zen) => zen.editor.applyFormat('strong');
const moved = ({window}) => window.document.dispatchEvent(new window.Event('selectionchange'));

function after(before, ...actions) {
  const zen = open(before);
  for (const action of actions) action(zen);
  return zen;
}

function becomes(before, actions, expected) {
  const zen = after(before, ...[actions].flat());
  expect(shown(zen), before).toBe(pipes(expected));
  return zen;
}

// One press, which one undo takes back whole.
function press(action, before, expected) {
  const zen = becomes(before, action, expected);
  const source = pipes(before.replaceAll('|', ''));
  if (zen.editor.value === source) return zen;
  zen.editor.undo();
  expect(shown(zen), `undo of ${before}`).toBe(pipes(before));
  zen.editor.redo();
  expect(shown(zen), `redo of ${before}`).toBe(pipes(expected));
  return zen;
}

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
    press(back, '> a\n> - |b', '> a\n> |b');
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
      expect(shown(above), label).toBe('|\n\nAfter');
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
    press(back, section('T', '|b\n\nc\n\n'), section('Tb|', 'c\n\n'));
    press(del, section('T|', '- b\n- c\n\n'), section('Tb|', '- c\n\n'));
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
    const selected = window.document.querySelector('.zen-slash-row.is-selected');
    expect(selected.querySelector('.zen-slash-label').textContent).toBe(label);
  }
});
