(function (root) {
  'use strict';

  // IDs are 128 random bits in lowercase base32 (see internal/asset).
  const ID = '[a-z2-7]{26}';
  const idPattern = new RegExp(`^${ID}$`);
  const pathPattern = new RegExp(`^/assets/(${ID})$`);
  const linkedPattern = new RegExp(`^(${ID})(?![a-z2-7])`);
  const ENTITIES = {sol: '/', bsol: '\\', period: '.', percnt: '%', tab: '\t', newline: '\n'};

  const charOf = (code, base) =>
    String.fromCodePoint(Math.min(Number.parseInt(code, base) || 0, 0x10ffff));

  // Text as a browser reads it in HTML, with what an address can be made of.
  const readEntities = (text) =>
    text.replace(
      /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(sol|bsol|period|percnt|tab|newline));/gi,
      (_, decimal, hex, name) =>
        name ? ENTITIES[name.toLowerCase()] : decimal ? charOf(decimal, 10) : charOf(hex, 16),
    );

  // Undoes, one after another, the ways Markdown, HTML and URLs have to write a character of an
  // address differently, such as `\/`, `&#47;` and `%2F` for a slash.
  function addressForms(text) {
    if (!/[&\\%]/.test(text)) return [text];
    const typed = readEntities(text);
    const plain = typed.replace(/\\([!-/:-@[-`{-~])/g, '$1');
    const read = plain.replace(/%([2-7][0-9a-f])/gi, (_, hex) => charOf(hex, 16));
    return [...new Set([text, typed, plain, read])];
  }

  // Every assets/<id> in the text counts, in code blocks too: a missed reference could
  // let a file be deleted as unused, while an extra one only keeps a file longer. The server
  // reads readable notes in the same way (asset.LinkedIDs).
  function assetIDsIn(markdown) {
    const ids = new Set();
    for (const form of addressForms(String(markdown || ''))) addLinkedIDs(form, ids);
    return [...ids].sort();
  }

  // Follows the folders of every address in one pass, as a browser does: it drops "." and
  // "folder/..", reads a backslash as a slash, and skips line breaks, which HTML allows.
  function addLinkedIDs(text, ids) {
    // For each open folder, whether its name ends in "assets".
    const folders = [];
    for (const part of text.split(/[\\/]/)) {
      const joined = part.replace(/[\t\n\r]/g, '');
      if (folders.at(-1))
        for (const name of [part, joined]) {
          const id = name.match(linkedPattern)?.[1];
          if (id) ids.add(id);
        }
      const dots = joined.length <= '%2e%2e'.length && joined.replace(/%2e/gi, '.');
      if (dots === '..') folders.pop();
      else if (dots !== '.') folders.push(joined.endsWith('assets'));
    }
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

  // A link with a file name for text shows as the file.
  const isFileName = (label) => /^\.(?=.*[a-z])[a-z0-9]{1,10}$/i.test(splitName(label).extension);

  const MAX_FORMER_BYTES = 1024;

  // The details of a file under its new name. A link's text that is a name the file has or had
  // follows the file; other words are the writer's own and stay. The server keeps the same list
  // for files that are not encrypted (`formerNames`).
  function renamed(meta, name) {
    const {former: earlier = [], ...rest} = meta;
    const former = [...earlier, meta.name].filter((each) => each !== name);
    const size = () => former.reduce((sum, each) => sum + new TextEncoder().encode(each).length, 0);
    // The first name goes last: most links were written with it.
    while (former.length && size() > MAX_FORMER_BYTES) former.splice(former.length > 1 ? 1 : 0, 1);
    return {...rest, name, ...(former.length && {former})};
  }

  const isNameOf = (label, meta) =>
    Boolean(meta) && (label === meta.name || Boolean(meta.former?.includes(label)));

  // The text of a link's or an image's Markdown and what follows it. The text can hold
  // brackets of its own.
  function partsOf(raw) {
    const start = raw.indexOf('[') + 1;
    let depth = 1;
    let end = start;
    while (end < raw.length && depth) {
      if (raw[end] === '\\') end++;
      else if (raw[end] === '[') depth++;
      else if (raw[end] === ']') depth--;
      end++;
    }
    return {label: raw.slice(start, end - 1), rest: raw.slice(end)};
  }

  // An image's Markdown with `caption` as its text. A table cell ends at a bare pipe.
  function withCaption(raw, caption, inTable = false) {
    const label = escapeLabel(caption);
    return `![${inTable ? label.replace(/\|/g, '\\|') : label}]${partsOf(raw).rest}`;
  }

  // An image's Markdown as a link, named `name` without a caption, or a link's as an image. A
  // link can be a bare address.
  function withEmbed(raw, embed, name, inTable = false) {
    if (embed) return raw.startsWith('[') ? `!${raw}` : `![](/assets/${assetIDsIn(raw)[0]})`;
    return (/^!\[\s*\]/.test(raw) ? withCaption(raw, name, inTable) : raw).slice(1);
  }

  // Which images of `id`, or with `link` links to it, Preview shows for this text, in order.
  const shownIn = (markdown, id, link) =>
    root.VylkPreviewMarkdown.linksIn(markdown).filter(
      ({type, href}) =>
        type === (link ? 'link' : 'image') && assetIDFromURL(readEntities(href)) === id,
    );

  // The same with a mark of its own in the place of the text from `start` to `end`. `sign` is
  // the text of that mark.
  function shownWithMark(markdown, {start, end}, id, link) {
    let mark = 0xe000;
    while (markdown.includes(String.fromCharCode(mark))) mark++;
    const sign = String.fromCharCode(mark);
    const probe = `${link ? '' : '!'}[${sign}](/assets/${id})`;
    return {sign, shown: shownIn(markdown.slice(0, start) + probe + markdown.slice(end), id, link)};
  }

  // Whether the text at `place` shows the file `id`, by itself or through a definition.
  function showsFile(markdown, place, id) {
    const link = markdown[place.start] !== '!';
    const {sign, shown} = shownWithMark(markdown, place, id, link);
    return (
      shown.some(({text}) => text === sign) && shown.length === shownIn(markdown, id, link).length
    );
  }

  // Where number `index` of them is written, or null when that cannot be told for certain.
  // `count` is how many the reader sees. The parser confirms the place: with something else
  // put there, that one alone is different.
  function placeOf(markdown, {id, index, link = false, count = null}) {
    if (!idPattern.test(id) || !markdown) return null;
    const shown = shownIn(markdown, id, link);
    if (!shown[index] || (count !== null && count !== shown.length)) return null;
    const {raw} = shown[index];
    const places = [];
    for (const text of new Set([raw, raw.replace(/\|/g, '\\|')]))
      for (let at = markdown.indexOf(text); at >= 0; at = markdown.indexOf(text, at + 1))
        places.push({start: at, end: at + text.length});
    // The likely one first: the same text can also stand in code or in a longer link.
    const likely = shown.slice(0, index).filter((other) => other.raw === raw).length;
    places.unshift(...places.splice(likely, 1));
    for (const {start, end} of places) {
      const {sign, shown: probed} = shownWithMark(markdown, {start, end}, id, link);
      const alone =
        probed.length === shown.length &&
        probed.every((one, at) => (at === index ? one.text === sign : one.raw === shown[at].raw));
      if (!alone) continue;
      const line = markdown.lastIndexOf('\n', start - 1) + 1;
      return {start, end, inTable: /^[ \t]*\|/.test(markdown.slice(line, start))};
    }
    return null;
  }

  // An image's or a link's Markdown with its address in it, for one that names it elsewhere in
  // the note.
  function withAddress(raw, id) {
    const bang = raw.startsWith('!') ? '!' : '';
    const {label, rest} = partsOf(raw);
    return rest.startsWith('(') || !raw.startsWith(`${bang}[`)
      ? raw
      : `${bang}[${label}](/assets/${id})`;
  }

  // Changes the image or link at `place`, from `placeOf`.
  function changeAt(markdown, {start, end, inTable}, id, change) {
    const raw = withAddress(markdown.slice(start, end), id);
    return markdown.slice(0, start) + change(raw, inTable) + markdown.slice(end);
  }

  function changeNth(markdown, which, change) {
    const place = placeOf(markdown, which);
    return place ? changeAt(markdown, place, which.id, change) : markdown;
  }

  // What stays of an image's or a link's Markdown without its file: a link's text.
  const withoutFile = (raw) => (raw.startsWith('[') ? partsOf(raw).label : '');

  // An image's or a link's Markdown for the file that takes the place of its own, as `link`
  // (from markdownFor) adds it. An image replaced by an image keeps its text; any other takes
  // the new file's name.
  function withFile(raw, link) {
    if (!raw.startsWith('!') || !link.startsWith('!')) return link;
    const {label, rest} = partsOf(raw);
    return `![${label}]${rest.replace(/\((?:<[^>]*>|[^\s)]*)/, `(/assets/${assetIDsIn(link)[0]}`)}`;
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
    changeAt,
    changeNth,
    captionOf,
    escapeLabel,
    isFileName,
    isNameOf,
    newID,
    assetIDsIn,
    markdownFor,
    placeOf,
    readEntities,
    renamed,
    showsFile,
    splitName,
    withCaption,
    withEmbed,
    withFile,
    withoutFile,
  });
})(typeof window !== 'undefined' ? window : globalThis);
