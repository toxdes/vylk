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
    <div class="offline-notice hidden">
      <span class="offline-notice-message"></span>
      <button class="offline-retry">Retry</button>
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
  return {document: dom.window.document, feedback, registered};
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

  test('removes an obsolete update banner when the server matches the loaded shell again', () => {
    const {document, feedback} = setup({shellRevision: 'loaded', revision: 'loaded'});
    feedback.cacheVersion({revision: 'different'});
    expect(document.querySelectorAll('.toast.update')).toHaveLength(1);
    feedback.cacheVersion({revision: 'loaded'});
    expect(document.querySelectorAll('.toast.update')).toHaveLength(0);
    feedback.cacheVersion({revision: 'different'});
    expect(document.querySelectorAll('.toast.update')).toHaveLength(1);
  });

  test('does not dismiss a pending update on a response without revision evidence', () => {
    const {document, feedback} = setup({shellRevision: 'loaded', revision: 'loaded'});
    feedback.cacheVersion({revision: 'different'});
    feedback.cacheVersion();
    expect(document.querySelectorAll('.toast.update')).toHaveLength(1);
  });
  test('prepares the requested revision before allowing an automatic reload', async () => {
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {scriptURL: 'http://localhost/sw.js?revision=old'};
    const registration = {
      update: async () => {
        serviceWorker.controller = {scriptURL: 'http://localhost/sw.js?revision=new'};
        serviceWorker.dispatchEvent(new Event('controllerchange'));
      },
    };
    const {feedback, registered} = setup({revision: 'old', serviceWorker, registration});
    await feedback.prepareReload('new');
    expect(registered).toEqual(['new']);
  });

  test('a failed update prevents reload preparation from succeeding', async () => {
    const serviceWorker = new EventTarget();
    serviceWorker.controller = {scriptURL: 'http://localhost/sw.js?revision=old'};
    const {feedback} = setup({revision: 'old', serviceWorker});
    await expect(feedback.prepareReload('new')).rejects.toThrow('Could not download');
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

    feedback.showOfflineNotice(true);
    expect(document.querySelector('.offline-notice').classList.contains('hidden')).toBe(false);
    expect(document.querySelector('.offline-notice-message').textContent).toBe('Checking…');
    expect(document.querySelector('.offline-retry').disabled).toBe(true);

    feedback.hideOfflineNotice();
    expect(document.querySelector('.offline-notice').classList.contains('hidden')).toBe(true);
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
