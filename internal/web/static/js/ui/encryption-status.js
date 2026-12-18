(function (root) {
  'use strict';

  // The header shield: whether notes are end-to-end encrypted, with a dialog explaining it.
  const STATES = {
    on: {
      label: 'Notes are end-to-end encrypted',
      icon: '#icon-shield-check',
      title: 'End-to-end encryption is active',
      lead: '',
      copy: "The server can't read your notes. Only your devices can read their content.",
      dismiss: 'OK',
    },
    off: {
      label: 'Notes are not end-to-end encrypted',
      icon: '#icon-shield-alert',
      title: 'End-to-end encryption is off',
      lead: 'Your notes are stored on the server as readable text, so anyone who runs or can access the server, including its owner, can read them.',
      copy: 'You can turn on end-to-end encryption in Preferences.',
      dismiss: 'Not now',
    },
  };

  function create({
    document,
    vaultSession,
    visible = () => true,
    openModal,
    closeModal,
    openEncryptionSettings,
  }) {
    const modal = document.querySelector('#e2e-modal');
    const settings = modal.querySelector('#e2e-settings');
    const dismiss = modal.querySelector('#e2e-dismiss');
    let state = null;

    // Hidden until the vault configuration is known, and in both states when the user hides it.
    function render() {
      state = vaultSession.config() ? (vaultSession.encrypted() ? 'on' : 'off') : null;
      for (const button of document.querySelectorAll('.e2e-status')) {
        button.hidden = !state || !visible();
        if (!state) continue;
        button.dataset.state = state;
        button.setAttribute('aria-label', STATES[state].label);
        button.title = STATES[state].label;
        button.querySelector('use').setAttribute('href', STATES[state].icon);
      }
    }

    function open() {
      if (!state) return;
      modal.dataset.state = state;
      modal.querySelector('#e2e-title').textContent = STATES[state].title;
      modal.querySelector('.e2e-title use').setAttribute('href', STATES[state].icon);
      // The risk, then what to do about it; Learn more ends the last paragraph.
      const lead = modal.querySelector('#e2e-lead');
      lead.textContent = STATES[state].lead;
      lead.hidden = !STATES[state].lead;
      modal.querySelector('#e2e-copy-text').textContent = STATES[state].copy;
      dismiss.textContent = STATES[state].dismiss;
      // Off: setting encryption up is the action. On: nothing to do, so OK stays quiet.
      const off = state === 'off';
      settings.hidden = !off;
      settings.autofocus = off;
      dismiss.autofocus = !off;
      dismiss.className = 'btn-secondary';
      openModal(modal);
    }

    for (const button of document.querySelectorAll('.e2e-status'))
      button.addEventListener('click', open);
    for (const button of [dismiss, modal.querySelector('#e2e-close')])
      button.addEventListener('click', () => closeModal(modal));
    settings.addEventListener('click', () => {
      closeModal(modal);
      openEncryptionSettings();
    });

    return {render};
  }

  root.VylkEncryptionStatus = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
