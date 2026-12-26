import {describe, expect, test} from 'vitest';
import * as marked from '../internal/web/static/vendor/marked.min.js';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/editor/markdown-links.js';
import '../internal/web/static/js/core/note-links.js';

globalThis.marked = marked;
const {adopt, markdownFor, noteIDFromURL} = globalThis.VylkNoteLinks;
const notes = [
  {id: 'n1', title: 'Shopping list'},
  {id: 'n2', title: 'Diary'},
  {id: 'n3', title: 'diary '},
  {id: 'n4', title: 'A | B'},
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
      '\\[[Shopping list]]',
      '![[Shopping list]]',
      '[[Shopping list]](/elsewhere)',
      '[about [[Shopping list]] here](/elsewhere)',
    ].join('\n');
    expect(adopt(text, notes)).toBe(text);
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

  test('a link keeps brackets in its text', () => {
    expect(markdownFor('List [old]', 'n1')).toBe('[List \\[old\\]](/n1)');
  });
});
