import {describe, expect, test} from 'vitest';
import '../internal/web/static/js/core/asset-links.js';

const {
  assetIDFromURL,
  assetIDsIn,
  breaksAround,
  changeNth,
  isFileName,
  markdownFor,
  repoint,
  splitName,
  unlink,
  withCaption,
  withEmbed,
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

  test('an edited image replaces every link to the old file, with the new text', () => {
    const c = 'ef3dkq7mzx2vlp5r6yfh4wncte';
    const markdown = [
      `![old \\] text](/assets/${a}) and ![other](/assets/${b})`,
      `[download](/assets/${a}) /assets/${a}x`,
      `![again](/assets/${a})`,
    ].join('\n');
    expect(repoint(markdown, a, c, 'Sunset $& [pier]')).toBe(
      [
        `![Sunset $& \\[pier\\]](/assets/${c}) and ![other](/assets/${b})`,
        `[download](/assets/${c}) /assets/${a}x`,
        `![Sunset $& \\[pier\\]](/assets/${c})`,
      ].join('\n'),
    );
    expect(repoint(markdown, a, 'nope', 'x')).toBe(markdown);
  });

  test('removing a file drops its images and keeps the text of its links', () => {
    const markdown = [
      `Before ![cat \\] pic](/assets/${a}) after ![other](/assets/${b})`,
      `[the $1 report](/assets/${a}) /assets/${a}x`,
    ].join('\n');
    expect(unlink(markdown, a)).toBe(
      [`Before  after ![other](/assets/${b})`, `the $1 report /assets/${a}x`].join('\n'),
    );
    expect(unlink(markdown, 'nope')).toBe(markdown);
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
});
