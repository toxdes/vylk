(function (global) {
  'use strict';

  function create({
    autoSaveEnabled,
    editorVisible,
    getConflict,
    getLocalNote,
    getSession,
    isRestoringRoute,
    // Joins two edits of one text, or returns null when they overlap.
    mergeVersions = () => null,
    newNoteID,
    noteIDFromLocation,
    onSaveFailed,
    // Keeps an edit that another tab's edit overlaps, for the reader to settle.
    persistCompetingEdit = async () => {},
    persistConflict,
    // Null when the stored note changed since it was read.
    persistLocalNote,
    readEditor,
    setBase = () => {},
    setIdleStatus,
    setNoteID,
    setNoteRoute,
    setPersistedState,
    // The edit, once links that still have to be checked are.
    settleLinks = async (snapshot) => snapshot,
    showCompetingEdit = () => {},
    showMerged = () => {},
    showToast,
    syncNow,
    window,
  }) {
    let saveTimer = null;
    let localSaveTimer = null;
    let localSavePromise = null;
    let localSaveRequested = false;
    let syncCompletionPromise = Promise.resolve(true);

    const FIELDS = ['title', 'tags', 'content', 'sensitive'];
    const sameText = (left, right) =>
      FIELDS.every((field) => (left[field] || '') === (right[field] || ''));
    const textOf = ({title, tags, content, sensitive}) => ({title, tags, content, sensitive});
    // A stored text as the editor would read it back.
    const asEdited = ({title, tags, content, sensitive}) => ({
      sensitive,
      title: (title || '').trim() || 'Untitled',
      tags: (tags || '').trim(),
      content: (content || '').replace(/\r\n?/g, '\n'),
    });

    function sessionIsCurrent(snapshot) {
      const session = getSession();
      return (
        session.generation === snapshot.sessionGeneration && session.noteID === snapshot.noteID
      );
    }

    function snapshotIsCurrent(snapshot) {
      const editor = readEditor();
      return (
        sessionIsCurrent(snapshot) &&
        editor.title === snapshot.title &&
        editor.tags === snapshot.tags &&
        editor.sensitive === snapshot.sensitive &&
        editor.content === snapshot.content
      );
    }

    function finishPersist(snapshot, baseRevision, merged = null) {
      // What is typed from here on starts from the text that was saved.
      if (sessionIsCurrent(snapshot)) setBase(textOf(snapshot));
      if (!snapshotIsCurrent(snapshot)) return;
      setPersistedState({baseRevision, savedSnapshot: textOf(snapshot)});
      if (merged) showMerged(merged);
      if (!isRestoringRoute() && noteIDFromLocation() !== snapshot.noteID) {
        setNoteRoute(snapshot.noteID);
      }
      void setIdleStatus();
    }

    // Another tab saved this note after this editor read it, and the server may not have that
    // edit yet. Both edits go into the note, or the reader chooses. Null when nothing competes.
    async function joinCompetingEdit(snapshot, existing) {
      if (!existing?.pending || sameText(existing, snapshot.savedSnapshot)) return null;
      const local = textOf(snapshot);
      const stored = asEdited(existing);
      if (sameText(stored, local)) return null;
      const base = asEdited(snapshot.savedSnapshot);
      return {base, local, text: mergeVersions(base, local, stored)};
    }

    async function settleCompetingEdit(snapshot, existing, {base, local}, replaces = null) {
      let conflict;
      try {
        conflict = await persistCompetingEdit(existing, {base, local, replaces});
      } catch (error) {
        return saveFailed(snapshot, 'local conflict update failed', error);
      }
      // Typed while that was saved: it goes with the rest of the edit.
      if (!snapshotIsCurrent(snapshot) && sessionIsCurrent(snapshot))
        return settleCompetingEdit(
          {...snapshot, ...readEditor()},
          existing,
          {base, local: readEditor()},
          local,
        );
      if (snapshotIsCurrent(snapshot)) showCompetingEdit(existing, conflict);
      return false;
    }

    function saveFailed(snapshot, message, error) {
      console.error(message, error);
      if (snapshotIsCurrent(snapshot)) onSaveFailed();
      showToast('Could not save locally. Free browser storage and try again.', 'warning');
      return false;
    }

    async function persistSnapshot(snapshot) {
      snapshot = await settleLinks(snapshot);
      for (;;) {
        const saved = await tryToPersist(snapshot);
        // Another tab saved the note in between.
        if (saved !== null) return saved;
      }
    }

    async function tryToPersist(snapshot) {
      const session = getSession();
      if (
        snapshotIsCurrent(snapshot) &&
        snapshot.title === session.savedSnapshot.title &&
        snapshot.tags === session.savedSnapshot.tags &&
        snapshot.sensitive === session.savedSnapshot.sensitive &&
        snapshot.content === session.savedSnapshot.content
      ) {
        setPersistedState({savedSnapshot: session.savedSnapshot});
        return true;
      }

      const existing = await getLocalNote(snapshot.noteID);
      const competing = await joinCompetingEdit(snapshot, existing);
      if (competing && !competing.text) {
        // Settled once the typing pauses, so that no letter is left out.
        if (!snapshotIsCurrent(snapshot) && sessionIsCurrent(snapshot)) {
          localSaveRequested = true;
          return true;
        }
        return settleCompetingEdit(snapshot, existing, competing);
      }
      const text = competing?.text || textOf(snapshot);
      // A stored note that is settled and differs came from another device, or another tab
      // synced it. This edit still starts from the text the editor read, and the server says so.
      const read = {
        title: snapshot.savedSnapshot.title,
        tags: snapshot.savedSnapshot.tags,
        sensitive: snapshot.savedSnapshot.sensitive,
        content: snapshot.savedSnapshot.content,
      };
      const base = existing && !existing.pending && !sameText(existing, read) ? read : existing;
      const baseRevision = existing?.pending
        ? existing.base_revision
        : (snapshot.baseRevision ?? 0);
      const now = new Date().toISOString();
      const local = {
        ...existing,
        ...text,
        id: snapshot.noteID,
        filename: existing?.filename || `${snapshot.noteID}.md`,
        revision: existing?.revision ?? snapshot.revision ?? 0,
        base_revision: baseRevision,
        base_content: existing?.pending ? (existing.base_content ?? '') : base?.content || '',
        base_title: existing?.pending
          ? (existing.base_title ?? existing.title ?? '')
          : base?.title || '',
        base_tags: existing?.pending
          ? (existing.base_tags ?? existing.tags ?? '')
          : base?.tags || '',
        pending: true,
        created_at: existing?.created_at || now,
        updated_at: now,
      };
      const unresolved = await getConflict(snapshot.noteID);
      if (unresolved?.kind === 'remote-deleted') {
        const conflictLocal = {...local, pending: false};
        try {
          await persistConflict(snapshot.noteID, unresolved, conflictLocal);
        } catch (error) {
          return saveFailed(snapshot, 'local conflict update failed', error);
        }
        finishPersist(snapshot, null);
        return true;
      }
      let persistedBaseRevision = baseRevision;
      try {
        // A settled cache can be newer than the editor's base because of a
        // remote edit. Only an unchanged saved snapshot may adopt its revision.
        const expectedNote =
          existing?.pending || (existing && sameText(existing, snapshot.savedSnapshot))
            ? existing
            : null;
        const persisted = await persistLocalNote(
          local,
          {
            type: 'note.save',
            note_id: snapshot.noteID,
            base_revision: baseRevision,
            note: local,
          },
          expectedNote,
          existing ?? null,
        );
        if (persisted === null) return null;
        persistedBaseRevision = persisted?.base_revision ?? baseRevision;
      } catch (error) {
        return saveFailed(snapshot, 'local save failed', error);
      }
      finishPersist(snapshot, persistedBaseRevision, competing && {...local, ...text});
      return true;
    }

    // `requested` is the reader's own Save, which uploads in manual sync too. An automatic one
    // does not, as manual sync can be turned on before it is done.
    function save(trySync = true, requested = true) {
      localSaveRequested = true;
      if (!localSavePromise) {
        localSavePromise = (async () => {
          let result = true;
          while (localSaveRequested) {
            localSaveRequested = false;
            const session = getSession();
            const noteID = session.noteID || newNoteID();
            if (!session.noteID) setNoteID(noteID);
            const snapshot = {
              ...readEditor(),
              noteID,
              revision: session.revision,
              baseRevision: session.baseRevision ?? session.revision ?? 0,
              sessionGeneration: session.generation,
              savedSnapshot: session.savedSnapshot,
              adopted: session.adopted,
            };
            result = await persistSnapshot(snapshot);
          }
          return result;
        })().finally(() => {
          localSavePromise = null;
        });
      }
      const currentSave = localSavePromise;
      if (!trySync) return currentSave;
      syncCompletionPromise = syncCompletionPromise
        .catch((error) => {
          console.warn('previous sync request failed', error);
          return false;
        })
        .then(() => currentSave)
        .then((saved) => (saved ? syncNow({upload: requested}) : false));
      return syncCompletionPromise;
    }

    function schedule() {
      if (localSaveTimer) window.clearTimeout(localSaveTimer);
      localSaveTimer = window.setTimeout(() => {
        localSaveTimer = null;
        if (getSession().isDirty) void save(false);
      }, 250);
      if (!autoSaveEnabled()) return;
      if (saveTimer) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => {
        saveTimer = null;
        if (editorVisible()) void save(true, false);
      }, 2000);
    }

    function cancelScheduled() {
      if (saveTimer) window.clearTimeout(saveTimer);
      if (localSaveTimer) window.clearTimeout(localSaveTimer);
      saveTimer = null;
      localSaveTimer = null;
    }

    return {
      cancelAutoSave: () => {
        if (saveTimer) window.clearTimeout(saveTimer);
        saveTimer = null;
      },
      cancelScheduled,
      hasPendingSave: () => Boolean(localSavePromise),
      save,
      schedule,
    };
  }

  global.VylkNoteSaver = {create};
})(typeof window !== 'undefined' ? window : globalThis);
