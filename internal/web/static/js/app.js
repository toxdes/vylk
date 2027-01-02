(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const {APIError, errorFromPayload: apiErrorFromPayload} = window.VylkHTTP;
  const editorSourceTextarea = $('#note-content');
  const editorSourceWrap = $('.editor-source-wrap');
  const editorCurrentLine = $('.editor-current-line');
  let zenToolbar = null;
  let linkCard = null;
  const editorSource = window.VylkEditorSource.create({
    document,
    onInput: handleEditorSourceInput,
    onLengthChange: (length) => {
      editorDocumentLength = length;
    },
    window,
  });
  const editButtons = window.VylkEditButtons.create({
    document,
    editing: () => panelController?.view() !== 'preview',
    source: editorSource,
    window,
  });
  const activateZenSourceEditor = editorSource.activateZen;
  const deactivateZenSourceEditor = editorSource.deactivateZen;
  const editorSourceSelection = editorSource.selection;
  const editorSourceValue = editorSource.value;
  const focusCurrentSourceEditor = editorSource.focus;
  const setEditorSourceValue = (...args) => {
    zenToolbar?.hide();
    editorSource.setValue(...args);
    editButtons.schedule();
  };
  const zenSourceIsActive = editorSource.zenActive;

  const screens = {
    login: $('#login-screen'),
    dashboard: $('#dashboard'),
    editor: $('#editor'),
  };

  let currentNoteId = null;
  let currentSensitive = false;
  let isDirty = false;
  let panelController = null;
  let aiController = null;
  let aiSettings = null;
  let aiSettingsLoading = null;
  let aiAgents = null;
  let aiOpening = false;
  let aiSelectionFrame = null;
  let aiConfigurationGeneration = 0;
  let aiListRequest = null;
  let aiDefault = null;
  // Whether the server has said which provider is the default, even if there is none.
  let aiLoaded = false;
  let noteSaver = null;
  let navigationController = null;
  let deviceState = null;
  let savedSnapshot = {title: '', tags: '', content: '', sensitive: false};
  let editorSessionGeneration = 0;
  const {
    defaults: DEFAULT_PREFS,
    fontSizeOptions: FONT_SIZE_OPTIONS,
    mergeNestedPatch: mergeNestedPreferencePatch,
    normalize: normalizePrefs,
    validFontValue,
    valuesEqual: preferenceValuesEqual,
  } = window.VylkPreferences;
  let prefs = {...DEFAULT_PREFS};
  let previewRenderer = null;
  let previewHighlighter = null;
  let editorDocumentLength = 0;
  let pendingEditorInputRange = null;
  let previewWorkerClient = null;
  let previewDecoration = null;
  let interactivePreviewSession = null;
  let previewDrag = null;
  let richDrag = null;
  let currentRevision = 0;
  let currentBaseRevision = null;
  let syncNetworkRequestsInFlight = 0;
  let offlineStorageFailureReported = false;
  let authenticationRequired = false;
  let credentialChangePaused = false;
  let datasetChangePaused = false;
  let datasetSwitch = null;
  const syncTabID = `tab_${newLocalNoteID()}`;
  let syncCoordinationChannel = null;
  let syncCoordinator = null;
  let assetService = null;
  let serverEventClient = null;
  let registeredServiceWorkerRevision = null;
  let serviceWorkerRegistrationPromise = null;
  let loginVersionTimer = null;
  let starting = false;
  let dashboardHydrationState = 'ready';

  const healthySseFallbackSyncAgeMs = 5 * 60 * 1000;
  const unhealthySseFallbackSyncAgeMs = 30 * 1000;

  const routes = window.VylkRoutes.create(window);
  const noteIDFromLocation = routes.noteID;
  const isAppPreferencesRoute = routes.isPreferences;
  const initializeHistoryRoute = routes.initialize;
  const setNoteRoute = routes.setNote;
  const setDashboardRoute = routes.setDashboard;
  const setPreferencesRoute = routes.setPreferences;

  function newLocalNoteID() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function reportOfflineStorageFailure(error) {
    setSyncDiagnostic(`local storage unavailable: ${error?.message || 'unknown error'}`);
    if (offlineStorageFailureReported) return;
    offlineStorageFailureReported = true;
    showToast('Local storage is unavailable. Your changes may not be saved.', 'warning');
  }

  const offlineStore = window.VylkOfflineStore.create({
    createID: newLocalNoteID,
    onBlocked: () => showToast('Close other app tabs to update local storage.', 'warning'),
    onFailure: reportOfflineStorageFailure,
    onSyncRequested: notifySyncRequested,
    beforeClear: () => {
      // What this cannot clear goes before the files are next opened.
      assetService?.clear().catch((error) => console.warn('could not delete files', error));
      assetsStarted = null;
      forgetWorkerAssetKeys();
      try {
        syncCoordinationChannel?.postMessage({type: 'logout', sender: syncTabID});
      } catch (_) {}
    },
  });
  // Opening the database overlaps the rest of startup; init() reuses the same request.
  offlineStore.openOfflineDB().catch(() => {});
  const {
    closeOfflineDatabaseConnection,
    getLocalNote,
    getNoteSummaries,
    getNoteSummary,
    getOfflineState,
    searchNotes,
    getUnresolvedConflict,
    hasPendingOperation,
    hasPendingOperations,
    latestLaterOperation,
    nextLocalPinOrder,
    noteListComplete,
    pendingChanges,
    pendingOperations,
    pendingOperationsForNote,
    putLocalNote,
    quarantineQueueOperation,
    queueOperation,
    queueOperationInStores,
    queueOperationPayload,
    rebaseQueuedNoteOperations,
    removeLocalNote,
    removeLocalNoteAndQueue,
    removeLocalNoteAndSupersede,
    removePendingOperationIfIdentityMatches,
    repairSyncSequenceGap,
    sealQueue,
    saveLocalNoteAndQueue,
    supersedeQueuedNoteOperations,
    syncDeviceID,
    unresolvedConflictKey,
    withOfflineStore,
  } = offlineStore;
  const {requestValue} = window.VylkIndexedDB;

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      syncCoordinationChannel = new BroadcastChannel('vylk-sync');
      syncCoordinationChannel.addEventListener('message', (event) => {
        if (!event.data || event.data.sender === syncTabID) return;
        if (event.data.type === 'sync-request') {
          void refreshLocalStateFromStorage();
          scheduleSync({}, 0);
        }
        if (event.data.type === 'sync-complete') {
          if (event.data.changed === false) void setIdleSyncStatus();
          else void refreshLocalStateFromStorage();
        }
        if (event.data.type === 'logout') {
          vaultSession.lock();
          void closeOfflineDatabaseConnection().finally(() => window.location.reload());
        }
        if (event.data.type === 'session-locked') void verifyPeerSession().catch(() => {});
        if (event.data.type === 'local-signout') void lockRevokedSession(false);
        if (event.data.type === 'dataset-changed') void verifyPeerDataset().catch(() => {});
        if (event.data.type === 'dataset-switched') {
          datasetChangePaused = true;
          syncCoordinator?.cancelScheduled();
          cancelActiveSyncRequests();
          serverEventClient?.disconnect();
          vaultSession.lock();
          void closeOfflineDatabaseConnection().finally(() => window.location.reload());
        }
      });
    }
  } catch (_) {
    syncCoordinationChannel = null;
  }

  function notifySyncRequested() {
    try {
      syncCoordinationChannel?.postMessage({type: 'sync-request', sender: syncTabID});
    } catch (_) {}
  }

  function notifySyncCompleted(changed) {
    // A pushed asset.create lets its bytes upload.
    startAssets();
    if (!changed && !screens.dashboard.classList.contains('hidden')) dashboardView.refreshTimes();
    updateAIButton();
    if (changed) {
      window.VylkNoteLinkView.refresh();
      void refreshTitleLinks();
    }
    if (!aiLoaded && prefs.aiEnabled && aiOnline()) void refreshAIUI();
    try {
      syncCoordinationChannel?.postMessage({type: 'sync-complete', changed, sender: syncTabID});
    } catch (_) {}
  }

  const feedback = window.VylkFeedback.create({
    document,
    isSyncInFlight: () => syncCoordinator?.inFlight() || false,
    localStorage,
    navigator,
    registerServiceWorker: (revision) => registerServiceWorker(revision),
    beforeReload: persistBeforeSessionExit,
    requestFrame: (callback) => requestAnimationFrame(callback),
    window,
  });
  let pendingDialog = null;
  const beginSyncStatusPresentation = () => {
    if (!isDirty) feedback.beginStatusPresentation();
  };
  const cacheAppVersion = feedback.cacheVersion;
  const clearSyncDiagnostic = feedback.clearDiagnostic;
  const finishSyncStatusPresentation = (state) => {
    feedback.finishStatusPresentation(isDirty && state !== 'offline' ? 'saving' : state);
    void pendingDialog?.refresh();
  };
  const hideSyncPaused = feedback.hideSyncPaused;
  const setSyncDiagnostic = feedback.setDiagnostic;
  const setSyncStatus = (state) => {
    feedback.setStatus(isDirty && !['offline', 'unsaved'].includes(state) ? 'saving' : state);
    void pendingDialog?.refresh();
  };

  // Manual sync is a per-device choice; devices that never chose fall back to the old
  // account-wide setting.
  function manualSync() {
    const mode = deviceState?.get('syncMode');
    return mode ? mode === 'manual' : prefs.autoSave === false;
  }

  async function setManualSync(manual) {
    deviceState.set('syncMode', manual ? 'manual' : 'automatic');
    applySyncMode();
    // Back to automatic: send everything held for a manual sync now.
    if (!manual) return scheduleSync({}, 0);
    // Changes made under automatic sync still go out, and nothing written from here on.
    try {
      if (isDirty) await saveCurrentNote(false);
      await sealQueue();
      await syncNow({uploadSealed: true});
    } catch (error) {
      console.warn('could not send the changes made before manual sync', error);
    }
  }

  function applySyncMode() {
    applyEditorPrefs();
    updateManualSavePreferenceControl();
    void setIdleSyncStatus();
  }

  const showSyncPaused = feedback.showSyncPaused;
  const showSyncComplete = feedback.showSyncComplete;
  const showToast = feedback.showToast;
  $('#copy-app-version').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#app-version').textContent);
      showToast('Version copied.', 'success');
    } catch {
      showToast('Could not copy the version.');
    }
  });
  async function checkLoginVersion() {
    if (screens.login.classList.contains('hidden') || document.hidden) return;
    try {
      const response = await fetch('/api/vault/bootstrap', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        const config = await response.json();
        await datasetSwitch.inspect(config);
        cacheAppVersion(config);
      }
    } catch (_) {
      // A disconnected sign-in screen remains usable with a locally cached vault.
    }
  }

  function syncLoginVersionChecks(active) {
    if (!active) {
      if (loginVersionTimer) window.clearInterval(loginVersionTimer);
      loginVersionTimer = null;
      return;
    }
    if (loginVersionTimer) return;
    // Startup has just asked the same.
    if (!starting) void checkLoginVersion();
    loginVersionTimer = window.setInterval(() => void checkLoginVersion(), 60_000);
  }

  window.addEventListener('pagehide', () => syncLoginVersionChecks(false));
  const zenOverlays = window.VylkZenOverlays.create({
    document,
    getPreferences: () => prefs,
    getSource: editorSourceValue,
    getWordCount: () => (editorSource.zenActive() ? editorSource.zenEditor().wordCount() : null),
    isZen: () => Boolean(panelController?.zen()),
    window,
  });
  const cancelScheduledZenWordCount = zenOverlays.cancelWordCount;
  const scheduleZenWordCount = zenOverlays.scheduleWordCount;
  const updateZenOverlays = zenOverlays.update;
  const updateZenTitle = zenOverlays.updateTitle;
  // The header shows the title; #note-title holds the value the note saves.
  const updateEditorCrumb = () => {
    const title = $('#note-title').value.trim() || 'Untitled';
    $('#editor-crumb-title').textContent = title;
    $('#editor-crumb-title').title = title;
  };
  const sourceHighlight = window.VylkSourceHighlight.create({
    textarea: editorSourceTextarea,
    window,
    wrap: editorSourceWrap,
  });
  const caretController = window.VylkCaretController.create({
    document,
    getDocumentLength: () => editorDocumentLength,
    highlight: sourceHighlight,
    isZen: () => Boolean(panelController?.zen()),
    line: editorCurrentLine,
    textarea: editorSourceTextarea,
    window,
    wrap: editorSourceWrap,
  });
  const cancelScheduledZenCaretCenter = caretController.cancelZenCenter;
  const centerEditorCaretInView = caretController.center;
  const centerZenCaretNow = caretController.centerZen;
  const measureEditorCaret = caretController.measure;
  const scheduleEditorCaretCue = caretController.schedule;

  let finishScreenExit = null;

  function show(screen) {
    if (screen !== screens.editor) aiController?.close();
    zenToolbar?.hide();
    finishScreenExit?.();
    const outgoing = Object.values(screens).find((el) => !el.classList.contains('hidden'));
    if (screen !== screens.dashboard || screens.dashboard.classList.contains('hidden')) {
      screens.dashboard.classList.toggle(
        'returning-from-editor',
        screen === screens.dashboard && !screens.editor.classList.contains('hidden'),
      );
    }
    Object.values(screens).forEach((el) => el.classList.add('hidden'));
    screen.classList.remove('hidden');
    window.VylkMediaPlayer.pauseHidden();
    if (
      outgoing !== screen &&
      !(outgoing === screens.editor && currentSensitive) &&
      [screens.dashboard, screens.editor].includes(outgoing) &&
      [screens.dashboard, screens.editor].includes(screen) &&
      !window.VylkMotion.reduced(document, window)
    ) {
      outgoing.classList.add('screen-leaving');
      outgoing.setAttribute('inert', '');
      outgoing.setAttribute('aria-hidden', 'true');
      const finish = () => {
        window.clearTimeout(timer);
        outgoing.removeEventListener('animationend', onEnd);
        outgoing.classList.remove('screen-leaving');
        outgoing.removeAttribute('inert');
        outgoing.removeAttribute('aria-hidden');
        finishScreenExit = null;
      };
      const onEnd = (event) => {
        if (event.target === outgoing) finish();
      };
      // Background tabs can suppress animation events; bound DOM retention.
      const timer = window.setTimeout(finish, 190);
      outgoing.addEventListener('animationend', onEnd);
      finishScreenExit = finish;
    }
    syncLoginVersionChecks(screen === screens.login);
  }

  function showLoginScreen() {
    editorSource.resetZenSession();
    const blocked = Boolean(vaultSession.requiresSecureContext());
    $('#login-credentials').hidden = blocked;
    $('#login-secure-context-notice').hidden = !blocked;
    $('#login-password').disabled = blocked;
    if (!blocked) vaultSession.prepareUnlock();
    show(screens.login);
    (blocked ? $('#login-secure-context-notice a') : $('#login-password')).focus();
  }

  function clearCurrentNote() {
    aiController?.close();
    editorSessionGeneration++;
    currentNoteId = null;
    window.VylkRemoteImages.enter(null);
    currentRevision = 0;
    currentBaseRevision = null;
    isDirty = false;
  }

  let authenticationVaultCheck = null;
  function requireAuthentication() {
    aiController?.close();
    const revision = apiClient.authenticationRevision();
    authenticationRequired = true;
    syncCoordinator?.cancelScheduled();
    serverEventClient?.disconnect();
    if (datasetChangePaused) return;
    if (vaultSession.encrypted() && vaultSession.unlocked()) {
      // A replacement database also rejects the old cookie. Check identity before
      // treating that rejection as revocation and forgetting the previous key.
      if (authenticationVaultCheck?.revision === revision) return;
      const check = {revision, promise: null};
      authenticationVaultCheck = check;
      check.promise = vaultSession
        .bootstrap()
        .then(() => {
          if (!datasetChangePaused && revision === apiClient.authenticationRevision())
            return lockRevokedSession(true, revision);
        })
        .catch((error) => {
          if (
            error.code !== 'server_instance_changed' &&
            !datasetChangePaused &&
            revision === apiClient.authenticationRevision()
          )
            return lockRevokedSession(true, revision);
        })
        .finally(() => {
          if (authenticationVaultCheck === check) authenticationVaultCheck = null;
        });
      return;
    }
    vaultSetup?.closeForRoute();
    leaveDialogs();
    showLoginScreen();
    if (window.isSecureContext === false) {
      void vaultSession
        .bootstrap()
        .then(() => {
          if (revision !== apiClient.authenticationRevision()) return;
          vaultSetup.refresh();
          if (vaultSession.requiresSecureContext()) vaultSession.lock();
          showLoginScreen();
        })
        .catch(() => {});
    }
  }

  let sessionLock = null;
  function lockRevokedSession(broadcast = true, revision = apiClient.authenticationRevision()) {
    if (revision !== apiClient.authenticationRevision()) return Promise.resolve();
    if (sessionLock?.revision === revision) return sessionLock.promise;
    authenticationRequired = true;
    syncCoordinator?.cancelScheduled();
    cancelActiveSyncRequests();
    serverEventClient?.disconnect();
    const operation = {revision, promise: null};
    sessionLock = operation;
    operation.promise = (async () => {
      let saved = false;
      try {
        await persistBeforeSessionExit();
        saved = true;
      } finally {
        if (revision === apiClient.authenticationRevision()) {
          vaultSession.lock();
          await offlineStore.forgetRememberedVaultRoot();
          if (revision === apiClient.authenticationRevision()) {
            if (broadcast)
              syncCoordinationChannel?.postMessage({type: 'session-locked', sender: syncTabID});
            leaveDialogs();
            showLoginScreen();
            // Decrypted text stays in the editor, the lists and the dialogs until the page goes.
            // Changes that could not be saved are only on this page, so then it stays.
            if (saved && vaultSession.encrypted()) window.location.reload();
          }
        }
      }
    })()
      .catch((error) => {
        console.error('could not preserve local edits while locking', error);
        showToast('Could not save changes before locking. Keep this tab open.', 'warning');
      })
      .finally(() => {
        if (sessionLock === operation) sessionLock = null;
      });
    return operation.promise;
  }

  async function persistBeforeSessionExit() {
    if (!(await editIsSaved()))
      throw new Error('Could not save local changes. Try again before signing out.');
  }

  let observedServerInstanceID = null;
  async function handleServerIdentity(instanceID) {
    if (!instanceID) return;
    await datasetSwitch.inspect({...vaultSession.config(), instance_id: instanceID});
    const result = await offlineStore.checkServerIdentity(instanceID);
    if (result.blocked) {
      const error = new APIError(
        'The server database changed. Sync is paused. Restore the previous database and notes directory, then select Retry.',
        {status: 409, code: 'server_instance_changed', retryable: false},
      );
      showSyncPaused(error.message);
      throw error;
    }
    // Each tab owns its SSE high-water mark, even though IndexedDB is shared.
    if (observedServerInstanceID !== instanceID) serverEventClient?.resetPendingChanges();
    observedServerInstanceID = instanceID;
    return result.reconcile;
  }

  function beginSyncNetworkRequest() {
    syncNetworkRequestsInFlight++;
    if (!syncCoordinator?.inFlight()) setSyncStatus('syncing');
  }

  async function endSyncNetworkRequest() {
    syncNetworkRequestsInFlight = Math.max(0, syncNetworkRequestsInFlight - 1);
    if (syncNetworkRequestsInFlight === 0 && !syncCoordinator?.inFlight())
      await setIdleSyncStatus();
  }

  const apiClient = window.VylkAPIClient.create({
    fetch: (...args) => fetch(...args),
    http: window.VylkHTTP,
    onAuthenticationRequired: requireAuthentication,
    onDiagnostic: setSyncDiagnostic,
    onSyncRequestEnd: endSyncNetworkRequest,
    onSyncRequestStart: beginSyncNetworkRequest,
  });

  let peerDatasetCheck = null;
  let peerSessionCheck = null;

  function verifyPeerDataset() {
    if (!peerDatasetCheck) {
      const revision = apiClient.authenticationRevision();
      peerDatasetCheck = (async () => {
        // Notifications can outlive their sending tab's server/session. Only
        // the current server may identify the database; do not echo this check.
        const config = await apiClient.request('/api/vault/bootstrap', {cache: 'no-store'});
        if (revision !== apiClient.authenticationRevision()) return false;
        await datasetSwitch.inspect(config, {notify: false});
        return true;
      })().finally(() => {
        peerDatasetCheck = null;
      });
    }
    return peerDatasetCheck;
  }

  function verifyPeerSession() {
    if (!peerSessionCheck) {
      const revision = apiClient.authenticationRevision();
      peerSessionCheck = (async () => {
        if (!(await verifyPeerDataset()) || revision !== apiClient.authenticationRevision()) return;
        // A current 401 takes the normal revocation path. A valid cookie means
        // the notification belongs to a superseded session and is ignored.
        await apiClient.request('/api/check');
      })().finally(() => {
        peerSessionCheck = null;
      });
    }
    return peerSessionCheck;
  }
  const vaultSession = window.VylkVaultSession.create({
    apiClient,
    offlineStore,
    fileDetails: (id) => assetService.details(id),
    onBootstrap: (config) => datasetSwitch.inspect(config),
    onLock: () => {
      assetService?.reset();
      window.VylkMediaPlayer.release();
      assetsStarted = null;
      forgetWorkerAssetKeys();
      invalidateAIList();
      aiConfigurationGeneration++;
      zenToolbar?.hide();
      editorSource.resetZenSession();
    },
  });
  function assertActiveDataset() {
    if (datasetChangePaused)
      throw new APIError('Notes database changed. Sync is paused.', {
        status: 409,
        code: 'server_instance_changed',
        retryable: false,
      });
  }
  const api = async (...args) => {
    assertActiveDataset();
    return vaultSession.request(...args);
  };
  const cancelActiveSyncRequests = apiClient.cancelActiveSyncRequests;

  const imagePipeline = window.VylkImageCompress.create({window});
  const mediaFiles = window.VylkMediaFiles.create({window});
  const prepareFile = (file, options) =>
    mediaFiles.accepts(file) ? mediaFiles.prepare(file) : imagePipeline.prepare(file, options);
  assetService = window.VylkAssets.create({
    window,
    queueOperation,
    queuedOperations: () => pendingOperationsForNote('__assets__'),
    withdrawOperations: offlineStore.withdrawAssetOperations,
    discarded: {
      pending: () => getOfflineState(offlineStore.FILES_DISCARDED),
      done: () => offlineStore.setOfflineState(offlineStore.FILES_DISCARDED, false),
    },
    scheduleSync,
    prepareFile,
    makeThumb: imagePipeline.thumbnail,
    makeVideoThumb: mediaFiles.thumbnail,
    thumbnails: () => prefs.thumbnails,
    request: (path, options) => api(path, options),
    cipher: () => vaultSession.assetCipher(),
    extraHeaders: () => (vaultSession.encrypted() ? {'X-Vylk-Vault-Protocol': '1'} : {}),
    onUploadError: (message) => showToast(message, 'warning'),
    channel: window.BroadcastChannel ? new window.BroadcastChannel('vylk-assets') : null,
  });
  window.VylkAssetView.connect(assetService, document);
  // A reload would lose a file that is not saved on this device yet.
  window.addEventListener('beforeunload', (event) => {
    if (!assetService.adding()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  async function maskedSummary(id) {
    return window.VylkNoteSummary.masked(await getNoteSummary(id));
  }

  // Null when there is no such note, undefined while it may still download.
  async function findNote(id) {
    const complete = await noteListComplete();
    return (await maskedSummary(id)) || (complete ? null : undefined);
  }
  window.VylkNoteLinkView.connect(findNote, document);
  window.VylkLinkTargets.connect({
    complete: noteListComplete,
    notes: publicSummaries,
    files: () => assetService.list(),
    note: maskedSummary,
    currentNoteID: () => currentNoteId,
    when: (updated) => window.VylkDashboard.relativeTime(updated, new Date()),
    createNote: createLinkedNote,
  });
  let assetsStarted = null;
  function startAssets() {
    if (assetsStarted) {
      assetService.resume();
      return;
    }
    void window.VylkStorageFiles.keepDeviceData({storage: navigator.storage, localStorage}).catch(
      () => {},
    );
    assetsStarted = assetService.init().then(openRequestedAsset, (error) => {
      assetsStarted = null;
      console.warn('could not load files', error);
    });
  }

  // The service worker opens encrypted files with keys only an unlocked tab holds.
  navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data?.type !== 'vylk-asset-keys-request') return;
    const keys = vaultSession.assetKeys();
    if (keys) event.source?.postMessage({type: 'vylk-asset-keys', ...keys});
  });
  function forgetWorkerAssetKeys() {
    navigator.serviceWorker?.controller?.postMessage({type: 'vylk-asset-keys-clear'});
  }

  // A file opened in a tab while signed out or locked got the app; once the app can open
  // the file, it goes back to it. A file that came straight back stays here instead.
  let requestedAsset = window.VylkAssetLinks.assetIDFromURL(window.location.href);
  function openRequestedAsset() {
    const id = requestedAsset;
    requestedAsset = null;
    if (!id) return;
    const key = 'vylk-opened-asset';
    const [lastID, at] = (window.sessionStorage.getItem(key) || '').split(' ');
    if (lastID === id && Date.now() - Number(at) < 30_000) {
      showToast('Could not open that file.', 'warning');
      return;
    }
    window.sessionStorage.setItem(key, `${id} ${Date.now()}`);
    window.location.replace(`/assets/${id}`);
  }

  // Files pasted, dropped or picked are stored and linked at the caret. Images open in the
  // image editor first, so the caret is kept for when they are inserted. Until then the note
  // can change, here or on another device, or another note can open. `asLink` links a file
  // within the text, whatever it is.
  async function insertFiles(files, {asLink = false} = {}) {
    if (interactivePreviewSession.locked()) return;
    const {withEmbed} = window.VylkAssetLinks;
    const noteID = currentNoteId;
    // Text typed over the selection meanwhile stays; the files then go where it began.
    let place = editorSource.follow(editorSourceSelection());
    await imageEditor.add(files, {
      compress: prefs.imageQuality !== 'original',
      insert: (added) => {
        const links = asLink
          ? added.map((link) => (link[0] === '!' ? withEmbed(link, false, 'File') : link))
          : added;
        if (currentNoteId !== noteID) return void addLinksToNote(noteID, links);
        place.stop();
        const at = place.moveTo(editorSource.editedText());
        const caret = asLink ? insertInText(links.join(' '), at) : insertLinks(links, at);
        place = editorSource.follow(caret);
      },
      done: () => place.stop(),
    });
  }

  // Links files at the end of a note that was left before they were stored.
  async function addLinksToNote(noteID, links) {
    const add = ({content}) => ({
      content: `${content}${content && !content.endsWith('\n') ? '\n' : ''}${links.join('\n')}`,
    });
    const blocked = (await unresolvedConflictIDs()).has(noteID);
    if (!blocked && (await changeStoredNote(noteID, add).catch(() => false))) scheduleSync();
    else
      showToast(
        `Could not link the added ${links.length === 1 ? 'file' : 'files'} in the note.`,
        'warning',
      );
  }

  // Stores a new, empty note for a link to point at. Returns its ID, or null when it was not
  // stored: a link to it would lead nowhere.
  async function createLinkedNote(title) {
    const id = newLocalNoteID();
    const now = new Date().toISOString();
    const note = {
      id,
      title,
      tags: '',
      content: '',
      filename: `${id}.md`,
      revision: 0,
      base_revision: 0,
      base_content: '',
      base_title: '',
      base_tags: '',
      pending: true,
      created_at: now,
      updated_at: now,
    };
    const operation = {type: 'note.save', note_id: id, base_revision: 0, note};
    try {
      await saveLocalNoteAndQueue(note, operation);
    } catch (error) {
      console.error('could not create the linked note', error);
      showToast('Could not create the note. Free browser storage and try again.', 'warning');
      return null;
    }
    scheduleSync();
    void window.VylkNoteLinkView.refresh();
    return id;
  }

  // Inserts a link within the text at `at` and returns the caret after it.
  function insertInText(link, at) {
    const zenEditor = zenSourceIsActive() ? editorSource.zenEditor() : null;
    if (zenEditor) {
      zenEditor.setSelection(at.start, at.end);
      const {line} = zenEditor.visibleLocation(zenEditor.selection().start);
      const inCell = zenEditor.lines[line].block.type === 'table';
      zenEditor.replaceSelection(inCell ? link.replace(/\|/g, '\\|') : link, 'insertFromPaste');
      zenEditor.settle();
      return zenEditor.selection();
    }
    changeSourceText((text) => text.slice(0, at.start) + link + text.slice(at.end));
    return {start: at.start + link.length, end: at.start + link.length};
  }

  // Inserts links at `at` and returns the caret after them.
  function insertLinks(inserted, at) {
    const zenEditor = zenSourceIsActive() ? editorSource.zenEditor() : null;
    if (zenEditor) {
      zenEditor.setSelection(at.start, at.end);
      let {start, end} = zenEditor.selection();
      // A file dropped in a caption goes after its image.
      const captioned = zenEditor.captionAt(start, end);
      if (captioned) start = end = captioned.end;
      const [before, after] = window.VylkAssetLinks.breaksAround(zenEditor.source, start, end);
      const text = before + inserted.join('\n') + after;
      if (captioned) zenEditor.replaceRange(start, end, text, {inputType: 'insertFromPaste'});
      else zenEditor.replaceSelection(text, 'insertFromPaste');
      zenEditor.settle();
      // Text typed next goes below a file that has a line of its own.
      const line = zenEditor.visibleLocation(zenEditor.selection().start).line;
      if (zenEditor.lines[line].text === inserted.at(-1)) zenEditor.startParagraphBelow(line);
      return zenEditor.selection();
    }
    const textarea = document.querySelector('#note-content');
    const value = textarea.value;
    const start = Math.min(at.start, value.length);
    const end = Math.min(at.end, value.length);
    const before = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
    const after = end < value.length && value[end] !== '\n' ? '\n' : '';
    const text = before + inserted.join('\n') + after;
    textarea.value = value.slice(0, start) + text + value.slice(end);
    textarea.selectionStart = textarea.selectionEnd = start + text.length;
    textarea.dispatchEvent(new Event('input'));
    requestPreviewRender({announceBusy: true});
    return {start: start + text.length, end: start + text.length};
  }

  // Attach files in the block menu picks files to insert at the caret, and New file in the
  // list for links picks one to link there.
  const filePicker = Object.assign(document.createElement('input'), {type: 'file', multiple: true});
  filePicker.hidden = true;
  document.body.append(filePicker);
  filePicker.addEventListener('change', () => {
    const files = [...filePicker.files];
    filePicker.value = '';
    if (files.length) void insertFiles(files, {asLink: !filePicker.multiple});
  });
  document.addEventListener('zen-slash-action', (event) => {
    filePicker.multiple = event.detail.action !== 'link-file';
    filePicker.click();
  });

  function pastedFiles(transfer, kind) {
    const files = [...(transfer?.files || [])];
    if (!files.length) return [];
    // Rich text copied from an office app carries a picture of itself; the text wins.
    if (kind === 'paste' && [...(transfer.types || [])].includes('text/plain')) return [];
    return files;
  }

  for (const kind of ['paste', 'drop'])
    document.addEventListener(
      kind,
      (event) => {
        if (!event.target?.closest?.('#note-content, #zen-source-editor')) return;
        const files = pastedFiles(
          kind === 'paste' ? event.clipboardData : event.dataTransfer,
          kind,
        );
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void insertFiles(files);
      },
      true,
    );
  const syncFetch = async (...args) => {
    assertActiveDataset();
    return vaultSession.syncFetch(...args);
  };

  async function setIdleSyncStatus() {
    if (syncNetworkRequestsInFlight > 0 || syncCoordinator?.inFlight()) return;
    const generation = feedback.beginStatusCheck();
    try {
      const pending = await hasPendingOperations();
      if (
        !feedback.statusCheckIsCurrent(generation) ||
        syncNetworkRequestsInFlight > 0 ||
        syncCoordinator?.inFlight()
      )
        return;
      if (typeof document === 'undefined') return;
      setSyncStatus(
        syncCoordinator?.failed()
          ? 'offline'
          : !pending
            ? 'online'
            : manualSync()
              ? 'unsynced'
              : 'local',
      );
    } catch (error) {
      console.warn('could not determine pending sync status', error);
    }
  }

  // The list shows the first notes of a long download at once, then follows it once a second.
  let partialShownAt = -Infinity;
  const remoteNotes = window.VylkRemoteNotes.create({
    api,
    onPartial: () => {
      if (performance.now() - partialShownAt < 1000) return;
      if (screens.dashboard.classList.contains('hidden')) return;
      partialShownAt = performance.now();
      void refreshDashboard().catch(() => {});
    },
    getAllNoteSummaries: () => getNoteSummaries({deleted: true}),
    getCurrentNoteID: () => currentNoteId,
    getOfflineState,
    handleServerIdentity,
    prepareNote,
    handleActiveDeletion: async () => {
      clearCurrentNote();
      await loadDashboard({sync: false});
      setDashboardRoute({replace: true});
    },
    isDirty: () => isDirty,
    // Content edits rebase the AI review in updateOpenNote; only a deletion
    // leaves nothing to review.
    onActiveChange: (note) => {
      if (aiController && note === null && currentRevision > 0)
        aiController.invalidate('The note was deleted on another device.');
    },
    requestValue,
    setOfflineState: offlineStore.setOfflineState,
    updateOpenNote,
    withOfflineStore,
  });
  async function pullRemoteChanges(sent) {
    const page = await remoteNotes.pull(sent);
    return (await finishRetagging()) ? {...page, changed: true} : page;
  }
  async function reconcileLocalNotes() {
    const changed = await remoteNotes.reconcile();
    await finishRetagging();
    return changed;
  }

  // `[[Title]]` links open as links to their notes. The note itself changes only when it is
  // next edited, so the text it was opened with still reads as what is stored. While notes are
  // still to be downloaded, a title can turn out to name several, so none becomes a link.
  let noteTitles = [];
  let adopted = null;
  async function publicSummaries() {
    return (await getNoteSummaries()).filter((note) => !note.sensitive);
  }
  const readTitles = async () => ((await noteListComplete()) ? publicSummaries() : []);
  async function prepareNote({content}) {
    if (content?.includes('[[')) noteTitles = await readTitles();
  }
  function shownContent(stored) {
    adopted = window.VylkNoteLinks.adoption(stored, noteTitles);
    return adopted?.shown ?? stored;
  }
  // Notes came or got other titles: the open note shows what its `[[Title]]` links lead to now,
  // unless it was edited since.
  async function refreshTitleLinks() {
    if (!adopted) return;
    await prepareNote({content: adopted.stored});
    if (!adopted || isDirty || savedSnapshot.content !== adopted.stored) return;
    const {shown, stored} = adopted;
    if (editorSourceValue() !== shown) return;
    const next = shownContent(stored);
    if (next === shown) return;
    editorSource.updateValue(next);
    editButtons.schedule();
    aiController?.rebase();
    requestPreviewRender();
  }
  // The first edit stores those links, so each must still name that note.
  async function settleTitleLinks(snapshot) {
    const {adopted: links, content, noteID, savedSnapshot: saved, sessionGeneration} = snapshot;
    if (!links?.links.length || saved.content !== links.stored || content === links.stored)
      return snapshot;
    const titles = await readTitles().catch(() => []);
    const settle = (text) => window.VylkNoteLinks.readopt(text, links, titles);
    const settled = settle(content);
    if (settled === content) return snapshot;
    if (currentNoteId === noteID && editorSessionGeneration === sessionGeneration)
      changeAroundCaret(settle);
    return {...snapshot, content: settled};
  }
  function editorContent() {
    const value = editorSourceValue();
    return value === adopted?.shown ? adopted.stored : value;
  }

  function updateOpenNote(note) {
    if (currentNoteId !== note.id || isDirty) return;
    const titleChanged = $('#note-title').value !== (note.title || '');
    const tagsChanged = $('#note-tags').value !== (note.tags || '');
    const markdownChanged = editorContent() !== (note.content || '');
    // AI never shares the title or tags, so only body edits affect its review.
    if (!markdownChanged) aiController?.syncRevision(note.revision || 0);
    currentRevision = note.revision || 0;
    currentBaseRevision = note.base_revision ?? null;
    currentSensitive = Boolean(note.sensitive);
    savedSnapshot = {
      title: note.title || '',
      tags: note.tags || '',
      content: note.content || '',
      sensitive: currentSensitive,
    };
    if (titleChanged) {
      $('#note-title').value = savedSnapshot.title;
      updateEditorCrumb();
    }
    if (tagsChanged) setNoteTags(savedSnapshot.tags);
    if (!markdownChanged) return;
    zenToolbar?.hide();
    editorSource.updateValue(shownContent(savedSnapshot.content));
    editButtons.schedule();
    aiController?.rebase();
    requestPreviewRender({announceBusy: true});
  }

  let conflictResolver;
  const mergeVersions = (base, local, other) =>
    window.VylkMerge?.mergeNoteVersions(base, local, other) || null;
  const conflictActions = window.VylkConflictActions.create({
    clearCurrentNote,
    closeResolver: () => conflictResolver.close(),
    getConflict: getUnresolvedConflict,
    isCurrentNote: (noteID) => currentNoteId === noteID,
    isDashboardVisible: () => !screens.dashboard.classList.contains('hidden'),
    loadDashboard,
    mergeVersions,
    newNoteID: newLocalNoteID,
    queueOperationInStores,
    refreshDashboard,
    requestValue,
    scheduleSync,
    selectNote: (noteID, note) => {
      currentNoteId = noteID;
      isDirty = false;
      updateOpenNote(note);
    },
    setDashboardRoute,
    setNoteRoute,
    showResolver: (conflict) => showConflictResolver(conflict),
    showToast,
    unresolvedConflictKey,
    withOfflineStore,
  });
  const modalController = window.VylkModal.create({
    document,
    window,
    routed: (modal) => modal.id === 'prefs-modal',
    onEscape: dismissModal,
  });
  function dismissModal(modal) {
    if (modal.id === 'conflict-modal') conflictResolver.close();
    else if (modal.id === 'prefs-modal') closePreferences();
    else if (modal.id === 'login-recovery-modal') $('#login-recovery-close').click();
    else if (modal.id === 'login-recovery-entry-modal') $('#login-recovery-entry-close').click();
    else if (modal.id === 'login-recovery-lost-modal') $('#login-recovery-lost-close').click();
    else if (modal.id === 'sensitive-note-modal') answerSensitive(false);
    else if (modal.id === 'delete-note-modal') $('#delete-note-cancel').click();
    else if (modal.id === 'image-edit-modal') $('#image-edit-cancel').click();
    else if (modal.id === 'device-signout-modal') $('#device-signout-cancel').click();
    else if (modal.id === 'large-file-modal') $('#large-file-close').click();
    else if (modal.id === 'password-modal') passwordDialog.dismiss();
    else if (modal.id === 'dataset-switch-modal') datasetSwitch.keepChanges();
    else if (modal.classList.contains('vault-credential-modal')) vaultSetup.closeDialog(modal);
    else modalController.close(modal);
  }
  // Nothing of a session stays in front of the sign-in screen, whose own dialogs do.
  function leaveDialogs() {
    if (!screens.login.classList.contains('hidden')) return;
    for (const modal of modalController.stack())
      if (modal.id === 'prefs-modal') closeModal(modal);
      else dismissModal(modal);
  }
  const openModal = modalController.open;
  const closeModal = modalController.close;

  const sensitiveModal = $('#sensitive-note-modal');
  let pendingSensitive = null;
  function confirmSensitive(id) {
    if (pendingSensitive?.id === id) return pendingSensitive.promise;
    if (pendingSensitive) answerSensitive(false);
    const pending = {id};
    pending.promise = new Promise((resolve) => {
      pending.resolve = resolve;
    });
    pendingSensitive = pending;
    openModal(sensitiveModal);
    return pending.promise;
  }
  function answerSensitive(open) {
    closeModal(sensitiveModal);
    pendingSensitive?.resolve(open);
    pendingSensitive = null;
  }
  $('#sensitive-note-open').addEventListener('click', () => answerSensitive(true));
  $('#sensitive-note-cancel').addEventListener('click', () => answerSensitive(false));
  sensitiveModal
    .querySelector('.modal-backdrop')
    .addEventListener('click', () => answerSensitive(false));

  let answerLarge = null;
  const {formatBytes} = window.VylkAssets;
  function confirmLargeAdd(files) {
    const [{name, size}] = files;
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const one = files.length === 1;
    answerLarge?.(false);
    $('#large-file-title').textContent = one
      ? 'Add large file?'
      : `Add ${files.length} large files?`;
    $('#large-file-copy').textContent =
      `${one ? `${name} is ${formatBytes(size)}` : `They are ${formatBytes(total)} in total`}. ${one ? 'It' : 'They'} will be uploaded to your server and count towards its storage.`;
    openModal($('#large-file-modal'));
    return new Promise((resolve) => (answerLarge = resolve));
  }
  function finishLargeFile(value) {
    closeModal($('#large-file-modal'));
    answerLarge?.(value);
    answerLarge = null;
  }
  $('#large-file-confirm').addEventListener('click', () => finishLargeFile(true));
  for (const id of ['#large-file-cancel', '#large-file-close'])
    $(id).addEventListener('click', () => finishLargeFile(false));
  const errors = window.VylkErrors.create({document, openModal, closeModal});
  datasetSwitch = window.VylkDatasetSwitch.create({
    document,
    errors,
    offlineStore,
    openModal,
    closeModal,
    fetchBootstrap: () => apiClient.request('/api/vault/bootstrap', {cache: 'no-store'}),
    prepareSwitch: (config) => feedback.prepareReload(config.revision),
    endSession: async () => {
      const response = await fetch('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Could not sign out. Try again.');
      // A browser with a large cache takes long to clear it, so nothing waits for this.
      void fetch('/api/vault/clear-browser?only=cache', {
        method: 'POST',
        headers: {'X-Vylk-Vault-Protocol': '1'},
        keepalive: true,
      }).catch((error) => console.warn('could not clear cached files', error));
    },
    pause: () => {
      $('#app').classList.remove('booting');
      datasetChangePaused = true;
      syncCoordinator?.cancelScheduled();
      cancelActiveSyncRequests();
      serverEventClient?.disconnect();
      if (Object.values(screens).every((screen) => screen.classList.contains('hidden')))
        showLoginScreen();
      for (const screen of Object.values(screens)) screen.setAttribute('inert', '');
      const message =
        'This server has different notes. Sync is paused. Your changes are saved on this device.';
      // The banner keeps the paused state visible in the app; the toast also reaches the
      // sign-in screen, where the banner is not shown.
      showSyncPaused(message);
      showToast(message, 'error');
    },
    resume: () => {
      datasetChangePaused = false;
      for (const screen of Object.values(screens)) screen.removeAttribute('inert');
      hideSyncPaused();
    },
    broadcast: (message) => {
      try {
        syncCoordinationChannel?.postMessage({...message, sender: syncTabID});
      } catch (_) {}
    },
    switched: async (config, cleared) => {
      for (const key of [
        'vylk-prefs',
        'vylk-device-state',
        'theme',
        LINK_PREVIEWS,
        ...window.VylkRemoteImages.KEYS,
        window.VylkStartingPassword.KEY,
      ])
        localStorage.removeItem(key);
      // What this cannot clear goes before the files are next opened.
      if (cleared)
        await assetService.clear().catch((error) => console.warn('could not delete files', error));
      vaultSession.lock();
      setDashboardRoute({replace: true});
      // Keep the revisioned application cache; it contains no account/note data.
      window.location.reload();
    },
  });
  conflictResolver = window.VylkConflictResolver.create({
    closeModal,
    document,
    getConflict: getUnresolvedConflict,
    onAcceptDeletion: conflictActions.acceptDeletion,
    onKeepCopy: conflictActions.keepCopy,
    onKeepDeletedCopy: conflictActions.keepDeletedCopy,
    onSaveResolution: conflictActions.save,
    openModal,
  });
  const showConflictResolver = conflictResolver.showEdit;
  async function showConflictResolverFor(id, shouldShow) {
    if (currentNoteId !== id && (await getNoteSummary(id))?.sensitive) return false;
    return conflictResolver.showFor(id, shouldShow);
  }

  function closePreferences() {
    if (vaultSetup.busy()) return;
    if (isAppPreferencesRoute()) {
      history.go(-(history.state?.preferencesDepth || 1));
      return;
    }
    closeModal($('#prefs-modal'));
  }

  const conflictWorkflow = window.VylkConflictWorkflow.create({
    api,
    getCurrentNoteID: () => currentNoteId,
    getLocalNote,
    isDashboardVisible: () => !screens.dashboard.classList.contains('hidden'),
    isDirty: () => isDirty,
    latestLaterOperation,
    mergeVersions: window.VylkMerge?.mergeNoteVersions,
    recordConflict: conflictActions.record,
    newNoteID: newLocalNoteID,
    pendingOperationsForNote,
    putLocalNote,
    queueOperation,
    queueOperationInStores,
    queueOperationPayload,
    refreshDashboard,
    removeLocalNote,
    removePendingOperation: removePendingOperationIfIdentityMatches,
    requestValue,
    sameNote: offlineStore.sameNote,
    saveCurrentNote,
    selectNoteID: (noteID) => {
      currentNoteId = noteID;
    },
    setNoteRoute,
    showNoteInEditor: showConflictedNote,
    showResolver: showConflictResolver,
    supersedeOperations: supersedeQueuedNoteOperations,
    updateOpenNote,
    withOfflineStore,
  });
  const createConflictResolution = conflictWorkflow.prepare;
  const loadConflictRemoteNote = conflictWorkflow.loadRemoteNote;
  const mergeConflictedNote = conflictWorkflow.merge;

  const compactedOperations = window.VylkCompactedOperations.create({
    api,
    clearCurrentNote,
    getCurrentNoteID: () => currentNoteId,
    isDirty: () => isDirty,
    loadDashboard,
    queueOperationPayload,
    removePendingOperation: removePendingOperationIfIdentityMatches,
    requestValue,
    setDashboardRoute,
    updateOpenNote,
    withOfflineStore,
  });
  const acknowledgeCompactedOperation = compactedOperations.acknowledge;

  const syncPushBatchLimit = 100;
  const syncPushBatchByteLimit = 3 * 1024 * 1024;
  const syncBatch = window.VylkSyncBatch.create({withOfflineStore});
  const claimPendingOperationBatch = syncBatch.claim;
  const outgoingSyncOperation = window.VylkSyncBatch.serialize;

  const resolvePreferenceConflict = window.VylkPreferenceConflicts.create({
    api,
    applyPreferences: (next) => {
      prefs = next;
      localStorage.setItem('vylk-prefs', JSON.stringify(prefs));
      applyPrefs();
      renderShortcutPreferences();
    },
    mergeNestedPatch: mergeNestedPreferencePatch,
    normalize: normalizePrefs,
    queueOperationInStores,
    queueOperationPayload,
    requestValue,
    scheduleSync,
    showToast,
    valuesEqual: preferenceValuesEqual,
    withOfflineStore,
  });

  const syncAcknowledgements = window.VylkSyncAcknowledgements.create({
    acknowledgeCompacted: acknowledgeCompactedOperation,
    commitNoteAcknowledgement: offlineStore.commitNoteAcknowledgement,
    applyPreferencesRevision: (revision) => {
      prefs = normalizePrefs({...prefs, revision: revision || prefs.revision});
      localStorage.setItem('vylk-prefs', JSON.stringify(prefs));
      applyPrefs();
    },
    createConflictResolution,
    getCurrentNoteID: () => currentNoteId,
    getLocalNote,
    isDirty: () => isDirty,
    latestLaterOperation,
    loadConflictRemoteNote,
    mergeConflictedNote,
    pendingOperationsForNote,
    putLocalNote,
    queueOperation,
    rebaseOperations: rebaseQueuedNoteOperations,
    refreshDashboard,
    removeLocalNote,
    removePendingOperation: removePendingOperationIfIdentityMatches,
    resolvePreferenceConflict,
    setCurrentRevision: (revision, baseRevision) => {
      currentRevision = revision;
      currentBaseRevision = baseRevision;
      aiController?.syncRevision(revision);
    },
    showConflictResolverFor,
    showToast,
    updateOpenNote,
  });
  const applySyncAcknowledgement = syncAcknowledgements.apply;

  // Takes a change the server refuses out of the queue. A file stays with its upload, which
  // says why.
  async function setAsideRefused(operation, reason, code) {
    if (operation.type !== 'asset.create') {
      const taken = await quarantineQueueOperation(operation, reason);
      if (taken) showToast('A local change needs attention before it can sync.', 'warning');
      return taken;
    }
    const {id} = operation.asset;
    const name = assetService.info(id)?.meta?.name || 'A file';
    const why =
      code === 'asset_too_large'
        ? 'Larger than this server allows'
        : 'The server did not accept this file';
    await assetService.refuseUpload(id, why);
    showToast(`${name} was not uploaded. ${why}.`, 'warning');
    return quarantineQueueOperation(operation, reason);
  }

  const flushPendingChanges = window.VylkSyncPusher.create({
    APIError,
    apiErrorFromPayload,
    applyAcknowledgement: applySyncAcknowledgement,
    byteLimit: syncPushBatchByteLimit,
    claimBatch: claimPendingOperationBatch,
    getDeviceID: syncDeviceID,
    getInstanceID: () => getOfflineState('serverInstanceID'),
    initialBatchLimit: syncPushBatchLimit,
    quarantine: setAsideRefused,
    repairSequenceGap: repairSyncSequenceGap,
    requireAuthentication,
    serialize: outgoingSyncOperation,
    showToast,
    syncFetch,
  });

  const syncLeadership = window.VylkSyncLeadership.create({
    navigator,
    onUnavailable: () => scheduleSync({}, 500),
    requestValue,
    tabID: syncTabID,
    window,
    withOfflineStore,
  });
  const withSyncLeadership = syncLeadership.run;

  function scheduleSync(options = {}, delayMs = 75) {
    if (credentialChangePaused || datasetChangePaused || authenticationRequired) return;
    return syncCoordinator.schedule(options, delayMs);
  }

  function syncNow(options = {}) {
    if (credentialChangePaused || datasetChangePaused || authenticationRequired)
      return Promise.resolve(false);
    return syncCoordinator.now(options);
  }

  function markServerOffline() {
    syncCoordinator.markOffline();
  }

  syncCoordinator = window.VylkSyncCoordinator.create({
    apiClient,
    canSync: () => !credentialChangePaused && !datasetChangePaused && !authenticationRequired,
    canUpload: () => !manualSync(),
    authenticationRequired: () => authenticationRequired,
    clearDiagnostic: clearSyncDiagnostic,
    connectEvents: () => connectServerEvents(),
    document,
    feedback,
    finishStatus: finishSyncStatusPresentation,
    flush: async (uploads) => {
      const sent = await flushPendingChanges(uploads);
      if (uploads() === 'all') void tagColors.flush({held: true});
      return sent;
    },
    getCursor: () => getOfflineState('syncSequence'),
    getHydrationState: () => dashboardHydrationState,
    getPendingOperations: pendingOperations,
    hasPendingOperations,
    hideSyncPaused,
    showSyncPaused,
    isDashboardVisible: () => !screens.dashboard.classList.contains('hidden'),
    isEditorDirty: () => isDirty,
    isEditorVisible: () => !screens.editor.classList.contains('hidden'),
    leadership: withSyncLeadership,
    localStorage,
    notifyCompleted: notifySyncCompleted,
    onAuthenticationRequired: () => {
      requireAuthentication();
      showToast('Your session expired. Sign in again.', 'warning');
    },
    onOffline: () => {
      if (dashboardHydrationState === 'loading') {
        dashboardHydrationState = 'offline-empty';
        void refreshDashboard().catch((error) =>
          console.warn('could not render offline empty state', error),
        );
      }
      setSyncStatus('offline');
      updateAIButton();
    },
    pull: pullRemoteChanges,
    reconcileLocal: reconcileLocalNotes,
    refreshDashboard,
    saveCurrentNote,
    serverEventsConnected: () => serverEventClient?.connected() || false,
    serverWorkRemains: (cursor) => serverEventClient?.workRemains(cursor) || false,
    setDiagnostic: setSyncDiagnostic,
    setHydrationState: (state) => {
      dashboardHydrationState = state;
    },
    showToast,
    startStatus: beginSyncStatusPresentation,
    window,
  });

  serverEventClient = window.VylkServerEvents.create({
    cacheVersion: cacheAppVersion,
    onAuthenticationRequired: () => void lockRevokedSession(),
    getOfflineState,
    getPreferenceRevision: () => prefs.revision,
    isSyncInFlight: () => syncCoordinator.inFlight(),
    loadPreferences: loadPrefs,
    onTagSettingsChanged: () => void tagColors.refresh(),
    onAssetsChanged: (sequence) => assetService.onServerChange(sequence),
    onAIChanged: () => {
      if (aiOnline()) void aiController?.refresh();
      void aiAgents?.then((agents) => agents.refresh()).catch(() => {});
      void refreshAIUI();
      if (aiSettings && !$('#prefs-panel-ai').hidden) void aiSettings.refresh().catch(() => {});
    },
    onHeartbeat: () => {
      if (!syncCoordinator.failed()) {
        if (!syncCoordinator.inFlight()) void setIdleSyncStatus();
        return;
      }
      scheduleSync({reconcile: true});
    },
    scheduleSync,
    syncNow,
    window,
  });
  const connectServerEvents = () => {
    if (!credentialChangePaused && !datasetChangePaused && !authenticationRequired)
      serverEventClient.connect();
  };
  const disconnectServerEvents = serverEventClient.disconnect;
  const isServerEventsHealthy = serverEventClient.healthy;

  // --- Auth ---
  const encryptionStatus = window.VylkEncryptionStatus.create({
    document,
    vaultSession,
    visible: () => prefs.showEncryptionStatus,
    openModal,
    closeModal,
    openEncryptionSettings: () => openPreferences({section: 'encryption'}),
  });
  // A new password ends this device's session, so nothing may use it until the next one.
  async function pauseForNewSession() {
    credentialChangePaused = true;
    await persistBeforeSessionExit();
    syncCoordinator.cancelScheduled();
    cancelActiveSyncRequests();
    disconnectServerEvents();
    await syncCoordinator.waitForIdle();
  }
  function resumeWithNewSession() {
    credentialChangePaused = false;
    if (authenticationRequired || (vaultSession.encrypted() && !vaultSession.unlocked())) return;
    connectServerEvents();
    scheduleSync();
  }
  const passwordDialog = window.VylkPasswordDialog.create({
    document,
    errors,
    vaultSession,
    openModal,
    closeModal,
    beforeChange: pauseForNewSession,
    afterChange: resumeWithNewSession,
    onChanged: (session) => {
      startingPassword.update(session);
      vaultSetup.refresh();
      showToast('Password changed.', 'success');
    },
  });
  const openPassphrasePreferences = () =>
    preferencesDialog.open({route: 'push', section: 'encryption', detail: 'passphrase'});
  const startingPassword = window.VylkStartingPassword.create({
    document,
    localStorage,
    changePassword: () =>
      vaultSession.encrypted() ? openPassphrasePreferences() : passwordDialog.open(),
  });
  $('#account-change-password').addEventListener('click', () => passwordDialog.open());
  const vaultSetup = window.VylkVaultSetup.bind({
    vaultSession,
    passwordDialog,
    onRefresh: encryptionStatus.render,
    document,
    errors,
    openModal,
    closeModal,
    showEncryption: async () => {
      if (!$('#prefs-modal').classList.contains('hidden')) return;
      const restoringPreferences = isAppPreferencesRoute();
      await preferencesDialog.open({
        route: restoringPreferences ? 'none' : 'push',
        section: 'encryption',
      });
      if (!restoringPreferences)
        setPreferencesRoute({section: 'encryption', detail: 'setup', replace: true});
    },
    onDismiss: () => {
      if (!isAppPreferencesRoute() || !history.state?.detail) return;
      if ((history.state.preferencesDepth || 1) > 1) history.back();
      else setPreferencesRoute({section: 'encryption', replace: true});
    },
    filesNote: () => storageFiles.setupNote(),
    beforeMigration: async () => {
      if (!(await editIsSaved())) {
        throw new Error('Save the current note before setting up encryption.');
      }
      // A file queued before encryption would otherwise upload unencrypted afterwards.
      const queued = assetService.list().filter((row) => row.state === 'uploading').length;
      if (queued)
        throw new Error(
          `Finish or cancel ${queued === 1 ? '1 upload' : `${queued} uploads`} first.`,
        );
    },
    beforeCredentialChange: pauseForNewSession,
    afterCredentialChange: resumeWithNewSession,
    onCredentialChanged: (session) => {
      startingPassword.update(session);
      vaultSetup.refresh();
      setPreferencesRoute({section: 'encryption', replace: true});
      showToast('Changes saved.', 'success');
    },
    onComplete: () => {
      if (isAppPreferencesRoute()) {
        const returnRoute = history.state?.returnRoute;
        if (returnRoute?.screen === 'note' && returnRoute.noteID) {
          setNoteRoute(returnRoute.noteID, {replace: true});
        } else {
          setDashboardRoute({replace: true});
        }
      }
      window.location.reload();
    },
  });
  window.VylkLabeledInput.bind(document);
  window.VylkDevices.bind({
    api,
    document,
    errors,
    showToast,
    openModal,
    closeModal,
    beforeSignOut: persistBeforeSessionExit,
    onCurrentDeviceRevoked: lockRevokedSession,
    getCurrentDeviceID: syncDeviceID,
    onLocalSignOut: async () => {
      localStorage.setItem('vylk-local-signout', '1');
      await lockRevokedSession(false);
      // Cookies cannot be revoked offline. Other tabs must also honor the local
      // sign-out marker rather than treating the still-valid cookie as unlocked.
      syncCoordinationChannel?.postMessage({type: 'local-signout', sender: syncTabID});
    },
  });
  window.VylkAuth.bind({
    errors,
    showToast,
    onSignedIn: () => localStorage.removeItem('vylk-local-signout'),
    onSession: startingPassword.update,
    cacheVersion: cacheAppVersion,
    closeModal,
    clearDiagnostic: clearSyncDiagnostic,
    connectEvents: connectServerEvents,
    document,
    handleServerIdentity,
    loadPreferences: (...args) => loadPrefs(...args),
    openModal,
    openPassphrasePreferences,
    restoreRoute: (...args) => restoreRoute(...args),
    scheduleSync,
    vaultSetup,
    vaultSession,
    setAuthenticationRequired: (required) => {
      authenticationRequired = required;
    },
    showLogin: () => {
      clearCurrentNote();
      setDashboardRoute({replace: true});
      closeModal($('#restore-defaults-modal'));
      closeModal($('#shortcut-reset-modal'));
      vaultSetup.closeForRoute();
      closeModal($('#prefs-modal'));
      showLoginScreen();
    },
  });

  // --- Dashboard ---
  async function unresolvedConflictIDs() {
    const records = await withOfflineStore(['state'], 'readonly', (stores) =>
      requestValue(stores.state.getAll()),
    );
    return new Set(
      records
        .filter((record) => record.key.startsWith('unresolvedConflict:') && record.value?.note_id)
        .map((record) => record.value.note_id),
    );
  }

  // Tag settings sync through /api/tag-settings, sealed by the vault when it is encrypted.
  // The offline copy lives in the encrypted offline store, scoped to one server and vault.
  function tagSettingsScope() {
    const config = vaultSession.config() || {};
    return {
      instance: config.instance_id || '',
      encrypted: config.mode === 'encrypted',
      key: `${config.instance_id || ''}:${config.mode || ''}:${config.vault_id || ''}:${config.epoch || 0}`,
    };
  }
  const tagSettingsRemote = {
    async list() {
      const {tags} = await vaultSession.request('/api/tag-settings');
      if (!vaultSession.encrypted())
        return tags.map(({id, name, color, bar, revision}) => ({id, name, color, bar, revision}));
      const rows = [];
      for (const row of tags) {
        try {
          rows.push({
            id: row.id,
            revision: row.revision,
            ...(await vaultSession.openTagSetting(row)),
          });
        } catch (error) {
          // An unreadable row is skipped rather than blocking every tag.
          console.warn('could not open tag setting', error);
        }
      }
      return rows;
    },
    async put(id, setting, revision) {
      const body = vaultSession.encrypted()
        ? await vaultSession.sealTagSetting(id, setting)
        : setting;
      const saved = await vaultSession.request(`/api/tag-settings/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          ...(revision ? {'If-Match': String(revision)} : {'If-None-Match': '*'}),
        },
      });
      return {id, ...setting, revision: saved.revision};
    },
    async remove(id, revision) {
      await vaultSession.request(`/api/tag-settings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {'If-Match': String(revision)},
      });
    },
  };
  const tagSettingsCache = {
    async read() {
      const saved = await getOfflineState('tagSettings');
      if (!saved?.state) return null;
      const scope = tagSettingsScope();
      if (saved.scope?.key === scope.key) return saved.state;
      // Same server, now encrypted: the server dropped its plaintext rows, so every tag
      // uploads again, sealed.
      if (saved.scope?.instance === scope.instance && !saved.scope.encrypted && scope.encrypted) {
        const tags = new Map(saved.state.rows.map((row) => [row.id, row]));
        for (const {id, ...edit} of saved.state.pending)
          if (edit.type === 'delete') tags.delete(id);
          else tags.set(id, {id, ...edit});
        return {
          rows: [],
          pending: [...tags.values()].map(({id, name, color, bar}) => ({
            id,
            type: 'put',
            name,
            color,
            bar,
          })),
        };
      }
      return null;
    },
    write(state) {
      const scope = tagSettingsScope();
      const sent = scope.encrypted && !state.pending.length;
      return offlineStore.saveTagSettings({scope, state}, {sent});
    },
  };
  const tagColors = window.VylkTagColors.create({
    // The name of a new tag waits with the note that has it.
    holdNew: () => manualSync(),
    remote: tagSettingsRemote,
    cache: tagSettingsCache,
    onChange: () => {
      tagInput.refresh();
      renderTagsLine();
      void refreshDashboard();
    },
  });
  deviceState = window.VylkDeviceState.create({
    api,
    storage: window.localStorage,
    onChange: () => {
      dashboardView.applyDeviceState();
      panelController?.reloadRatio();
      applySyncMode();
    },
  });
  window.addEventListener('online', () => void deviceState.save());
  window.addEventListener('storage', (event) => deviceState.onStorage(event));
  const LEGACY_TAG_COLORS = 'vylk.mock.tagColors';
  async function loadTagSettings() {
    await tagColors.load();
    // Colours from the browser-only version move to the server once.
    try {
      const legacy = window.localStorage.getItem(LEGACY_TAG_COLORS);
      if (legacy !== null) {
        tagColors.adopt(legacy);
        window.localStorage.removeItem(LEGACY_TAG_COLORS);
      }
    } catch {
      // Storage may be blocked; there is then nothing to adopt.
    }
  }
  window.addEventListener('online', () => void tagColors.flush());
  const tagInput = window.VylkTagInput.create({
    document,
    field: $('#note-options-tags'),
    entry: $('#note-tags-entry'),
    loadNotes: publicSummaries,
    tagColors,
  });

  // `#note-tags` holds the saved tags; Edit note edits a draft of them.
  function setNoteTags(value) {
    $('#note-tags').value = value || '';
    renderTagsLine();
  }

  // The optional tags line above the note.
  function renderTagsLine() {
    $('.note-tags-line-chips').replaceChildren(
      ...window.VylkTags.split($('#note-tags').value).map((tag) => {
        const chip = document.createElement('li');
        chip.className = 'tag';
        chip.dataset.color = tagColors.get(tag) || '';
        const dot = document.createElement('span');
        dot.className = 'tag-dot';
        dot.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'tag-name';
        name.textContent = tag;
        chip.append(dot, name);
        return chip;
      }),
    );
  }

  // Phones dock the view controls below the note; wider screens follow the preference.
  const narrowScreen = window.matchMedia('(max-width: 40em)');
  function placeNoteChrome() {
    const position = narrowScreen.matches ? 'docked' : prefs.viewControlsPosition;
    const editor = $('#editor');
    editor.dataset.viewControls = position;
    $('.note-tags-line').hidden = !prefs.showTags;
    editor.classList.toggle('shows-note-strip', prefs.showTags || position === 'above-editor');
    const toolbar = $('#editor .editor-toolbar');
    const [home, place] = {
      'top-bar': [$('#editor .header-right'), 'prepend'],
      'editor-corner': [$('#editor-panels'), 'prepend'],
      'above-editor': [$('#editor .note-strip'), 'append'],
      docked: [$('#editor .editor-body'), 'append'],
    }[position];
    if (toolbar.parentElement !== home) home[place](toolbar);
  }
  narrowScreen.addEventListener('change', placeNoteChrome);

  // Saves a change to a note, open or not, as an ordinary queued save.
  // False when `change` returns null, which leaves the note as it is.
  async function changeStoredNote(id, change) {
    const note = await getLocalNote(id);
    const changed = note && change(note);
    if (!changed) return false;
    const baseRevision = note.pending
      ? (note.base_revision ?? note.revision ?? 0)
      : (note.revision ?? 0);
    const next = {
      ...note,
      updated_at: new Date().toISOString(),
      ...changed,
      pending: true,
      base_revision: baseRevision,
      base_title: note.pending ? (note.base_title ?? note.title ?? '') : note.title || '',
      base_tags: note.pending ? (note.base_tags ?? note.tags ?? '') : note.tags || '',
      base_content: note.pending ? (note.base_content ?? '') : note.content || '',
    };
    const saved = await saveLocalNoteAndQueue(
      next,
      {type: 'note.save', note_id: note.id, base_revision: baseRevision, note: next},
      note,
      note,
    );
    // Another tab saved the note in between.
    if (!saved) return changeStoredNote(id, change);
    if (note.id === currentNoteId) updateOpenNote(saved);
    return true;
  }

  // Renames `from` to `to` on every note, or removes it when `to` is null. Each change is
  // an ordinary queued save; notes with an unresolved conflict are left for the resolver. Notes
  // that are still to be downloaded change when they are here.
  async function retagNotes(from, to) {
    if (isDirty || noteSaver.hasPendingSave())
      if ((await saveCurrentNote(false)) === false) throw new Error('could not save the open note');
    const coming = !(await noteListComplete());
    const at = new Date().toISOString();
    if (coming)
      await offlineStore.changeTagRenames((renames) => [
        ...renames,
        {id: newLocalNoteID(), from, to, at},
      ]);
    const result = await retagStoredNotes(from, to);
    // They may all have come meanwhile.
    if (coming) await finishRetagging();
    return {...result, coming};
  }

  // True when notes changed.
  async function finishRetagging() {
    let retagged = false;
    try {
      const renames = await offlineStore.getTagRenames();
      if (!renames.length || !(await noteListComplete())) return false;
      for (const {id, from, to, at} of renames) {
        if ((await retagStoredNotes(from, to, at)).changed) retagged = true;
        await offlineStore.changeTagRenames((left) => left.filter((rename) => rename.id !== id));
      }
    } catch (error) {
      // They stay for the next sync.
      console.warn('could not change the tags of downloaded notes', error);
    }
    return retagged;
  }

  // When a note was last edited here, as far as the server does not have it. A rename of its tags
  // is no such edit: `retagged` tells, as long as it came last.
  const editedAt = ({pending, updated_at: updated, retagged}) =>
    !pending ? '' : retagged?.at === updated ? retagged.edited : updated;

  // `after` leaves out notes edited here since then, which may have the tag on purpose.
  async function retagStoredNotes(from, to, after = null) {
    const [summaries, conflicts] = await Promise.all([getNoteSummaries(), unresolvedConflictIDs()]);
    const at = new Date().toISOString();
    let changed = 0;
    let skipped = 0;
    for (const summary of summaries) {
      if (!window.VylkTags.split(summary.tags).includes(from)) continue;
      if (conflicts.has(summary.id)) {
        skipped++;
        continue;
      }
      // Saving needs the body; read each tagged note only when it changes.
      const retag = (note) =>
        after && editedAt(note) > after
          ? null
          : {
              tags: window.VylkTags.replace(note.tags, from, to),
              updated_at: at,
              retagged: {at, edited: editedAt(note)},
            };
      if (await changeStoredNote(summary.id, retag)) changed++;
    }
    if (changed) scheduleSync();
    return {changed, skipped};
  }

  const tagManager = window.VylkTagManager.create({
    document,
    errors,
    showToast,
    loadNotes: getNoteSummaries,
    modal: {open: (modal) => openModal(modal), close: (modal) => closeModal(modal)},
    onChange: () => {
      tagInput.refresh();
      renderTagsLine();
      void refreshDashboard();
    },
    retag: retagNotes,
    tagColors,
  });
  $('#tags-close').addEventListener('click', () => tagManager.close());
  $('#tags-done').addEventListener('click', () => tagManager.close());
  $('#tags-modal .modal-backdrop').addEventListener('click', () => tagManager.close());

  const dashboardView = window.VylkDashboard.create({
    document,
    tagColors,
    // The first-note prompt does exactly what the header's New note button does.
    onCreate: () => $('#new-note-btn').click(),
    onManageTags: () => void tagManager.open(),
    emptyState: () => dashboardHydrationState,
    escapeHTML: esc,
    formatDate,
    onOpen: (noteID) => void openNote(noteID),
    onOpenPreferences: (setting) =>
      openPreferences({section: 'home', initialFocus: setting && $(`#pref-home-${setting}`)}),
    onPin: (noteID) => void toggleNotePin(noteID),
    // The split view's preview uses the editor's Markdown pipeline and preview styles.
    onRead: (noteID) => {
      if (!currentNoteId) window.VylkRemoteImages.enter(noteID);
    },
    renderNote: (markdown) => {
      const template = document.createElement('template');
      if (window.marked?.parse)
        template.innerHTML = marked.parse(markdown, markdownRenderOptions());
      previewContent.sanitize(template.content);
      return template.content;
    },
    deviceState,
    loadNote: getLocalNote,
    searchNotes,
  });

  const dashboardController = window.VylkDashboardController.create({
    getConflictIDs: unresolvedConflictIDs,
    getCurrentNoteID: () => currentNoteId,
    getLocalNote,
    getNoteSummaries,
    isDashboardVisible: () => !screens.dashboard.classList.contains('hidden'),
    isDirty: () => isDirty,
    isEditorVisible: () => !screens.editor.classList.contains('hidden'),
    scheduleSync,
    setIdleStatus: setIdleSyncStatus,
    showDashboard: () => show(screens.dashboard),
    updateOpenNote,
    view: dashboardView,
  });
  function loadDashboard(options) {
    return dashboardController.load(options);
  }

  function refreshDashboard() {
    return dashboardController.refresh();
  }

  function refreshLocalStateFromStorage() {
    window.VylkNoteLinkView.refresh();
    void refreshTitleLinks();
    return dashboardController.refreshFromStorage();
  }

  function applyEditorPrefs() {
    placeNoteChrome();
    sourceHighlight.setEnabled(!prefs.hideSyntaxHighlight);
    $('#editor').classList.toggle('header-hidden', panelController.zen());
    document.documentElement.dataset.statusDisplay = prefs.statusDisplay;
    updateZenOverlays();
    const interactiveModeChanged = syncInteractivePreviewMode();
    scheduleEditorCaretCue();
    if (interactiveModeChanged && isPreviewVisible()) requestPreviewRender({announceBusy: true});
  }

  function syncInteractivePreviewMode() {
    return interactivePreviewSession.syncMode();
  }

  function applyContentWidth() {
    document.documentElement.dataset.contentWidth = prefs.contentWidth;
    document.documentElement.dataset.zenPageWidth = prefs.zenPageWidth;
  }

  function startPanelState() {
    const view =
      {rich: 'rich', editor: 'editor', preview: 'preview', split: 'both'}[prefs.startView] ||
      'rich';
    return {view, zen: prefs.startZen};
  }

  // --- Editor ---
  function startNewNote(title = '') {
    aiController?.close();
    noteSaver.cancelScheduled();
    if (previewTimer) clearTimeout(previewTimer);
    const initialPanelState = startPanelState();
    setPanelState(initialPanelState);
    resetInteractivePreviewSession();
    editorSessionGeneration++;
    currentNoteId = newLocalNoteID();
    currentSensitive = false;
    window.VylkRemoteImages.enter(currentNoteId);
    currentRevision = 0;
    currentBaseRevision = null;
    isDirty = false;
    savedSnapshot = {title: '', tags: '', content: '', sensitive: false};
    $('#note-title').value = title;
    updateEditorCrumb();
    setNoteTags('');
    adopted = null;
    setEditorSourceValue('');
    setIdleSyncStatus();
    cachePreviewBlocks();
    applyEditorPrefs();
    show(screens.editor);
    scheduleEditorCaretCue();
    if (initialPanelState.view === 'preview') focusPreview();
    else focusCurrentSourceEditor();
  }

  function showNoteInEditor(data) {
    aiController?.close();
    setPanelState(startPanelState());
    resetInteractivePreviewSession();
    editorSessionGeneration++;
    currentNoteId = data.id;
    window.VylkRemoteImages.enter(data.id);
    currentRevision = data.revision || 0;
    currentBaseRevision = data.base_revision ?? null;
    isDirty = false;
    currentSensitive = Boolean(data.sensitive);
    savedSnapshot = {
      title: data.title || '',
      tags: data.tags || '',
      content: data.content || '',
      sensitive: currentSensitive,
    };
    $('#note-title').value = data.title || '';
    updateEditorCrumb();
    setNoteTags(data.tags);
    setEditorSourceValue(shownContent(data.content || ''));
    setIdleSyncStatus();
    applyEditorPrefs();
    show(screens.editor);
    scheduleEditorCaretCue();
    requestPreviewRender();
  }

  // A conflict on the note open in AI updates it in place, so the review
  // rebases onto the remote text now and onto the saved resolution later.
  // The resolver keeps the local version, including accepted AI changes.
  function showConflictedNote(remote) {
    if (!aiController || currentNoteId !== remote.id) return showNoteInEditor(remote);
    isDirty = false;
    updateOpenNote(remote);
    setIdleSyncStatus();
  }

  async function openNote(id, {route = 'push'} = {}) {
    return navigationController.openNote(id, {route});
  }

  function followWikiLink(title) {
    return navigationController.followWikiLink(title);
  }

  function restoreRoute(options) {
    return navigationController.restoreRoute(options);
  }

  function restoreCachedStartup() {
    return navigationController.restoreCachedStartup();
  }

  // --- Autosave ---
  function markDirty() {
    const changed = !isDirty || $('#sync-status').dataset.state === 'unsaved';
    isDirty = true;
    if (changed) {
      feedback.cancelStatusPresentation();
      setSyncStatus('saving');
    }
  }

  // False also when the edit was kept as a conflict, which shows for the reader to settle.
  function saveCurrentNote(trySync = true) {
    return noteSaver.save(trySync);
  }

  // Saves the open edit. A conflict keeps it on this device, too.
  async function editIsSaved() {
    return !isDirty || (await saveCurrentNote(false)) || !isDirty;
  }

  async function toggleNotePin(noteID) {
    const local = await getLocalNote(noteID);
    if (!local) return false;
    const pinned = !Boolean(local.pinned);
    const baseRevision = local.pending
      ? (local.base_revision ?? local.revision ?? 0)
      : (local.revision ?? 0);
    const next = {
      ...local,
      pinned,
      pin_order: pinned ? await nextLocalPinOrder() : 0,
      pending: true,
      base_revision: baseRevision,
      // An edit made before the pin is synced merges from the text it started with.
      ...(local.pending
        ? {}
        : {base_content: local.content, base_title: local.title, base_tags: local.tags}),
    };
    const saved = await saveLocalNoteAndQueue(
      next,
      {
        type: 'note.pin',
        note_id: noteID,
        base_revision: baseRevision,
        pinned,
        pin_order: next.pin_order,
      },
      null,
      local,
    );
    // Another tab saved the note in between.
    if (!saved) return toggleNotePin(noteID);
    await refreshDashboard();
    scheduleSync();
    return true;
  }

  let previewTimer = null;

  function scheduleSave() {
    noteSaver.schedule();
  }

  noteSaver = window.VylkNoteSaver.create({
    autoSaveEnabled: () => !manualSync(),
    editorVisible: () => !screens.editor.classList.contains('hidden'),
    getConflict: getUnresolvedConflict,
    getLocalNote,
    getSession: () => ({
      adopted,
      baseRevision: currentBaseRevision,
      generation: editorSessionGeneration,
      isDirty,
      noteID: currentNoteId,
      revision: currentRevision,
      savedSnapshot,
    }),
    isRestoringRoute: () => navigationController?.restoring() || false,
    mergeVersions,
    newNoteID: newLocalNoteID,
    noteIDFromLocation,
    onSaveFailed: () => setSyncStatus('unsaved'),
    persistCompetingEdit: conflictActions.recordCompeting,
    persistConflict: (noteID, unresolved, local) =>
      withOfflineStore(['notes', 'state'], 'readwrite', async (stores) => {
        await requestValue(stores.notes.put(local));
        await requestValue(
          stores.state.put({
            key: unresolvedConflictKey(noteID),
            value: {...unresolved, local},
          }),
        );
      }),
    persistLocalNote: saveLocalNoteAndQueue,
    readEditor: () => ({
      title: $('#note-title').value.trim() || 'Untitled',
      tags: $('#note-tags').value.trim(),
      sensitive: currentSensitive,
      content: editorContent(),
    }),
    setBase: (text) => {
      savedSnapshot = text;
    },
    setIdleStatus: setIdleSyncStatus,
    setNoteID: (noteID) => {
      currentNoteId = noteID;
    },
    setNoteRoute,
    settleLinks: settleTitleLinks,
    setPersistedState: (state) => {
      if (Object.hasOwn(state, 'baseRevision')) currentBaseRevision = state.baseRevision;
      savedSnapshot = state.savedSnapshot;
      isDirty = false;
    },
    showCompetingEdit: (stored, conflict) => {
      showConflictedNote(stored);
      showConflictResolver(conflict);
      showToast('Review conflicting edits.', 'warning');
      scheduleSync();
    },
    showMerged: (note) => {
      updateOpenNote(note);
      showToast('Changes merged.', 'success');
    },
    showToast,
    syncNow,
    window,
  });

  navigationController = window.VylkNavigationController.create({
    api,
    beforeLeave: confirmAIExit,
    confirmSensitive,
    cancelSensitive: () => answerSensitive(false),
    cancelPreviewDelay: () => {
      if (previewTimer) clearTimeout(previewTimer);
      previewTimer = null;
    },
    cancelPreviewRender: cancelPendingPreviewRender,
    clearCurrentNote,
    dismissPreferences: () => {
      vaultSetup.closeForRoute();
      closeModal($('#prefs-modal'));
    },
    document,
    getCurrentNoteID: () => currentNoteId,
    getLocalNote,
    getNoteSummaries,
    getUnresolvedConflict,
    hasPendingOperation,
    isDashboardVisible: () => !screens.dashboard.classList.contains('hidden'),
    isDirty: () => isDirty,
    isEditorVisible: () => !screens.editor.classList.contains('hidden'),
    loadDashboard,
    noteListComplete,
    noteSaver,
    openPreferences,
    prepareNote,
    hasPendingOperations,
    putLocalNote,
    routes,
    saveCurrentNote,
    scheduleSync,
    setDashboardHydrationState: (state) => {
      dashboardHydrationState = state;
    },
    showConflictResolverFor,
    showNoteInEditor,
    showToast,
    startNewNote,
    window,
  });

  $('#note-title').addEventListener('input', () => {
    markDirty();
    scheduleSave();
    updateZenTitle();
    updateEditorCrumb();
  });
  $('#note-tags').addEventListener('input', () => {
    markDirty();
    scheduleSave();
  });

  // Markdown formatting commands edit the source text, or the Rich view's Markdown.
  function formatSource(type) {
    if (interactivePreviewSession.locked()) return;
    const textarea = document.querySelector('#note-content');
    if (zenSourceIsActive()) {
      const zenEditor = editorSource.zenEditor();
      const selection = zenEditor.selection();
      textarea.value = zenEditor.value;
      textarea.setSelectionRange(selection.start, selection.end, selection.direction);
    }
    const result = window.VylkMarkdownFormatting.format(
      textarea.value,
      textarea.selectionStart,
      textarea.selectionEnd,
      type,
    );
    if (!result) return;
    textarea.value = result.value;
    textarea.selectionStart = textarea.selectionEnd = result.cursor;
    if (zenSourceIsActive())
      editorSource.zenEditor().applyValue(result.value, result.cursor, result.cursor);
    else textarea.dispatchEvent(new Event('input'));
    focusCurrentSourceEditor();
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    requestPreviewRender({announceBusy: true});
  }
  zenToolbar = window.VylkZenToolbar.create({
    document,
    window,
    getEditor: editorSource.zenEditor,
    isLocked: () => interactivePreviewSession.locked() || hasOpenModal(),
    onUnsupported: (message) => showToast(message, 'warning'),
    canUseAI: () => !$('#ai-launch').hidden && !$('#ai-launch').disabled,
    useAI: () => void openAI(),
    onLink: (link, rect) => linkCard?.pin(link, rect),
  });
  const insertFmt = (type) => {
    // Zen owns its formatting vocabulary. A collapsed caret toggles a pending
    // mark; routing it to the raw-Markdown formatter would insert delimiters.
    if (zenSourceIsActive() && ['bold', 'italic', 'strike', 'code', 'link'].includes(type)) {
      zenToolbar.format(type);
      return;
    }
    formatSource(type);
  };

  // --- Panel toggle ---
  function setPanelState(state, options) {
    panelController.setState(state, options);
  }

  panelController = window.VylkPanelController.create({
    activateRich: (active) => {
      aiController?.keepPlace();
      if (active) activateZenSourceEditor();
      else deactivateZenSourceEditor();
    },
    cancelDrag: () => {
      if (previewDrag?.active()) cancelPreviewDrag({animateReturn: false});
      if (richDrag?.active()) richDrag.cancel({animateReturn: false});
    },
    cancelZenCaret: cancelScheduledZenCaretCenter,
    cancelZenWordCount: cancelScheduledZenWordCount,
    document,
    focusPreview,
    focusSource: focusCurrentSourceEditor,
    getPreviewSource: () => previewRenderer?.source(),
    getSource: editorSourceValue,
    deviceState,
    onExecuteCommand: (commandID) => executeShortcutCommand(commandID, {source: 'button'}),
    onPanelChanged: () => {
      updateAIButton();
      zenToolbar.hide();
      editButtons.schedule();
      window.VylkRemoteImages.refresh();
      window.VylkMediaPlayer.pauseHidden();
      if (panelController.view() === 'rich') editorSource.resumeZenWriting();
      followViewInAI();
      return syncInteractivePreviewMode();
    },
    renderPreview: () => requestPreviewRender({announceBusy: true}),
    scheduleCaret: scheduleEditorCaretCue,
    schedulePreviewCheck,
    updateZenOverlays,
    window,
  });

  // --- Cursor preview highlight ---
  let previewModel = null;
  let previewState = {blocks: [], ranges: [], source: null, blockItems: [], listItems: []};
  function resetInteractivePreviewSession() {
    cancelPendingPreviewRender();
    interactivePreviewSession.reset();
    window.VylkMediaPlayer.release();
    previewModel.reset();
    $('#preview').replaceChildren();
    previewRenderer.invalidate({metadata: true});
  }

  function syncInteractivePreviewUI() {
    interactivePreviewSession.syncUI();
  }

  previewDecoration = window.VylkPreviewDecoration.create({
    document,
    getEntries: () => [...previewState.blockItems, ...previewState.listItems],
    isActive: () => interactivePreviewSession.active(),
    isDraggingEntry: (entry) => previewDrag?.isDraggingEntry(entry),
    preview: $('#preview'),
    window,
  });
  const decorateInteractivePreview = previewDecoration.decorate;
  const decoratePreviewEntry = previewDecoration.decorateEntry;
  const disconnectPreviewDecorationObserver = previewDecoration.disconnect;

  function setInteractiveSourceLocked(locked) {
    interactivePreviewSession.setLocked(locked);
  }

  function applyInteractiveSource(nextSource, transaction, {preservePreview = false} = {}) {
    return interactivePreviewSession.applySource(nextSource, transaction, {preservePreview});
  }

  function undoInteractivePreview() {
    return interactivePreviewSession.undo();
  }
  const previewNavigation = window.VylkPreviewNavigation;
  const previewEditPosition = (entry, source = editorSourceValue()) =>
    previewNavigation.editPosition(entry, source);

  function isPreviewVisible() {
    return previewHighlighter.isVisible();
  }

  function schedulePreviewCheck() {
    previewHighlighter.schedulePreviewCheck();
  }

  function scheduleHighlight() {
    previewHighlighter.scheduleHighlight();
  }

  function syncPreviewTaskCheckbox(item) {
    previewHighlighter.syncTaskCheckbox(item);
  }

  previewHighlighter = window.VylkPreviewHighlighter.create({
    decorateEntry: decoratePreviewEntry,
    document,
    getPreferences: () => prefs,
    getPreviewState: () => previewState,
    getRenderedSource: () => previewRenderer?.source(),
    getSelection: editorSourceSelection,
    getSource: editorSourceValue,
    getView: () => panelController.view(),
    isEditorVisible: () => !screens.editor.classList.contains('hidden'),
    isInteractive: () => interactivePreviewSession.active(),
    measureCaret: () => {
      const view = panelController.view();
      if (!panelController.zen() || view === 'editor' || view === 'both')
        return measureEditorCaret();
      // The source is hidden in Zen reading view. Anchor its logical position
      // in the same comfortable band instead of measuring the hidden textarea.
      const preview = $('#preview');
      const rect = preview.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(preview).lineHeight) || 24;
      return {top: rect.top + rect.height * 0.42, height: lineHeight, lineHeight};
    },
    navigation: previewNavigation,
    requestPreviewRender: () => requestPreviewRender({announceBusy: true}),
    window,
  });

  interactivePreviewSession = window.VylkInteractivePreviewSession.create({
    cancelDecorations: disconnectPreviewDecorationObserver,
    cancelDrag: () => {
      if (previewDrag?.active()) cancelPreviewDrag({animateReturn: false});
    },
    cancelRenderDelay: () => {
      if (previewTimer) clearTimeout(previewTimer);
      previewTimer = null;
    },
    document,
    getPreferences: () => prefs,
    getPreviewState: () => previewState,
    getRenderer: () => previewRenderer,
    highlighter: previewHighlighter,
    isAIOpen: () => Boolean(aiController),
    isPreviewVisible,
    requestRender: () => requestPreviewRender({announceBusy: true}),
    window,
  });

  // --- Edit note: title, tags and delete. Title and tags change only on Save. ---
  const noteOptionsModal = $('#note-options-modal');
  const noteOptionsTitle = $('#note-options-title');
  // What the dialog opened with. Another device can change the note meanwhile.
  const sensitiveOption = $('#note-options-sensitive');
  let noteOptionsBase;
  function openNoteOptions({focusTags = false} = {}) {
    // AI review makes the note read-only.
    if (!currentNoteId || $('#note-title').readOnly) return;
    noteOptionsTitle.value = $('#note-title').value;
    sensitiveOption.checked = currentSensitive;
    noteOptionsBase = {
      title: $('#note-title').value,
      tags: $('#note-tags').value,
      sensitive: currentSensitive,
    };
    tagInput.setValue(noteOptionsBase.tags);
    showNoteOptionsChanges();
    storageFiles.showNoteFiles(currentNoteId, editorSourceValue());
    openModal(noteOptionsModal);
    if (focusTags) tagInput.focus();
    else {
      noteOptionsTitle.focus();
      noteOptionsTitle.select();
    }
  }
  const closeNoteOptions = () => closeModal(noteOptionsModal);

  // Save stays off until something changes; Cancel or closing drops the edits.
  function noteOptionsChanges() {
    const {split} = window.VylkTags;
    const saved = split(noteOptionsBase.tags);
    const draft = split($('#note-options-tags').value);
    const added = draft.filter((tag) => !saved.includes(tag));
    const removed = saved.filter((tag) => !draft.includes(tag));
    const reordered = !added.length && !removed.length && draft.join() !== saved.join();
    const titleChanged = noteOptionsTitle.value.trim() !== noteOptionsBase.title;
    const count =
      titleChanged +
      added.length +
      removed.length +
      reordered +
      (sensitiveOption.checked !== noteOptionsBase.sensitive);
    return {added, count, draft, removed, reordered, titleChanged};
  }
  function showNoteOptionsChanges() {
    const {added, count} = noteOptionsChanges();
    for (const chip of noteOptionsModal.querySelectorAll('.tag-input-chips .tag')) {
      chip.classList.toggle('is-added', added.includes(chip.dataset.tag));
    }
    $('#note-options-changes').textContent = count
      ? `${count} unsaved ${count === 1 ? 'change' : 'changes'}`
      : '';
    $('#note-options-save').disabled = !count;
    noteOptionsModal.classList.toggle('has-changes', count > 0);
  }
  sensitiveOption.addEventListener('change', showNoteOptionsChanges);
  noteOptionsTitle.addEventListener('input', showNoteOptionsChanges);
  $('#note-options-tags').addEventListener('input', showNoteOptionsChanges);
  $('#note-options-btn').addEventListener('click', () => openNoteOptions());
  $('.note-tags-add').addEventListener('click', () => openNoteOptions({focusTags: true}));
  $('#note-options-close').addEventListener('click', closeNoteOptions);
  $('#note-options-cancel').addEventListener('click', closeNoteOptions);
  noteOptionsModal.querySelector('.modal-backdrop').addEventListener('click', closeNoteOptions);
  $('#note-options-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const {join, split} = window.VylkTags;
    const {added, draft, removed, reordered, titleChanged} = noteOptionsChanges();
    closeNoteOptions();
    if (
      sensitiveOption.checked !== noteOptionsBase.sensitive &&
      currentSensitive !== sensitiveOption.checked
    ) {
      currentSensitive = sensitiveOption.checked;
      markDirty();
      scheduleSave();
    }
    const title = noteOptionsTitle.value.trim();
    if (titleChanged && title !== $('#note-title').value) {
      $('#note-title').value = title;
      $('#note-title').dispatchEvent(new Event('input'));
    }
    // What another device added or removed meanwhile stays so.
    const now = split($('#note-tags').value);
    const before = split(noteOptionsBase.tags);
    const tags = join([
      ...draft.filter((tag) => added.includes(tag) || now.includes(tag)),
      ...now.filter((tag) => !before.includes(tag) && !draft.includes(tag)),
    ]);
    if ((added.length || removed.length || reordered) && tags !== join(now)) {
      tagColors.assign(added);
      setNoteTags(tags);
      $('#note-tags').dispatchEvent(new Event('input'));
    }
  });

  // --- Delete ---
  const deleteNoteModal = $('#delete-note-modal');
  let noteToDelete = null;
  // The files the dialog offered to delete with the note.
  let filesToDelete = [];
  function closeDeleteNoteModal() {
    noteToDelete = null;
    closeModal(deleteNoteModal);
  }
  $('#delete-btn').addEventListener('click', () => {
    if (!currentNoteId) return;
    $('#delete-note-copy').textContent =
      'The note is deleted from all your devices.' +
      (aiController?.hasWork()
        ? ' The AI conversation and pending suggestions are discarded.'
        : '');
    noteToDelete = currentNoteId;
    showFilesToDelete(currentNoteId);
    openModal(deleteNoteModal);
  });
  // The notes that hold changes the server has not seen, so it does not know which files they
  // use. A note in conflict has two texts.
  async function unsyncedNotes() {
    const {notes} = await pendingChanges();
    const conflicts = await offlineStore.unresolvedConflicts();
    const unsynced = conflicts.flatMap(({note_id: id, local, remote}) =>
      [local, remote].map((note) => ({id, content: note?.content})),
    );
    for (const id of notes) unsynced.push({id, content: (await getLocalNote(id))?.content});
    return unsynced.filter(({content}) => content);
  }
  const unsyncedTexts = async (exceptID) =>
    (await unsyncedNotes()).filter(({id}) => id !== exceptID).map(({content}) => content);
  // Offered only when the note has files no other note uses; the server checks again.
  function showFilesToDelete(noteID) {
    const source = editorSourceValue();
    offerFilesToDelete(assetService.filesOnlyIn(noteID, source));
    $('#delete-note-files-check').checked = true;
    void unsyncedTexts(noteID).then((texts) => {
      if (noteToDelete === noteID)
        offerFilesToDelete(assetService.filesOnlyIn(noteID, source, texts));
    });
  }
  function offerFilesToDelete({ids, bytes, shared}) {
    filesToDelete = ids;
    const count = ids.length;
    const plural = (n, one, many) => (n === 1 ? one : many);
    $('#delete-note-files').hidden = count === 0;
    $('#delete-note-files-label').textContent =
      `Also delete ${count} ${plural(count, 'file', 'files')} used only by this note ` +
      `(${window.VylkAssets.formatBytes(bytes)})`;
    $('#delete-note-files-hint').hidden = shared === 0;
    $('#delete-note-files-hint').textContent =
      `${shared} ${plural(shared, 'file stays because another note uses it.', 'files stay because other notes use them.')}`;
  }
  $('#delete-note-close').addEventListener('click', closeDeleteNoteModal);
  $('#delete-note-cancel').addEventListener('click', closeDeleteNoteModal);
  deleteNoteModal.querySelector('.modal-backdrop').addEventListener('click', closeDeleteNoteModal);
  $('#delete-note-confirm').addEventListener('click', async () => {
    if (!noteToDelete || currentNoteId !== noteToDelete) {
      closeDeleteNoteModal();
      return;
    }
    const noteID = currentNoteId;
    const offered = filesToDelete;
    const deleteAssets = !$('#delete-note-files').hidden && $('#delete-note-files-check').checked;
    closeDeleteNoteModal();
    closeNoteOptions();
    if (isDirty || noteSaver.hasPendingSave()) {
      const saved = await saveCurrentNote(false);
      if (saved === false || currentNoteId !== noteID) return;
    }
    const local = await getLocalNote(noteID);
    if (!local) return;
    // Asked again: another note may have started to use one of them.
    const files = deleteAssets
      ? assetService
          .filesOnlyIn(noteID, local.content, await unsyncedTexts(noteID))
          .ids.filter((id) => offered.includes(id))
      : [];
    const pending = await pendingOperationsForNote(noteID);
    const hasAttemptedOperation = pending.some((operation) => Boolean(operation.attempted_at));
    if (pending.length && !hasAttemptedOperation && (local.base_revision || 0) === 0) {
      await removeLocalNoteAndSupersede(noteID, 0);
      await assetService.discard(files);
    } else {
      await removeLocalNoteAndQueue(noteID, {
        type: 'note.delete',
        note_id: noteID,
        base_revision: local.base_revision ?? local.revision,
        ...(deleteAssets ? {delete_assets: true} : {}),
      });
      // The server deletes the files it has; the rest are not sent any more.
      await assetService.discard(files.filter((id) => assetService.info(id)?.local));
    }
    editorSessionGeneration++;
    currentNoteId = null;
    currentRevision = 0;
    currentBaseRevision = null;
    dashboardView.clearMissingActiveTag(await getNoteSummaries());
    setIdleSyncStatus();
    scheduleSync();
    await loadDashboard({sync: false});
    setDashboardRoute({replace: true});
  });

  // --- Live Preview ---
  $('#note-content').addEventListener('beforeinput', (event) => {
    pendingEditorInputRange = {
      length: editorDocumentLength,
      start: event.target.selectionStart,
      end: event.target.selectionEnd,
    };
  });
  function handleEditorSourceInput({length}) {
    editorDocumentLength = length;
    editButtons.schedule();
    cancelScheduledZenCaretCenter();
    if (!interactivePreviewSession.mutating()) interactivePreviewSession.clearHistory();
    if (previewDrag?.active()) cancelPreviewDrag({animateReturn: false});
    markDirty();
    scheduleSave();
    previewHighlighter.setPending(true);
    previewState.source = null;
    previewState.ranges = [];
    if (isPreviewVisible()) scheduleHighlight();
    scheduleEditorCaretCue({afterTyping: true});
    scheduleZenWordCount();
    cancelPendingPreviewRender();
    if (isPreviewVisible()) previewTimer = setTimeout(requestPreviewRender, 500);
  }

  $('#note-content').addEventListener('input', (event) => {
    const pending = pendingEditorInputRange;
    pendingEditorInputRange = null;
    const insertedLength =
      typeof event.data === 'string'
        ? event.data.length
        : ['insertLineBreak', 'insertParagraph'].includes(event.inputType)
          ? 1
          : event.inputType?.startsWith('delete')
            ? 0
            : null;
    const length =
      pending && insertedLength !== null
        ? pending.length - Math.max(0, pending.end - pending.start) + insertedLength
        : event.target.value.length;
    handleEditorSourceInput({length});
  });
  $('#note-content').addEventListener('click', () => {
    if (isPreviewVisible()) scheduleHighlight();
    scheduleEditorCaretCue();
  });
  $('#note-content').addEventListener('keyup', (event) => {
    if (isPreviewVisible()) scheduleHighlight();
    const caretNavigationKeys = [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'PageUp',
      'PageDown',
      'Home',
      'End',
    ];
    if (caretNavigationKeys.includes(event.key)) scheduleEditorCaretCue();
  });
  $('#note-content').addEventListener('focus', () => {
    scheduleEditorCaretCue();
    centerZenCaretNow();
  });
  $('#note-content').addEventListener('blur', scheduleEditorCaretCue);
  $('#note-content').addEventListener('select', () => scheduleEditorCaretCue({afterTyping: true}));
  $('#note-content').addEventListener('scroll', () => scheduleEditorCaretCue({afterTyping: true}), {
    passive: true,
  });
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === editorSourceTextarea)
      scheduleEditorCaretCue({afterTyping: true});
  });
  window.addEventListener('resize', scheduleEditorCaretCue, {passive: true});
  if (typeof ResizeObserver === 'function' && editorSourceTextarea) {
    new ResizeObserver(scheduleEditorCaretCue).observe(editorSourceTextarea);
  }

  const previewContent = window.VylkPreviewContent.create({
    document,
    escapeHTML: esc,
    getMarked: () => window.marked,
    location: window.location,
  });
  const markdownRenderOptions = previewContent.markdownRenderOptions;
  const previewDOM = window.VylkPreviewDOM.create({
    contentPolicy: previewContent,
    document,
    preview: $('#preview'),
    syncTaskCheckbox: syncPreviewTaskCheckbox,
  });
  previewModel = window.VylkPreviewModel.create({
    associate: (element, entry) => previewDecoration.associate(element, entry),
    decorate: decorateInteractivePreview,
    document,
    getMarked: () => window.marked,
    getRenderOptions: markdownRenderOptions,
    getSource: editorSourceValue,
    listItemRanges: window.VylkInteractive?.listItemRanges,
    preview: $('#preview'),
    scheduleHighlight,
    syncTaskCheckbox: syncPreviewTaskCheckbox,
    syncUI: syncInteractivePreviewUI,
    window,
  });
  previewState = previewModel.state;
  const cachePreviewBlocks = previewModel.cache;
  const cancelPreviewCache = previewModel.cancel;

  function interactiveEntryForElement(element) {
    if (!interactivePreviewSourceIsCurrent()) return null;
    const owner = element?.closest('[data-interactive-start]');
    return owner ? previewDecoration.entryForElement(owner) : null;
  }

  function interactivePreviewSourceIsCurrent() {
    const source = editorSourceValue();
    return previewRenderer?.source() === source && previewState.source === source;
  }

  function editPreviewEntry(entry) {
    const textarea = $('#note-content');
    if (!interactivePreviewSession.active() || !entry || !textarea) return false;
    if (previewDrag?.active()) cancelPreviewDrag({animateReturn: false});
    const position = previewEditPosition(entry, textarea.value);
    textarea.setSelectionRange(position, position);
    if (panelController.view() === 'preview') setPanelState({view: panelController.editView()});
    if (panelController.view() === 'rich') {
      focusCurrentSourceEditor();
      scheduleHighlight();
      return true;
    }
    textarea.focus({preventScroll: true});
    centerEditorCaretInView();
    scheduleHighlight();
    return true;
  }

  let previewActionPositionFrame = null;

  function updateInteractivePreviewActionPosition() {
    previewActionPositionFrame = null;
    const preview = $('#preview');
    const panel = $('#preview-panel');
    const selected = preview?.querySelector('.interactive-preview-card.is-selected');
    if (!preview || !panel || !selected || !window.matchMedia('(max-width: 640px)').matches) return;
    const panelRect = panel.getBoundingClientRect();
    const cardRect = selected.getBoundingClientRect();
    const previewRect = preview.getBoundingClientRect();
    if (cardRect.bottom < previewRect.top || cardRect.top > previewRect.bottom) {
      if (!previewDrag?.active()) selectInteractivePreviewCard(null);
      return;
    }
    const handle = selected.querySelector('.preview-drag-handle');
    const edit = selected.querySelector('.preview-edit-button');
    if (!handle || !edit) return;
    const handleRect = handle.getBoundingClientRect();
    const editRect = edit.getBoundingClientRect();
    const trayWidth = handleRect.width + editRect.width;
    const trayHeight = Math.max(handleRect.height, editRect.height);
    const frameInset = parseFloat(getComputedStyle(handle, '::before').left);
    const gap = frameInset;
    const rightEdge = Math.min(panelRect.right - panel.clientLeft, window.innerWidth);
    const leftEdge = Math.max(panelRect.left + panel.clientLeft, 0);
    const beside = cardRect.right + gap - frameInset + trayWidth <= rightEdge;
    const trayLeft = beside
      ? cardRect.right + gap - frameInset
      : Math.max(leftEdge, Math.min(cardRect.left - frameInset, rightEdge - trayWidth));
    const desiredTop = beside
      ? cardRect.top + (cardRect.height - trayHeight) / 2
      : cardRect.bottom + gap - frameInset;
    const trayTop = Math.max(
      previewRect.top,
      Math.min(desiredTop, previewRect.bottom - trayHeight),
    );
    preview.style.setProperty('--preview-action-tray-top', `${Math.round(trayTop)}px`);
    preview.style.setProperty('--preview-action-tray-left', `${Math.round(trayLeft)}px`);
  }

  function scheduleInteractivePreviewActionPosition() {
    if (previewActionPositionFrame !== null) return;
    previewActionPositionFrame = window.requestAnimationFrame(
      updateInteractivePreviewActionPosition,
    );
  }

  function selectInteractivePreviewCard(card) {
    $('#preview')
      .querySelectorAll('.interactive-preview-card.is-selected')
      .forEach((current) => {
        if (current !== card) current.classList.remove('is-selected');
      });
    card?.classList.add('is-selected');
    scheduleInteractivePreviewActionPosition();
  }

  window.addEventListener('resize', scheduleInteractivePreviewActionPosition, {passive: true});
  $('#preview').addEventListener('scroll', scheduleInteractivePreviewActionPosition, {
    passive: true,
  });
  if (typeof ResizeObserver === 'function') {
    const previewActionObserver = new ResizeObserver(scheduleInteractivePreviewActionPosition);
    previewActionObserver.observe($('#preview-panel'));
  }

  // A link to a note opens it here, and Back returns to the note that holds the link. Rich
  // edits its links, so a click there does not follow them.
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[data-note-id]:not(#zen-source-editor *)');
    if (!link || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void followNoteLink(link);
  });

  async function followNoteLink(link) {
    const id = link.dataset.noteId;
    const note = await findNote(id);
    if (note) await openNote(id);
    else if (note === undefined) showToast('This note is not downloaded yet.');
    else void linkCard.offer(link);
  }

  $('#preview').addEventListener('click', (event) => {
    if (event.target.closest('.preview-drag-handle')) return;
    const editButton = event.target.closest('.preview-edit-button');
    if (interactivePreviewSession.active() && editButton) {
      event.preventDefault();
      event.stopPropagation();
      editPreviewEntry(interactiveEntryForElement(editButton));
      return;
    }
    const link = event.target.closest('a[data-wiki-title]');
    if (
      link &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      void followWikiLink(link.dataset.wikiTitle);
      return;
    }
    const checkbox = event.target.closest('input[type="checkbox"]');
    if (
      interactivePreviewSession.active() &&
      checkbox &&
      !checkbox.disabled &&
      interactivePreviewSourceIsCurrent()
    ) {
      const item = checkbox.closest('li[data-interactive-start]');
      const entry = previewDecoration.entryForElement(item);
      const source = editorSourceValue();
      const change = window.VylkInteractive?.toggleTask(source, entry);
      if (!change) return;
      const applied = applyInteractiveSource(
        change.source,
        {
          start: change.start,
          removed: source.slice(change.start, change.end),
          inserted: change.inserted,
        },
        {preservePreview: true},
      );
      if (applied) {
        checkbox.setAttribute(
          'aria-label',
          change.checked ? 'Mark task incomplete' : 'Mark task complete',
        );
      }
      return;
    }
    if (
      interactivePreviewSession.active() &&
      window.matchMedia('(hover: none), (pointer: coarse)').matches
    ) {
      selectInteractivePreviewCard(event.target.closest('.interactive-preview-card'));
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (
      !interactivePreviewSession.active() ||
      event.target.closest('#preview .interactive-preview-card')
    )
      return;
    selectInteractivePreviewCard(null);
  });

  const previewDragLayout = window.VylkPreviewDragLayout;
  previewDrag = window.VylkPreviewDragController.create({
    applySource: applyInteractiveSource,
    decoration: previewDecoration,
    document,
    getEntries: () => [...previewState.blockItems, ...previewState.listItems],
    getSource: editorSourceValue,
    interactive: window.VylkInteractive,
    isActive: () => interactivePreviewSession.active(),
    isCurrent: interactivePreviewSourceIsCurrent,
    layout: previewDragLayout,
    onDrop: () => selectInteractivePreviewCard(null),
    preview: $('#preview'),
    setLocked: setInteractiveSourceLocked,
    window,
  });
  const cancelPreviewDrag = previewDrag.cancel;

  // --- Rich block moves ---
  // The Rich view reuses the preview's pointer-drag mechanics with the editor's
  // own entry list: blocks are source ranges, and a drop is one local edit.
  const richEditorElement = document.querySelector('#zen-source-editor');
  const richEditorWrap = richEditorElement?.closest('.editor-source-wrap');

  const richBlockEntries = () => editorSource.zenEditor()?.blockEntries() || [];

  function applyRichBlockMove(source, transaction) {
    const editor = editorSource.zenEditor();
    if (!editor?.active || source === editor.value) return false;
    const change = window.VylkZenText.changedRange(editor.value, source);
    editor.replaceRange(change.start, change.end, change.inserted, {
      inputType: 'insertReplacementText',
    });
    editor.setSelection(Math.max(0, Math.min(editor.length, transaction?.caret ?? change.start)));
    editor.settle();
    editor.announce(`Moved ${transaction?.entry?.label || 'block'}`);
    return true;
  }

  function richAutoScroll(element, y, elapsed) {
    const rect = element.getBoundingClientRect();
    return (
      (window.VylkZenSelection.velocity(y, rect.top, rect.bottom) * Math.min(32, elapsed)) / 1000
    );
  }

  if (richEditorElement && richEditorWrap && window.VylkPreviewDragController) {
    richDrag = window.VylkPreviewDragController.create({
      applySource: applyRichBlockMove,
      autoScroll: richAutoScroll,
      document,
      dropAttribute: 'zenDrop',
      draggingClass: 'is-block-dragging',
      // The gutter handle names its block; a whole-line image drags its own.
      entryFromHandle: (handle) => {
        const start = handle.matches('.zen-image')
          ? editorSource.zenEditor()?.imageBlockStart(handle)
          : Number(handle.dataset.unitStart);
        return richBlockEntries().find((entry) => entry.start === start) || null;
      },
      getEntries: richBlockEntries,
      getRevision: () => editorSource.zenEditor()?.documentRevision,
      getSource: editorSource.editedText,
      ghostHost: richEditorWrap,
      handleRoot: richEditorWrap,
      handleSelector: '.zen-block-drag',
      mouseHandleSelector: '.zen-image',
      interactive: window.VylkInteractive,
      isActive: () => panelController.view() === 'rich',
      isCurrent: () => Boolean(editorSource.zenEditor()?.active),
      layout: previewDragLayout,
      // A click on an image selects it instead.
      onTap: (entry, event) => {
        if (!event.target.closest?.('.zen-image')) editorSource.zenEditor()?.chrome?.onTap();
      },
      placeholder: false,
      portalClass: 'zen-source-editor zen-drag-portal',
      preview: richEditorElement,
      setLocked: () => {},
      surface: richEditorElement,
      window,
    });
  }

  // Escape and then Tab leave the Rich editor for the view switch.
  document.addEventListener('zenleave', () => {
    const current = document.querySelector('[data-view-switch] .view-control[aria-pressed="true"]');
    current?.focus();
    // On a phone the views are in a menu.
    if (document.activeElement !== current) document.querySelector('[data-view-menu]').focus();
  });

  function targetUsesNativeUndo(target) {
    const editable = target?.closest?.('textarea, input, [contenteditable="true"]');
    if (!editable || editable === $('#note-content')) return false;
    if (editable.matches('textarea, [contenteditable="true"]')) return true;
    return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(editable.type);
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && previewDrag.active()) {
      event.preventDefault();
      cancelPreviewDrag();
      return;
    }
    if (
      !interactivePreviewSession.active() ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== 'z'
    )
      return;
    if (targetUsesNativeUndo(event.target)) return;
    if (undoInteractivePreview()) event.preventDefault();
  });

  function setPreviewBusy(busy) {
    $('#preview')?.toggleAttribute('aria-busy', busy);
  }

  function cancelPendingPreviewRender() {
    previewWorkerClient?.cancel();
    cancelPreviewCache();
    previewRenderer?.cancelDOMRender();
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = null;
  }

  previewRenderer = window.VylkPreviewRenderer.create({
    cacheBlocks: cachePreviewBlocks,
    contentPolicy: previewContent,
    disconnectDecorations: disconnectPreviewDecorationObserver,
    document,
    dom: previewDOM,
    getGeneration: () => previewWorkerClient?.generation() ?? 0,
    getPreviewBlocks: () => previewState.blocks,
    getSource: editorSourceValue,
    isVisible: isPreviewVisible,
    resetPreviewModel: () => {
      previewModel.reset();
    },
    scheduleHighlight,
    setHighlightPending: previewHighlighter.setPending,
    window,
  });
  const renderPreviewHTML = previewRenderer.render;

  previewWorkerClient = window.VylkPreviewWorkerClient.create({
    getSource: editorSourceValue,
    hasRenderedRanges: (source) =>
      source === previewRenderer?.source() && previewState.source === source,
    isVisible: isPreviewVisible,
    onFallback: updatePreview,
    onMetadata: (metadata) => {
      previewRenderer.setMetadata(metadata);
    },
    onRender: renderPreviewHTML,
    setBusy: setPreviewBusy,
    window,
  });

  // Math is rendered from a lazily loaded script. The in-thread fallback paints
  // a pending block first; repaint it once the script has settled.
  document.addEventListener('vylkmathready', () => {
    if (!$('#preview .preview-math-pending') && !$('#preview').hasAttribute('aria-busy')) return;
    previewRenderer.invalidate();
    requestPreviewRender();
  });

  function requestPreviewRender({announceBusy = false} = {}) {
    previewTimer = null;
    if (!isPreviewVisible()) return;
    const md = editorSourceValue();
    if (md === previewRenderer.source()) {
      setPreviewBusy(false);
      scheduleHighlight();
      return;
    }
    previewWorkerClient.render(md, {announceBusy});
  }

  function updatePreview() {
    if (!isPreviewVisible()) return;
    const md = editorSourceValue();
    if (md === previewRenderer.source()) {
      scheduleHighlight();
      return;
    }
    cancelPendingPreviewRender();
    if (typeof marked !== 'undefined' && marked.parse) {
      renderPreviewHTML(md, marked.parse(md, markdownRenderOptions()));
    } else {
      $('#preview').innerHTML = '<p><em>loading parser...</em></p>';
      previewRenderer.setState(md, previewRenderer.metadata());
      previewHighlighter.setPending(false);
    }
  }

  // --- Utils ---
  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  // --- Theme and appearance ---
  const appearance = window.VylkAppearance.create({
    document,
    escapeHTML: esc,
    fontSizeOptions: FONT_SIZE_OPTIONS,
    getPrefs: () => prefs,
    onLayoutChange: scheduleEditorCaretCue,
    themes: Array.isArray(window.VylkThemes) ? window.VylkThemes : [],
    validFont: validFontValue,
  });

  function applyPrefs() {
    appearance.applyTheme(prefs.theme);
    void appearance.applyFonts();
    appearance.applyFontSizes();
    appearance.renderOptions();
    applyContentWidth();
    applyEditorPrefs();
    dashboardView.setHideSensitive(prefs.homeHideSensitive);
    dashboardView.setTitleOnly(prefs.homeHideContent);
    dashboardView.setDefaultLayout(prefs.homeDefaultLayout);
    $('#brand-version').hidden = !prefs.showAppVersion;
    encryptionStatus.render();
    assetService.redraw();
    void refreshAIUI();
  }

  try {
    prefs = normalizePrefs(JSON.parse(localStorage.getItem('vylk-prefs') || '{}'));
  } catch (_) {
    prefs = normalizePrefs();
  }
  applyPrefs();

  function openPreferences(options) {
    preferencesDialog.open(options);
  }

  let preferencesDialog = null;

  const preferencesStore = window.VylkPreferencesStore.create({
    api,
    getPreferences: () => prefs,
    hasPendingOperation,
    localStorage,
    normalize: normalizePrefs,
    onChanged: (keys) => {
      const changed = new Set(keys);
      if (changed.has('aiEnabled')) {
        void refreshAIUI();
        renderShortcutPreferences();
      }
      if (changed.has('theme') || changed.has('accentColor') || changed.has('reduceMotion'))
        appearance.applyTheme(prefs.theme);
      if (
        [
          'fontFamily',
          'fontFamilyGoogle',
          'editorFontFamily',
          'editorFontFamilyGoogle',
          'previewFontFamily',
          'previewFontFamilyGoogle',
          'zenFontFamily',
          'zenFontFamilyGoogle',
        ].some((key) => changed.has(key))
      )
        void appearance.applyFonts();
      appearance.applyFontSizes();
      applyContentWidth();
      applyEditorPrefs();
      dashboardView.setHideSensitive(prefs.homeHideSensitive);
      dashboardView.setTitleOnly(prefs.homeHideContent);
      dashboardView.setDefaultLayout(prefs.homeDefaultLayout);
      $('#brand-version').hidden = !prefs.showAppVersion;
      if (changed.has('showEncryptionStatus')) encryptionStatus.render();
      if (changed.has('thumbnails')) assetService.redraw();
      if (changed.has('autoSave')) updateManualSavePreferenceControl();
      if (
        changed.has('shortcutPrefix') ||
        changed.has('keyboardShortcuts') ||
        changed.has('shortcutConfirmationSkips')
      )
        renderShortcutPreferences();
    },
    onLoaded: () => {
      applyPrefs();
      renderShortcutPreferences();
    },
    queueOperation,
    scheduleSync,
    setPreferences: (next) => {
      prefs = next;
    },
  });

  function savePref(key, value) {
    return preferencesStore.save(key, value);
  }

  const LINK_PREVIEWS = 'vylk-link-previews';
  // Previews tell the server which pages the notes link. With encryption on, only this device
  // decides, so the server cannot turn them on.
  const linkPreviews = {
    enabled: () =>
      vaultSession.encrypted() ? localStorage.getItem(LINK_PREVIEWS) === '1' : prefs.linkPreviews,
    set(on) {
      if (!vaultSession.encrypted()) return savePref('linkPreviews', on);
      localStorage.setItem(LINK_PREVIEWS, on ? '1' : '0');
    },
  };

  function restoreDefaultPrefs() {
    const defaults = {...DEFAULT_PREFS};
    delete defaults.revision;
    localStorage.removeItem(LINK_PREVIEWS);
    window.VylkRemoteImages.reset();
    return preferencesStore.saveMany(defaults);
  }

  function updateManualSavePreferenceControl() {
    preferencesDialog?.updateManualSaveControl();
  }

  // Account settings: preferences, plus tag colours, which load alongside them.
  async function loadPrefs() {
    await preferencesStore.load();
    void loadTagSettings().catch((error) => console.warn('could not load tag settings', error));
    void deviceState.load();
  }

  // --- Commands and keyboard shortcuts ---
  function editorIsVisible() {
    return !screens.editor.classList.contains('hidden');
  }

  function aiEditorPaneActive() {
    return (
      Boolean(panelController) && panelController.view() !== 'preview' && !panelController.zen()
    );
  }

  function focusPreview() {
    $('#preview').focus({preventScroll: true});
  }

  function focusSourceEditor() {
    if (panelController.view() === 'preview') setPanelState({view: panelController.editView()});
    focusCurrentSourceEditor();
  }

  // AI stays open in the views that edit the note, outside Zen.
  async function setWritingView(next) {
    const keepsAI = Boolean(aiController && next.view && next.view !== 'preview');
    if (aiController && !keepsAI && !(await confirmAIExit())) return;
    setPanelState(next, {focus: !keepsAI});
  }
  function followViewInAI() {
    if (!aiController) return;
    if (!aiEditorPaneActive()) {
      aiController.close();
      return;
    }
    const rich = zenSourceIsActive() ? editorSource.zenEditor() : null;
    rich?.clearEditingState();
    aiController.changeEditor(rich);
  }

  // Preview and the last editing view trade places; Split moves focus between its panes.
  function switchEditorPreview() {
    const view = panelController.view();
    if (view === 'preview') {
      setWritingView({view: panelController.editView()});
      return;
    }
    if (view !== 'both') {
      setWritingView({view: 'preview'});
      return;
    }
    if (document.activeElement?.closest?.('#preview-panel')) focusCurrentSourceEditor();
    else focusPreview();
  }

  async function createNewNoteFromShortcut() {
    if (aiController?.hasWork()) {
      if (!(await confirmAIExit())) return;
      if (await saveCurrentNote(false)) startNewNote();
      return;
    }
    if (!editorIsVisible()) {
      startNewNote();
      return;
    }
    if (prefs.shortcutConfirmationSkips['note.new']) {
      const saved = await saveCurrentNote(false);
      if (saved) startNewNote();
      return;
    }
    $('#shortcut-confirm-skip').checked = false;
    openModal($('#shortcut-confirm-modal'));
    $('#shortcut-confirm-continue').focus();
  }

  function commandCanRun(command) {
    if (command.visible?.() === false) return false;
    if (command.id === 'ai.open')
      return (
        prefs.aiEnabled &&
        Boolean(aiDefault) &&
        aiEditorPaneActive() &&
        editorIsVisible() &&
        !aiController
      );
    if (aiController && command.id.startsWith('format.')) return false;
    if (command.scope === 'global')
      return !screens.dashboard.classList.contains('hidden') || editorIsVisible();
    if (command.scope === 'editor') return editorIsVisible();
    return editorIsVisible() && !interactivePreviewSession.locked();
  }

  // Dialogs live directly in #app or body. Scanning only those keeps this off
  // the editor's subtree, which it would otherwise walk on every keystroke.
  function hasOpenModal() {
    const open = (node) =>
      (node.classList.contains('modal') && !node.classList.contains('hidden')) ||
      (node.localName === 'dialog' && node.open);
    return [...document.body.children, ...(document.getElementById('app')?.children || [])].some(
      open,
    );
  }

  const shortcutController = window.VylkShortcutController.create({
    closeModal,
    commandCanRun,
    document,
    escapeHTML: esc,
    getPreferences: () => prefs,
    hasOpenModal,
    onIntrusive: createNewNoteFromShortcut,
    onUnhandledEscape: () => {
      if (!panelController.zen()) return false;
      setPanelState({zen: false});
      focusCurrentSourceEditor();
      return true;
    },
    openModal,
    restoreShortcuts: () =>
      preferencesStore.saveMany({
        shortcutPrefix: DEFAULT_PREFS.shortcutPrefix,
        keyboardShortcuts: {},
      }),
    savePreference: savePref,
    showToast,
    shortcuts: window.VylkShortcuts,
  });
  const registerShortcutCommand = shortcutController.register;
  const renderShortcutPreferences = shortcutController.render;
  const executeShortcutCommand = shortcutController.execute;

  preferencesDialog = window.VylkPreferencesDialog.create({
    appearance,
    beforeOpen: () => {
      if (screens.editor.classList.contains('hidden') || (!isDirty && !noteSaver.hasPendingSave()))
        return true;
      // Finish the note route before adding Preferences to browser history.
      return saveCurrentNote(false).then((saved) => saved !== false);
    },
    close: closePreferences,
    closeEncryptionDetail: vaultSetup.closeForRoute,
    closeModal,
    document,
    getPreferences: () => prefs,
    isManualSync: manualSync,
    // Back to the list of sections, when the section was opened from it.
    leaveSection: () => {
      if ((history.state?.preferencesDepth || 1) < 2) return false;
      history.back();
      return true;
    },
    linkPreviews,
    setManualSync,
    openModal,
    openEncryptionDetail: vaultSetup.openDetail,
    renderShortcuts: renderShortcutPreferences,
    restoreDefaults: restoreDefaultPrefs,
    save: savePref,
    setRoute: setPreferencesRoute,
  });

  // Sends everything this device holds, for a person who asked for it.
  async function syncPending() {
    if (isDirty) await saveCurrentNote(false);
    let synced = await syncNow({upload: true});
    // A background sync already running answers "not now" rather than failing; wait for
    // it, then upload.
    if (!synced && !syncCoordinator.failed()) {
      await syncCoordinator.waitForIdle();
      synced = await syncNow({upload: true});
    }
    if (synced) showToast('Changes synced.', 'success');
    else if (!syncCoordinator.failed())
      // Offline already has its own banner and toast; this covers the other failures.
      showToast('Could not sync. Your changes are saved on this device. Try again.', 'error');
    return synced;
  }

  pendingDialog = window.VylkPendingDialog.create({
    document,
    window,
    assets: assetService,
    manualSync,
    pendingChanges,
    noteSummaries: async () =>
      (await getNoteSummaries({deleted: true})).map(window.VylkNoteSummary.masked),
    openNote,
    sync: syncPending,
    showPending: feedback.showPending,
    openModal,
    closeModal,
  });
  const storageFiles = window.VylkStorageFiles.create({
    document,
    assets: assetService,
    encrypted: () => vaultSession.encrypted(),
    canEncrypt: () => !vaultSession.config()?.changes_disabled,
    storage: navigator.storage,
    permissions: navigator.permissions,
    // Chromium decides alone; it is also the only engine with this event.
    asksForStorage: !('onbeforeinstallprompt' in window),
    openEncryption: () => openPreferences({section: 'encryption'}),
    noteTitles: async (ids) =>
      new Map((await Promise.all(ids.map(maskedSummary))).map((note) => [note?.id, note?.title])),
    openNote: (id) => {
      for (const id of ['#file-notes-modal', '#rename-file-modal', '#files-modal'])
        closeModal($(id));
      if (!isAppPreferencesRoute()) {
        closeModal($('#prefs-modal'));
        void openNote(id);
        return;
      }
      window.addEventListener('popstate', () => void openNote(id), {once: true});
      closePreferences();
    },
    renameFile: (id) => renameFile.open(id, {listsNotes: false}),
    unsyncedNotes,
    openModal,
    closeModal,
    showToast,
  });

  const renameFile = window.VylkRenameFile.create({
    document,
    assets: assetService,
    showNotes: storageFiles.showNotesOf,
    openModal,
    closeModal,
    showToast,
  });

  const imageSites = window.VylkImageSites.create({document, openModal, closeModal});
  window.VylkRemoteImages.connect({
    document,
    window,
    areas: [
      {
        area: $('#editor'),
        after: $('#editor .note-strip'),
        note: () => currentNoteId,
        view: () =>
          panelController.view() === 'rich'
            ? $('#zen-source-editor')
            : isPreviewVisible()
              ? $('#preview')
              : null,
      },
      {
        area: $('#note-reader'),
        after: $('#note-reader .note-reader-meta'),
        note: () => $('#note-reader').dataset.noteId,
        view: () => $('#note-reader .note-reader-body'),
      },
    ],
    manage: imageSites.open,
    onChange: imageSites.render,
  });
  imageSites.render();

  // Changes the text being edited. Only the stretch that changed is replaced, as one edit
  // that undo reverts.
  function changeSourceText(change) {
    const current = editorSource.editedText();
    const next = change(current);
    let start = 0;
    while (start < current.length && current[start] === next[start]) start++;
    let end = 0;
    while (
      end < current.length - start &&
      end < next.length - start &&
      current[current.length - 1 - end] === next[next.length - 1 - end]
    )
      end++;
    const inserted = next.slice(start, next.length - end);
    if (zenSourceIsActive()) {
      editorSource
        .zenEditor()
        .replaceRange(start, current.length - end, inserted, {inputType: 'insertReplacementText'});
      return;
    }
    const textarea = $('#note-content');
    textarea.setRangeText(inserted, start, current.length - end, 'end');
    textarea.dispatchEvent(new Event('input'));
    requestPreviewRender();
  }

  const canEditNote = () =>
    Boolean(currentNoteId) && !$('#note-title').readOnly && !interactivePreviewSession.locked();

  // Where the image or link that `element` shows is written, followed from here on, or null
  // when that cannot be told for certain. Preview can be a moment behind the text.
  function placeOfFile({id, element}) {
    if (element.closest('#zen-source-editor')) {
      if (!zenSourceIsActive()) return null;
      const place = editorSource.zenEditor().objectPlace(element.closest('.zen-image') || element);
      return (
        place && Object.assign(editorSource.follow(place, {sure: true}), {inTable: place.inTable})
      );
    }
    const link = element.matches('a');
    const shown = [
      ...$('#preview').querySelectorAll(`${link ? 'a' : 'img'}[data-asset-id="${id}"]`),
    ];
    const index = shown.findIndex((one) => element.contains(one));
    const text = previewRenderer.drawnSource() ?? '';
    const place = window.VylkAssetLinks.placeOf(text, {id, index, link, count: shown.length});
    return (
      place &&
      Object.assign(editorSource.follow(place, {text, sure: true}), {inTable: place.inTable})
    );
  }

  // One image of a file or link to it in the open note. It can be changed later too, when a file
  // is ready: that image or link alone, in its own note.
  function fileInNote({id, element}) {
    const noteID = currentNoteId;
    const place = placeOfFile({id, element});
    const changed = (text, change) => {
      place.moveTo(text);
      const {changeAt, showsFile} = window.VylkAssetLinks;
      return place.changed || !showsFile(text, place, id)
        ? null
        : changeAt(text, place, id, change);
    };
    const changeOpenNote = (change) => {
      if (!canEditNote() || changed(editorSource.editedText(), change) === null) return false;
      changeSourceText((text) => changed(text, change));
      return true;
    };
    const changeClosedNote = async (change) => {
      if ((await unresolvedConflictIDs()).has(noteID)) return false;
      const done = await changeStoredNote(noteID, ({content}) => {
        const next = changed(content, change);
        return next === null ? null : {content: next};
      });
      if (done) scheduleSync();
      return done;
    };
    return {
      stop: () => place?.stop(),
      // In Rich, an image that has a line to itself goes with its line.
      remove() {
        place?.stop();
        if (element.isConnected) removeAsset({id, element});
        else void this.change(window.VylkAssetLinks.withoutFile);
      },
      async change(change) {
        place?.stop();
        const done =
          place &&
          (currentNoteId === noteID
            ? changeOpenNote(change)
            : await changeClosedNote(change).catch(() => false));
        if (!done) showToast('Could not change the file in the note.', 'warning');
      },
    };
  }

  // Removes one image or link, not its copies elsewhere in the note.
  function removeAsset({id, element}) {
    const frame = element.closest('#zen-source-editor .zen-image');
    const zenEditor = frame && zenSourceIsActive() ? editorSource.zenEditor() : null;
    if (zenEditor?.selectImage(frame)) {
      zenEditor.deleteNodeSelection();
      zenEditor.settle();
      return;
    }
    void fileInNote({id, element}).change(window.VylkAssetLinks.withoutFile);
  }

  function captionAsset({id, element, caption}) {
    const frame = element.closest('#zen-source-editor .zen-image');
    if (frame && zenSourceIsActive()) {
      const zenEditor = editorSource.zenEditor();
      zenEditor.captionImage(frame, caption);
      zenEditor.focus();
      return;
    }
    const {withCaption} = window.VylkAssetLinks;
    void fileInNote({id, element}).change((raw, inTable) => withCaption(raw, caption, inTable));
  }

  // Shows a link's file in the note, or an image, video or audio file as a link.
  function embedAsset({id, element, embed, name}) {
    const {withEmbed} = window.VylkAssetLinks;
    const change = (raw, inTable) => withEmbed(raw, embed, name, inTable);
    if (element.closest('#zen-source-editor') && zenSourceIsActive()) {
      const zenEditor = editorSource.zenEditor();
      zenEditor.rewriteObject(element.closest('.zen-image') || element, change);
      zenEditor.settle();
      zenEditor.focus();
      zenEditor.announce(embed ? 'File shown in the note' : 'File shown as a link');
      return;
    }
    void fileInNote({id, element}).change(change);
  }

  // Picks a file to take the place of one that is gone, where `element` shows it.
  function replaceAsset({id, element}) {
    const target = fileInNote({id, element});
    const {withFile} = window.VylkAssetLinks;
    const picker = Object.assign(document.createElement('input'), {type: 'file'});
    picker.addEventListener('cancel', target.stop);
    picker.addEventListener('change', () => {
      if (!picker.files.length) return target.stop();
      void imageEditor.add([picker.files[0]], {
        compress: prefs.imageQuality !== 'original',
        insert: ([file]) => void target.change((raw) => withFile(raw, file)),
        done: target.stop,
      });
    });
    picker.click();
  }

  window.VylkFileMenu.create({
    document,
    window,
    assets: assetService,
    getEditor: () => (zenSourceIsActive() ? editorSource.zenEditor() : null),
    canEdit: canEditNote,
    canEditImage: (info) => imageEditor.edits(info),
    editImage: (id, alt, element) => void imageEditor.open(id, alt, fileInNote({id, element})),
    captionAsset,
    embedAsset,
    renameAsset: (id) => renameFile.open(id),
    replaceAsset,
    removeAsset,
    showToast,
  });

  // The caret and the selection stay in the text they are in.
  function changeAroundCaret(change) {
    const editor = zenSourceIsActive() ? editorSource.zenEditor() : null;
    const {start, end, direction} = editorSourceSelection();
    const before = editorSource.editedText();
    const next = change(before);
    if (next === null) return false;
    changeSourceText(() => next);
    const moves = window.VylkZenText.moves(before, editorSource.editedText());
    const [nextStart, nextEnd] = [moves.caret(start), moves.caret(end)];
    if (editor) {
      editor.setSelection(nextStart, nextEnd, direction);
      editor.settle();
    } else $('#note-content').setSelectionRange(nextStart, nextEnd, direction);
    return true;
  }

  // The note may have been left while the new one was stored.
  async function relinkNote(from, to, noteID) {
    const repoint = (text) => window.VylkNoteLinks.repoint(text, from, to);
    const changeClosedNote = async () => {
      if ((await unresolvedConflictIDs()).has(noteID)) return false;
      let gone = false;
      const done = await changeStoredNote(noteID, (note) => {
        const content = repoint(note.content);
        gone = content === note.content;
        return gone || content === null ? null : {content};
      });
      if (done) scheduleSync();
      return done || gone;
    };
    const done =
      currentNoteId === noteID
        ? changeAroundCaret(repoint)
        : await changeClosedNote().catch(() => false);
    if (!done)
      showToast('The note was created, but the link to it could not be changed.', 'warning');
  }

  linkCard = window.VylkLinkCard.create({
    document,
    window,
    getEditor: () => (zenSourceIsActive() ? editorSource.zenEditor() : null),
    canEdit: canEditNote,
    currentNote: () => currentNoteId,
    notes: {
      find: findNote,
      create: createLinkedNote,
      open: (id) => void openNote(id),
      when: (updated) => window.VylkDashboard.relativeTime(updated, new Date()),
    },
    web: {
      enabled: () => linkPreviews.enabled() && navigator.onLine,
      read: window.VylkWebPreviews.create({request: api}).read,
    },
    relink: relinkNote,
    embed: (link) =>
      embedAsset({
        id: link.dataset.assetId,
        element: link,
        embed: true,
        name: window.VylkAssetView.nameOf(link),
      }),
    editLink: (at) => zenToolbar.editLink(at),
    place: (card, rect) => window.VylkZenToolbar.placeNearSelection(window, card, rect, 0, 6, true),
    showToast,
  });

  const imageEditor = window.VylkImageEditor.create({
    document,
    window,
    assets: assetService,
    pipeline: imagePipeline,
    prepareFile: imagePipeline.prepare,
    confirmLarge: confirmLargeAdd,
    applyEdit: ({from, target, to, alt}) =>
      target.change((raw, inTable) =>
        window.VylkAssetLinks.withCaption(raw, alt, inTable).replace(from, to),
      ),
    removeImage: (target) => target.remove(),
    openModal,
    closeModal,
    showToast,
  });

  window.VylkDefaultCommands.create({
    createNote: createNewNoteFromShortcut,
    editTags: () => openNoteOptions({focusTags: true}),
    editTitle: () => openNoteOptions(),
    focusSource: focusSourceEditor,
    format: insertFmt,
    openPreferences,
    saveNote: () => {
      noteSaver.cancelAutoSave();
      return saveCurrentNote();
    },
    setView: (view) => setWritingView({view}),
    toggleZen: () => setWritingView({zen: !panelController.zen()}),
    switchEditorPreview,
  }).forEach(registerShortcutCommand);

  registerShortcutCommand({
    id: 'ai.open',
    group: 'Editor',
    label: 'Open AI',
    description: 'Ask a question or propose reviewed note edits.',
    defaultBinding: {
      steps: [
        {key: '/', modifiers: ['Mod']},
        {key: 'a', modifiers: []},
      ],
    },
    scope: 'editor',
    visible: () => prefs.aiEnabled,
    run: openAI,
  });
  function updateAIButton() {
    const button = $('#ai-launch');
    button.hidden = !prefs.aiEnabled || !aiEditorPaneActive();
    const online = aiOnline();
    aiController?.setOnline(online);
    button.disabled = !online || !aiDefault || Boolean(aiController) || aiOpening;
    button.title = !online
      ? 'AI is unavailable offline'
      : aiDefault
        ? `Open AI (${aiDefault.name})`
        : 'Choose a provider to use in Preferences → AI';
    scheduleAISelectionLaunch();
  }
  function scheduleAISelectionLaunch() {
    if (aiSelectionFrame !== null) return;
    aiSelectionFrame = window.requestAnimationFrame(() => {
      aiSelectionFrame = null;
      const launch = $('#ai-selection-launch');
      const toolbar = launch.parentElement;
      const toolbarLaunch = $('#ai-launch');
      const source = editorSourceTextarea;
      const anchor =
        !toolbarLaunch.hidden &&
        !toolbarLaunch.disabled &&
        editorIsVisible() &&
        (document.activeElement === source || document.activeElement === launch)
          ? caretController.measureSelection()
          : null;
      toolbar.hidden = !anchor;
      if (anchor)
        window.VylkZenToolbar.placeNearSelection(
          window,
          toolbar,
          anchor,
          source.getBoundingClientRect().top,
        );
    });
  }
  function aiOnline() {
    return navigator.onLine !== false && !syncCoordinator?.failed() && !authenticationRequired;
  }
  async function confirmAIExit() {
    const current = aiController;
    if (!current) return true;
    const confirmed = await current.confirmDiscard();
    return confirmed && (!aiController || aiController === current);
  }
  function invalidateAIList() {
    if (aiListRequest) aiListRequest.invalid = true;
    aiListRequest = null;
  }

  async function aiAPI(path, options = {}) {
    const list = '/api/ai/configurations';
    if (!path.startsWith(list)) return api(path, options);
    if (path !== list || (options.method && options.method !== 'GET')) {
      try {
        return await api(path, options);
      } finally {
        if (aiListRequest) aiListRequest.outdated = true;
        aiListRequest = null;
      }
    }
    // Each caller owns its own lifetime. Closing the picker must not cancel settings.
    const revision = apiClient.authenticationRevision();
    options.signal?.throwIfAborted();
    if (aiListRequest?.revision !== revision) aiListRequest = {revision, promise: api(list)};
    const current = aiListRequest;
    try {
      const configurations = await current.promise;
      options.signal?.throwIfAborted();
      if (revision !== apiClient.authenticationRevision() || current.invalid)
        throw new DOMException('Session changed', 'AbortError');
      // A change made meanwhile may be missing from this list.
      if (current.outdated) return aiAPI(path, options);
      return configurations;
    } finally {
      if (aiListRequest === current) aiListRequest = null;
    }
  }

  async function refreshAIUI() {
    const generation = ++aiConfigurationGeneration;
    aiSettings?.syncEnabled();
    if (!prefs.aiEnabled) {
      aiDefault = null;
      aiController?.close();
      void aiAgents?.then((agents) => agents.close()).catch(() => {});
      if (aiSettings) void aiSettings.refresh().catch(() => {});
      updateAIButton();
      return;
    }
    updateAIButton();
    if (!aiOnline()) return;
    try {
      const configurations = await aiAPI('/api/ai/configurations');
      if (generation !== aiConfigurationGeneration || !prefs.aiEnabled) return;
      aiLoaded = true;
      aiDefault =
        configurations.find((configuration) => configuration.is_default && configuration.checked) ||
        null;
    } catch (_) {
      if (generation === aiConfigurationGeneration) {
        aiDefault = null;
        aiLoaded = false;
      }
    }
    updateAIButton();
  }
  function aiSnapshot() {
    const selection = editorSourceSelection();
    return {
      noteId: currentNoteId,
      generation: editorSessionGeneration,
      revision: currentRevision,
      value: editorSource.editedText(),
      start: selection.start,
      end: selection.end,
      direction: selection.direction || 'none',
    };
  }
  async function openAIAgents() {
    aiAgents ??= import('/js/ui/ai-agents.js').then((module) =>
      module.create({
        document,
        api: aiAPI,
        errors,
        showToast,
        modal: modalController,
        onChanged: () => void aiController?.refresh(),
      }),
    );
    try {
      await (await aiAgents).open();
    } catch (error) {
      // A module that did not load is asked for again next time.
      aiAgents.catch(() => (aiAgents = null));
      showToast(error.message || 'Could not open agents.', 'error');
    }
  }
  $('#pref-ai-agents').addEventListener('click', () => void openAIAgents());
  async function openAI() {
    if (
      aiOpening ||
      !aiOnline() ||
      aiController ||
      !prefs.aiEnabled ||
      !aiDefault ||
      !aiEditorPaneActive() ||
      !editorIsVisible()
    )
      return;
    const rich = zenSourceIsActive() ? editorSource.zenEditor() : null;
    if (rich?.composing) rich.finishComposition();
    rich?.clearEditingState();
    zenToolbar.hide();
    const captured = aiSnapshot();
    if (rich && captured.start !== captured.end)
      Object.assign(captured, rich.wholeSourceRange(captured.start, captured.end));
    aiOpening = true;
    updateAIButton();
    try {
      const module = await import('/js/editor/ai-controller.js');
      if (
        !prefs.aiEnabled ||
        !aiOnline() ||
        !aiEditorPaneActive() ||
        captured.noteId !== currentNoteId ||
        captured.generation !== editorSessionGeneration ||
        zenSourceIsActive() !== Boolean(rich) ||
        captured.value !== editorSource.editedText()
      )
        return;
      aiController = module.create({
        deviceState,
        document,
        api: aiAPI,
        online: aiOnline(),
        snapshot: () => (aiController ? aiSnapshot() : captured),
        modal: modalController,
        measureSelection: caretController.measureSelection,
        countWords: zenOverlays.countWords,
        manageAgents: openAIAgents,
        rich,
        showToast,
        onClose: () => {
          aiController = null;
          updateAIButton();
          // Preview is back in Split.
          requestPreviewRender();
        },
        apply: async (value, original, caret) => {
          if (
            currentNoteId !== original.noteId ||
            editorSessionGeneration !== original.generation ||
            editorSource.editedText() !== original.value ||
            currentRevision !== original.revision
          )
            return false;
          zenToolbar.hide();
          editorSource.replaceValue(value, caret);
          editButtons.schedule();
          markDirty();
          const saved = await saveCurrentNote(false);
          // Review waits for the local save only; other devices get it soon
          // after, shrinking the window for conflicting edits.
          if (saved) scheduleSync();
          if (
            !saved &&
            currentNoteId === original.noteId &&
            editorSessionGeneration === original.generation &&
            editorSource.editedText() === value
          )
            editorSource.replaceValue(original.value, original.end);
          return saved;
        },
      });
    } catch (error) {
      showToast(error.message || 'Could not open AI.', 'warning');
    } finally {
      aiOpening = false;
      updateAIButton();
    }
  }
  $('#ai-launch').addEventListener('pointerdown', (event) => event.preventDefault());
  $('#ai-launch').addEventListener('click', () => void openAI());
  $('#ai-selection-launch').addEventListener('pointerdown', (event) => event.preventDefault());
  $('#ai-selection-launch').addEventListener('click', () => {
    if (editorSourceTextarea.selectionStart !== editorSourceTextarea.selectionEnd) void openAI();
  });
  for (const name of ['select', 'pointerup', 'keyup', 'scroll', 'input'])
    editorSourceTextarea.addEventListener(name, scheduleAISelectionLaunch, {passive: true});
  document.addEventListener('selectionchange', scheduleAISelectionLaunch);
  document.addEventListener('focusin', scheduleAISelectionLaunch);
  editorSourceTextarea.addEventListener('blur', scheduleAISelectionLaunch);
  window.addEventListener('resize', scheduleAISelectionLaunch, {passive: true});
  window.visualViewport?.addEventListener('resize', scheduleAISelectionLaunch, {passive: true});
  window.visualViewport?.addEventListener('scroll', scheduleAISelectionLaunch, {passive: true});
  document.addEventListener('vylk:preferences-section', (event) => {
    if (event.detail !== 'ai') return;
    if (!aiSettingsLoading)
      aiSettingsLoading = import('/js/ui/ai-settings.js')
        .then((module) => {
          aiSettings = module.create({
            document,
            api: aiAPI,
            errors,
            showToast,
            modal: modalController,
            enabled: () => prefs.aiEnabled,
            setEnabled: async (enabled) => {
              if (!enabled && !(await confirmAIExit())) return false;
              await savePref('aiEnabled', enabled);
              // The AI API answers only once the server has this setting. A background
              // sync already running answers "not now", so wait for it and push again.
              if (!(await syncNow()) && !syncCoordinator.failed()) {
                await syncCoordinator.waitForIdle();
                await syncNow();
              }
              await refreshAIUI();
            },
            onChanged: refreshAIUI,
            beforeMutation: async (id) => {
              if (!aiController || (id && aiController.configurationID() !== id)) return true;
              if (!(await confirmAIExit())) return false;
              aiController?.close();
              return true;
            },
          });
          return aiSettings;
        })
        .catch((error) => {
          aiSettingsLoading = null;
          throw error;
        });
    void aiSettingsLoading
      .then((settings) => settings.refresh())
      .catch((error) => {
        errors.alert(error.message);
      });
  });

  $('#shortcut-confirm-close').addEventListener('click', () =>
    closeModal($('#shortcut-confirm-modal')),
  );
  $('#shortcut-confirm-cancel').addEventListener('click', () =>
    closeModal($('#shortcut-confirm-modal')),
  );
  $('#shortcut-confirm-modal .modal-backdrop').addEventListener('click', () =>
    closeModal($('#shortcut-confirm-modal')),
  );
  $('#shortcut-confirm-continue').addEventListener('click', async () => {
    const skip = $('#shortcut-confirm-skip').checked;
    closeModal($('#shortcut-confirm-modal'));
    if (skip)
      await savePref('shortcutConfirmationSkips', {
        ...prefs.shortcutConfirmationSkips,
        'note.new': true,
      });
    const saved = await saveCurrentNote(false);
    if (saved) startNewNote();
  });

  renderShortcutPreferences();

  // --- Init ---
  const SIGN_IN_AGAIN = 'vylk-sign-in-again';
  async function init() {
    let localStartupReady = false;
    starting = true;
    try {
      initializeHistoryRoute();
      const bootstrapped = (async () => {
        try {
          await vaultSession.bootstrap();
          vaultSetup.refresh();
          cacheAppVersion(vaultSession.config());
        } catch (error) {
          if (error?.code === 'server_instance_changed') throw error;
          if (await offlineStore.vaultLocalFormat()) throw error;
          // Offline: the cached configuration still says whether notes are encrypted.
          encryptionStatus.render();
        }
      })();
      bootstrapped.catch(() => {});
      // A settled vault renders from its saved configuration while the server answers;
      // the server rejects requests made under a stale mode.
      const cached = await vaultSession.restoreCached().catch(() => null);
      const early = ['legacy', 'encrypted'].includes(cached?.mode);
      if (early) vaultSetup.refresh();
      else await bootstrapped;
      // A launch that rendered early reloads when the server's vault has since changed.
      const reloadIfStale = () => {
        const current = vaultSession.config();
        const stale =
          early &&
          ['mode', 'vault_id', 'epoch'].some((field) => current?.[field] !== cached[field]);
        if (stale) window.location.reload();
        return stale;
      };
      if (localStorage.getItem('vylk-local-signout') === '1') {
        vaultSession.lock();
        showLoginScreen();
        return;
      }
      if (vaultSession.config()?.mode === 'preparing') {
        showLoginScreen();
        if (!vaultSession.requiresSecureContext())
          showToast('Sign in to finish setting up encryption.');
        return;
      }
      let resumed = null;
      let opened = false;
      if (early && vaultSession.encrypted()) {
        const due = await window.VylkFreshStorage.due(offlineStore);
        // On failure the server's answer decides what happens next.
        opened = !due && (await vaultSession.openRemembered().catch(() => false));
      }
      if (vaultSession.encrypted() && !opened) {
        // A rejected session forgets the remembered key, and a replaced database rejects
        // every session, so the dataset check comes first.
        await bootstrapped;
        if (reloadIfStale()) return;
        if (vaultSession.config().mode === 'encrypted') {
          const cleared = await window.VylkFreshStorage.run({
            offlineStore,
            indexedDB: window.indexedDB,
            localStorage,
            serviceWorker: navigator.serviceWorker,
            storage: navigator.storage,
            request: (...args) => apiClient.request(...args),
          });
          if (cleared?.signIn) window.sessionStorage.setItem(SIGN_IN_AGAIN, '1');
          if (cleared) return window.location.reload();
        }
        resumed = await vaultSession.resumeRemembered();
        if (!resumed) {
          showLoginScreen();
          if (window.sessionStorage.getItem(SIGN_IN_AGAIN)) {
            window.sessionStorage.removeItem(SIGN_IN_AGAIN);
            showToast('Sign in again to finish the security update.');
          }
          $('#app').classList.remove('booting');
          return;
        }
      }
      await restoreCachedStartup();
      const startupRoute = navigationController.routeGeneration();
      localStartupReady = true;
      assetService.open().catch((error) => console.warn('could not load files', error));
      $('#app').classList.remove('booting');

      await bootstrapped;
      if (reloadIfStale()) return;
      // Resuming a remembered vault has just checked the session.
      if (resumed && !resumed.offline) assertActiveDataset();
      const res = resumed && !resumed.offline ? resumed : await api('/api/check');
      if (res && opened && !vaultSession.accepts(res)) return void lockRevokedSession();
      if (res) {
        cacheAppVersion(res);
        startingPassword.update(res);
        await handleServerIdentity(res.instance_id);
        // Apply the saved theme and appearance variables before restoring the
        // authenticated screen. Rendering the dashboard first caused a brief
        // fallback-theme paint where borders and surfaces could appear missing.
        await loadPrefs();
        // The cached screen is interactive during the server check; keep where
        // the user went instead of restoring the startup route over it.
        if (navigationController.routeGeneration() === startupRoute)
          await restoreRoute({fetchRemote: true});
        connectServerEvents();
        scheduleSync({reconcile: true});
      } else if (authenticationRequired) {
        // api() has already displayed the sign-in screen. A cached offline copy
        // must never override that when the server explicitly returned 401.
      } else {
        cacheAppVersion();
        setSyncStatus('offline');
      }
    } catch (error) {
      if (error?.code === 'authentication_superseded') return;
      console.error('initialization failed', error);
      if (error?.responseStatus === 401) return;
      if (error?.code === 'server_instance_changed') return;
      if (localStartupReady) {
        markServerOffline();
      } else {
        showLoginScreen();
        errors.alert('Could not start the app. Reload the page.', 'Could not start Vylk');
      }
    } finally {
      starting = false;
      $('#app').classList.remove('booting');
    }
  }

  /* __VYLK_TEST_HOOKS__ */
  init();

  async function refreshInsecureVaultAccess() {
    if (window.isSecureContext !== false || !vaultSession.config()) return;
    const onLogin = !screens.login.classList.contains('hidden');
    try {
      await vaultSession.bootstrap();
      if (!vaultSession.requiresSecureContext()) return;
      // A session revoked by the switch to encryption may have shown the password form
      // from the old configuration; this page needs the HTTPS notice instead.
      if (onLogin) {
        vaultSession.lock();
        showLoginScreen();
        return;
      }
      if (!(await editIsSaved())) {
        showToast('Save or copy your open note before leaving this page.', 'warning');
        return;
      }
      syncCoordinator.cancelScheduled();
      cancelActiveSyncRequests();
      disconnectServerEvents();
      vaultSession.lock();
      leaveDialogs();
      showLoginScreen();
    } catch (error) {
      console.warn('could not check vault access', error);
    }
  }

  let retrying = false;
  async function retrySync() {
    if (retrying) return;
    retrying = true;
    try {
      feedback.checkSyncPaused(true);
      const ok = await syncNow({preserveSnackbar: true, retryPaused: true});
      if (ok) showSyncComplete();
      else feedback.checkSyncPaused(false);
    } finally {
      retrying = false;
    }
  }
  $$('.sync-paused-retry, .offline-btn').forEach((retry) =>
    retry.addEventListener('click', () => void retrySync()),
  );

  // Service worker
  function registerServiceWorker(revision = feedback.currentRevision()) {
    if (!('serviceWorker' in navigator)) return;
    const requestedRevision = /^[A-Za-z0-9._-]{1,128}$/.test(revision || '') ? revision : 'legacy';
    if (registeredServiceWorkerRevision === requestedRevision)
      return serviceWorkerRegistrationPromise;
    registeredServiceWorkerRevision = requestedRevision;
    serviceWorkerRegistrationPromise = navigator.serviceWorker
      .register(`/sw.js?revision=${encodeURIComponent(requestedRevision)}`, {
        updateViaCache: 'none',
      })
      .catch((error) => {
        registeredServiceWorkerRevision = null;
        console.warn('service worker registration failed', error);
        return null;
      });
    return serviceWorkerRegistrationPromise;
  }

  window.addEventListener('offline', updateAIButton);
  window.addEventListener('online', async () => {
    invalidateAIList();
    updateAIButton();
    void refreshAIUI();
    if (window.isSecureContext === false) {
      await refreshInsecureVaultAccess();
      if (!screens.login.classList.contains('hidden')) return;
    }
    connectServerEvents();
    scheduleSync({reconcile: true});
  });

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') {
      if (isDirty) saveCurrentNote(false);
      syncCoordinator.cancelScheduled();
      cancelActiveSyncRequests();
    }
    if (document.visibilityState === 'visible') {
      if (window.isSecureContext === false) {
        await refreshInsecureVaultAccess();
        if (!screens.login.classList.contains('hidden')) return;
      }
      connectServerEvents();
      scheduleSync();
    }
  });

  setInterval(async () => {
    if (document.visibilityState !== 'visible' || syncCoordinator.inFlight()) return;
    try {
      const pending = await hasPendingOperations();
      const sseHealthy = isServerEventsHealthy();
      const fallbackAge = sseHealthy ? healthySseFallbackSyncAgeMs : unhealthySseFallbackSyncAgeMs;
      const lastSuccessfulAt = syncCoordinator.lastSuccessfulAt();
      const stale = !lastSuccessfulAt || Date.now() - lastSuccessfulAt >= fallbackAge;
      if (pending || stale) scheduleSync({reconcile: !sseHealthy});
    } catch (error) {
      console.warn('periodic sync check failed', error);
    }
  }, 30000);
})();
