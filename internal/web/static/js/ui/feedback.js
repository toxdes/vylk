(function (root) {
  'use strict';

  const SYNC_STATES = {
    online: {label: 'Saved', title: 'Saved and up to date', icon: 'cloud-check'},
    local: {label: 'Saving', title: 'Saved on this device; waiting to sync', icon: 'cloud'},
    // Manual sync: saved on this device and waiting for the reader to sync it.
    unsynced: {
      label: 'Pending',
      title: 'Saved on this device. Press Ctrl+S to sync it.',
      icon: 'cloud-upload',
    },
    saving: {label: 'Saving', title: 'Saving on this device', icon: 'cloud'},
    syncing: {label: 'Syncing', title: 'Synchronizing changes', icon: 'cloud'},
    offline: {
      label: 'Offline',
      title: 'Offline. Changes are saved on this device.',
      icon: 'cloud-off',
    },
    unsaved: {
      label: 'Not saved',
      title: 'Changes could not be saved on this device',
      icon: 'alert-circle',
    },
  };
  // What still has to leave this device takes the place of the status, except of these.
  const OUTRANKS_PENDING = ['offline', 'unsaved', 'reconnected'];
  const PENDING_STATES = {
    pending: {label: 'pending', icon: 'cloud-upload'},
    uploading: {label: 'Uploading', icon: 'cloud-upload'},
    paused: {label: 'Upload paused', icon: 'player-pause'},
    failed: {label: 'Upload failed', icon: 'alert-circle'},
  };
  const BACK_ONLINE = {
    label: 'Back online',
    title: 'Back online. Changes synced.',
    icon: 'cloud-check',
  };

  const WORKER_WAIT_MS = 15_000;
  function waitForRevisionController(window, serviceWorker, revision) {
    const matches = () => {
      if (!serviceWorker.controller) return false;
      return new URL(serviceWorker.controller.scriptURL).searchParams.get('revision') === revision;
    };
    if (matches()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        window.clearTimeout(timer);
        serviceWorker.removeEventListener('controllerchange', changed);
        if (error) reject(error);
        else resolve();
      };
      const changed = () => {
        if (matches()) finish();
      };
      const timer = window.setTimeout(
        () => finish(new Error('The update is not ready. Try again.')),
        WORKER_WAIT_MS,
      );
      serviceWorker.addEventListener('controllerchange', changed);
      changed();
    });
  }

  function create({
    document,
    isSyncInFlight,
    localStorage,
    navigator,
    registerServiceWorker,
    beforeReload = async () => {},
    requestFrame,
    window,
  }) {
    let appVersion = localStorage.getItem('vylk-version') || null;
    const shellRevision = document.querySelector('meta[name="vylk-revision"]')?.content;
    let appRevision =
      shellRevision && !shellRevision.startsWith('__')
        ? shellRevision
        : localStorage.getItem('vylk-revision') || null;
    let latestRevision = appRevision;
    let updateToast = null;
    let statusRevealTimer = null;
    let statusGeneration = 0;
    let currentStatus = 'online';
    let shownStatus = 'online';
    let pending = null;
    let reconnectedTimer = null;
    let pausedMessage = '';
    let diagnostic = {detail: '', responseStatus: 0};

    function select(selector) {
      return document.querySelector(selector);
    }

    function selectAll(selector) {
      return document.querySelectorAll(selector);
    }

    function setStatus(state) {
      statusGeneration++;
      currentStatus = state;
      showStatus(state);
    }

    function showStatus(state, config = SYNC_STATES[state] || SYNC_STATES.offline) {
      ['#sync-status', '#editor-status'].forEach((selector) => {
        const element = select(selector);
        if (!element) return;
        element.dataset.state = state;
        element.title = config.title;
        element.setAttribute('aria-label', config.title);
        element.querySelector('.sync-indicator-label').textContent = config.label;
        element
          .querySelector('.sync-indicator-icon use')
          .setAttribute('href', `#icon-${config.icon}`);
      });
      for (const button of selectAll('.offline-btn')) button.hidden = state !== 'offline';
      shownStatus = state;
      drawPending();
    }

    // `next` is how many changes wait for a manual sync, or what uploads are doing, or null.
    function showPending(next) {
      pending = next;
      drawPending();
    }

    function drawPending() {
      const shown = pending && !OUTRANKS_PENDING.includes(shownStatus);
      for (const button of selectAll('.pending-btn')) {
        button.hidden = !shown;
        if (!shown) continue;
        const {state, count, percent} = pending;
        const {label, icon} = PENDING_STATES[state];
        const text =
          {pending: `${count} ${label}`, uploading: `${label} ${percent}%`}[state] || label;
        button.dataset.state = state;
        button.title = `${text}. Select to see your changes.`;
        button.setAttribute('aria-label', button.title);
        button.querySelector('.sync-indicator-label').textContent = text;
        button.querySelector('use').setAttribute('href', `#icon-${icon}`);
      }
    }

    // The status says "Back online" for a moment, then returns to whatever it would show.
    function showBackOnline() {
      showStatus('reconnected', BACK_ONLINE);
      window.clearTimeout(reconnectedTimer);
      reconnectedTimer = window.setTimeout(() => {
        showStatus(currentStatus);
      }, 3000);
    }

    const TOAST_ICONS = {
      success: 'circle-check',
      warning: 'alert-triangle',
      error: 'alert-circle',
      info: 'info-circle',
    };

    // A toast is an icon in its kind's colour beside the message; the region's polite live
    // announcement carries the text, and errors interrupt as alerts.
    function createToast(kind, text) {
      const toast = document.createElement('div');
      toast.className = `toast ${kind}`;
      if (kind === 'error') toast.setAttribute('role', 'alert');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'icon toast-icon');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS(svg.namespaceURI, 'use');
      use.setAttribute('href', `#icon-${TOAST_ICONS[kind] || TOAST_ICONS.info}`);
      svg.append(use);
      const message = document.createElement('span');
      message.className = 'toast-message';
      message.textContent = text;
      toast.append(svg, message);
      select('#toast-region').append(toast);
      requestFrame(() => toast.classList.add('visible'));
      return {toast, message};
    }

    function dismissToast(toast) {
      toast.classList.remove('visible');
      toast.classList.add('leaving');
      window.setTimeout(() => toast.remove(), 200);
    }

    // kind: 'info' (default), 'success', 'warning', or 'error'. Errors that belong to no
    // single field show here; they stay a little longer, since they ask the reader to act.
    // An `action` ({label, run}) adds a button, and time to reach it.
    function showToast(text, kind = '', action = null) {
      const {toast} = createToast(kind || 'info', text);
      if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-primary toast-action';
        button.textContent = action.label;
        button.addEventListener('click', () => {
          dismissToast(toast);
          action.run();
        });
        toast.append(button);
      }
      window.setTimeout(() => dismissToast(toast), action || kind === 'error' ? 6000 : 3200);
    }

    function showUpdateAvailable() {
      if (updateToast) return;
      const {toast, message} = createToast('info', 'New version available.');
      toast.classList.add('update');
      const reload = document.createElement('button');
      reload.type = 'button';
      reload.className = 'btn-primary toast-action';
      reload.textContent = 'Reload';
      reload.addEventListener('click', async () => {
        reload.disabled = true;
        reload.textContent = 'Updating…';
        try {
          await beforeReload();
          const target = latestRevision;
          await prepareReload(target);
          if (target !== latestRevision) throw new Error('A newer update is available. Try again.');
          window.location.reload();
        } catch (error) {
          console.warn('app update failed', error);
          message.textContent = error.message || 'Could not update. Try again.';
          reload.disabled = false;
          reload.textContent = 'Reload';
        }
      });
      toast.append(reload);
      updateToast = toast;
    }

    async function prepareReload(revision = latestRevision) {
      if (!navigator.serviceWorker) return;
      const registration = await registerServiceWorker(revision);
      if (!registration) throw new Error('Could not download the update. Check your connection.');
      await registration.update();
      await waitForRevisionController(window, navigator.serviceWorker, revision);
    }

    function setDiagnostic(detail, responseStatus = 0) {
      diagnostic = {
        detail: String(detail || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 280),
        responseStatus: Number.isInteger(responseStatus) ? responseStatus : 0,
      };
    }

    function clearDiagnostic() {
      diagnostic = {detail: '', responseStatus: 0};
    }

    function getDiagnostic() {
      return diagnostic;
    }

    // Offline is a normal mode that the status reports; a banner is only for paused sync,
    // which needs a decision.
    function showSyncPaused(message) {
      pausedMessage = message;
      checkSyncPaused(false);
      selectAll('.sync-paused-notice').forEach((notice) => notice.classList.remove('hidden'));
    }

    // While a retry runs, a shown banner says so; afterwards it shows its message again.
    function checkSyncPaused(checking) {
      selectAll('.sync-paused-notice').forEach((notice) => {
        notice.querySelector('.sync-paused-message').textContent = checking
          ? 'Checking…'
          : pausedMessage;
        const retry = notice.querySelector('.sync-paused-retry');
        retry.classList.toggle('hidden', checking);
        retry.disabled = checking;
      });
    }

    function hideSyncPaused() {
      selectAll('.sync-paused-notice').forEach((notice) => notice.classList.add('hidden'));
    }

    // A retry from the paused banner was never offline, so it reports the sync instead.
    function showSyncComplete() {
      if (select('.sync-paused-notice')?.classList.contains('hidden') === false) {
        hideSyncPaused();
        showToast('Changes synced.', 'success');
      } else showBackOnline();
    }

    function cacheVersion(response) {
      const changedVersion = response?.version && appVersion && response.version !== appVersion;
      const changedRevision =
        response?.revision && appRevision && response.revision !== appRevision;
      // A server version label is shared across tabs and is not evidence that
      // this page's assets are old. Prefer the loaded shell fingerprint.
      if (response?.revision && appRevision ? changedRevision : changedVersion)
        showUpdateAvailable();
      else if (response?.revision && response.revision === appRevision) {
        // A server can return to this build while the page remains open. A
        // previous mismatch is not evidence that an update is still needed.
        updateToast?.remove();
        updateToast = null;
      }
      if (response?.version) {
        if (!appVersion) appVersion = response.version;
        localStorage.setItem('vylk-version', response.version);
      }
      if (response?.revision) {
        latestRevision = response.revision;
        if (!appRevision) appRevision = response.revision;
        localStorage.setItem('vylk-revision', response.revision);
        registerServiceWorker(response.revision);
      }
      const version = response?.version || localStorage.getItem('vylk-version') || 'dev';
      for (const label of selectAll('[data-app-version]')) label.textContent = `v${version}`;
    }

    function beginStatusCheck() {
      return ++statusGeneration;
    }

    function statusCheckIsCurrent(generation) {
      return generation === statusGeneration;
    }

    function beginStatusPresentation() {
      if (statusRevealTimer || select('#sync-status')?.dataset.state === 'syncing') return;
      statusRevealTimer = window.setTimeout(() => {
        statusRevealTimer = null;
        if (isSyncInFlight()) setStatus('syncing');
      }, 150);
    }

    function cancelStatusPresentation() {
      if (!statusRevealTimer) return;
      window.clearTimeout(statusRevealTimer);
      statusRevealTimer = null;
    }

    function finishStatusPresentation(state) {
      cancelStatusPresentation();
      setStatus(state);
    }

    return {
      beginStatusCheck,
      beginStatusPresentation,
      cacheVersion,
      cancelStatusPresentation,
      clearDiagnostic,
      currentRevision: () => appRevision,
      finishStatusPresentation,
      getDiagnostic,
      checkSyncPaused,
      hideSyncPaused,
      prepareReload,
      setDiagnostic,
      setStatus,
      showBackOnline,
      showSyncComplete,
      showSyncPaused,
      showToast,
      showPending,
      statusCheckIsCurrent,
    };
  }

  root.VylkFeedback = {create};
})(typeof window !== 'undefined' ? window : globalThis);
