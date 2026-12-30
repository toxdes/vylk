(function (root) {
  'use strict';

  function showRecoveryWords(document, list, key) {
    list.replaceChildren();
    if (!key) return;
    for (const [index, word] of key.split(' ').entries()) {
      const item = document.createElement('li');
      const number = document.createElement('span');
      number.className = 'vault-recovery-number';
      number.textContent = `${index + 1}.`;
      const value = document.createElement('span');
      value.className = 'vault-recovery-word';
      value.textContent = word;
      item.append(number, value);
      list.append(item);
    }
  }

  function formatRecoveryKey(key) {
    const numbered = key.split(' ').map((word, index) => `${index + 1}. ${word}`);
    return [
      'Vylk recovery key',
      'Keep this private. Anyone with these words can unlock your notes.',
      '',
      ...numbered,
      '',
    ].join('\n');
  }

  function downloadRecoveryKey(document, key) {
    const content = formatRecoveryKey(key);
    const url = root.URL.createObjectURL(
      new root.Blob([content], {type: 'text/plain;charset=utf-8'}),
    );
    const link = document.createElement('a');
    link.href = url;
    const now = new Date();
    const timestamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
    ].join('');
    link.download = `vylk-recovery-key-${timestamp}.txt`;
    link.click();
    root.setTimeout(() => root.URL.revokeObjectURL(url), 1000);
  }

  function setupErrorMessage(cause) {
    if (/invalid base64url value|invalidcharactererror/i.test(cause?.message || ''))
      return 'Could not read the encryption setup. Reload and try again. Your notes are not affected.';
    return cause?.message || 'Encryption stopped. Your notes are unchanged. Try again.';
  }

  function bind({
    vaultSession,
    passwordDialog,
    showEncryption,
    document,
    errors,
    openModal,
    closeModal,
    onDismiss = () => {},
    onRefresh = () => {},
    beforeMigration = async () => {},
    // What setup does not encrypt.
    filesNote = () => '',
    onComplete,
    beforeCredentialChange = async () => {},
    afterCredentialChange = () => {},
    onCredentialChanged = onComplete,
  }) {
    const form = document.querySelector('#vault-setup-form');
    const oldPassword = document.querySelector('#vault-old-password');
    const recoveryDisplay = document.querySelector('#vault-recovery-key');
    const recoveryDisplayStep = document.querySelector('#vault-recovery-display');
    const recoveryEntryStep = document.querySelector('#vault-recovery-entry-step');
    const recoveryDownload = document.querySelector('#vault-download-recovery');
    const recoveryBegin = document.querySelector('#vault-recovery-begin');
    const progress = document.querySelector('#vault-progress');
    const progressBar = document.querySelector('#vault-progress-bar');
    // A fraction shows as a percentage and fills the bar; a message alone hides the bar.
    function showProgress(message = '', fraction) {
      const known = Number.isFinite(fraction);
      const percent = known ? Math.round(fraction * 100) : 0;
      progress.textContent = known ? `${message}… ${percent}%` : message;
      progressBar.hidden = !known;
      progressBar.style.setProperty('--progress', String(known ? fraction : 0));
      progressBar.setAttribute('aria-valuenow', String(percent));
    }
    const setupModal = document.querySelector('#vault-setup-modal');
    const setupContinue = document.querySelector('#vault-setup-continue');
    const setupRecovery = document.querySelector('#vault-setup-recovery');
    const setupSubmit = document.querySelector('#vault-start');
    let verifiedSetupPassword = '';
    let verifyingSetup = false;
    const masterModal = document.querySelector('#vault-master-modal');
    const recoveryModal = document.querySelector('#vault-recovery-modal');
    const masterForm = document.querySelector('#vault-master-form');
    const recoveryForm = document.querySelector('#vault-recovery-form');
    const currentSecret = document.querySelector('#vault-master-current-secret');
    const newMaster = document.querySelector('#vault-new-master');
    const masterCurrentField = document.querySelector('#vault-master-current-field');
    const masterCurrentRecovery = document.querySelector('#vault-master-current-recovery');
    const masterMethodSummary = document.querySelector('#vault-master-method-summary');
    const masterNewFields = document.querySelector('#vault-master-new-fields');
    const masterVerify = document.querySelector('#vault-master-verify');
    const masterMethods = document.querySelector('#vault-master-methods');
    const masterFields = document.querySelector('#vault-master-fields');
    const recoveryMethods = document.querySelector('#vault-recovery-methods');
    const recoveryFields = document.querySelector('#vault-recovery-fields');
    const masterSubmit = document.querySelector('#vault-master-submit');
    const newRecoveryDisplay = document.querySelector('#vault-new-recovery-key');
    const newRecoveryStep = document.querySelector('#vault-new-recovery-step');
    const newRecoveryDisplayStep = document.querySelector('#vault-new-recovery-display');
    const newRecoveryEntryStep = document.querySelector('#vault-new-recovery-entry-step');
    const recoveryVerify = document.querySelector('#vault-recovery-verify');
    const recoverySubmit = document.querySelector('#vault-recovery-submit');
    const recoveryCurrent = document.querySelector('#vault-recovery-current-secret');
    const recoveryCurrentField = document.querySelector('#vault-recovery-current-field');
    const recoveryCurrentRecovery = document.querySelector('#vault-recovery-current-recovery');
    const recoveryMethodSummary = document.querySelector('#vault-recovery-method-summary');
    const recoveryFormActions = document.querySelector('#vault-recovery-form-actions');
    const $ = (selector) => document.querySelector(selector);
    // Word inputs hide once all 24 words are in; their list then carries the error.
    const setupWords = [$('#vault-recovery-confirm'), $('#vault-recovery-entered')];
    const masterWords = [$('#vault-master-recovery-word'), $('#vault-master-recovery-words')];
    const currentWords = [$('#vault-recovery-current-word'), $('#vault-recovery-current-words')];
    const newWords = [$('#vault-new-recovery-confirm'), $('#vault-new-recovery-entered')];
    const incorrectSecret = (cause) =>
      cause?.code === 'invalid_credentials' ||
      cause?.name === 'OperationError' ||
      /invalid recovery key|encrypted data failed authentication/i.test(cause?.message || '');
    let generatedRecoveryKey = '';
    let running = false;
    let generatedNewRecovery = '';
    let masterMethod = null;
    let verifiedMasterSecret = '';
    let recoveryMethod = null;
    let credentialRunning = false;
    let setupGeneration = 0;
    let setupInitialized = false;
    let resumingSetup = false;
    const recoveryEntry = root.VylkRecoveryEntry.create({
      document,
      input: document.querySelector('#vault-recovery-confirm'),
      label: document.querySelector('#vault-recovery-confirm-label'),
      list: document.querySelector('#vault-recovery-entered'),
      count: document.querySelector('#vault-recovery-count'),
      confirmation: true,
      onChange: (ready) => {
        setupSubmit.disabled = !ready;
      },
      onError: (message) => errors.field(setupWords, message),
    });
    const masterRecoveryEntry = root.VylkRecoveryEntry.create({
      document,
      input: document.querySelector('#vault-master-recovery-word'),
      label: document.querySelector('#vault-master-recovery-word-label'),
      list: document.querySelector('#vault-master-recovery-words'),
      count: document.querySelector('#vault-master-recovery-count'),
      onError: (message) => errors.field(masterWords, message),
    });
    const recoveryCurrentEntry = root.VylkRecoveryEntry.create({
      document,
      input: document.querySelector('#vault-recovery-current-word'),
      label: document.querySelector('#vault-recovery-current-word-label'),
      list: document.querySelector('#vault-recovery-current-words'),
      count: document.querySelector('#vault-recovery-current-count'),
      onError: (message) => errors.field(currentWords, message),
    });
    const newRecoveryEntry = root.VylkRecoveryEntry.create({
      document,
      input: document.querySelector('#vault-new-recovery-confirm'),
      label: document.querySelector('#vault-new-recovery-confirm-label'),
      list: document.querySelector('#vault-new-recovery-entered'),
      count: document.querySelector('#vault-new-recovery-count'),
      confirmation: true,
      onError: (message) => errors.field(newWords, message),
      onChange: (ready) => {
        if (!newRecoveryEntryStep.hidden) recoveryFormActions.hidden = !ready;
      },
    });

    newMaster.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });

    function refresh() {
      const mode = vaultSession.config()?.mode || 'legacy';
      const encrypted = Boolean(vaultSession.encrypted());
      // Encrypted, but the server still deletes the readable copies.
      const cleaning = mode === 'cleaning';
      document.querySelector('#login-forgot-password').hidden = !encrypted;
      // A public demo refuses every change, so it offers none.
      const fixed = Boolean(vaultSession.config()?.changes_disabled);
      document.querySelector('#account-password-row').hidden = fixed || mode !== 'legacy';
      const loginLabel = document.querySelector('label[for="login-password"]');
      const loginSecret = document.querySelector('#login-password');
      loginLabel.textContent = 'Password';
      loginSecret.placeholder = ' ';
      const loginToggle = document.querySelector('[data-password-toggle="login-password"]');
      loginToggle.dataset.secretName = 'password';
      loginToggle.setAttribute(
        'aria-label',
        `${loginSecret.type === 'text' ? 'Hide' : 'Show'} ${loginToggle.dataset.secretName}`,
      );
      document.querySelector('#vault-status-copy').textContent = encrypted
        ? 'End-to-end encryption is on'
        : mode === 'preparing'
          ? 'Setup is paused'
          : 'End-to-end encryption is off';
      document.querySelector('#vault-overview-copy').textContent = cleaning
        ? 'The server is still removing readable copies of your notes.'
        : encrypted
          ? 'Only your devices can read your notes.'
          : mode === 'preparing'
            ? 'Finish setup to encrypt your notes.'
            : 'The server can read your notes.';
      document.querySelector('#vault-inactive').hidden = fixed || encrypted;
      document.querySelector('#vault-active').hidden = fixed || !encrypted || cleaning;
      const insecure = root.isSecureContext === false;
      document.querySelector('#vault-open-setup').disabled = insecure;
      document.querySelector('.vault-secure-context-note').hidden = fixed || !insecure;
      document.querySelector('#vault-title').textContent =
        mode === 'preparing' ? 'Resume encryption' : 'Set up encryption';
      onRefresh();
    }

    function showSetupStep(step) {
      document.querySelector('#vault-old-password-label').hidden = step !== 'password';
      oldPassword.disabled = step !== 'password';
      setupContinue.hidden = step !== 'password';
      const note = document.querySelector('#vault-files-note');
      note.textContent = filesNote();
      note.hidden = step === 'confirm' || !note.textContent;
      setupRecovery.hidden = step === 'password';
      setupSubmit.hidden = step !== 'confirm';
    }

    async function open() {
      if (root.isSecureContext === false) return;
      refresh();
      await showEncryption();
      if (vaultSession.config()?.changes_disabled) {
        onDismiss();
        return;
      }
      if (setupInitialized) {
        openModal(setupModal);
        return;
      }
      const config = vaultSession.config();
      resumingSetup = config?.mode === 'preparing';
      if (resumingSetup || config?.password) {
        startSetup();
        return;
      }
      passwordDialog.open({
        beforeEncryption: true,
        onSaved: (password) => startSetup(password),
        onDismiss,
      });
    }

    // `password` is one that was chosen a moment ago, which nobody needs to type again.
    function startSetup(password = '') {
      setupInitialized = true;
      setupSubmit.disabled = false;
      errors.clear(form);
      showProgress();
      form.reset();
      verifiedSetupPassword = password;
      generatedRecoveryKey = '';
      recoveryDownload.disabled = true;
      recoveryBegin.disabled = true;
      recoveryEntry.setConfirmation(!resumingSetup);
      recoveryEntry.clear();
      showRecoveryWords(document, recoveryDisplay, '');
      recoveryDisplayStep.hidden = false;
      recoveryEntryStep.hidden = true;
      // Older versions set encryption up with a password that did not sign in.
      document.querySelector('#vault-old-password-label span').textContent =
        resumingSetup && !vaultSession.config().password
          ? 'Password used when setup started'
          : 'Current password';
      showSetupStep(password ? 'recovery' : 'password');
      openModal(setupModal);
      if (!password) {
        oldPassword.focus({preventScroll: true});
        return;
      }
      prepareSetupRecovery(++setupGeneration)
        .then(() => recoveryBegin.focus())
        .catch((cause) =>
          errors.alert(
            cause.message ||
              'Could not prepare your recovery key. Close this window and try again.',
          ),
        );
    }

    async function prepareSetupRecovery(generation) {
      const resuming = resumingSetup;
      recoveryDisplayStep.hidden = resuming;
      recoveryEntryStep.hidden = !resuming;
      document.querySelector('#vault-recovery-heading').textContent = resuming
        ? 'Enter your saved recovery key'
        : 'Write down your recovery key';
      showSetupStep(resuming ? 'confirm' : 'recovery');
      if (resuming) return;
      const key = await root.VylkVaultCrypto.createRecoveryKey(
        root.VylkVaultCrypto.randomBytes(32),
      );
      if (generation !== setupGeneration || !setupInitialized) return;
      generatedRecoveryKey = key;
      showRecoveryWords(document, recoveryDisplay, key);
      recoveryDownload.disabled = false;
      recoveryBegin.disabled = false;
    }

    async function continueSetup() {
      if (running || verifyingSetup || !oldPassword.reportValidity()) return;
      const password = oldPassword.value;
      const generation = ++setupGeneration;
      verifyingSetup = true;
      setupContinue.disabled = true;
      errors.clear(form);
      try {
        await vaultSession.verifySetupPassword(password);
        if (generation !== setupGeneration || !setupInitialized) return;
        verifiedSetupPassword = password;
        oldPassword.value = '';
        await prepareSetupRecovery(generation);
        if (generation === setupGeneration && setupInitialized) {
          document
            .querySelector(
              vaultSession.config()?.mode === 'preparing'
                ? '#vault-recovery-confirm'
                : '#vault-recovery-begin',
            )
            .focus();
        }
      } catch (cause) {
        if (generation === setupGeneration) {
          if (cause.code === 'invalid_credentials')
            errors.field(oldPassword, 'Wrong password. Try again.');
          else errors.alert(root.VylkPasswordDialog.explain(cause));
        }
      } finally {
        if (generation === setupGeneration) {
          verifyingSetup = false;
          setupContinue.disabled = false;
        }
      }
    }
    setupContinue.addEventListener('click', () => void continueSetup());
    oldPassword.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void continueSetup();
      }
    });

    function close() {
      if (running) return;
      setupInitialized = false;
      verifiedSetupPassword = '';
      verifyingSetup = false;
      setupContinue.disabled = false;
      ++setupGeneration;
      form.reset();
      generatedRecoveryKey = '';
      recoveryDownload.disabled = true;
      recoveryBegin.disabled = true;
      recoveryEntry.clear();
      showRecoveryWords(document, recoveryDisplay, '');
      recoveryDisplayStep.hidden = false;
      recoveryEntryStep.hidden = true;
      document.querySelector('#vault-recovery-heading').textContent =
        'Write down your recovery key';
      errors.clear(form);
      showProgress();
    }

    async function openMaster() {
      await showEncryption();
      masterForm.reset();
      resetMasterMethod();
      updateCurrentChoice('master');
      errors.clear(masterForm);
      openModal(masterModal);
      masterMethods.querySelector('button').focus({preventScroll: true});
    }

    function resetMasterMethod() {
      masterMethod = null;
      verifiedMasterSecret = '';
      masterMethods.hidden = false;
      masterFields.hidden = true;
      masterCurrentField.hidden = false;
      masterCurrentRecovery.hidden = true;
      masterMethodSummary.hidden = false;
      masterNewFields.hidden = true;
      masterVerify.hidden = true;
      masterSubmit.hidden = true;
      currentSecret.value = '';
      masterRecoveryEntry.clear();
      newMaster.value = '';
      newMaster.required = false;
      document.querySelector('#vault-new-master-confirm').value = '';
      document.querySelector('#vault-new-master-confirm').required = false;
      errors.clear(masterForm);
    }

    function chooseMasterMethod(method) {
      if (credentialRunning) return;
      masterMethod = method;
      masterMethods.hidden = true;
      masterFields.hidden = false;
      masterCurrentField.hidden = method === 'recovery';
      masterCurrentRecovery.hidden = method !== 'recovery';
      masterVerify.hidden = false;
      document.querySelector('#vault-master-method-label').textContent =
        method === 'recovery' ? 'Using your recovery key' : 'Using your password';
      updateCurrentChoice('master');
      (method === 'recovery'
        ? document.querySelector('#vault-master-recovery-word')
        : currentSecret
      ).focus({preventScroll: true});
    }

    async function verifyCurrentForMaster() {
      if (credentialRunning || !masterMethod) return;
      const usingRecovery = masterMethod === 'recovery';
      const secret = usingRecovery ? masterRecoveryEntry.value() : currentSecret.value;
      errors.clear(masterForm);
      if (!secret || (usingRecovery && !masterRecoveryEntry.ready())) {
        errors.field(
          usingRecovery ? masterWords : currentSecret,
          usingRecovery
            ? 'Enter all 24 recovery words to continue.'
            : 'Enter your current password to continue.',
        );
        (usingRecovery
          ? document.querySelector('#vault-master-recovery-word')
          : currentSecret
        ).focus();
        return;
      }
      credentialRunning = true;
      masterVerify.disabled = true;
      try {
        await vaultSession.verifyCredential(secret, usingRecovery);
        if (
          masterMethod !== (usingRecovery ? 'recovery' : 'password') ||
          secret !== (usingRecovery ? masterRecoveryEntry.value() : currentSecret.value)
        )
          return;
        verifiedMasterSecret = secret;
        masterCurrentField.hidden = true;
        masterCurrentRecovery.hidden = true;
        masterMethodSummary.hidden = true;
        masterNewFields.hidden = false;
        newMaster.required = true;
        document.querySelector('#vault-new-master-confirm').required = true;
        masterVerify.hidden = true;
        masterSubmit.hidden = false;
        newMaster.focus({preventScroll: true});
      } catch (cause) {
        if (incorrectSecret(cause))
          errors.field(
            usingRecovery ? masterWords : currentSecret,
            'That password or recovery key is incorrect.',
          );
        else errors.alert(root.VylkPasswordDialog.explain(cause));
      } finally {
        credentialRunning = false;
        masterVerify.disabled = false;
      }
    }

    async function openRecovery() {
      await showEncryption();
      recoveryForm.reset();
      resetRecoveryMethod();
      updateCurrentChoice('recovery');
      errors.clear(recoveryForm);
      hideNewRecovery();
      openModal(recoveryModal);
      recoveryMethods.querySelector('button').focus({preventScroll: true});
    }

    function resetRecoveryMethod() {
      recoveryMethod = null;
      recoveryMethods.hidden = false;
      recoveryFields.hidden = true;
      recoveryVerify.hidden = true;
      recoverySubmit.hidden = true;
      recoveryCurrent.value = '';
      recoveryCurrentEntry.clear();
      errors.clear(recoveryForm);
      hideNewRecovery();
    }

    function chooseRecoveryMethod(method) {
      if (credentialRunning) return;
      recoveryMethod = method;
      recoveryMethods.hidden = true;
      recoveryFields.hidden = false;
      recoveryVerify.hidden = false;
      recoveryCurrentField.hidden = method === 'recovery';
      recoveryCurrentRecovery.hidden = method !== 'recovery';
      recoveryCurrent.required = method === 'password';
      document.querySelector('#vault-recovery-method-label').textContent =
        method === 'recovery' ? 'Using your recovery key' : 'Using your password';
      updateCurrentChoice('recovery');
      (method === 'recovery'
        ? document.querySelector('#vault-recovery-current-word')
        : recoveryCurrent
      ).focus({preventScroll: true});
    }

    function hideNewRecovery() {
      generatedNewRecovery = '';
      showRecoveryWords(document, newRecoveryDisplay, '');
      newRecoveryEntry.clear();
      recoveryCurrentField.hidden = recoveryMethod === 'recovery';
      recoveryCurrentRecovery.hidden = recoveryMethod !== 'recovery';
      recoveryCurrent.required = recoveryMethod === 'password';
      recoveryMethodSummary.hidden = false;
      recoveryFormActions.hidden = false;
      newRecoveryDisplayStep.hidden = false;
      newRecoveryEntryStep.hidden = true;
      document.querySelector('#vault-new-recovery-heading').textContent =
        'Write down your new recovery key';
      newRecoveryStep.hidden = true;
      recoveryVerify.hidden = !recoveryMethod;
      recoverySubmit.hidden = true;
    }

    async function verifyCurrentForRecovery() {
      if (credentialRunning || !recoveryMethod) return;
      const usingRecovery = recoveryMethod === 'recovery';
      const currentValue = usingRecovery ? recoveryCurrentEntry.value() : recoveryCurrent.value;
      errors.clear(recoveryForm);
      if (!currentValue || (usingRecovery && !recoveryCurrentEntry.ready())) {
        errors.field(
          usingRecovery ? currentWords : recoveryCurrent,
          usingRecovery
            ? 'Enter all 24 recovery words to continue.'
            : 'Enter your password to continue.',
        );
        (usingRecovery
          ? document.querySelector('#vault-recovery-current-word')
          : recoveryCurrent
        ).focus();
        return;
      }
      credentialRunning = true;
      recoveryVerify.disabled = true;
      const currentKind = selectedCurrentChoice('recovery');
      try {
        await vaultSession.verifyCredential(currentValue, usingRecovery);
        const next = await root.VylkVaultCrypto.createRecoveryKey(
          root.VylkVaultCrypto.randomBytes(32),
        );
        if (
          (usingRecovery ? recoveryCurrentEntry.value() : recoveryCurrent.value) !== currentValue ||
          selectedCurrentChoice('recovery') !== currentKind
        )
          return;
        generatedNewRecovery = next;
        showRecoveryWords(document, newRecoveryDisplay, next);
        newRecoveryStep.hidden = false;
        recoveryVerify.hidden = true;
        recoveryCurrentField.hidden = true;
        recoveryCurrentRecovery.hidden = true;
        recoveryCurrent.required = false;
        recoveryMethodSummary.hidden = true;
        recoveryFormActions.hidden = true;
        document.querySelector('#vault-new-recovery-download').focus({preventScroll: true});
      } catch (cause) {
        if (incorrectSecret(cause))
          errors.field(
            usingRecovery ? currentWords : recoveryCurrent,
            'That password or recovery key is incorrect.',
          );
        else errors.alert(root.VylkPasswordDialog.explain(cause));
      } finally {
        credentialRunning = false;
        recoveryVerify.disabled = false;
      }
    }

    function closeCredential(kind) {
      if (kind === 'master') {
        masterForm.reset();
        resetMasterMethod();
        updateCurrentChoice('master');
        errors.clear(masterForm);
        return;
      }
      recoveryForm.reset();
      resetRecoveryMethod();
      updateCurrentChoice('recovery');
      errors.clear(recoveryForm);
      hideNewRecovery();
    }

    function selectedCurrentChoice(kind) {
      if (kind === 'master') return masterMethod;
      return recoveryMethod;
    }

    function updateCurrentChoice(kind) {
      const input = document.querySelector(`#vault-${kind}-current-secret`);
      input.value = '';
      if (kind === 'master') masterRecoveryEntry.clear();
      else recoveryCurrentEntry.clear();
      errors.clear(kind === 'master' ? masterForm : recoveryForm);
      if (kind === 'recovery') hideNewRecovery();
    }

    masterMethods.querySelectorAll('[data-vault-master-method]').forEach((button) => {
      button.addEventListener('click', () => chooseMasterMethod(button.dataset.vaultMasterMethod));
    });
    recoveryMethods.querySelectorAll('[data-vault-recovery-method]').forEach((button) => {
      button.addEventListener('click', () =>
        chooseRecoveryMethod(button.dataset.vaultRecoveryMethod),
      );
    });
    document.querySelector('#vault-master-change-method').addEventListener('click', () => {
      if (credentialRunning) return;
      resetMasterMethod();
      masterMethods.querySelector('button').focus({preventScroll: true});
    });
    document.querySelector('#vault-master-recovery-add').addEventListener('click', () => {
      masterRecoveryEntry.addCurrent();
    });
    document.querySelector('#vault-recovery-current-add').addEventListener('click', () => {
      recoveryCurrentEntry.addCurrent();
    });
    masterVerify.addEventListener('click', () => void verifyCurrentForMaster());
    document.querySelector('#vault-recovery-change-method').addEventListener('click', () => {
      if (credentialRunning) return;
      resetRecoveryMethod();
      recoveryMethods.querySelector('button').focus({preventScroll: true});
    });
    function openDetail(detail) {
      const modal = {
        setup: setupModal,
        passphrase: masterModal,
        recovery: recoveryModal,
      }[detail];
      if (
        !modal ||
        (!modal.classList.contains('hidden') && !modal.classList.contains('is-closing'))
      )
        return;
      if (detail === 'setup') void open();
      else if (detail === 'passphrase') openMaster();
      else void openRecovery();
    }
    function dismiss(modal, {updateRoute = true} = {}) {
      if (running || credentialRunning) return;
      if (modal.classList.contains('hidden') || modal.classList.contains('is-closing')) return;
      if (modal === setupModal) close();
      else closeCredential(modal === masterModal ? 'master' : 'recovery');
      closeModal(modal);
      if (updateRoute) onDismiss();
    }
    function closeForRoute() {
      for (const modal of [setupModal, masterModal, recoveryModal])
        dismiss(modal, {updateRoute: false});
      passwordDialog.dismiss({updateRoute: false});
    }
    for (const [modal, cancelID] of [
      [setupModal, '#vault-setup-cancel'],
      [masterModal, '#vault-master-cancel'],
      [recoveryModal, '#vault-recovery-cancel'],
    ]) {
      modal.querySelector('.modal-backdrop').addEventListener('click', () => dismiss(modal));
      modal.querySelector('.modal-close').addEventListener('click', () => dismiss(modal));
      document.querySelector(cancelID).addEventListener('click', () => dismiss(modal));
    }
    recoveryDownload.addEventListener('click', () => {
      if (generatedRecoveryKey) downloadRecoveryKey(document, generatedRecoveryKey);
    });
    recoveryBegin.addEventListener('click', () => {
      if (!generatedRecoveryKey) return;
      recoveryEntry.clear();
      recoveryDisplayStep.hidden = true;
      recoveryEntryStep.hidden = false;
      showSetupStep('confirm');
      document.querySelector('#vault-recovery-heading').textContent = 'Confirm your recovery key';
      document.querySelector('#vault-recovery-confirm').focus();
    });
    document.querySelector('#vault-recovery-show').addEventListener('click', () => {
      recoveryEntry.clear();
      recoveryEntryStep.hidden = true;
      recoveryDisplayStep.hidden = false;
      showSetupStep('recovery');
      document.querySelector('#vault-recovery-heading').textContent =
        'Write down your recovery key';
    });
    document.querySelector('#vault-recovery-add').addEventListener('click', () => {
      recoveryEntry.addCurrent();
    });
    async function runSetup() {
      if (running) return;
      const recoveryKey = generatedRecoveryKey || recoveryEntry.value();
      running = true;
      document.querySelector('#vault-start').disabled = true;
      try {
        await beforeMigration();
        await vaultSession.migrate({
          password: verifiedSetupPassword,
          recoveryKey,
          onProgress: showProgress,
        });
        verifiedSetupPassword = '';
        setupInitialized = false;
        form.reset();
        generatedRecoveryKey = '';
        recoveryEntry.clear();
        showRecoveryWords(document, recoveryDisplay, '');
        recoveryDisplayStep.hidden = false;
        recoveryEntryStep.hidden = true;
        closeModal(setupModal);
        refresh();
        onComplete();
      } catch (cause) {
        errors.alert(setupErrorMessage(cause), 'Encryption setup stopped');
      } finally {
        running = false;
        document.querySelector('#vault-start').disabled = false;
      }
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (running) return;
      if (!verifiedSetupPassword) {
        await continueSetup();
        return;
      }
      errors.clear(form);
      if (!generatedRecoveryKey && vaultSession.config()?.mode !== 'preparing') {
        errors.alert('Could not prepare your recovery key. Close this window and try again.');
        return;
      }
      if (!recoveryEntry.ready()) {
        errors.field(setupWords, 'Enter all 24 recovery words.');
        return;
      }
      if (generatedRecoveryKey && recoveryEntry.value() !== generatedRecoveryKey) {
        errors.field(setupWords, 'The words you entered don’t match the recovery key.');
        return;
      }
      void runSetup();
    });
    recoveryCurrent.addEventListener('input', () => hideNewRecovery());
    recoveryVerify.addEventListener('click', () => void verifyCurrentForRecovery());
    document.querySelector('#vault-new-recovery-download').addEventListener('click', () => {
      if (generatedNewRecovery) downloadRecoveryKey(document, generatedNewRecovery);
    });
    document.querySelector('#vault-new-recovery-begin').addEventListener('click', () => {
      if (!generatedNewRecovery) return;
      newRecoveryEntry.clear();
      newRecoveryDisplayStep.hidden = true;
      newRecoveryEntryStep.hidden = false;
      recoverySubmit.hidden = false;
      document.querySelector('#vault-new-recovery-heading').textContent =
        'Confirm your new recovery key';
      document.querySelector('#vault-new-recovery-confirm').focus();
    });
    document.querySelector('#vault-new-recovery-show').addEventListener('click', () => {
      newRecoveryEntry.clear();
      newRecoveryEntryStep.hidden = true;
      newRecoveryDisplayStep.hidden = false;
      document.querySelector('#vault-new-recovery-heading').textContent =
        'Write down your new recovery key';
    });
    document.querySelector('#vault-new-recovery-add').addEventListener('click', () => {
      newRecoveryEntry.addCurrent();
    });
    async function saveCredential(event, kind) {
      event.preventDefault();
      if (credentialRunning) return;
      if (kind === 'recovery' && !generatedNewRecovery) {
        await verifyCurrentForRecovery();
        return;
      }
      if (kind === 'master' && !masterMethod) return;
      if (kind === 'master' && !verifiedMasterSecret) {
        await verifyCurrentForMaster();
        return;
      }
      const isMaster = kind === 'master';
      const currentValue = isMaster
        ? verifiedMasterSecret
        : recoveryMethod === 'recovery'
          ? recoveryCurrentEntry.value()
          : recoveryCurrent.value;
      const credentialForm = isMaster ? masterForm : recoveryForm;
      const submit = document.querySelector(
        isMaster ? '#vault-master-submit' : '#vault-recovery-submit',
      );
      errors.clear(credentialForm);
      let next = generatedNewRecovery;
      if (isMaster) {
        next = newMaster.value;
      } else if (!next) {
        errors.alert('Could not prepare your recovery key. Close this window and try again.');
        return;
      }
      if (isMaster) {
        credentialRunning = true;
        submit.disabled = true;
        try {
          const repeat = $('#vault-new-master-confirm');
          const {request} = vaultSession;
          const {check} = root.VylkPasswordDialog;
          if (!(await check({errors, request, current: currentValue, next: newMaster, repeat})))
            return;
        } catch (cause) {
          errors.alert(root.VylkPasswordDialog.explain(cause));
          return;
        } finally {
          credentialRunning = false;
          submit.disabled = false;
        }
      } else if (!newRecoveryEntry.ready()) {
        errors.field(newWords, 'Enter all 24 recovery words.');
        return;
      } else if (newRecoveryEntry.value() !== next) {
        errors.field(newWords, 'The words you entered don’t match the recovery key.');
        return;
      }
      credentialRunning = true;
      submit.disabled = true;
      try {
        await beforeCredentialChange();
        const result = await vaultSession.changeCredential({
          kind,
          currentSecret: currentValue,
          currentRecovery: selectedCurrentChoice(kind) === 'recovery',
          newSecret: next,
          signOutOthers:
            !isMaster || document.querySelector('#vault-master-signout-others').checked,
        });
        closeCredential(kind);
        const modal = isMaster ? masterModal : recoveryModal;
        closeModal(modal);
        onCredentialChanged(result);
      } catch (cause) {
        if (cause.code === 'starting_password_reused')
          errors.field(newMaster, 'Choose a password that is not in the server’s settings.');
        else errors.alert(root.VylkPasswordDialog.explain(cause));
      } finally {
        credentialRunning = false;
        submit.disabled = false;
        afterCredentialChange();
      }
    }
    masterForm.addEventListener('submit', (event) => void saveCredential(event, 'master'));
    recoveryForm.addEventListener('submit', (event) => void saveCredential(event, 'recovery'));
    return {
      busy: () => running || credentialRunning || passwordDialog.busy(),
      closeDialog: dismiss,
      closeForRoute,
      open,
      openDetail,
      refresh,
    };
  }

  root.VylkVaultSetup = {bind, formatError: setupErrorMessage, formatRecoveryKey};
})(globalThis);
