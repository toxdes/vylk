(function (global) {
  'use strict';

  function create({
    getConflictIDs,
    getCurrentNoteID,
    getLocalNote,
    getNoteSummaries,
    isDashboardVisible,
    isDirty,
    isEditorVisible,
    scheduleSync,
    setIdleStatus,
    showDashboard,
    updateOpenNote,
    view,
  }) {
    let renderGeneration = 0;
    let returningFromEditor = false;

    async function refresh(onLoaded) {
      const generation = ++renderGeneration;
      const [notes, conflicts] = await Promise.all([getNoteSummaries(), getConflictIDs()]);
      if (generation !== renderGeneration) return;
      onLoaded?.(notes);
      view.render(notes, conflicts);
      if (returningFromEditor && isEditorVisible() && !getCurrentNoteID()) showDashboard();
      returningFromEditor = false;
      return {notes, conflicts};
    }

    async function refreshFromStorage() {
      if (isDashboardVisible()) await refresh();
      const noteID = getCurrentNoteID();
      if (isEditorVisible() && noteID && !isDirty()) {
        const note = await getLocalNote(noteID);
        if (note) updateOpenNote(note);
      }
      void setIdleStatus();
    }

    async function load({sync = true, onLoaded} = {}) {
      // Refresh before showing Home in case the previewed note is now sensitive.
      returningFromEditor = isEditorVisible();
      if (!returningFromEditor) showDashboard();
      const result = await refresh(onLoaded);
      if (sync) scheduleSync();
      return result;
    }

    return {load, refresh, refreshFromStorage, view};
  }

  global.VylkDashboardController = {create};
})(typeof window !== 'undefined' ? window : globalThis);
