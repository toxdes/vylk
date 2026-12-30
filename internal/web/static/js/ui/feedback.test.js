import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./feedback.js');

function setup({
  version = '',
  revision = '',
  shellRevision = '',
  serviceWorker = null,
  registration = null,
} = {}) {
  const dom = new JSDOM(
    `
    <span id="sync-status"><svg class="sync-indicator-icon"><use></use></svg><span class="sync-indicator-label"></span></span>
    <span id="editor-status"><svg class="sync-indicator-icon"><use></use></svg><span class="sync-indicator-label"></span></span>
    <button class="offline-btn" hidden>Offline</button>
    <button class="pending-btn" hidden><svg><use></use></svg><span class="sync-indicator-label"></span></button>
    <div class="sync-paused-notice hidden">
      <span class="sync-paused-message"></span>
      <button class="sync-paused-retry">Retry</button>
    </div>
    <div id="toast-region"></div>
    <span id="app-version" data-app-version></span>
  `,
    {url: 'http://localhost/'},
  );
  if (version) dom.window.localStorage.setItem('vylk-version', version);
  if (revision) dom.window.localStorage.setItem('vylk-revision', revision);
  if (shellRevision) {
    const meta = dom.window.document.createElement('meta');
    meta.name = 'vylk-revision';
    meta.content = shellRevision;
    dom.window.document.head.append(meta);
  }
  const registered = [];
  const timers = [];
  dom.window.setTimeout = (callback, delay) => timers.push({callback, delay});
  dom.window.clearTimeout = () => {};
  const feedback = globalThis.VylkFeedback.create({
    document: dom.window.document,
    isSyncInFlight: () => false,
    localStorage: dom.window.localStorage,
    navigator: serviceWorker ? {serviceWorker} : dom.window.navigator,
    registerServiceWorker: (value) => {
      registered.push(value);
      return registration;
    },
    requestFrame: (callback) => callback(),
    window: dom.window,
  });
  return {document: dom.window.document, feedback, registered, timers};
}

