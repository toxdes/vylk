(function (root) {
  'use strict';

  // A note without its body: what the note list, tags, and links need. Summaries stay in
  // memory; bodies stay in the offline store and are read only to open or search a note.
  const SNIPPET_LENGTH = 180;
  // Characters an excerpt keeps before its match.
  const EXCERPT_LEAD = 40;

  // One body line as plain text; '' for blank and structural lines (fences, rules, table
  // separators).
  function plainLine(raw) {
    if (/^\s*(```|---|\|?\s*:?-{3,})/.test(raw)) return '';
    return raw
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]+/g, '')
      .replace(/^\||\|$/g, '')
      .replace(/\s*\|\s*/g, ' · ')
      .trim();
  }

  // Plain-text preview of the body: Markdown syntax removed, a heading repeating the title skipped.
  function snippet(content, title) {
    const parts = [];
    for (const raw of (content || '').slice(0, 1200).split('\n')) {
      const line = plainLine(raw);
      if (!line) continue;
      if (!parts.length && line.toLowerCase() === (title || '').trim().toLowerCase()) continue;
      parts.push(line);
      if (parts.join(' ').length >= SNIPPET_LENGTH) break;
    }
    return parts.join(' · ').slice(0, SNIPPET_LENGTH);
  }

  // The first body line holding a search term, cut to start near the match.
  function excerpt(content, terms) {
    for (const raw of (content || '').split('\n')) {
      const line = plainLine(raw);
      const lower = line.toLocaleLowerCase();
      const at = Math.min(
        ...terms.map((term) => lower.indexOf(term)).filter((index) => index !== -1),
      );
      if (!Number.isFinite(at)) continue;
      const start = Math.max(0, at - EXCERPT_LEAD);
      return `${start ? '…' : ''}${line.slice(start, start + SNIPPET_LENGTH)}`;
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
      snippet: snippet(note.content, note.title),
    };
  }

  function searchTerms(query) {
    return query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  }

  // Every term must appear somewhere in the title, tags, or body (when `content` is given).
  function matches(note, terms, content = '') {
    const text = [note.title, note.tags, content].join('\n').toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  }

  root.VylkNoteSummary = Object.freeze({excerpt, matches, searchTerms, snippet, summarize});
})(typeof window !== 'undefined' ? window : globalThis);
