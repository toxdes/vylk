import {describe, expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';
import {after, becomes, open, press, shown} from './zen-marked.js';

const format = (kind) => (zen) => zen.editor.applyFormat(kind);
const bold = format('strong');
const italic = format('em');
const code = format('codespan');
const type = (text) => (zen) => zen.type(text);
const back = (zen) => zen.press('deleteContentBackward');
const del = (zen) => zen.press('deleteContentForward');
const all = ({editor}) => editor.setSelection(0, editor.length);

const wrap = {
  strong: ['**', '**'],
  em: ['*', '*'],
  underline: ['<u>', '</u>'],
  codespan: ['`', '`'],
};

describe('formatting a selection over several blocks', () => {
  const source = (format) =>
    [
      format('before'),
      `| ${format('A')} | ${format('B')} |\n| --- | --- |\n| ${format('1')} |  |`,
      '```js\nlet x\n```',
      '```math\nx\n```',
      '---',
      '![a.png](/x.png)',
      `- ${format('item')}`,
      `> [!NOTE]\n> ${format('hi')}`,
      format('after'),
    ].join('\n\n');

  test('formats its text and cells, and leaves code, formulas and pictures', () => {
    for (const [kind, [open, close]] of Object.entries(wrap)) {
      const plain = source((text) => text);
      const zen = createZen(plain);
      all(zen);
      format(kind)(zen);
      expect(zen.editor.value, kind).toBe(source((text) => `${open}${text}${close}`));
      format(kind)(zen);
      expect(zen.editor.value, kind).toBe(plain);
      zen.editor.undo();
      zen.editor.undo();
      expect(zen.editor.value, kind).toBe(plain);
    }
  });

  test('turns the format on where some of the text lacks it', () => {
    press(bold, '**|a**\n\nb|', '**|a**\n\n**b**|');
    press(bold, 'a |b\n\nc| d', 'a **|b**\n\n**c**| d');
    press(bold, 'a |b\n\n```\nc|\n```', 'a **|b**\n\n```\nc|\n```');
    press(bold, '```\na|\n```\n\nb|', '```\na|\n```\n\n**b**|');
  });

  test('in code alone it says why nothing changed', () => {
    const {editor, element} = open('```\n|let x|\n```');
    const messages = [];
    element.addEventListener('zenformatunsupported', ({detail}) => messages.push(detail.message));
    for (const kind of Object.keys(wrap)) editor.applyFormat(kind);
    expect(editor.value).toBe('```\nlet x\n```');
    expect(new Set(messages)).toEqual(
      new Set(['Code, formulas and pictures cannot be formatted.']),
    );
  });
});

test('inline code comes off or goes on for part of a code span', () => {
  press(code, '`h|ell|o`', '`h`|ell`|o`');
  press(code, '`|hel|lo`', '|hel`|lo`');
  press(code, '`h`|ell`|o`', '`h|ell|o`');
  press(code, '|a `b| c` d', '`|a b| c` d');
  press(code, '`a |b` c| d', '`a |b c`| d');
  // Code drops one space at both ends, so there it needs another.
  press(code, '` a |b`|', '`  a  `|b|');
  press(code, 'a |`| b', 'a `` |`| `` b');
});

describe('a mark turned on or off', () => {
  test('leaves Markdown working in the text after it', () => {
    becomes('|', [bold, type('a'), bold, type(' **b** c_d_e ')], '**a** **b** c_d_e |');
    becomes('|', [code, type('a'), code, type(' *b* ')], '`a` *b* |');
    becomes('|', [bold, bold, type('**b** ')], '**b** |');
    becomes('**a|**', [bold, type(' *b* ')], '**a** *b* |');
    becomes('***a|***', [italic, bold, type(' `b` ')], '***a*** `b` |');
  });

  test('that is on takes other marks as typed text', () => {
    becomes('|', [bold, type('a*b')], '**a\\*b**|');
    becomes('|', [code, type('x`y')], '`x`\\`y|');
  });

  test('comes back when turned on again', () => {
    expect(after('|', bold, type('a'), bold, bold, type('b')).editor.value).toBe('**ab**');
  });
});

describe('a deletion that leaves a space at the edge of a mark', () => {
  test('moves the space outside, so the mark stays', () => {
    press(back, 'a **|bo| ld** c', 'a | **ld** c');
    press(back, 'a **bo |ld**| c', 'a **bo** | c');
    press(back, '**bold x**| c', '**bold** | c');
    press(del, '**|x bold**', '| **bold**');
    press(back, '*|bo| ld*', '| *ld*');
    press(back, '***|bo| ld***', '| ***ld***');
    press(back, '~~a |b~~| c', '~~a~~ | c');
    press(back, '**a *b |c***|', '**a *b*** |');
    press(back, '**a <u>b |c</u>**|', '**a <u>b </u>**|');
    press(back, '**a|b|c d**', '**a|c d**');
  });

  test('keeps typing in the mark', () => {
    becomes('**bold x|** c', [back, type('y')], '**bold y**| c');
    becomes('**|bo| ld** c', [back, type('y')], '**y| ld** c');
    becomes('**bold x|** c', [back, back], '**bold**| c');
  });
});

describe('in a table cell', () => {
  const row = (cell) => `¦ ${cell} ¦ b ¦\n¦ --- ¦ --- ¦`;
  const cell = (before, actions, expected) => {
    const zen = open(row(before));
    zen.editor.setSelection(zen.editor.selection().start, zen.editor.selection().end);
    for (const action of actions) action(zen);
    expect(zen.editor.value.split('\n')[0], before).toBe(
      row(expected).split('\n')[0].replaceAll('¦', '|'),
    );
  };

  test('typing keeps the spaces between words', () => {
    cell('one|two', [type(' ')], 'one two');
    cell('one x|', [back, type('y')], 'one y');
    cell('one |two|', [back, type('x')], 'one x');
    cell('one x|', [back, back, type('y')], 'oney');
    cell('|one', [type(' ')], 'one');
  });

  test('typing and deleting keep the marks', () => {
    cell('**bold|**', [type(' y z')], '**bold y z**');
    cell('**bold x|**', [back, type('y')], '**bold y**');
    cell('**|bo| ld**', [type('x')], '**x ld**');
    cell('a **bo |ld|** c', [back], 'a **bo**  c');
    cell('|a **bo| ld** c', [type('x')], 'x **ld** c');
    cell('|', [bold, type('a|b*c'), bold, type(' d')], '**a\\¦b\\*c** d');
    cell('|', [code, type('a b')], '`a b`');
    cell('|', [bold, type(' a')], '**a**');
  });

  test('a mark Markdown cannot hold ends there', () => {
    cell('**b|**', [type(' *c* d')], '**b** *c* d');
  });

  test('the selection stays on text that is formatted', () => {
    const zen = open(row('one |two|'));
    bold(zen);
    expect(zen.window.getSelection().toString()).toBe('two');
    expect(shown(zen)).toContain('one **|two');
    bold(zen);
    expect(zen.window.getSelection().toString()).toBe('two');
    expect(zen.editor.value).toContain('| one two |');
  });
});
