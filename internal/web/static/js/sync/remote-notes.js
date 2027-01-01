(function (global) {
  'use strict';

  const BATCHES_AT_ONCE = 4;
  const NOTES_COMING = 'notesComing';

  function create({
    api,
    crypto = global.crypto,
    getAllNoteSummaries,
    getCurrentNoteID,
    getOfflineState,
    handleServerIdentity,
    handleActiveDeletion,
    isDirty,
    onActiveChange = () => {},
    onPartial = () => {},
    prepareNote = async () => {},
    requestValue,
    setOfflineState,
    updateOpenNote,
    withOfflineStore,
  }) {
    const downloadBatchSize = 25;

    function isCurrentDirty(noteID) {
      return getCurrentNoteID() === noteID && isDirty();
    }

    async function guardsIn(stores) {
      const [keys, guarded] = await Promise.all([
        requestValue(stores.state.getAllKeys()),
        global.VylkIndexedDB.uniqueKeys(stores.queue.index('note_id')),
      ]);
      const conflicts = keys.filter(
        (key) => key.startsWith('unresolvedConflict:') || key.startsWith('rejectedSync:'),
      );
      await Promise.all(
        conflicts.map(async (key) => {
          const record = await requestValue(stores.state.get(key));
          guarded.add(record?.value?.note_id || key.slice(key.indexOf(':') + 1));
        }),
      );
      return guarded;
    }

    function loadGuards() {
      return withOfflineStore(['queue', 'state'], 'readonly', guardsIn);
    }

    function localRevisions(ids) {
      return withOfflineStore(['notes'], 'readonly', async (stores) => {
        const notes = await Promise.all(ids.map((id) => requestValue(stores.note_meta.get(id))));
        return new Map(notes.filter((n) => n && !n.deleted).map((n) => [n.id, n.revision]));
      });
    }

    async function download(noteIDs) {
      if (!noteIDs.length) return new Map();
      const notes = new Map();
      for (let index = 0; index < noteIDs.length; index += downloadBatchSize) {
        const batch = noteIDs.slice(index, index + downloadBatchSize);
        const response = await api(`/api/sync/notes?ids=${encodeURIComponent(batch.join(','))}`, {
          syncRequest: true,
        });
        if (!response || !Array.isArray(response.notes) || !Array.isArray(response.missing))
          throw new Error('could not download changed notes');
        response.notes.forEach((note) => {
          if (batch.includes(note.id)) notes.set(note.id, note);
        });
        response.missing.forEach((id) => {
          if (batch.includes(id)) notes.set(id, null);
        });
      }
      return notes;
    }

    // Until the last part is stored, a note this device does not have may still come.
    const expectParts = () => setOfflineState(NOTES_COMING, true);

    async function apply(downloaded, remoteIDs, sequence, instanceID, complete) {
      const current = getCurrentNoteID();
      if (current && (downloaded.has(current) || (remoteIDs && !remoteIDs.has(current))))
        onActiveChange(downloaded.get(current) ?? null);
      const changed = new Set();
      let active;
      await withOfflineStore(['notes', 'queue', 'state'], 'readwrite', async (stores) => {
        const guarded = await guardsIn(stores);
        const updates = new Map(downloaded);
        if (remoteIDs) {
          const keys = await requestValue(stores.notes.getAllKeys());
          for (const id of keys) if (!remoteIDs.has(id)) updates.set(id, null);
        }
        for (const [id, remote] of updates) {
          if (guarded.has(id) || isCurrentDirty(id)) continue;
          const local = await requestValue(stores.notes.get(id));
          if (local?.pending || isCurrentDirty(id)) continue;
          const next = remote
            ? {
                ...local,
                ...remote,
                sensitive: Boolean(remote.sensitive),
                pending: false,
                base_revision: null,
                base_content: null,
                base_title: null,
                base_tags: null,
              }
            : null;
          if (next) await requestValue(stores.notes.put(next));
          else await requestValue(stores.notes.delete(id));
          changed.add(id);
          if (getCurrentNoteID() === id) active = {id, next};
        }
        if (sequence !== null)
          await requestValue(stores.state.put({key: 'syncSequence', value: sequence}));
        if (complete) await requestValue(stores.state.delete(NOTES_COMING));
        if (
          instanceID &&
          (await requestValue(stores.state.get('serverInstanceID')))?.value === instanceID
        )
          await requestValue(stores.state.delete('serverReconciliationRequired'));
      });
      const shown = () => active && active.id === getCurrentNoteID() && !isDirty();
      if (shown() && active.next) await prepareNote(active.next);
      if (shown()) {
        if (active.next) updateOpenNote(active.next);
        else await handleActiveDeletion();
      }
      return changed;
    }

    function applyChangePage(changes, downloaded, sequence, complete = false) {
      const updates = new Map();
      for (const change of changes) {
        if (change.deleted) updates.set(change.note_id, null);
        else if (downloaded.has(change.note_id))
          updates.set(change.note_id, downloaded.get(change.note_id));
      }
      return apply(updates, null, sequence, null, complete);
    }

    function applySnapshot(notes, ids, sequence = null, instanceID = null) {
      return apply(notes, ids, sequence, instanceID, true);
    }

    // Names this device's copies as the server names its own; null where the browser has no
    // cryptography, as over plain HTTP.
    async function digest(revisions) {
      if (!crypto?.subtle) return null;
      const lines = [...revisions]
        .filter(([, revision]) => revision)
        .sort(([a], [b]) => (a < b ? -1 : 1));
      const text = lines.map(([id, revision]) => `${id}:${revision}\n`).join('');
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }

    async function reconcile(sequence = null, instanceID = null) {
      const locals = sequence === null ? await getAllNoteSummaries() : [];
      const revisions = new Map(locals.filter((n) => !n.deleted).map((n) => [n.id, n.revision]));
      const known = sequence === null ? await digest(revisions) : null;
      const summaries = await api('/api/notes', {
        syncRequest: true,
        ...(known ? {headers: {'If-None-Match': `"${known}"`}} : {}),
      });
      if (summaries === null) return new Set();
      if (!Array.isArray(summaries)) throw new Error('could not reconcile local notes');
      const guards = await loadGuards();
      const ids = new Set(summaries.map((note) => note.id));
      const wanted = summaries
        .filter(
          (note) =>
            !guards.has(note.id) &&
            (!revisions.has(note.id) || revisions.get(note.id) !== note.revision),
        )
        .map((note) => note.id);
      // Each batch is stored as it arrives, newest notes first, so the list need not wait for
      // the last one. The cursor is saved only at the end.
      const changed = new Set();
      const batches = [];
      for (let index = 0; index < wanted.length; index += downloadBatchSize)
        batches.push(wanted.slice(index, index + downloadBatchSize));
      if (batches.length > 1) await expectParts();
      const coming = [];
      for (let index = 0; index < batches.length; index++) {
        // The next few are on their way while this one is stored.
        while (coming.length < Math.min(index + BATCHES_AT_ONCE, batches.length)) {
          const loading = download(batches[coming.length]);
          loading.catch(() => {});
          coming.push(loading);
        }
        const batch = batches[index];
        const notes = await coming[index];
        coming[index] = null;
        for (const id of batch)
          if (!notes.get(id)) throw new Error('could not download reconciled note');
        for (const id of await apply(notes, null, null)) changed.add(id);
        onPartial();
      }
      for (const id of await applySnapshot(new Map(), ids, sequence, instanceID)) changed.add(id);
      return changed;
    }

    // `sent` is what a push just stored.
    async function pull(sent = null) {
      let since = Number((await getOfflineState('syncSequence')) || 0);
      let changed = false;
      if (sent?.complete && sent.from === since) {
        await setOfflineState('syncSequence', sent.to);
        return {changed};
      }
      for (;;) {
        const page = await api(`/api/sync?since=${since}&limit=100`, {syncRequest: true});
        if (!page) throw new Error('could not fetch sync changes');
        const replaced = await handleServerIdentity(page.instance_id);
        if (replaced || page.resetRequired) {
          await reconcile(
            Number((replaced ? page.latestSequence : page.nextSequence) || 0),
            replaced ? page.instance_id : null,
          );
          return {snapshot: true, changed: true};
        }
        const nextSince = Number(page.nextSequence ?? since);
        if (
          !Number.isSafeInteger(nextSince) ||
          nextSince < since ||
          (page.hasMore && nextSince === since)
        )
          throw Object.assign(
            new Error(
              `Sync paused because the server cursor did not advance (since ${since}, next ${nextSince}). Your changes are saved on this device. Reload or select Retry.`,
            ),
            {code: 'sync_no_progress'},
          );
        if (page.changes.length || nextSince !== since) {
          const guards = await loadGuards();
          const latest = new Map(page.changes.map((change) => [change.note_id, change]));
          const held = await localRevisions([...latest.keys()]);
          const changes = [...latest.values()].filter(
            ({deleted, note_id, revision}) =>
              deleted || (!guards.has(note_id) && held.get(note_id) !== revision),
          );
          // Each batch is stored before the next is downloaded. The cursor is saved with the
          // last one, so an interrupted page is read again.
          if (page.hasMore || changes.length > downloadBatchSize) await expectParts();
          let index = 0;
          do {
            const batch = changes.slice(index, index + downloadBatchSize);
            index += downloadBatchSize;
            const ids = batch.filter((change) => !change.deleted).map((change) => change.note_id);
            const downloaded = await download(ids);
            for (const id of ids)
              if (!downloaded.has(id)) throw new Error('could not download changed notes');
            const last = index >= changes.length;
            const applied = await applyChangePage(
              batch,
              downloaded,
              last ? nextSince : null,
              last && !page.hasMore,
            );
            if (applied.size) changed = true;
          } while (index < changes.length);
        }
        since = nextSince;
        if (!page.hasMore) return {changed};
      }
    }

    return {applyChangePage, applySnapshot, pull, reconcile};
  }

  global.VylkRemoteNotes = {create};
})(typeof window !== 'undefined' ? window : globalThis);
