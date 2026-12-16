(function (global) {
  'use strict';

  function create({
    api,
    getAllNoteSummaries,
    getCurrentNoteID,
    getOfflineState,
    handleServerIdentity,
    handleActiveDeletion,
    isDirty,
    onActiveChange = () => {},
    requestValue,
    updateOpenNote,
    withOfflineStore,
  }) {
    const downloadBatchSize = 25;

    function isCurrentDirty(noteID) {
      return getCurrentNoteID() === noteID && isDirty();
    }

    async function guardsIn(stores) {
      const guarded = new Set();
      const queued = new Promise((resolve, reject) => {
        const request = stores.queue.index('note_id').openKeyCursor(null, 'nextunique');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve();
          guarded.add(cursor.key);
          cursor.continue();
        };
      });
      const [keys] = await Promise.all([requestValue(stores.state.getAllKeys()), queued]);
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

    async function apply(downloaded, remoteIDs, sequence, instanceID) {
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
        if (
          instanceID &&
          (await requestValue(stores.state.get('serverInstanceID')))?.value === instanceID
        )
          await requestValue(stores.state.delete('serverReconciliationRequired'));
      });
      if (active && active.id === getCurrentNoteID() && !isDirty()) {
        if (active.next) updateOpenNote(active.next);
        else await handleActiveDeletion();
      }
      return changed;
    }

    function applyChangePage(changes, downloaded, sequence) {
      const updates = new Map();
      for (const change of changes) {
        if (change.deleted) updates.set(change.note_id, null);
        else if (downloaded.has(change.note_id))
          updates.set(change.note_id, downloaded.get(change.note_id));
      }
      return apply(updates, null, sequence);
    }

    function applySnapshot(notes, ids, sequence = null, instanceID = null) {
      return apply(notes, ids, sequence, instanceID);
    }

    async function reconcile(sequence = null, instanceID = null) {
      const summaries = await api('/api/notes', {syncRequest: true});
      if (!Array.isArray(summaries)) throw new Error('could not reconcile local notes');
      const guards = await loadGuards();
      const locals = sequence === null ? await getAllNoteSummaries() : [];
      const revisions = new Map(locals.filter((n) => !n.deleted).map((n) => [n.id, n.revision]));
      const ids = new Set(summaries.map((note) => note.id));
      const wanted = summaries
        .filter(
          (note) =>
            !guards.has(note.id) &&
            (!revisions.has(note.id) || revisions.get(note.id) !== note.revision),
        )
        .map((note) => note.id);
      const notes = await download(wanted);
      for (const id of wanted)
        if (!notes.get(id)) throw new Error('could not download reconciled note');
      return applySnapshot(notes, ids, sequence, instanceID);
    }

    async function pull() {
      let since = Number((await getOfflineState('syncSequence')) || 0);
      let changed = false;
      for (;;) {
        const page = await api(`/api/sync?since=${since}&limit=100`, {syncRequest: true});
        if (!page) throw new Error('could not fetch sync changes');
        const replaced = await handleServerIdentity(page.instance_id);
        if (replaced || page.resetRequired) {
          await reconcile(
            replaced ? 0 : Number(page.nextSequence || 0),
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
              `Sync paused because the server cursor did not advance (since ${since}, next ${nextSince}). Your local changes are kept. Reload or use Retry to try again.`,
            ),
            {code: 'sync_no_progress'},
          );
        if (page.changes.length || nextSince !== since) {
          const guards = await loadGuards();
          const latest = new Map(page.changes.map((change) => [change.note_id, change]));
          const changes = [...latest.values()].filter(
            (change) => change.deleted || !guards.has(change.note_id),
          );
          const ids = changes.filter((change) => !change.deleted).map((change) => change.note_id);
          const downloaded = await download(ids);
          for (const id of ids)
            if (!downloaded.has(id)) throw new Error('could not download changed notes');
          const applied = await applyChangePage(changes, downloaded, nextSince);
          if (applied.size) changed = true;
        }
        since = nextSince;
        if (!page.hasMore) return {changed};
      }
    }

    return {applyChangePage, applySnapshot, pull, reconcile};
  }

  global.VylkRemoteNotes = {create};
})(typeof window !== 'undefined' ? window : globalThis);
