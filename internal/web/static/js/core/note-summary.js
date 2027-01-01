(function (root) {
  'use strict';

  // A note without its body: what the note list, tags, and links need. Summaries stay in
  // memory; bodies stay in the offline store and are read only to open or search a note.
  const SNIPPET_LENGTH = 180;
  // Characters an excerpt keeps before its match.
  const EXCERPT_LEAD = 40;

  // One body line as plain text; '' for blank and structural lines (fences, rules, table
  // separators, collapsible tags, comment lines).
  function isDelimiterRow(raw) {
    return /[|:]/.test(raw) && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(raw);
  }

  // A table header is the pipe row directly above a delimiter row. Both rows
  // are syntax: a snippet starts with the table's first body cell.
  function isTableHeaderRow(lines, index) {
    const raw = lines[index] || '';
    return raw.includes('|') && isDelimiterRow(lines[index + 1] || '');
  }

  function plainLine(raw) {
    if (/^\s*<\/?details\b[^>]*>\s*$/i.test(raw)) return '';
    if (/^\s*<!--.*-->\s*$/.test(raw)) return '';
    if (/^\s*>?[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i.test(raw)) return '';
    // A table's delimiter row is syntax, never a snippet. Requiring a pipe or
    // colon keeps a plain `--` or `:` line as text.
    if (/[|:]/.test(raw) && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(raw)) return '';
    const summary = raw.match(/^\s*(?:<details\b[^>]*>\s*)?<summary\b[^>]*>(.*)<\/summary>\s*$/i);
    if (summary) raw = summary[1];
    if (/^\s*(```|---|\|?\s*:?-{3,})/.test(raw)) return '';
    return raw
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/[*_`~]+/g, '')
      .replace(/\\\|/g, '\u0000')
      .replace(/^\||\|$/g, '')
      .replace(/\s*\|\s*/g, ' · ')
      .replace(/\u0000/g, '|')
      .trim();
  }

  // A part cut from a string keeps the whole string in memory; joining its characters makes a
  // new one.
  const own = (text) => text.split('').join('');

  // Plain-text preview of the body: Markdown syntax removed, a heading repeating the title skipped.
  function snippet(content, title) {
    const parts = [];
    const lines = (content || '').slice(0, 1200).split('\n');
    for (const [index, raw] of lines.entries()) {
      if (isTableHeaderRow(lines, index)) continue;
      const line = plainLine(raw);
      if (!line) continue;
      if (!parts.length && line.toLowerCase() === (title || '').trim().toLowerCase()) continue;
      parts.push(line);
      if (parts.join(' ').length >= SNIPPET_LENGTH) break;
    }
    return own(parts.join(' · ').slice(0, SNIPPET_LENGTH));
  }

  // The first body line holding a search term, cut to start near the match.
  function excerpt(content, terms) {
    const lines = (content || '').split('\n');
    for (const [index, raw] of lines.entries()) {
      const source = raw.toLocaleLowerCase();
      if (!terms.some((term) => source.includes(term)) || isTableHeaderRow(lines, index)) continue;
      const line = plainLine(raw);
      const lower = line.toLocaleLowerCase();
      const at = Math.min(
        ...terms.map((term) => lower.indexOf(term)).filter((index) => index !== -1),
      );
      if (!Number.isFinite(at)) continue;
      const start = Math.max(0, at - EXCERPT_LEAD);
      return `${start ? '…' : ''}${own(line.slice(start, start + SNIPPET_LENGTH))}`;
    }
    return '';
  }

  function summarize(note) {
    return {
      id: note.id,
      title: note.title || '',
      tags: note.tags || '',
      created_at: note.created_at,
      updated_at: note.updated_at,
      revision: note.revision,
      pinned: Boolean(note.pinned),
      pin_order: note.pin_order,
      pending: Boolean(note.pending),
      deleted: Boolean(note.deleted),
      ...(note.sensitive && {sensitive: true}),
      snippet: note.sensitive ? '' : snippet(note.content, note.title),
    };
  }

  function searchTerms(query) {
    return query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  }

  // Every term must appear somewhere in the title, tags, or body (when `content` is given).
  function matches(note, terms, content = '') {
    if (note.sensitive) return false;
    const text = [note.title, note.tags, content].join('\n').toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  }

  function masked(note) {
    if (!note?.sensitive) return note;
    const {id, created_at, updated_at, revision, pinned, pin_order, pending, deleted} = note;
    return {
      id,
      created_at,
      updated_at,
      revision,
      pinned,
      pin_order,
      pending,
      deleted,
      sensitive: true,
      title: 'Sensitive note',
      tags: '',
      snippet: '',
    };
  }

  root.VylkNoteSummary = Object.freeze({masked, excerpt, matches, searchTerms, snippet, summarize});
})(typeof window !== 'undefined' ? window : globalThis);
