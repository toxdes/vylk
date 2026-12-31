import {describe, expect, test} from 'vitest';
import * as marked from '../internal/web/static/vendor/marked.min.js';
import '../internal/web/static/js/editor/zen-callout-types.js';
import '../internal/web/static/js/editor/math-render.js';
import '../internal/web/static/js/editor/preview-markdown.js';
import '../internal/web/static/js/editor/markdown-links.js';
import merge from '../internal/web/static/js/editor/merge.js';
import '../internal/web/static/js/editor/zen-text.js';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/note-links.js';

globalThis.marked = marked;
globalThis.VylkMerge = merge;
globalThis.location = new URL('https://vylk.test/note');
const {adopt, adoption, noteIDFromURL, readopt, repoint} = globalThis.VylkNoteLinks;
const notes = [
  {id: 'n1', title: 'Shopping list'},
  {id: 'n2', title: 'Diary'},
  {id: 'n3', title: 'diary '},
  {id: 'n4', title: 'A | B'},
  {id: 'n5', title: 'A` B'},
];

describe('note links', () => {
  test('a title that one note has becomes a link to that note', () => {
    expect(adopt('Pack [[ shopping   LIST ]], then [[Shopping list]].', notes)).toBe(
      'Pack [shopping   LIST](/n1), then [Shopping list](/n1).',
    );
    expect(adopt('| [[A \\| B]] |', notes)).toBe('| [A \\| B](/n4) |');
  });

  test('a title no note has, or several share, keeps its text', () => {
    const text = '[[Nowhere]] and [[Diary]]';
    expect(adopt(text, notes)).toBe(text);
  });

  test('code, links, images and escapes keep their text', () => {
    const text = [
      '`[[Shopping list]]`',
      '```',
      '[[Shopping list]]',
      '```',
      '',
      '    [[Shopping list]]',
      '\\[[Shopping list]]',
      '',
      '- > ```',
      '  > [[Shopping list]]',
      '  > ```',
      '',
      '`a [[A` B]]',
      '',
      '![[Shopping list]]',
      '[[Shopping list]](/elsewhere)',
      '[about [[Shopping list]] here](/elsewhere)',
    ].join('\n');
    expect(adopt(text, notes)).toBe(text);
  });

  test('links point at another note, except in code', () => {
    const text = (id) =>
      `[a](/${id} "t")\n\n> - \`\`\`\n>   [a](/n1)\n>   \`\`\`\n\n[b](/n12) [c](</${id}>)`;
    expect(repoint(text('n1'), 'n1', 'n9')).toBe(text('n9'));
  });

  test.each([
    'Read [Plan](/old).',
    'Read [Plan](</old> "title") and [again](/old#part)',
    'Read [Plan][ref]\n\n[ref]: /old "the plan"',
    '- Read [Plan][ref]\n\n- [ref]: </old>',
    '[a \\] b]\n\n> [a \\] b]: /old?x=1',
    '[x](https://vylk.test/old), <https://vylk.test/old> or https://vylk.test/old, so https://vylk.test/old.',
  ])('every form of a link points at the other note: %s', (text) => {
    const moved = repoint(text, 'old', 'new');
    expect(moved).toBe(text.replaceAll('/old', '/new'));
    expect(repoint(moved, 'new', 'old')).toBe(text);
  });

  test.each([
    ['[Plan](\\/old)', '[Plan](/new)'],
    ['[Plan](&#47;old)', '[Plan](/new)'],
    ['[Plan](&#x2F;ol&#100; "t")', '[Plan](/new "t")'],
    ['[Plan][ref]\n\n[ref]: \\/old', '[Plan][ref]\n\n[ref]: /new'],
    ['[Plan][ref]\n\n[ref]: &sol;old', '[Plan][ref]\n\n[ref]: /new'],
  ])('an address written another way points at the other note too: %s', (text, expected) => {
    expect(repoint(text, 'old', 'new')).toBe(expected);
  });

  test('an ID with signs that Markdown escapes is found', () => {
    expect(repoint('[a](/my\\_no\\-te) my\\_no\\-te', 'my_no-te', 'new')).toBe(
      '[a](/new) my\\_no\\-te',
    );
  });

  test('a link that cannot be changed is told', () => {
    expect(repoint('[a](</ol&Tab;d>)', 'old', 'new')).toBeNull();
  });

  test('text beside a link that looks like its address stays', () => {
    const beside = 'It says href="/old" and ](/old) and [ref]: /old\n\n<a href="/old">x</a>';
    expect(repoint(`[Plan](/old)\n\n${beside}`, 'old', 'new')).toBe(`[Plan](/new)\n\n${beside}`);
  });

  test.each([
    'the folder /old and `[x](/old)`',
    '<a href="/old">Plan</a>',
    '[ref]: /old',
    '[Plan](/%6fld)',
    '```\n[ref]: /old\n```',
    '[x](/older) [y](/old/part) [z](https://other.example/old)',
    '[ref]: /older',
  ])('what is no link to the note stays: %s', (text) => {
    expect(repoint(text, 'old', 'new')).toBe(text);
  });

  test('a title that names another note by now gets that note, or its own text back', () => {
    const adopted = adoption('See [[Diary]], [[Shopping list]] and [[A | B]].', [
      {id: 'd1', title: 'Diary'},
      ...notes.filter(({id}) => ['n1', 'n4'].includes(id)),
    ]);
    expect(adopted.shown).toBe('See [Diary](/d1), [Shopping list](/n1) and [A | B](/n4).');
    const typed = `New. ${adopted.shown.replace('See', 'Look at')} More.`;
    const now = [
      {id: 'd1', title: 'Diary'},
      {id: 'd2', title: 'Diary'},
      {id: 'n9', title: 'Shopping list'},
      {id: 'n4', title: 'A | B'},
    ];
    expect(readopt(typed, adopted, now)).toBe(
      'New. Look at [[Diary]], [Shopping list](/n9) and [A | B](/n4). More.',
    );
    // The writer changed the link: it is theirs.
    const own = typed.replace('[Diary](/d1)', '[Diary](/d2)');
    expect(readopt(own, adopted, now)).toContain('[Diary](/d2)');
    expect(readopt(typed, adopted, notes.slice(0, 1).concat({id: 'd1', title: 'Diary'}))).toContain(
      '[Diary](/d1), [Shopping list](/n1) and [[A | B]]',
    );
  });

  test('reads a note ID only from a same-origin note address', () => {
    const base = 'https://notes.example/n0';
    expect(noteIDFromURL('/n1', base)).toBe('n1');
    expect(noteIDFromURL('https://notes.example/n1', base)).toBe('n1');
    for (const other of [
      'https://elsewhere.example/n1',
      '/',
      '/preferences',
      '/licenses',
      '/assets/ab3dkq7mzx2vlp5r6yfh4wncte',
      '/style.css',
      'mailto:a@b.example',
    ])
      expect(noteIDFromURL(other, base)).toBeNull();
  });
});
