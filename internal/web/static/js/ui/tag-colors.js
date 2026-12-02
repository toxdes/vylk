(function (root) {
  'use strict';

  // Tag settings: each tag's colour, and tags no note uses yet. The server keeps one row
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
   * remote: {list(), put(id, {name, color}, revision), remove(id, revision)}; revision 0
   *   creates. Errors carry `responseStatus` (409 = changed elsewhere).
   * cache: {read(), write(state)} for the offline copy; both may be async.
   * onChange: called after a load or refresh changes what is shown.
   */
  function create({random = Math.random, remote = null, cache = null, onChange = () => {}} = {}) {
    // Confirmed rows by id: {id, name, color, revision}.
    let rows = new Map();
    // Queued edits by id: {type: 'put', name, color} or {type: 'delete'}.
    let pending = new Map();
    let flushing = null;
    let flushAgain = false;

    function view() {
      const shown = new Map(rows);
      for (const [id, edit] of pending) {
        if (edit.type === 'delete') shown.delete(id);
        else
          shown.set(id, {
            id,
            name: edit.name,
            color: edit.color,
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
      return byName(tag)?.color || null;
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
      queue(row ? row.id : newID(), {type: 'put', name: tag, color});
    }

    // Gives each uncoloured tag a random hue among the least used, so neighbours differ.
    function assign(tags) {
      const missing = [...new Set(tags)].filter((tag) => tag && !byName(tag));
      if (!missing.length) return false;
      for (const tag of missing) {
        const uses = new Map(AUTO.map((id) => [id, 0]));
        for (const row of view().values())
          if (uses.has(row.color)) uses.set(row.color, uses.get(row.color) + 1);
        const least = Math.min(...uses.values());
        const pool = AUTO.filter((id) => uses.get(id) === least);
        set(tag, pool[Math.floor(random() * pool.length)]);
      }
      return true;
    }

    // A rename moves the colour; a merge keeps the colour of the tag it merges into.
    function rename(from, to) {
      if (from === to) return;
      const source = byName(from);
      if (!source) return;
      if (byName(to)) queue(source.id, {type: 'delete'});
      else queue(source.id, {type: 'put', name: to, color: source.color});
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
      return JSON.stringify([...view().values()].map((row) => [row.name, row.color]).sort());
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
          apply(await cache.read());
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
      try {
        listed = await remote.list();
      } catch {
        return;
      }
      const before = signature();
      rows = new Map(listed.map((row) => [row.id, canonicalRow(row)]));
      dedupe();
      save();
      if (signature() !== before) onChange();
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
              canonicalRow(await remote.put(id, {name: edit.name, color: edit.color}, revision)),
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
    function flush() {
      if (!remote) return Promise.resolve();
      if (flushing) {
        flushAgain = true;
        return flushing;
      }
      flushing = (async () => {
        // Yield first: with nothing to send, this body would otherwise finish (and clear
        // `flushing`) before the assignment below stores it, leaving `flushing` set forever.
        await null;
        try {
          do {
            flushAgain = false;
            for (const [id, edit] of [...pending]) {
              await send(id, edit);
              if (pending.get(id) === edit) pending.delete(id);
              save();
            }
          } while (flushAgain || pending.size);
        } catch {
          // Offline, locked, or rejected: keep the queue and try again later.
        } finally {
          flushing = null;
        }
      })();
      return flushing;
    }

    // Queues every tag for upload again, e.g. after the vault switched to encryption and
    // the server dropped its plaintext copies.
    function reupload() {
      for (const row of view().values())
        pending.set(row.id, {type: 'put', name: row.name, color: row.color});
      rows = new Map();
      save();
      return flush();
    }

    // Seeds tags from the pre-server browser storage once.
    function adopt(legacy) {
      for (const [tag, color] of Object.entries(parse(legacy))) if (!byName(tag)) set(tag, color);
    }

    return {adopt, assign, flush, get, load, names, refresh, rename, reupload, set};
  }

  root.VylkTagColors = {PALETTE, create, parse};
})(typeof window !== 'undefined' ? window : globalThis);
