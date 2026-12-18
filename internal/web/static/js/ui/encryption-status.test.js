import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./encryption-status.js');

function setup(config, visible) {
  const dom = new JSDOM(`
    <button class="e2e-status" hidden><svg><use href="#icon-shield-alert"></use></svg></button>
    <button class="e2e-status" hidden><svg><use href="#icon-shield-alert"></use></svg></button>
    <div id="e2e-modal" class="modal hidden">
      <h3 class="e2e-title"><svg><use href="#icon-shield-alert"></use></svg><span id="e2e-title"></span></h3><button id="e2e-close"></button>
      <p id="e2e-lead"></p>
      <p id="e2e-copy"><span id="e2e-copy-text"></span> <a href="#">Learn more</a></p>
      <div class="modal-actions">
        <button id="e2e-dismiss" class="btn-secondary">Not now</button>
        <button id="e2e-settings" class="btn-primary">Set up encryption</button>
      </div>
    </div>
  `);
  const {document} = dom.window;
  const modal = document.querySelector('#e2e-modal');
  const events = [];
  const status = globalThis.VylkEncryptionStatus.create({
    document,
    vaultSession: {config: () => config, encrypted: () => config?.mode === 'encrypted'},
    visible,
    openModal: () => modal.classList.remove('hidden'),
    closeModal: () => {
      modal.classList.add('hidden');
      events.push('closed');
    },
    openEncryptionSettings: () => events.push('settings'),
  });
  status.render();
  return {document, modal, events, status};
}

const actions = (document) =>
  [...document.querySelectorAll('.modal-actions button:not([hidden])')].map((button) => [
    button.textContent,
    button.className,
  ]);

test('stays hidden until the vault configuration is known', () => {
  const {document} = setup(null);
  expect([...document.querySelectorAll('.e2e-status')].every((button) => button.hidden)).toBe(true);
});

test('unencrypted: warns, and opening the settings closes the dialog first', () => {
  const {document, modal, events} = setup({mode: 'legacy'});
  const button = document.querySelector('.e2e-status');
  expect([button.hidden, button.dataset.state, button.getAttribute('aria-label')]).toEqual([
    false,
    'off',
    'Notes are not end-to-end encrypted',
  ]);
  button.click();
  expect(modal.classList.contains('hidden')).toBe(false);
  expect(document.querySelector('#e2e-lead').textContent).toContain('including its owner');
  expect(document.querySelector('#e2e-copy-text').textContent).toContain('in Preferences');
  // Setting encryption up is the primary action, last in the row.
  expect(actions(document)).toEqual([
    ['Not now', 'btn-secondary'],
    ['Set up encryption', 'btn-primary'],
  ]);
  document.querySelector('#e2e-settings').click();
  expect(events).toEqual(['closed', 'settings']);
});

test('encrypted: confirms with the success shield, and a quiet OK as the only action', () => {
  const {document} = setup({mode: 'encrypted'});
  const button = document.querySelector('.e2e-status');
  expect(button.querySelector('use').getAttribute('href')).toBe('#icon-shield-check');
  button.click();
  expect(document.querySelector('#e2e-title').textContent).toBe('End-to-end encryption is active');
  expect(document.querySelector('.e2e-title use').getAttribute('href')).toBe('#icon-shield-check');
  expect(document.querySelector('#e2e-copy-text').textContent).toContain("server can't read");
  expect(document.querySelector('#e2e-lead').hidden).toBe(true);
  expect(actions(document)).toEqual([['OK', 'btn-secondary']]);
});

test('hiding the status hides the warning as well as the encrypted shield', () => {
  for (const mode of ['legacy', 'encrypted']) {
    let shown = false;
    const {document, status} = setup({mode}, () => shown);
    const buttons = [...document.querySelectorAll('.e2e-status')];
    expect(buttons.every((button) => button.hidden)).toBe(true);
    shown = true;
    status.render();
    expect(buttons.every((button) => !button.hidden)).toBe(true);
  }
});
