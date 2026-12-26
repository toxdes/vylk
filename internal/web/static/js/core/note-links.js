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

  function markdownFor(text, id) {
    return `[${root.VylkAssetLinks.escapeLabel(text)}](/${id})`;
  }

  // Each title's note, or null for a title that several notes share.
  function byTitle(notes) {
    const titles = new Map();
    for (const note of notes) {
      const title = normalizeTitle(note.title);
      if (title) titles.set(title, titles.has(title) ? null : note);
    }
    return titles;
  }

  // Rewrites each `[[Title]]` that names exactly one note as a link to it. Code, links and
  // escaped brackets keep their text.
  function adopt(markdown, notes) {
    const source = String(markdown || '');
    if (!source.includes('[[')) return source;
    const titles = byTitle(notes);
    const lines = source.split('\n');
    const prose = root.VylkAssetLinks.proseOf(source).split('\n');
    for (const [index, line] of prose.entries()) {
      if (!line.includes('[[')) continue;
      const links = root.VylkMarkdownLinks.ranges(line);
      let next = '';
      let cursor = 0;
      for (const match of line.matchAll(/(?<![\\!])\[\[([^[\]\n]+)(?<!\\)\]\](?!\()/g)) {
        const start = match.index;
        const end = start + match[0].length;
        const note = titles.get(normalizeTitle(match[1].replace(/\\\|/g, '|')));
        if (!note || links.some((link) => link.start < end && link.end > start)) continue;
        next += `${lines[index].slice(cursor, start)}[${match[1].trim()}](/${note.id})`;
        cursor = end;
      }
      if (cursor) lines[index] = next + lines[index].slice(cursor);
    }
    return lines.join('\n');
  }

  // Points this text's links to the note `from` at the note `to`.
  function repoint(markdown, from, to) {
    const source = String(markdown || '');
    let next = '';
    let cursor = 0;
    for (const match of root.VylkAssetLinks.proseOf(source).matchAll(
      /\]\(<?\/([\w-]{1,64})(?=[)>\s])/g,
    )) {
      if (match[1] !== from) continue;
      const end = match.index + match[0].length;
      next += source.slice(cursor, end - from.length) + to;
      cursor = end;
    }
    return next + source.slice(cursor);
  }

  root.VylkNoteLinks = Object.freeze({
    adopt,
    markdownFor,
    normalizeTitle,
    noteIDFromURL,
    repoint,
  });
})(typeof window !== 'undefined' ? window : globalThis);
