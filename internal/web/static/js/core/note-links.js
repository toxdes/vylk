(function (root) {
  'use strict';

  // A link to a note is ordinary Markdown, `[any text](/<note id>)`, so a note can be renamed
  // without touching the links to it. Older notes hold `[[Title]]` links, which name a note by
  // its title.
  const pathPattern = /^\/([A-Za-z0-9_-]{1,64})$/;
  const pages = new Set(['preferences', 'licenses']);

  // The note ID of a same-origin /<note id> URL, or null.
  function noteIDFromURL(value, base = root.location?.href) {
    try {
      const url = new URL(value, base);
      if (base && url.origin !== new URL(base).origin) return null;
      const id = url.pathname.match(pathPattern)?.[1];
      return id && !pages.has(id) ? id : null;
    } catch (_) {
      return null;
    }
  }

  const normalizeTitle = (title) =>
    String(title || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLocaleLowerCase();

  // Each title's note, or null for a title that several notes share.
  function byTitle(notes) {
    const titles = new Map();
    for (const note of notes) {
      const title = normalizeTitle(note.title);
      if (title) titles.set(title, titles.has(title) ? null : note);
    }
    return titles;
  }

  // Each `[[Title]]` that names exactly one note, and the link that stands for it. Code, links
  // and escaped brackets keep their text.
  function titleLinks(source, notes) {
    const titles = byTitle(notes);
    const found = [];
    let offset = 0;
    for (const line of source.split('\n')) {
      const links = line.includes('[[') ? root.VylkMarkdownLinks.ranges(line) : [];
      for (const match of line.matchAll(/(?<![\\!])\[\[([^[\]\n]+)(?<!\\)\]\](?!\()/g)) {
        const start = match.index;
        const end = start + match[0].length;
        const note = titles.get(normalizeTitle(match[1].replace(/\\\|/g, '|')));
        if (!note || links.some((link) => link.start < end && link.end > start)) continue;
        const link = `[${match[1].trim()}](/${note.id})`;
        found.push({start: offset + start, end: offset + end, link});
      }
      offset += line.length + 1;
    }
    // The start and the end of each: a code span can begin or end within it.
    const literal = root.VylkPreviewMarkdown.literalAt(
      source,
      found.flatMap(({start, end}) => [start + 2, end - 2]),
    );
    return found.filter((_, index) => !literal[2 * index] && !literal[2 * index + 1]);
  }

  // `stored` as it shows with links in place of its titles, or null when it has no titles.
  // `links` says where each is in `shown`, and in `stored` before that.
  function adoption(stored, notes) {
    if (!stored.includes('[[')) return null;
    const links = [];
    let shown = '';
    let cursor = 0;
    for (const {start, end, link} of titleLinks(stored, notes)) {
      shown += stored.slice(cursor, start);
      links.push({
        from: start,
        title: stored.slice(start, end),
        link,
        start: shown.length,
        end: shown.length + link.length,
      });
      shown += link;
      cursor = end;
    }
    return {stored, shown: shown + stored.slice(cursor), links};
  }

  const adopt = (markdown, notes) => {
    const source = String(markdown || '');
    return adoption(source, notes)?.shown ?? source;
  };

  // `text` was edited from what `adopted` shows. A title that names another note by now, or
  // none or several, gets that link or its own text back.
  function readopt(text, adopted, notes) {
    const named = new Map(titleLinks(adopted.stored, notes).map((each) => [each.start, each.link]));
    const stale = adopted.links.filter(({from, link}) => named.get(from) !== link);
    if (!stale.length) return text;
    const moves = root.VylkZenText.moves(adopted.shown, text);
    // An edit on both sides of a link says nothing about it. It is still there when none of the
    // same links came or went.
    const placesOf = (source, part) => {
      const places = [];
      for (let at = source.indexOf(part); at >= 0; at = source.indexOf(part, at + part.length))
        places.push(at);
      return places;
    };
    const placeOf = (link) => {
      const kept = moves.range(link);
      if (kept) return kept;
      const [before, now] = [adopted.shown, text].map((source) => placesOf(source, link.link));
      const start = before.length === now.length ? now[before.indexOf(link.start)] : undefined;
      return start === undefined ? null : {start, end: start + link.link.length};
    };
    let next = '';
    let cursor = 0;
    for (const link of stale) {
      const at = placeOf(link);
      if (!at || at.start < cursor) continue;
      next += text.slice(cursor, at.start) + (named.get(link.from) ?? link.title);
      cursor = at.end;
    }
    return next + text.slice(cursor);
  }

  // The notes that the links of this text lead to, in order, as Preview reads them.
  const linkedNotes = (markdown) =>
    root.VylkPreviewMarkdown.linksIn(markdown)
      .filter(({type}) => type === 'link')
      .map(({href}) => noteIDFromURL(root.VylkAssetLinks.readEntities(href)));

  // `/` and a note ID, with the ways Markdown and HTML have to write them.
  function writtenAddress(id) {
    const chars = [...id].map((char) => {
      const code = char.charCodeAt(0);
      const hex = code
        .toString(16)
        .replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
      return `(?:\\\\?${char}|&#0*${code};|&#[xX]0*${hex};)`;
    });
    const slash = '(?:\\\\?/|&#0*47;|&#[xX]0*2[fF];|&sol;)';
    return new RegExp(`${slash}${chars.join('')}(?![\\w-])`, 'g');
  }

  // Points this text's links to the note `from` at the note `to`. The parser says which text is
  // the address of one: a mark put there shows up in a link. Null when that cannot be done to
  // each link, and to nothing else.
  function repoint(markdown, from, to) {
    const source = String(markdown || '');
    const before = linkedNotes(source);
    if (!before.includes(from)) return source;
    let mark = 'mark';
    while (source.includes(mark)) mark += 'x';
    const pattern = writtenAddress(from);
    let index = 0;
    const marked = new Set(linkedNotes(source.replace(pattern, () => `/${mark}-${index++}`)));
    index = 0;
    const next = source.replace(pattern, (written) =>
      marked.has(`${mark}-${index++}`) ? `/${to}` : written,
    );
    const after = linkedNotes(next);
    const done =
      after.length === before.length &&
      after.every((id, at) => id === (before[at] === from ? to : before[at]));
    return done ? next : null;
  }

  root.VylkNoteLinks = Object.freeze({
    adopt,
    adoption,
    readopt,
    normalizeTitle,
    noteIDFromURL,
    repoint,
  });
})(typeof window !== 'undefined' ? window : globalThis);
