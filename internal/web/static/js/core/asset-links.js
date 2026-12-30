(function (root) {
  'use strict';

  // IDs are 128 random bits in lowercase base32 (see internal/asset).
  const ID = '[a-z2-7]{26}';
  const idPattern = new RegExp(`^${ID}$`);
  const pathPattern = new RegExp(`^/assets/(${ID})$`);
  const referencePattern = new RegExp(`/assets/(${ID})(?![a-z2-7])`, 'g');

  // Every /assets/<id> in the text counts, in code blocks too: a missed reference could
  // let a file be deleted as unused, while an extra one only keeps a file longer.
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

  // Points this text's links to `from` at `to`; images of it take `alt` as their text.
  function repoint(markdown, from, to, alt) {
    if (!idPattern.test(from) || !idPattern.test(to)) return markdown;
    const image = new RegExp(`!\\[(?:\\\\.|[^\\]\\\\])*\\]\\(/assets/${from}\\)`, 'g');
    return String(markdown || '')
      .replace(image, () => `![${escapeLabel(alt)}](/assets/${to})`)
      .replace(new RegExp(`/assets/${from}(?![a-z2-7])`, 'g'), `/assets/${to}`);
  }

  // An image's Markdown with `caption` as its text. A table cell ends at a bare pipe.
  function withCaption(raw, caption, inTable = false) {
    const label = escapeLabel(caption);
    return raw.replace(
      /^!\[(?:\\.|[^\]\\])*\]/,
      () => `![${inTable ? label.replace(/\|/g, '\\|') : label}]`,
    );
  }

  // The text with its code blanked out, so every offset stays.
  function proseOf(markdown) {
    const blank = (code) => code.replace(/[^\n]/g, ' ');
    return markdown
      .replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)?(?: {0,3}\2|$(?![\s\S]))/gm, blank)
      .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, blank);
  }

  // An image's Markdown as a link, named `name` without a caption, or a link's as an image. A
  // link can be a bare address.
  function withEmbed(raw, embed, name, inTable = false) {
    if (embed) return raw.startsWith('[') ? `!${raw}` : `![](/assets/${assetIDsIn(raw)[0]})`;
    return (/^!\[\s*\]/.test(raw) ? withCaption(raw, name, inTable) : raw).slice(1);
  }

  // Changes the image of `id`, or with `link` the link to it, that is number `index` in this
  // text, not counting code.
  function changeNth(markdown, {id, index, link = false}, change) {
    if (!idPattern.test(id)) return markdown;
    const address = `/assets/${id}(?![a-z2-7])`;
    const target = new RegExp(
      [
        `!?\\[(?:\\\\.|[^\\]\\\\])*\\]\\([^()\\s]*${address}[^)]*\\)`,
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

  // Removes this text's images and links of `id`, keeping a link's text.
  function unlink(markdown, id) {
    if (!idPattern.test(id)) return markdown;
    const label = `\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(/assets/${id}\\)`;
    return String(markdown || '')
      .replace(new RegExp(`!${label}`, 'g'), '')
      .replace(new RegExp(label, 'g'), '$1');
  }

  // Points this text's links to `from` at the file `link` (from markdownFor) adds. An image
  // replaced by an image keeps its text; any other link takes the new file's name.
  function replaceWith(markdown, from, link) {
    const [to] = assetIDsIn(link);
    if (!idPattern.test(from) || !to) return markdown;
    const linked = new RegExp(`(!?)\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(/assets/${from}\\)`, 'g');
    return String(markdown || '')
      .replace(linked, (_, bang, label) =>
        bang && link.startsWith('!') ? `![${label}](/assets/${to})` : link,
      )
      .replace(new RegExp(`/assets/${from}(?![a-z2-7])`, 'g'), `/assets/${to}`);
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
    repoint,
    splitName,
    unlink,
    withCaption,
    withEmbed,
  });
})(typeof window !== 'undefined' ? window : globalThis);
