(function (root) {
  'use strict';

  // A note stores its tags as one comma-separated string, written the way the server
  // normalizes it; these rules keep that list valid.
  const SEPARATOR = ',';

  function split(tags) {
    return (tags || '')
      .split(',')
      .map((tag) => tag.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
  }

  function join(tags) {
    return tags.join(SEPARATOR);
  }

  function same(left, right) {
    return left.toLocaleLowerCase() === right.toLocaleLowerCase();
  }

  // Commas separate tags, so a single name cannot hold one.
  function parseName(raw) {
    const name = raw.trim().replace(/\s+/g, ' ');
    if (!name) return {error: 'Enter a tag name.'};
    if (name.includes(',')) return {error: 'Tag names can’t contain commas.'};
    return {name};
  }

  // Adds each comma-separated name in `raw`, taking an existing tag's spelling and
  // refusing repeats regardless of case. `duplicates` lists the tags already present.
  function add(tags, raw, known = []) {
    const next = [...tags];
    const duplicates = [];
    for (const name of split(raw)) {
      const spelled = known.find((tag) => same(tag, name)) || name;
      const present = next.find((tag) => same(tag, spelled));
      if (present) duplicates.push(present);
      else next.push(spelled);
    }
    return {tags: next, duplicates};
  }

  // Renames `from` to `to` in a tag string, or drops it when `to` is null; a merge
  // that would repeat a tag keeps its first place.
  function replace(tags, from, to) {
    const next = split(tags).flatMap((tag) => (tag !== from ? [tag] : to === null ? [] : [to]));
    return join(next.filter((tag, index) => next.findIndex((other) => same(other, tag)) === index));
  }

  function count(notes) {
    const counts = new Map();
    for (const note of notes)
      for (const tag of split(note.tags)) counts.set(tag, (counts.get(tag) || 0) + 1);
    return counts;
  }

  // Most used first, then by name.
  function rank(notes) {
    return [...count(notes)].sort(
      ([left, leftCount], [right, rightCount]) =>
        rightCount - leftCount || left.localeCompare(right),
    );
  }

  // Until the tag bar is arranged, it shows the most used tags.
  const DEFAULT_BAR = 5;

  // The tag bar's tags in order: `arranged` (from tag settings) or the most used of `ranked`.
  function bar(ranked, arranged) {
    return arranged || ranked.slice(0, DEFAULT_BAR).map(([tag]) => tag);
  }

  root.VylkTags = {add, bar, count, join, parseName, rank, replace, same, split};
})(typeof window !== 'undefined' ? window : globalThis);