describe('feedback controller', () => {
  test('toasts lead with an icon for their kind, and errors interrupt as alerts', () => {
    const {document, feedback} = setup();
    feedback.showToast('Saved.', 'success');
    feedback.showToast('Careful.', 'warning');
    feedback.showToast('Failed.', 'error');
    feedback.showToast('Heads up.');
    const toasts = [...document.querySelectorAll('#toast-region .toast')];
    expect(
      toasts.map((toast) => [
        [...toast.classList].filter((name) => name !== 'toast' && name !== 'visible')[0],
        toast.querySelector('.toast-icon use').getAttribute('href'),
        toast.querySelector('.toast-message').textContent,
        toast.getAttribute('role'),
      ]),
    ).toEqual([
      ['success', '#icon-circle-check', 'Saved.', null],
      ['warning', '#icon-alert-triangle', 'Careful.', null],
      ['error', '#icon-alert-circle', 'Failed.', 'alert'],
      ['info', '#icon-info-circle', 'Heads up.', null],
    ]);
    expect(toasts.every((toast) => toast.classList.contains('visible'))).toBe(true);
  });

  test('only revision evidence matching the loaded shell dismisses an update', () => {
    const {document, feedback} = setup({shellRevision: 'loaded', revision: 'loaded'});
    for (const [revision, count] of [
      ['different', 1],
      [undefined, 1],
      ['loaded', 0],
      ['different', 1],
    ]) {
      feedback.cacheVersion(revision ? {revision} : undefined);
      expect(document.querySelectorAll('.toast.update')).toHaveLength(count);
    }
  });
  test('prepares the requested revision before allowing an automatic reload', async () => {
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {scriptURL: 'http://localhost/sw.js?revision=old'};
    const registration = {
      update: async () => {},
    };
    const {feedback, registered} = setup({revision: 'old', serviceWorker, registration});
    let ready = false;
    const preparing = feedback.prepareReload('new').then(() => (ready = true));
    const takeOver = async (revision) => {
      serviceWorker.controller = {scriptURL: `http://localhost/sw.js?revision=${revision}`};
      serviceWorker.dispatchEvent(new Event('controllerchange'));
      await new Promise((resolve) => setTimeout(resolve));
    };
    await new Promise((resolve) => setTimeout(resolve));
    // Another worker taking over is not this update.
    await takeOver('other');
    expect(ready).toBe(false);
    await takeOver('new');
    await preparing;
    expect(registered).toEqual(['new']);
  });

  test('an update that cannot be downloaded or installed says so', async () => {
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {scriptURL: 'http://localhost/sw.js?revision=old'};
    const {feedback} = setup({revision: 'old', serviceWorker});
    await expect(feedback.prepareReload('new')).rejects.toThrow('Could not download');

    const registration = {update: async () => {}};
    const stalled = setup({revision: 'old', serviceWorker, registration});
    const preparing = stalled.feedback.prepareReload('new');
    await new Promise((resolve) => setTimeout(resolve));
    stalled.timers.at(-1).callback();
    await expect(preparing).rejects.toThrow('The update is not ready. Try again.');
  });
  test('compares updates against the loaded shell rather than another tab’s cached version', () => {
    const {document, feedback} = setup({revision: 'new', shellRevision: 'old'});
    feedback.cacheVersion({revision: 'new'});
    expect(document.querySelectorAll('.toast.update')).toHaveLength(1);
    const fresh = setup({version: '1.0', revision: 'old', shellRevision: 'new'});
    fresh.feedback.cacheVersion({version: '2.0', revision: 'new'});
    expect(fresh.document.querySelectorAll('.toast.update')).toHaveLength(0);
  });
  test('presents sync and offline state consistently', () => {
    const {document, feedback} = setup();

    feedback.setStatus('local');
    expect(document.querySelector('#sync-status').dataset.state).toBe('local');
    expect(document.querySelector('#editor-status .sync-indicator-label').textContent).toBe(
      'Saving',
    );

    feedback.setStatus('saving');
    expect(document.querySelector('#sync-status .sync-indicator-label').textContent).toBe('Saving');
    expect(document.querySelector('#editor-status').getAttribute('aria-label')).toBe(
      'Saving on this device',
    );

    feedback.setStatus('unsaved');
    expect(document.querySelector('#sync-status .sync-indicator-label').textContent).toBe(
      'Not saved',
    );
    expect(
      [...document.querySelectorAll('.sync-indicator-icon use')].map((use) =>
        use.getAttribute('href'),
      ),
    ).toEqual(['#icon-alert-circle', '#icon-alert-circle']);

    const notice = document.querySelector('.sync-paused-notice');
    feedback.showSyncPaused('Sync is paused.');
    expect(notice.classList.contains('hidden')).toBe(false);
    feedback.checkSyncPaused(true);
    expect(document.querySelector('.sync-paused-message').textContent).toBe('Checking…');
    expect(document.querySelector('.sync-paused-retry').disabled).toBe(true);
    feedback.checkSyncPaused(false);
    expect(document.querySelector('.sync-paused-message').textContent).toBe('Sync is paused.');
    expect(document.querySelector('.sync-paused-retry').disabled).toBe(false);

    feedback.hideSyncPaused();
    expect(notice.classList.contains('hidden')).toBe(true);
  });

  test('reconnecting says "Back online" in the status for three seconds', () => {
    const {document, feedback, timers} = setup();
    const label = () => document.querySelector('#sync-status .sync-indicator-label').textContent;
    feedback.setStatus('offline');
    feedback.setStatus('online');
    feedback.showBackOnline();
    expect(label()).toBe('Back online');
    expect(document.querySelector('#sync-status').dataset.state).toBe('reconnected');
    expect(document.querySelector('.offline-btn').hidden).toBe(true);
    expect(timers.at(-1).delay).toBe(3000);
    timers.at(-1).callback();
    expect(label()).toBe('Saved');

    // A newer status during those seconds stays.
    feedback.showBackOnline();
    feedback.setStatus('syncing');
    timers.at(-1).callback();
    expect(label()).toBe('Syncing');
  });

  test('what is pending takes the place of the status, except when it asks for attention', () => {
    const {document, feedback} = setup();
    const button = document.querySelector('.pending-btn');
    const shown = () => (button.hidden ? '' : button.textContent);
    feedback.showPending({state: 'uploading', percent: 43});
    expect(shown()).toBe('Uploading 43%');
    expect(button.getAttribute('aria-label')).toBe('Uploading 43%. Select to see your changes.');
    for (const status of ['saving', 'syncing', 'online']) {
      feedback.setStatus(status);
      expect(shown()).toBe('Uploading 43%');
    }
    for (const status of ['offline', 'unsaved']) {
      feedback.setStatus(status);
      expect(shown()).toBe('');
    }
    feedback.setStatus('online');
    feedback.showPending({state: 'failed'});
    expect(shown()).toBe('Upload failed');
    expect(button.dataset.state).toBe('failed');
    feedback.showPending({state: 'pending', count: 3});
    expect(shown()).toBe('3 pending');
    feedback.showPending({state: 'paused'});
    expect(shown()).toBe('Upload paused');
    feedback.showPending(null);
    expect(shown()).toBe('');
  });

  test('a retry from the paused banner reports the sync, not a reconnection', () => {
    const {document, feedback} = setup();
    feedback.showSyncPaused('Sync is paused.');
    feedback.checkSyncPaused(true);
    feedback.showSyncComplete();
    expect(document.querySelector('.sync-paused-notice').classList.contains('hidden')).toBe(true);
    expect(document.querySelector('#toast-region').textContent).toContain('Changes synced.');
    expect(document.querySelector('#sync-status').dataset.state).not.toBe('reconnected');
  });

  test('normalizes diagnostics without leaking mutable state', () => {
    const {feedback} = setup();
    feedback.setDiagnostic('  request\n failed  ', 503);
    expect(feedback.getDiagnostic()).toEqual({detail: 'request failed', responseStatus: 503});
    feedback.clearDiagnostic();
    expect(feedback.getDiagnostic()).toEqual({detail: '', responseStatus: 0});
  });

  test('caches versions, registers revisions, and announces an update once', () => {
    const {document, feedback, registered} = setup({version: '1.0', revision: 'old'});

    feedback.cacheVersion({version: '1.1', revision: 'new'});
    feedback.cacheVersion({version: '1.2', revision: 'newer'});

    expect(document.querySelector('#app-version').textContent).toBe('v1.2');
    expect(document.querySelectorAll('.toast.update')).toHaveLength(1);
    expect(registered).toEqual(['new', 'newer']);
  });
});
