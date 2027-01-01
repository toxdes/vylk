(function (global) {
  'use strict';

  function create({
    api,
    beforeLeave = () => true,
    cancelPreviewDelay,
    cancelPreviewRender,
    clearCurrentNote,
    confirmSensitive,
    cancelSensitive,
    dismissPreferences,
    document,
    getCurrentNoteID,
    getLocalNote,
    getNoteSummaries,
    getUnresolvedConflict,
    hasPendingOperation,
    isDashboardVisible,
    isDirty,
    isEditorVisible,
    loadDashboard,
    noteListComplete = async () => true,
    noteSaver,
    openPreferences,
    prepareNote = async () => {},
    hasPendingOperations,
    putLocalNote,
    routes,
    saveCurrentNote,
    scheduleSync,
    setDashboardHydrationState,
    showConflictResolverFor,
    showNoteInEditor,
    showToast,
    startNewNote,
    window,
  }) {
    let restoringHistoryRoute = false;
    let backNavigationInFlight = false;
    let routeRestoreGeneration = 0;
    const pendingHistoryRestoreResolvers = [];

    // Saves the open note until nothing in it is unsaved. False when it could not be saved: then
    // the note has to stay open, as nothing else holds the edit.
    async function saveOpenEdit() {
      while (isDirty() || noteSaver.hasPendingSave())
        if ((await saveCurrentNote(false)) === false) return false;
      return true;
    }

    async function openNote(
      id,
      {
        route = 'push',
        isCurrent = () => true,
        leaveConfirmed = false,
        local = null,
        confirmed = false,
      } = {},
    ) {
      if (route !== 'none') routeRestoreGeneration++;
      // The note is open already, perhaps with an edit that is not saved yet.
      if (isEditorVisible() && getCurrentNoteID() === id) {
        if (route === 'push' && routes.noteID() !== id) routes.setNote(id);
        await showConflictResolverFor(id, isCurrent);
        return isCurrent();
      }
      if (isEditorVisible()) {
        if (!(await saveOpenEdit()) || !isCurrent()) return false;
        local = null;
      }
      const data = local ?? (await getLocalNote(id));
      if (!data || !isCurrent()) return false;
      if (data.sensitive && !confirmed) {
        const generation = routeRestoreGeneration;
        // A restored note must not block startup or sync while the dialog is open.
        if (!getCurrentNoteID() && !isDashboardVisible()) await loadDashboard({sync: false});
        if (!isCurrent() || generation !== routeRestoreGeneration) return false;
        const choice = confirmSensitive(id).then((accepted) => {
          if (!isCurrent() || generation !== routeRestoreGeneration) return false;
          if (accepted) return openNote(id, {route, isCurrent, leaveConfirmed, confirmed: true});
          if (route === 'none') {
            if (isEditorVisible() && getCurrentNoteID())
              routes.setNote(getCurrentNoteID(), {replace: true});
            else routes.setDashboard({replace: true});
          }
          return false;
        });
        return route === 'none' ? false : choice;
      }
      await prepareNote(data);
      if (!isCurrent()) return false;
      if (isEditorVisible() && !leaveConfirmed && !(await beforeLeave())) return false;
      if (!isCurrent()) return false;
      // What was typed since goes with the rest.
      if (isEditorVisible() && !(await saveOpenEdit())) return false;
      if (!isCurrent()) return false;
      noteSaver.cancelScheduled();
      cancelPreviewDelay();
      showNoteInEditor(data);
      if (route === 'push') routes.setNote(id);
      await showConflictResolverFor(id, isCurrent);
      return isCurrent();
    }

    // A followed link stacks: Back returns to the note that holds it.
    async function followWikiLink(title) {
      title = title.trim().replace(/\s+/g, ' ');
      if (!title) return;
      if (!(await saveOpenEdit())) return;
      const {normalizeTitle} = global.VylkNoteLinks;
      const existing = (await getNoteSummaries()).find(
        (note) => normalizeTitle(note.title) === normalizeTitle(title),
      );
      if (existing) {
        await openNote(existing.id);
        return;
      }
      if (!(await noteListComplete())) {
        showToast(`“${title}” is not downloaded yet.`, 'info');
        return;
      }
      if (!(await beforeLeave()) || !(await saveOpenEdit())) return;
      startNewNote(title);
      if ((await saveCurrentNote(false)) === false) return;
      showToast(`Created “${title}”.`, 'success');
      scheduleSync();
    }

    async function restoreNote(noteID, fetchRemote, isCurrent, leaveConfirmed = false) {
      if (!noteID) return 'missing';
      if (!isCurrent()) return 'stale';
      const localNote = await getLocalNote(noteID);
      if (!isCurrent()) return 'stale';
      if (localNote) {
        const opened = await openNote(noteID, {
          route: 'none',
          isCurrent,
          leaveConfirmed,
          local: localNote,
        });
        return opened && isCurrent() ? 'loaded' : 'stale';
      }
      if (
        !fetchRemote ||
        (await hasPendingOperation(noteID)) ||
        (await getUnresolvedConflict(noteID))
      ) {
        return 'missing';
      }
      try {
        const remote = await api(`/api/notes/${encodeURIComponent(noteID)}`, {
          syncRequest: true,
          throwOnError: true,
        });
        if (!isCurrent()) return 'stale';
        await putLocalNote({
          ...remote,
          pending: false,
          base_revision: null,
          base_content: null,
          base_title: null,
          base_tags: null,
        });
        const opened = await openNote(noteID, {route: 'none', isCurrent, leaveConfirmed});
        return opened && isCurrent() ? 'loaded' : 'stale';
      } catch (error) {
        return error?.responseStatus === 404 ? 'missing' : 'failed';
      }
    }

    async function restoreRoute({fetchRemote = false} = {}) {
      const generation = ++routeRestoreGeneration;
      const isCurrent = () => generation === routeRestoreGeneration;
      const leavingPreferences =
        !routes.isPreferences() &&
        !document.querySelector('#prefs-modal').classList.contains('hidden');
      const visibleDetail = () =>
        [
          ['setup', '#vault-setup-modal'],
          ['passphrase', '#vault-master-modal'],
          ['recovery', '#vault-recovery-modal'],
        ].find(
          ([, selector]) => !document.querySelector(selector).classList.contains('hidden'),
        )?.[0];
      const restorePreferences = () => {
        const section =
          document.querySelector('.prefs-nav.active')?.dataset.prefSection || 'appearance';
        const detail = visibleDetail();
        routes.setPreferences({section, detail, replace: true});
        openPreferences({route: 'none', section, detail});
      };
      if (routes.isPreferences()) {
        const returnRoute = window.history.state?.returnRoute;
        const noteID = returnRoute?.screen === 'note' ? returnRoute.noteID : null;
        if (noteID && getCurrentNoteID() === noteID && isDirty()) {
          const saved = await saveCurrentNote(false);
          if (!isCurrent()) return;
          if (!saved) return restorePreferences();
        }
        if (
          (noteID && getCurrentNoteID() === noteID && isEditorVisible()) ||
          (!noteID && isDashboardVisible())
        ) {
          openPreferences({
            route: 'none',
            section: window.history.state?.section,
            detail: window.history.state?.detail,
            list: window.history.state?.list,
          });
          return;
        }
        const result = await restoreNote(noteID, fetchRemote, isCurrent);
        if (!isCurrent() || result === 'stale') return;
        if (result === 'loaded') {
          openPreferences({
            route: 'none',
            section: window.history.state?.section,
            detail: window.history.state?.detail,
            list: window.history.state?.list,
          });
          return;
        }
        if (result === 'failed') return;
        if (noteID) routes.setDashboard({replace: true});
        clearCurrentNote();
        await loadDashboard({sync: false});
        if (isCurrent() && !noteID)
          openPreferences({
            route: 'none',
            section: window.history.state?.section,
            detail: window.history.state?.detail,
            list: window.history.state?.list,
          });
        return;
      }

      const noteID = routes.noteID();
      let leaveConfirmed = false;
      if (
        isEditorVisible() &&
        getCurrentNoteID() &&
        (!routes.isNote() || noteID !== getCurrentNoteID())
      ) {
        if (!(await beforeLeave())) {
          if (isCurrent()) routes.setNote(getCurrentNoteID());
          return;
        }
        if (!isCurrent()) return;
        leaveConfirmed = true;
      }
      if (leavingPreferences && routes.isNote() && getCurrentNoteID() === noteID && isDirty()) {
        const saved = await saveCurrentNote(false);
        if (!isCurrent()) return;
        if (!saved) return restorePreferences();
      } else if (isEditorVisible() && !(await saveOpenEdit())) {
        // The edit is only in the open note, which therefore stays.
        if (isCurrent()) routes.setNote(getCurrentNoteID());
        return;
      }
      if (!isCurrent()) return;
      if (leavingPreferences) dismissPreferences();
      if (routes.isNote() && getCurrentNoteID() === noteID && isEditorVisible()) return;
      if (!noteID && isDashboardVisible()) return;
      const result = await restoreNote(noteID, fetchRemote, isCurrent, leaveConfirmed);
      if (!isCurrent() || result === 'stale') return;
      if (result === 'loaded' || result === 'failed') return;
      if (noteID) {
        routes.setDashboard({replace: true});
        showToast('That note is no longer available.', 'warning');
      }
      clearCurrentNote();
      await loadDashboard({sync: false});
    }

    async function restoreCachedStartup() {
      const generation = ++routeRestoreGeneration;
      const isCurrent = () => generation === routeRestoreGeneration;
      const noteID = routes.noteID();
      if (noteID) {
        const note = await getLocalNote(noteID);
        if (!isCurrent()) return;
        if (note) {
          await openNote(noteID, {route: 'none', isCurrent, local: note});
          return;
        }
      }
      if (!isCurrent()) return;
      const loaded = await loadDashboard({
        sync: false,
        onLoaded: (notes) => setDashboardHydrationState(notes.length ? 'ready' : 'loading'),
      });
      if (!loaded || !isCurrent()) return;
      const {conflicts} = loaded;
      for (const conflictID of conflicts) {
        if (!isCurrent()) return;
        const conflicted = await getLocalNote(conflictID);
        if (
          conflicted &&
          !conflicted.sensitive &&
          (await showConflictResolverFor(conflictID, isCurrent))
        )
          break;
      }
    }

    function schedulePendingSync() {
      void hasPendingOperations()
        .then((pending) => {
          if (pending) scheduleSync();
        })
        .catch((error) => console.warn('could not inspect pending sync operations', error));
    }

    document.querySelector('#new-note-btn').addEventListener('click', async () => {
      if (!(await beforeLeave())) return;
      if (isEditorVisible() && !(await saveOpenEdit())) return;
      routeRestoreGeneration++;
      startNewNote();
    });
    document.querySelector('#back-btn').addEventListener('click', async () => {
      if (backNavigationInFlight) return;
      backNavigationInFlight = true;
      try {
        if (!(await beforeLeave())) return;
        cancelPreviewRender();
        if ((await saveCurrentNote(false)) === false || !(await saveOpenEdit())) return;
        noteSaver.cancelScheduled();
        clearCurrentNote();
        if (routes.isNote()) {
          const restored = new Promise((resolve) => pendingHistoryRestoreResolvers.push(resolve));
          window.history.back();
          schedulePendingSync();
          await restored;
          return;
        }
        await loadDashboard({sync: false});
        routes.setDashboard({replace: true});
        schedulePendingSync();
      } finally {
        backNavigationInFlight = false;
      }
    });
    document.querySelector('#back-btn').addEventListener('pointerdown', cancelPreviewRender, {
      passive: true,
    });
    window.addEventListener('popstate', () => {
      cancelSensitive?.();
      restoringHistoryRoute = true;
      void restoreRoute().finally(() => {
        restoringHistoryRoute = false;
        pendingHistoryRestoreResolvers.shift()?.();
      });
    });

    return {
      followWikiLink,
      openNote,
      restoreCachedStartup,
      restoreRoute,
      restoring: () => restoringHistoryRoute,
      // Advances whenever the user navigates or a restore starts.
      routeGeneration: () => routeRestoreGeneration,
    };
  }

  global.VylkNavigationController = {create};
})(typeof window !== 'undefined' ? window : globalThis);
