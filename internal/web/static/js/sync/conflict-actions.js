(function (global) {
  'use strict';

  function create({
    clearCurrentNote,
    closeResolver,
    getConflict,
    isCurrentNote,
    isDashboardVisible,
    loadDashboard,
    mergeVersions = () => null,
    newNoteID,
    queueOperationInStores,
    refreshDashboard,
    requestValue,
    scheduleSync,
    selectNote,
    setDashboardRoute,
    setNoteRoute,
    showResolver,
    showToast,
    unresolvedConflictKey,
    withOfflineStore,
  }) {
    // A pin made after the edit in conflict, which waited for the conflict to be settled.
    async function queuePin(stores, conflict) {
      if (conflict.pinned === undefined) return;
      await queueOperationInStores(stores, {
        type: 'note.pin',
        note_id: conflict.note_id,
        base_revision: conflict.remote.revision,
        pinned: conflict.pinned,
        pin_order: conflict.remote.pin_order,
      });
    }

    const textOf = ({title, tags, content, sensitive}) => ({
      sensitive: Boolean(sensitive),
      title: title || '',
      tags: tags || '',
      content: content || '',
    });

    // Saves a version of a note as a note of its own.
    async function saveCopy(stores, {local: version, remote}) {
      const id = newNoteID();
      const now = new Date().toISOString();
      const copy = {
        id,
        title: `${version.title || 'Untitled'} (conflict copy)`,
        filename: `${id}.md`,
        tags: version.tags || '',
        sensitive: Boolean(version.sensitive || remote?.sensitive),
        content: version.content || '',
        created_at: now,
        updated_at: now,
        revision: 0,
        base_revision: 0,
        base_title: '',
        base_tags: '',
        base_content: '',
        pending: true,
      };
      await requestValue(stores.notes.put(copy));
      await queueOperationInStores(stores, {
        type: 'note.save',
        note_id: id,
        base_revision: 0,
        note: copy,
      });
      return copy;
    }

    // A note holds one conflict. The version an earlier one still keeps becomes a copy, unless
    // the new conflict has it too.
    async function record(stores, conflict, replaces = null) {
      const key = unresolvedConflictKey(conflict.note_id);
      const earlier = (await requestValue(stores.state.get(key)))?.value;
      const kept = [conflict.local, replaces].filter(Boolean).map((v) => JSON.stringify(textOf(v)));
      if (earlier?.local && !kept.includes(JSON.stringify(textOf(earlier.local))))
        await saveCopy(stores, earlier);
      await requestValue(stores.state.put({key, value: conflict}));
      return conflict;
    }

    // An edit made here that overlaps what another tab saved. The note keeps the saved one.
    function recordCompeting(stored, {base, local, replaces}) {
      const conflict = {
        kind: 'tab',
        note_id: stored.id,
        created_at: new Date().toISOString(),
        base,
        local: textOf(local),
        remote: {...stored, ...textOf(stored)},
      };
      return withOfflineStore(['notes', 'queue', 'state'], 'readwrite', (stores) =>
        record(stores, conflict, replaces),
      );
    }

    async function save(noteID, resolution) {
      const conflict = noteID && (await getConflict(noteID));
      if (!conflict) return;
      const chosen = {
        title: resolution.title.trim() || 'Untitled',
        tags: resolution.tags.trim(),
        content: resolution.content,
        sensitive: Boolean(conflict.local.sensitive || conflict.remote.sensitive),
      };
      let again = null;
      let resolved = null;
      await withOfflineStore(['notes', 'queue', 'state'], 'readwrite', async (stores) => {
        // The note can have been edited or synced since the conflict was recorded.
        const stored = (await requestValue(stores.notes.get(noteID))) || conflict.remote;
        const seen = textOf(conflict.remote);
        const now = textOf(stored);
        const text =
          JSON.stringify(now) === JSON.stringify(seen) ? chosen : mergeVersions(seen, chosen, now);
        if (!text) {
          again = {...conflict, base: seen, local: chosen, remote: {...conflict.remote, ...stored}};
          await requestValue(stores.state.put({key: unresolvedConflictKey(noteID), value: again}));
          return;
        }
        const base = stored.pending
          ? {
              base_revision: stored.base_revision,
              base_title: stored.base_title,
              base_tags: stored.base_tags,
              base_content: stored.base_content,
            }
          : {
              base_revision: stored.revision,
              base_title: now.title,
              base_tags: now.tags,
              base_content: now.content,
            };
        resolved = {
          ...conflict.remote,
          ...stored,
          ...text,
          ...base,
          id: noteID,
          updated_at: new Date().toISOString(),
          pending: true,
        };
        await requestValue(stores.notes.put(resolved));
        await queueOperationInStores(stores, {
          type: 'note.save',
          note_id: noteID,
          base_revision: resolved.base_revision,
          note: resolved,
        });
        await queuePin(stores, conflict);
        await requestValue(stores.state.delete(unresolvedConflictKey(noteID)));
      });
      if (again) {
        showResolver(again);
        showToast('The note changed again. Review the result.', 'warning');
        return;
      }
      selectNote(noteID, resolved);
      closeResolver();
      showToast('Conflict resolution saved.', 'success');
      if (isDashboardVisible()) void refreshDashboard();
      scheduleSync();
    }

    async function keepCopy(noteID) {
      const conflict = noteID && (await getConflict(noteID));
      if (!conflict) return;
      const copy = await withOfflineStore(
        ['notes', 'queue', 'state'],
        'readwrite',
        async (stores) => {
          const saved = await saveCopy(stores, conflict);
          await queuePin(stores, conflict);
          await requestValue(stores.state.delete(unresolvedConflictKey(noteID)));
          return saved;
        },
      );
      selectNote(copy.id, copy);
      setNoteRoute(copy.id);
      closeResolver();
      showToast('Your version was saved as a separate note.', 'success');
      if (isDashboardVisible()) void refreshDashboard();
      scheduleSync();
    }

    async function keepDeletedCopy(noteID) {
      const conflict = noteID && (await getConflict(noteID));
      if (!conflict || conflict.kind !== 'remote-deleted') return;
      const copyID = newNoteID();
      const now = new Date().toISOString();
      const copy = {
        ...conflict.local,
        id: copyID,
        title: `${conflict.local.title || 'Untitled'} (conflict copy)`,
        filename: `${copyID}.md`,
        created_at: conflict.local.created_at || now,
        updated_at: now,
        revision: 0,
        base_revision: 0,
        base_title: '',
        base_tags: '',
        base_content: '',
        pending: true,
      };
      await withOfflineStore(['notes', 'queue', 'state'], 'readwrite', async (stores) => {
        await requestValue(stores.notes.put(copy));
        await queueOperationInStores(stores, {
          type: 'note.save',
          note_id: copyID,
          base_revision: 0,
          note: copy,
        });
        await requestValue(stores.notes.delete(noteID));
        await requestValue(stores.state.delete(unresolvedConflictKey(noteID)));
      });
      selectNote(copyID, copy);
      setNoteRoute(copyID);
      closeResolver();
      showToast('Your changes were saved as a new note.', 'success');
      if (isDashboardVisible()) void refreshDashboard();
      scheduleSync();
    }

    async function acceptDeletion(noteID) {
      const conflict = noteID && (await getConflict(noteID));
      if (!conflict || conflict.kind !== 'remote-deleted') return;
      await withOfflineStore(['notes', 'state'], 'readwrite', async (stores) => {
        await requestValue(stores.notes.delete(noteID));
        await requestValue(stores.state.delete(unresolvedConflictKey(noteID)));
      });
      if (isCurrentNote(noteID)) {
        clearCurrentNote();
        await loadDashboard({sync: false});
        setDashboardRoute({replace: true});
      }
      closeResolver();
      showToast('Note deleted.', 'success');
      scheduleSync();
    }

    return {acceptDeletion, keepCopy, keepDeletedCopy, record, recordCompeting, save};
  }

  global.VylkConflictActions = {create};
})(typeof window !== 'undefined' ? window : globalThis);
