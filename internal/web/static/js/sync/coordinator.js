(function (global) {
  'use strict';

  function create({
    apiClient,
    canSync = () => true,
    // False in manual sync: background syncs then only download, and only a sync
    // requested with {upload: true} sends this device's queued changes. {uploadSealed: true}
    // sends those that were queued when manual sync was turned on.
    canUpload = () => true,
    authenticationRequired,
    clearDiagnostic,
    connectEvents,
    document,
    feedback,
    finishStatus,
    flush,
    getCursor,
    getHydrationState,
    getPendingOperations,
    hasPendingOperations = async () => (await getPendingOperations()).length > 0,
    hideSyncPaused,
    isDashboardVisible,
    isEditorDirty,
    isEditorVisible,
    leadership,
    localStorage,
    notifyCompleted,
    onAuthenticationRequired,
    onOffline,
    pull,
    reconcileLocal,
    refreshDashboard,
    saveCurrentNote,
    serverEventsConnected,
    serverWorkRemains,
    setDiagnostic,
    setHydrationState,
    showToast,
    showSyncPaused = () => {},
    startStatus,
    window,
  }) {
    const retryDelays = [1000, 5000, 15000, 60000, 300000];
    let inFlight = false;
    let scheduleTimer = null;
    let scheduleOptions = {};
    let pendingWhileInFlight = false;
    let pendingDelayMs = 0;
    let retryDelay = 0;
    let lastSuccessfulAt = 0;
    let lastProblem = '';
    let failed = false;
    let progressPaused = false;
    let lifecyclePromise = null;

    function mergeOptions(options = {}) {
      scheduleOptions = {
        ...scheduleOptions,
        ...options,
        reconcile: Boolean(scheduleOptions.reconcile || options.reconcile),
        upload: Boolean(scheduleOptions.upload || options.upload),
        uploadSealed: Boolean(scheduleOptions.uploadSealed || options.uploadSealed),
      };
    }

    function takePendingIntent() {
      const options = {...scheduleOptions};
      pendingWhileInFlight = false;
      pendingDelayMs = 0;
      scheduleOptions = {};
      return options;
    }

    function schedule(options = {}, delayMs = 75) {
      if (!canSync() || progressPaused) return;
      mergeOptions(options);
      if (inFlight || lifecyclePromise) {
        // Leadership refusal requests backoff before its promise settles. Keep
        // that delay even when another pending request asks to sync immediately.
        pendingDelayMs = Math.max(pendingDelayMs, delayMs);
        pendingWhileInFlight = true;
        return;
      }
      if (document.visibilityState === 'hidden' || scheduleTimer) return;
      const delay = Math.max(delayMs, retryDelay);
      scheduleTimer = window.setTimeout(async () => {
        scheduleTimer = null;
        if (document.visibilityState === 'hidden') return;
        const requested = scheduleOptions;
        scheduleOptions = {};
        if (inFlight || lifecyclePromise) {
          scheduleOptions = {...scheduleOptions, ...requested};
          pendingWhileInFlight = true;
          return;
        }
        const synced = await now(requested);
        if (synced) {
          retryDelay = 0;
          return;
        }
        if (failed) {
          const index = retryDelays.indexOf(retryDelay);
          retryDelay = retryDelays[index + 1] || retryDelays.at(-1);
          // Someone asked for that upload then. By now there can be edits they did not mean.
          schedule({...requested, upload: false, uploadSealed: false}, retryDelay);
        }
      }, delay);
    }

    async function remainingWork(options, uploads) {
      // Changes held for a manual sync are not work for a sync that does not send them.
      const operations = uploads
        ? (await getPendingOperations()).filter(({sealed}) => uploads === 'all' || sealed)
        : [];
      const cursor = Number((await getCursor()) || 0);
      return {
        remains: Boolean(options.reconcile || operations.length || serverWorkRemains(cursor)),
        // Queue identities, not payloads: avoid copying large note contents merely
        // to detect a stalled cycle. New operations or cursor movement are progress.
        progress: JSON.stringify([
          cursor,
          operations.map(({op_id, client_sequence}) => [op_id, client_sequence]),
        ]),
      };
    }

    function markOffline() {
      failed = true;
      onOffline();
    }

    async function perform(options = {}) {
      if (!canSync()) return false;
      const preserveSnackbar = Boolean(options.preserveSnackbar);
      let reconcile = Boolean(options.reconcile);
      let requested = Boolean(options.upload);
      let sealed = Boolean(options.uploadSealed);
      if (scheduleTimer) {
        window.clearTimeout(scheduleTimer);
        scheduleTimer = null;
        reconcile = Boolean(reconcile || scheduleOptions.reconcile);
        requested ||= Boolean(scheduleOptions.upload);
        sealed ||= Boolean(scheduleOptions.uploadSealed);
      }
      if (inFlight) return false;
      inFlight = true;
      pendingWhileInFlight = false;
      scheduleOptions = {};
      startStatus();
      const wasOffline = failed;
      let changed = getHydrationState() !== 'ready';
      let flushing = false;
      // Asked each time: manual sync can be turned on meanwhile.
      const uploads = () => (requested || canUpload() ? 'all' : sealed && 'sealed');
      try {
        let previousProgress = null;
        for (;;) {
          if (!canSync()) return false;
          if (isEditorVisible() && isEditorDirty()) await saveCurrentNote(false);
          const page = await pull();
          if (page?.changed) changed = true;
          if (!canSync()) return false;
          if (reconcile && !page?.snapshot && (await reconcileLocal())?.size) changed = true;
          if (uploads()) {
            flushing = true;
            const sent = await flush(uploads);
            if (sent) {
              changed = true;
              await pull(sent);
            }
            flushing = false;
          }
          const pendingOptions = takePendingIntent();
          requested ||= Boolean(pendingOptions.upload);
          sealed ||= Boolean(pendingOptions.uploadSealed);
          const work = await remainingWork(pendingOptions, uploads());
          if (!work.remains) break;
          if (work.progress === previousProgress)
            throw Object.assign(
              new Error(
                'Sync is paused: no progress. Your changes are saved on this device. Reload or select Retry.',
              ),
              {code: 'sync_no_progress'},
            );
          previousProgress = work.progress;
          reconcile = Boolean(pendingOptions.reconcile);
        }
        localStorage.setItem('vylk-offline-ready', '1');
        clearDiagnostic();
        failed = false;
        lastSuccessfulAt = Date.now();
        retryDelay = 0;
        setHydrationState('ready');
        if (changed && isDashboardVisible()) await refreshDashboard();
        finishStatus(uploads() !== 'all' && (await hasPendingOperations()) ? 'unsynced' : 'online');
        if (!serverEventsConnected()) connectEvents();
        notifyCompleted(changed);
        if (wasOffline && !preserveSnackbar) feedback.showBackOnline();
        else if (!preserveSnackbar) hideSyncPaused();
        return true;
      } catch (error) {
        console.warn('sync failed', error);
        if ((flushing || changed) && isDashboardVisible()) await refreshDashboard().catch(() => {});
        if (error?.code === 'server_instance_changed') {
          progressPaused = true;
          failed = false;
          cancelScheduled();
          setDiagnostic(error.message, error.responseStatus);
          finishStatus('local');
          showSyncPaused(error.message);
          return false;
        }
        if (error?.code === 'sync_no_progress') {
          progressPaused = true;
          failed = false;
          cancelScheduled();
          setDiagnostic(error.message);
          finishStatus((await hasPendingOperations()) ? 'local' : 'online');
          hideSyncPaused();
          showToast(error.message, 'warning');
          return false;
        }
        if (getHydrationState() === 'loading') {
          setHydrationState('offline-empty');
          if (isDashboardVisible()) await refreshDashboard();
        }
        if (apiClient.consumeCancellation(error)) return false;
        let diagnostic = feedback.getDiagnostic();
        if (!diagnostic.detail) {
          setDiagnostic(error?.message || 'unknown sync error', error?.responseStatus);
          diagnostic = feedback.getDiagnostic();
        }
        if (authenticationRequired()) {
          failed = false;
          finishStatus('online');
          hideSyncPaused();
          onAuthenticationRequired();
          return false;
        }
        const responseStatus = error?.responseStatus || diagnostic.responseStatus;
        if (responseStatus >= 400 && responseStatus < 500) {
          failed = false;
          finishStatus('online');
          hideSyncPaused();
          const message = `Sync needs attention: ${error.message}`;
          if (lastProblem !== message) {
            lastProblem = message;
            showToast(message, 'warning');
          }
          return false;
        }
        lastProblem = '';
        markOffline();
        finishStatus('offline');
        return false;
      } finally {
        inFlight = false;
        feedback.cancelStatusPresentation();
      }
    }

    async function now(options = {}) {
      if (!canSync()) return false;
      if (options.retryPaused && !inFlight) {
        progressPaused = false;
        clearDiagnostic();
      }
      if (progressPaused) return false;
      if (inFlight || lifecyclePromise) {
        mergeOptions(options);
        pendingWhileInFlight = true;
        return false;
      }
      mergeOptions(options);
      const lifecycle = leadership(() => perform(takePendingIntent()));
      lifecyclePromise = lifecycle;
      try {
        return await lifecycle;
      } finally {
        if (lifecyclePromise === lifecycle) {
          lifecyclePromise = null;
          // The lease release may be asynchronous. Schedule follow-up work only
          // once it finishes, so its timer cannot be consumed by the old owner.
          if (pendingWhileInFlight) {
            const delay = pendingDelayMs;
            schedule(takePendingIntent(), delay);
          }
        }
      }
    }

    function cancelScheduled() {
      if (scheduleTimer) window.clearTimeout(scheduleTimer);
      scheduleTimer = null;
      scheduleOptions = {};
      pendingWhileInFlight = false;
      pendingDelayMs = 0;
    }

    async function waitForIdle() {
      for (;;) {
        const lifecycle = lifecyclePromise;
        if (!lifecycle) return;
        await lifecycle.catch(() => {});
        if (lifecyclePromise === lifecycle) return;
      }
    }

    return {
      cancelScheduled,
      failed: () => failed,
      inFlight: () => inFlight,
      lastSuccessfulAt: () => lastSuccessfulAt,
      markOffline,
      now,
      schedule,
      scheduled: () => scheduleTimer !== null,
      waitForIdle,
    };
  }

  global.VylkSyncCoordinator = {create};
})(typeof window !== 'undefined' ? window : globalThis);
