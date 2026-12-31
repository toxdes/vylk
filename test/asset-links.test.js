import {describe, expect, test} from 'vitest';
import * as marked from '../internal/web/static/vendor/marked.min.js';
import '../internal/web/static/js/editor/zen-callout-types.js';
import '../internal/web/static/js/editor/math-render.js';
import '../internal/web/static/js/editor/preview-markdown.js';
import '../internal/web/static/js/core/asset-links.js';

globalThis.marked = marked;
globalThis.location = new URL('https://vylk.test/note');

const {
  assetIDFromURL,
  assetIDsIn,
  breaksAround,
  changeNth,
  isFileName,
  isNameOf,
  markdownFor,
  renamed,
  splitName,
  withCaption,
  withEmbed,
  withFile,
  withoutFile,
} = globalThis.VylkAssetLinks;
const a = 'ab3dkq7mzx2vlp5r6yfh4wncte';
const b = 'cd3dkq7mzx2vlp5r6yfh4wncte';

describe('asset links', () => {
  test('collects each referenced file once, wherever the link appears', () => {
    const markdown = [
      `![photo](/assets/${b})`,
      `see [notes.pdf](/assets/${a}) and again /assets/${a}`,
      '```',
      `![in code](/assets/${a})`,
      '```',
      `[ref]: https://other.example/assets/${b}`,
    ].join('\n');
    expect(assetIDsIn(markdown)).toEqual([a, b]);
  });

  // The server splits names in the same way (TestAnAssetRenameKeepsTheExtension).
  test.each([
    ['report.pdf', 'report', '.pdf'],
    [' a.tar.gz ', 'a.tar', '.gz'],
    ['disk.001', 'disk', '.001'],
    ['.env', '.env', ''],
    ['README', 'README', ''],
    ['Dr. Smith', 'Dr. Smith', ''],
    ['odd.', 'odd.', ''],
    ['', '', ''],
  ])('splits %j into its name and extension', (name, stem, extension) => {
    expect(splitName(name)).toEqual({stem, extension});
  });

  test('takes a link text for a file name by its extension', () => {
    for (const name of ['report.pdf', 'my notes.TXT', 'a.7z']) expect(isFileName(name)).toBe(true);
    for (const words of ['Q4 numbers', 'version 2.0', 'README', '.env', 'See here.', ''])
      expect(isFileName(words)).toBe(false);
  });

  test('ignores paths that only look like asset links', () => {
    expect(assetIDsIn(`/assets/${a}x /assets/ABCDKQ7MZX2VLP5R6YFH4WNCTE /assets/short`)).toEqual(
      [],
    );
  });

  test('reads an ID only from a same-origin asset URL', () => {
    const base = 'https://notes.example/note-1';
    expect(assetIDFromURL(`/assets/${a}`, base)).toBe(a);
    expect(assetIDFromURL(`https://notes.example/assets/${a}`, base)).toBe(a);
    expect(assetIDFromURL(`https://evil.example/assets/${a}`, base)).toBeNull();
    expect(assetIDFromURL(`/assets/${a}/extra`, base)).toBeNull();
  });

  test('builds an image embed or a file link with an escaped label', () => {
    expect(markdownFor({id: a, name: 'shot [1].png', embed: true})).toBe(
      `![shot \\[1\\].png](/assets/${a})`,
    );
    expect(markdownFor({id: a, name: 'report.pdf', embed: false})).toBe(
      `[report.pdf](/assets/${a})`,
    );
    expect(markdownFor({id: a, name: '  ', embed: false})).toBe(`[file](/assets/${a})`);
  });

  test('takes an address without its leading slash for a link to the file', () => {
    expect(assetIDsIn(`![a](assets/${a}) [b](./assets/${b})`)).toEqual([a, b]);
    expect(changeNth(`[a](assets/${a}) b`, {id: a, index: 0, link: true}, withoutFile)).toBe('a b');
  });

  test('removes one image, or one link but not its text', () => {
    const image = `![cat \\] pic](/assets/${a})`;
    const link = `[the $1 report](/assets/${a})`;
    const text = `${image} ${link} ${image} ${link}`;
    const remove = (markdown, index, isLink) =>
      changeNth(markdown, {id: a, index, link: isLink}, withoutFile);
    expect(remove(text, 1, false)).toBe(`${image} ${link}  ${link}`);
    expect(remove(text, 1, true)).toBe(`${image} ${link} ${image} the $1 report`);
    // An image within a link is an image.
    expect(remove(`[${image}](https://example.com)`, 0, false)).toBe('[](https://example.com)');
  });

  // The server reads the same addresses (TestLinkedIDsReadsEveryFormOfAnAddress).
  test.each([
    `\\/assets\\/${a}`,
    `/assets&#47;${a}`,
    `/assets&#x2F;${a}`,
    `/assets&sol;${a}`,
    `/assets/&#97;${a.slice(1)}`,
    `/%61ssets/%61${a.slice(1)}`,
    `/assets/./${a}`,
    `/assets/x/../${a}`,
    `/assets/%2e/${a}`,
    `/assets/x/&period;./${a}`,
  ])('counts a file whose address is written as %s', (address) => {
    expect(assetIDsIn(`![a](${address})`)).toEqual([a]);
  });

  // One file too many only keeps it longer; one missed could delete it.
  test('counts every address that a browser reads as the file', () => {
    let seed = 7;
    const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
    const parts = ['.', '..', '%2e', '.%2E', 'x', 'y z', '', 'assets'];
    let [files, others] = [0, 0];
    for (let round = 0; round < 5000; round++) {
      const steps = Array.from({length: random(7)}, () => parts[random(parts.length)]);
      const address = ['', 'assets', ...steps, a].join('/');
      const {pathname} = new URL(address, location.href);
      const counted = assetIDsIn(`[f](<${address}>)`);
      if (pathname === `/assets/${a}`) files++;
      else if (!pathname.endsWith(`assets/${a}`)) others++;
      else continue;
      expect([address, counted]).toEqual([address, pathname === `/assets/${a}` ? [a] : []]);
    }
    expect(Math.min(files, others)).toBeGreaterThan(300);
  });

  test('keeps the names a file had, up to a size, and the first one longest', () => {
    const once = renamed({name: 'q4.pdf', mime: 'application/pdf'}, 'Annual.pdf');
    expect(once).toEqual({name: 'Annual.pdf', mime: 'application/pdf', former: ['q4.pdf']});
    expect(['Annual.pdf', 'q4.pdf', 'Read q4.pdf'].map((label) => isNameOf(label, once))).toEqual([
      true,
      true,
      false,
    ]);
    // Its first name again: nothing else to follow it by.
    expect(renamed(once, 'q4.pdf')).toEqual({
      name: 'q4.pdf',
      mime: 'application/pdf',
      former: ['Annual.pdf'],
    });
    let meta = {name: 'first.pdf'};
    for (let round = 0; round < 50; round++) meta = renamed(meta, `${'é'.repeat(50)} ${round}.pdf`);
    expect(meta.former[0]).toBe('first.pdf');
    expect(meta.former.at(-1)).toContain(' 48.pdf');
    expect(new TextEncoder().encode(meta.former.join('')).length).toBeLessThanOrEqual(1024);
    expect(isNameOf('q4.pdf', undefined)).toBe(false);
  });

  test('a file takes the place of one link to a missing one', () => {
    const picture = `![Hall \`1\`](/assets/${a} "t")`;
    const link = `[old.pdf](assets/${a})`;
    const bare = `https://vylk.test/assets/${a}`;
    const text = `${picture} ${link} ${bare} ${picture}`;
    const replace = (index, isLink, file) =>
      changeNth(text, {id: a, index, link: isLink}, (raw) => withFile(raw, file));
    const image = `![new.png](/assets/${b})`;
    const other = `[new.zip](/assets/${b})`;
    expect(replace(1, false, image)).toBe(
      `${picture} ${link} ${bare} ![Hall \`1\`](/assets/${b} "t")`,
    );
    expect(replace(0, false, other)).toBe(`${other} ${link} ${bare} ${picture}`);
    expect(replace(0, true, image)).toBe(`${picture} ${image} ${bare} ${picture}`);
    expect(replace(1, true, other)).toBe(`${picture} ${link} ${other} ${picture}`);
  });

  // `¤` stands for what is not an image.
  test.each([
    ['a fence, and one within a list', '```\n¤\n```\nb\n- c\n  1. d\n\n     ~~~\n     ¤\n     ~~~'],
    ['a fence in a quote in a list', '- > ```\n  > ¤\n  > ```\n\n1. > a\n   >\n   >     ¤'],
    ['a fence in a quote in a list in a quote', '> 1. > ```\n>    > ¤'],
    ['a fence in a section', '<details>\n<summary>a</summary>\n```\n¤\n```\n</details>'],
    ['code in a table', '| a |\n| - |\n| `¤` |'],
    ['text set in after a blank line', 'a\n\n    ¤\n\n    ¤\nb'],
    ['text set in further than its list item', '- a\n\n      ¤\n1. b\n\n       ¤\n\n   c'],
    ['a list item that starts with code', '-     ¤\n- a'],
    ['a fence in a quote ends with it', '> ```\n> > ¤\n\nb'],
    ['a comment, math and HTML', '<!-- ¤ -->\n\n$$\n¤\n$$\n\n<div>\n¤\n</div>'],
  ])('leaves alone what is not an image: %s', (_, shape) => {
    const image = `![x](/assets/${a})`;
    const text = `${shape.replaceAll('¤', image)}\n\n`;
    expect(changeNth(text + image, {id: a, index: 0}, withoutFile)).toBe(text);
  });

  test.each([
    ['a line that goes on with a paragraph', 'a\n    ¤'],
    ['a nested list', '- a\n  - b\n    - ¤\n\n      ¤'],
    ['text after a fence', '~~~\na\n~~~\n¤'],
    ['a lone backtick in two paragraphs', 'a ` b\n\n¤ ` c'],
    ['a lone backtick in two list items', '- a ` b\n- ¤ ` c'],
    ['an escaped backtick', '\\`¤ `b`'],
  ])('takes no text for code: %s', (_, shape) => {
    const text = shape.replaceAll('¤', `![x](/assets/${a})`);
    expect(changeNth(text, {id: a, index: 0}, () => 'new')).toBe(
      text.replace(`![x](/assets/${a})`, 'new'),
    );
  });

  test('a file beside another gets a line of its own, but not within text or a table', () => {
    const file = `![talk \\] one.ogg](/assets/${a})`;
    const around = (before, after = '') =>
      breaksAround(before + after, before.length, before.length).map(Boolean);
    expect(around(`Top\n${file}`)).toEqual([true, false]);
    expect(around(`${file} `)).toEqual([true, false]);
    // The end of its text, where Rich keeps the caret.
    const end = file.indexOf('](');
    expect(around(file.slice(0, end), file.slice(end))).toEqual([true, false]);
    expect(around('Top\n', `${file}\nnext`)).toEqual([false, true]);
    expect(around(file, `[b.txt](/assets/${b})`)).toEqual([true, true]);
    expect(around(`${file}\n`)).toEqual([false, false]);
    expect(around(`${file} said`)).toEqual([false, false]);
    expect(around('See ', ` and ${file}`)).toEqual([false, false]);
    expect(around('[site](https://example.com)')).toEqual([false, false]);
    expect(around(`| ${file}`, ' | x |')).toEqual([false, false]);
  });

  test('a caption goes on one image, past code, and keeps a table row whole', () => {
    const image = (text) => `![${text}](/assets/${a})`;
    const text = ['```', image('x'), '```', `\`${image('x')}\``, `| ${image('x')} | b |`].join(
      '\n',
    );
    const captionNth = (markdown, index, caption) =>
      changeNth(markdown, {id: a, index}, (raw, inTable) => withCaption(raw, caption, inTable));
    expect(captionNth(text, 0, 'one | [two]')).toBe(
      text.replace(`| ${image('x')}`, `| ${image('one \\| \\[two\\]')}`),
    );
    expect(captionNth(text, 1, 'none')).toBe(text);
    expect(captionNth(`${image('a \\] b')} ${image('b')}`, 1, '')).toBe(
      `${image('a \\] b')} ${image('')}`,
    );
  });

  test('a picture becomes a link and a link a picture, only where asked', () => {
    const show = (markdown, index, embed) =>
      changeNth(markdown, {id: a, index, link: embed}, (raw, inTable) =>
        withEmbed(raw, embed, 'My | talk.mp3', inTable),
      );
    const [player, link] = [`![Intro](/assets/${a})`, `[Intro](/assets/${a})`];
    const text = `${link} ${player} ${link} ${player}`;
    expect(show(text, 1, false)).toBe(`${link} ${player} ${link} ${link}`);
    expect(show(text, 1, true)).toBe(`${link} ${player} ${player} ${player}`);
    expect(show(text, 2, true)).toBe(text);
    // Without a caption the link takes the file's name.
    expect(show(`![](/assets/${a})`, 0, false)).toBe(`[My | talk.mp3](/assets/${a})`);
    expect(show(`| ![](/assets/${a}) |`, 0, false)).toBe(`| [My \\| talk.mp3](/assets/${a}) |`);
    // A pasted address is a link too, but not the one inside a picture or another link.
    const address = `https://vylk.test/assets/${a}`;
    expect(show(`![x](${address}) [${address}](${address}) ${address}.`, 1, true)).toBe(
      `![x](${address}) [${address}](${address}) ![](/assets/${a}).`,
    );
    expect(show(`<${address}>`, 0, true)).toBe(`![](/assets/${a})`);
  });

  test('a place shows a file by itself or through its definition, and not as other text', () => {
    const {showsFile} = globalThis.VylkAssetLinks;
    const at = (text, part) => ({start: text.indexOf(part), end: text.indexOf(part) + part.length});
    const direct = `See [x](/assets/${a}) and [x](/assets/${b})`;
    expect(showsFile(direct, at(direct, `[x](/assets/${a})`), a)).toBe(true);
    expect(showsFile(direct, at(direct, `[x](/assets/${b})`), a)).toBe(false);
    expect(showsFile(direct, at(direct, 'See'), a)).toBe(false);
    const defined = (to) => `![x][ref]\n\n[ref]: /assets/${to}`;
    expect(showsFile(defined(a), {start: 0, end: 9}, a)).toBe(true);
    expect(showsFile(defined(b), {start: 0, end: 9}, a)).toBe(false);
    const code = `\`![x](/assets/${a})\``;
    expect(showsFile(code, at(code, `![x](/assets/${a})`), a)).toBe(false);
  });
});
