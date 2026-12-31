(function (root) {
  'use strict';

  // Tag settings: each tag's colour and place in the dashboard tag bar, and tags no note
  // uses yet. The server keeps one row
  // per tag (/api/tag-settings), sealed in encrypted vaults. Reads stay synchronous: edits
  // apply in memory at once, wait in a queue, and flush in the background; a refresh from
  // the server re-applies queued edits on top, so offline changes survive.
  const PALETTE = [
    {id: 'red', label: 'Red'},
    {id: 'orange', label: 'Orange'},
    {id: 'brown', label: 'Brown'},
    {id: 'amber', label: 'Amber'},
    {id: 'yellow', label: 'Yellow'},
    {id: 'lime', label: 'Lime'},
    {id: 'green', label: 'Green'},
    {id: 'teal', label: 'Teal'},
    {id: 'cyan', label: 'Cyan'},
    {id: 'blue', label: 'Blue'},
    {id: 'indigo', label: 'Indigo'},
    {id: 'violet', label: 'Violet'},
    {id: 'plum', label: 'Plum'},
    {id: 'pink', label: 'Pink'},
    {id: 'crimson', label: 'Crimson'},
    {id: 'gray', label: 'Gray'},
  ];
  const IDS = new Set(PALETTE.map((color) => color.id));
  // Retired colours read as their nearest successor. Encrypted vaults keep colours sealed,
  // so the server cannot migrate them; every read goes through here instead.
  const RETIRED = {purple: 'violet'};

  function canonical(color) {
    return RETIRED[color] || color;
  }

  function canonicalRow(row) {
    return row.color in RETIRED ? {...row, color: canonical(row.color)} : row;
  }
  // New tags draw from the hues; gray stays a deliberate, neutral choice.
  const AUTO = PALETTE.map((color) => color.id).filter((id) => id !== 'gray');

  // Name-to-colour pairs from the pre-server browser storage; unknown colours are dropped.
  function parse(raw) {
    try {
      const value = JSON.parse(raw || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return Object.fromEntries(
        Object.entries(value)
          .map(([tag, color]) => [tag, canonical(color)])
          .filter(([tag, color]) => tag && IDS.has(color)),
      );
    } catch {
      return {};
    }
  }

  // Row ids are random and unrelated to the name, so they reveal nothing about the tag.
  function newID() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = root.crypto.getRandomValues(new Uint8Array(22));
    return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
  }

  /**
   * holdNew: whether tags that get a colour by themselves wait for flush({held: true}).
   * remote: {list(), put(id, {name, color, bar}, revision), remove(id, revision)}; revision 0
   *   creates. Errors carry `responseStatus` (409 = changed elsewhere).
   * cache: {read(), write(state)} for the offline copy; both may be async.
   * onChange: called after a load or refresh changes what is shown.
   */
  function create({holdNew = () => false, remote = null, cache = null, onChange = () => {}} = {}) {
    // Confirmed rows by id: {id, name, color, bar, revision}. `bar` is the tag's place in the
    // tag bar: undefined until the bar is arranged, 0 when hidden, ascending from 1 when shown.
    let rows = new Map();
    // Queued edits by id: {type: 'put', name, color, bar} or {type: 'delete'}.
    let pending = new Map();
    let flushing = null;
    let flushAgain = false;
    // The held edits that a manual sync asked to send.
    const released = new Set();
    // Colours of tags in a draft, which nothing keeps until the draft is saved.
    const picked = new Map();
    // With a server, nothing is assigned until the saved rows are known; a colour given
    // earlier would duplicate the tag's row and could replace its saved settings.
    let ready = !remote;

    function view() {
      const shown = new Map(rows);
      for (const [id, edit] of pending) {
        if (edit.type === 'delete') shown.delete(id);
        else
          shown.set(id, {
            id,
            name: edit.name,
            color: edit.color,
            bar: edit.bar,
            revision: rows.get(id)?.revision || 0,
          });
      }
      return shown;
    }

    function byName(name) {
      for (const row of view().values()) if (row.name === name) return row;
      return null;
    }

    function snapshot() {
      return {rows: [...rows.values()], pending: [...pending].map(([id, edit]) => ({id, ...edit}))};
    }

    function save() {
      if (!cache) return;
      Promise.resolve()
        .then(() => cache.write(snapshot()))
        .catch(() => {
          // A locked or unavailable offline store only costs the offline copy.
        });
    }

    function queue(id, edit) {
      pending.set(id, edit);
      save();
      void flush();
    }

    function get(tag) {
      return byName(tag)?.color || picked.get(tag) || null;
    }

    function names() {
      return [...view().values()].map((row) => row.name);
    }

    // `null` forgets the tag; unknown colours are ignored.
    function set(tag, color) {
      if (!tag || (color !== null && !IDS.has(color))) return;
      const row = byName(tag);
      if (color === null) {
        if (row) queue(row.id, {type: 'delete'});
        return;
      }
      queue(row ? row.id : newID(), {type: 'put', name: tag, color, bar: row?.bar});
    }

    // Tags shown in the bar, in order; null until the bar is first arranged.
    function bar() {
      const placed = [...view().values()].filter((row) => typeof row.bar === 'number');
      if (!placed.length) return null;
      return placed
        .filter((row) => row.bar > 0)
        .sort((left, right) => left.bar - right.bar || left.name.localeCompare(right.name))
        .map((row) => row.name);
    }

    // Shows exactly `shown` in the bar, in that order, and hides every other tag.
    function arrange(shown) {
      assign(shown);
      const places = new Map(shown.map((name, index) => [name, index + 1]));
      for (const row of view().values()) {
        const place = places.get(row.name) || 0;
        if (row.bar !== place)
          queue(row.id, {type: 'put', name: row.name, color: row.color, bar: place});
      }
    }

    // Picks a random hue among the least used for each uncoloured tag, so neighbours differ.
    function pick(tags) {
      if (!ready) return;
      for (const tag of tags) {
        if (!tag || get(tag)) continue;
        const uses = new Map(AUTO.map((id) => [id, 0]));
        for (const color of [...[...view().values()].map((row) => row.color), ...picked.values()])
          if (uses.has(color)) uses.set(color, uses.get(color) + 1);
        const least = Math.min(...uses.values());
        const pool = AUTO.filter((id) => uses.get(id) === least);
        picked.set(tag, pool[Math.floor(Math.random() * pool.length)]);
      }
    }

    // Gives each uncoloured tag of a saved note a colour, and keeps it.
    function assign(tags, {hold = holdNew()} = {}) {
      if (!ready) return false;
      const missing = [...new Set(tags)].filter((tag) => tag && !byName(tag));
      pick(missing);
      for (const name of missing) {
        const edit = {type: 'put', name, color: picked.get(name), bar: undefined};
        queue(newID(), hold ? {...edit, held: true} : edit);
        picked.delete(name);
      }
      return missing.length > 0;
    }

    // A rename moves the colour; a merge keeps the colour of the tag it merges into.
    function rename(from, to) {
      if (from === to) return;
      const source = byName(from);
      if (!source) return;
      if (byName(to)) queue(source.id, {type: 'delete'});
      else queue(source.id, {type: 'put', name: to, color: source.color, bar: source.bar});
    }

    // Rows sharing a name (two devices created one tag at once) collapse onto the lowest id.
    function dedupe() {
      const seen = new Map();
      for (const row of [...view().values()].sort((left, right) =>
        left.id.localeCompare(right.id),
      )) {
        if (seen.has(row.name)) pending.set(row.id, {type: 'delete'});
        else seen.set(row.name, row.id);
      }
    }

    function signature() {
      return JSON.stringify(
        [...view().values()].map((row) => [row.name, row.color, row.bar ?? null]).sort(),
      );
    }

    function apply(state) {
      rows = new Map((state?.rows || []).map((row) => [row.id, canonicalRow(row)]));
      pending = new Map(
        (state?.pending || []).map(({id, ...edit}) => [
          id,
          edit.type === 'put' ? canonicalRow(edit) : edit,
        ]),
      );
    }

    // Offline copy first so tags colour instantly, then the server.
    async function load() {
      if (cache) {
        try {
          const before = signature();
          const saved = await cache.read();
          apply(saved);
          if (saved) ready = true;
          if (signature() !== before) onChange();
        } catch {
          // No offline copy yet; the server refresh fills it.
        }
      }
      await refresh();
    }

    async function refresh() {
      if (!remote) return;
      let listed;
      const waiting = !ready;
      try {
        listed = await remote.list();
      } catch {
        // Offline with no saved copy: colour tags locally rather than not at all.
        ready = true;
        if (waiting) onChange();
        return;
      }
      ready = true;
      const before = signature();
      rows = new Map(listed.map((row) => [row.id, canonicalRow(row)]));
      dedupe();
      save();
      if (waiting || signature() !== before) onChange();
      void flush();
    }

    async function send(id, edit) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const revision = rows.get(id)?.revision || 0;
        try {
          if (edit.type === 'delete') {
            if (revision) await remote.remove(id, revision);
            rows.delete(id);
          } else {
            rows.set(
              id,
              canonicalRow(
                await remote.put(id, {name: edit.name, color: edit.color, bar: edit.bar}, revision),
              ),
            );
          }
          return true;
        } catch (error) {
          if (error?.responseStatus !== 409 || attempt) throw error;
          // Changed on another device: take its current revision; this edit then wins.
          const current = (await remote.list()).find((row) => row.id === id);
          if (current) rows.set(id, canonicalRow(current));
          else rows.delete(id);
        }
      }
      return false;
    }

    // Sends queued edits in order; network errors leave them queued for the next attempt.
    function flush({held = false} = {}) {
      if (!remote) return Promise.resolve();
      // Only what waits now: a tag added while these are sent is for the next request.
      if (held) for (const edit of pending.values()) released.add(edit);
      if (flushing) {
        flushAgain = true;
        return flushing;
      }
      flushing = (async () => {
        // Yield first: with nothing to send, this body would otherwise finish (and clear
        // `flushing`) before the assignment below stores it, leaving `flushing` set forever.
        await null;
        const waiting = () => [...pending].filter(([, edit]) => !edit.held || released.has(edit));
        try {
          do {
            flushAgain = false;
            for (const [id, edit] of waiting()) {
              await send(id, edit);
              if (pending.get(id) === edit) pending.delete(id);
              save();
            }
          } while (flushAgain || waiting().length);
        } catch {
          // Offline, locked, or rejected: keep the queue and try again later.
        } finally {
          flushing = null;
          released.clear();
        }
      })();
      return flushing;
    }

    // Seeds tags from the pre-server browser storage once.
    function adopt(legacy) {
      for (const [tag, color] of Object.entries(parse(legacy))) if (!byName(tag)) set(tag, color);
    }

    return {adopt, arrange, assign, bar, flush, get, load, names, pick, refresh, rename, set};
  }

  root.VylkTagColors = {PALETTE, create};
})(typeof window !== 'undefined' ? window : globalThis);
