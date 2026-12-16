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

    async function refresh(onLoaded) {
      const generation = ++renderGeneration;
      const [notes, conflicts] = await Promise.all([getNoteSummaries(), getConflictIDs()]);
      if (generation !== renderGeneration) return;
      onLoaded?.(notes);
      view.render(notes, conflicts);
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
      showDashboard();
      const result = await refresh(onLoaded);
      if (sync) scheduleSync();
      return result;
    }

    return {load, refresh, refreshFromStorage, view};
  }

  global.VylkDashboardController = {create};
})(typeof window !== 'undefined' ? window : globalThis);
