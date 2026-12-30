(function (root) {
  'use strict';

  // IDs are 128 random bits in lowercase base32 (see internal/asset).
  const ID = '[a-z2-7]{26}';
  const idPattern = new RegExp(`^${ID}$`);
  const pathPattern = new RegExp(`^/assets/(${ID})$`);
  // An address can leave out the leading slash.
  const referencePattern = new RegExp(`assets/(${ID})(?![a-z2-7])`, 'g');

  // Every assets/<id> in the text counts, in code blocks too: a missed reference could
  // let a file be deleted as unused, while an extra one only keeps a file longer. The server
  // reads readable notes in the same way (asset.LinkedIDs).
  function assetIDsIn(markdown) {
    const ids = new Set();
    for (const match of String(markdown || '').matchAll(referencePattern)) ids.add(match[1]);
    return [...ids].sort();
  }

  // The asset ID of a same-origin /assets/<id> URL, or null.
  function assetIDFromURL(value, base = root.location?.href) {
    try {
      const url = new URL(value, base);
      if (base && url.origin !== new URL(base).origin) return null;
      return url.pathname.match(pathPattern)?.[1] || null;
    } catch (_) {
      return null;
    }
  }

  function escapeLabel(text) {
    return String(text || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/[\\[\]]/g, '\\$&')
      .trim();
  }

  const mediaName =
    /\.(?:avif|bmp|gif|heic|jpe?g|png|svg|tiff?|webp|aac|flac|m4a|mp3|og[ag]|opus|wav|weba|m4v|mov|mp4|ogv|webm)$/i;

  // The caption an image's text gives it. A file's own name is no caption.
  function captionOf(label) {
    const caption = String(label || '').trim();
    return mediaName.test(caption) ? '' : caption;
  }

  // A file's name without its extension, and the extension, which a rename keeps (see
  // notesync.NameExtension).
  function splitName(name) {
    const text = String(name || '').trim();
    const [, stem = text, extension = ''] = /^(.+)(\.[^.\s]+)$/s.exec(text) || [];
    return {stem, extension};
  }

  // A link's text that is a file name follows the file when it is renamed; other words are the
  // writer's own and stay.
  const isFileName = (label) => /^\.(?=.*[a-z])[a-z0-9]{1,10}$/i.test(splitName(label).extension);

  // An image's Markdown with `caption` as its text. A table cell ends at a bare pipe.
  function withCaption(raw, caption, inTable = false) {
    const label = escapeLabel(caption);
    return raw.replace(
      /^!\[(?:\\.|[^\]\\])*\]/,
      () => `![${inTable ? label.replace(/\|/g, '\\|') : label}]`,
    );
  }

  const blank = (code) => code.replace(/[^\n]/g, ' ');
  const listMark = /^(?:[-+*]|\d{1,9}[.)])(?=\s|$)/;
  const rule = /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/;

  // It can go on to the next line, but not into another block.
  const codeSpan =
    /(?<![\\`])(`+)(?!`)(?:(?!\n[ \t]*(?:\n|[-+*#>|]|\d+[.)]))[\s\S])*?(?<!`)\1(?!`)/g;

  // The column where a line's text starts, counted from `column`. A tab ends at the next
  // multiple of four.
  function inset(text, column = 0) {
    let width = column;
    for (const char of text.match(/^[ \t]*/)[0]) width += char === '\t' ? 4 - (width % 4) : 1;
    return width;
  }

  // The text with its code blanked out, so every offset stays: code in fences, code set in by
  // four spaces, and code within a line.
  function proseOf(markdown) {
    let quotes = 0;
    // The columns where the text of the open list items starts.
    let items = [];
    let fence = null;
    // Whether the line above is text, which a line that is set in goes on.
    let inText = false;
    const lines = markdown.split('\n').map((line) => {
      // In a fence, further quote marks are code.
      const marks = new RegExp(`^(?: {0,3}> ?){0,${fence ? quotes : ''}}`);
      const [frame] = line.match(marks);
      const depth = frame.split('>').length - 1;
      if (depth !== quotes) {
        fence = null;
        items = [];
        inText &&= depth < quotes;
      }
      quotes = depth;
      let text = line.slice(frame.length);
      let column = inset(text);
      if (!text.trim()) {
        inText = false;
        return line;
      }
      if (fence && column >= fence.column) {
        const end = text.trim();
        const closes = column < fence.column + 4 && end.length >= fence.mark.length;
        if (closes && !end.replaceAll(fence.mark[0], '')) fence = null;
        return blank(line);
      }
      fence = null;
      items = items.filter((item) => item <= column);
      const isCode = () => column >= (items.at(-1) || 0) + 4;
      if (isCode()) return inText ? line : blank(line);
      text = text.trimStart();
      while (listMark.test(text) && !rule.test(text)) {
        const {length} = text.match(listMark)[0];
        const after = text.slice(length);
        const start = column + length;
        text = after.trimStart();
        column = inset(after, start);
        inText = false;
        items.push(text && column <= start + 4 ? column : start + 1);
        if (text && isCode()) return line.slice(0, -text.length) + blank(text);
      }
      const mark = text.match(/^(?:`{3,}(?=[^`]*$)|~{3,})/)?.[0];
      if (mark) {
        fence = {mark, column: items.at(-1) || 0};
        inText = false;
        return blank(line);
      }
      inText = Boolean(text) && !rule.test(text) && !/^(?:#{1,6}(?:\s|$)|=+\s*$)/.test(text);
      return line;
    });
    return lines.join('\n').replace(codeSpan, blank);
  }

  // An image's Markdown as a link, named `name` without a caption, or a link's as an image. A
  // link can be a bare address.
  function withEmbed(raw, embed, name, inTable = false) {
    if (embed) return raw.startsWith('[') ? `!${raw}` : `![](/assets/${assetIDsIn(raw)[0]})`;
    return (/^!\[\s*\]/.test(raw) ? withCaption(raw, name, inTable) : raw).slice(1);
  }

  // A link or an image with an address, as a pattern. Its text holds no other link.
  const linkTo = (address) => `!?\\[(?:\\\\.|[^[\\]\\\\])*\\]\\([^()\\s]*${address}[^)]*\\)`;

  // Changes the image of `id`, or with `link` the link to it, that is number `index` in this
  // text, not counting code.
  function changeNth(markdown, {id, index, link = false}, change) {
    if (!idPattern.test(id)) return markdown;
    const address = `assets/${id}(?![a-z2-7])`;
    const target = new RegExp(
      [
        linkTo(address),
        `<https?://[^\\s<>]*${address}>`,
        `https?://[^\\s<>()[\\]]*${address}`,
      ].join('|'),
      'g',
    );
    const match = [...proseOf(markdown).matchAll(target)].filter(
      ([raw]) => raw.startsWith('!') !== link,
    )[index];
    if (!match) return markdown;
    const from = match.index;
    const end = from + match[0].length;
    const line = markdown.lastIndexOf('\n', from - 1) + 1;
    const inTable = /^[ \t]*\|/.test(markdown.slice(line, from));
    return (
      markdown.slice(0, from) + change(markdown.slice(from, end), inTable) + markdown.slice(end)
    );
  }

  // What stays of an image's or a link's Markdown without its file: a link's text.
  const withoutFile = (raw) => raw.match(/^\[((?:\\.|[^\]\\])*)\]/)?.[1] || '';

  // Points this text's links to `from` at the file `link` (from markdownFor) adds, except in
  // code. An image replaced by an image keeps its text; any other link takes the new file's
  // name.
  function replaceWith(markdown, from, link) {
    const [to] = assetIDsIn(link);
    if (!idPattern.test(from) || !to) return markdown;
    const source = String(markdown || '');
    const address = `assets/${from}(?![a-z2-7])`;
    let next = '';
    let cursor = 0;
    for (const {0: found, index} of proseOf(source).matchAll(
      new RegExp(`${linkTo(address)}|${address}`, 'g'),
    )) {
      const raw = source.slice(index, index + found.length);
      const keeps = !raw.startsWith('[') && (!raw.startsWith('!') || link.startsWith('!'));
      next += source.slice(cursor, index) + (keeps ? raw.replace(from, to) : link);
      cursor = index + raw.length;
    }
    return next + source.slice(cursor);
  }

  // Images, videos and audio embed; any other file links, which renders as a file chip.
  function markdownFor({id, name, embed}) {
    const label = escapeLabel(name) || (embed ? '' : 'file');
    return `${embed ? '!' : ''}[${label}](/assets/${id})`;
  }

  // The line breaks before and after files inserted from `start` to `end`, so that a file does
  // not join the line of one right beside it. A table row stays one line.
  function breaksAround(markdown, start, end) {
    const line = markdown.lastIndexOf('\n', start - 1) + 1;
    if (/^[ \t]*\|/.test(markdown.slice(line))) return ['', ''];
    const rest = markdown.slice(end);
    const target = `\\]\\(/assets/${ID}\\)`;
    // The caret after a file can also stand at the end of its text, before the address.
    const follows =
      new RegExp(`${target}[ \\t]*$`).test(markdown.slice(line, start)) ||
      new RegExp(`^${target}`).test(rest);
    const precedes = new RegExp(`^[ \\t]*!?\\[(?:\\\\.|[^\\]\\\\\\n])*${target}`).test(rest);
    return [follows ? '\n' : '', precedes ? '\n' : ''];
  }

  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';

  // 128 random bits as 26 base32 characters; the last character carries 3 bits.
  function newID(crypto = root.crypto) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let bits = 0;
    let value = 0;
    let id = '';
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        id += alphabet[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    return id + alphabet[(value << (5 - bits)) & 31];
  }

  root.VylkAssetLinks = Object.freeze({
    assetIDFromURL,
    breaksAround,
    changeNth,
    captionOf,
    escapeLabel,
    isFileName,
    newID,
    assetIDsIn,
    markdownFor,
    proseOf,
    replaceWith,
    splitName,
    withCaption,
    withEmbed,
    withoutFile,
  });
})(typeof window !== 'undefined' ? window : globalThis);
