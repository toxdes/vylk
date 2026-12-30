(function (root) {
  'use strict';

  function explain(cause) {
    if (cause?.code === 'login_rate_limited') return 'Too many attempts. Try again later.';
    if (['network', 'timeout'].includes(cause?.kind))
      return 'Could not reach the server. Try again.';
    return cause?.message || 'Could not change your password. Try again.';
  }

  // Shows what is wrong with a new password under its fields.
  async function check({errors, request, current, next, repeat}) {
    let field = next;
    let problem = '';
    if (next.value === current) problem = 'Choose a password you are not using now.';
    else problem = await root.VylkPasswordRule.problem(next.value, request);
    if (!problem && repeat.value !== next.value) {
      field = repeat;
      problem = 'Passwords do not match.';
    }
    if (!problem) return true;
    errors.field(field, problem);
    field.focus();
    return false;
  }

  // Changes the password while encryption is off. Encrypted notes have a dialog of their own,
  // which also takes a recovery key.
  function create({
    document,
    errors,
    vaultSession,
    openModal,
    closeModal,
    beforeChange,
    afterChange,
    onChanged,
  }) {
    const $ = (id) => document.querySelector(`#password-${id}`);
    const modal = $('modal');
    const form = $('form');
    const current = $('current');
    const next = $('new');
    const repeat = $('repeat');
    const save = $('save');
    let opened = null;
    let running = false;

    // `beforeEncryption` is the first step of setting encryption up, which goes on with onSaved.
    function open({beforeEncryption = false, onSaved = () => {}, onDismiss = () => {}} = {}) {
      if (opened) return;
      opened = {onSaved, onDismiss};
      form.reset();
      errors.clear(form);
      $('modal-title').textContent = beforeEncryption
        ? 'Choose your own password first'
        : 'Change password';
      $('intro').hidden = !beforeEncryption;
      save.textContent = beforeEncryption ? 'Save and continue' : 'Save password';
      if (beforeEncryption) $('hint').textContent = 'Next, you’ll save your recovery key.';
      else
        $('hint').textContent = vaultSession.config()?.password
          ? 'Keep this password somewhere safe.'
          : 'Keep this password somewhere safe. It replaces the one in the server’s settings.';
      openModal(modal);
      current.focus({preventScroll: true});
    }

    function close() {
      opened = null;
      form.reset();
      errors.clear(form);
      closeModal(modal);
    }

    function dismiss({updateRoute = true} = {}) {
      if (running || !opened) return;
      const {onDismiss} = opened;
      close();
      if (updateRoute) onDismiss();
    }

    async function submit() {
      errors.clear(form);
      if (!current.value) {
        errors.field(current, 'Enter your current password.');
        current.focus();
        return;
      }
      const request = vaultSession.request;
      if (!(await check({errors, request, current: current.value, next, repeat}))) return;
      const password = next.value;
      try {
        await beforeChange();
        const result = await vaultSession.changePassword({
          current: current.value,
          next: password,
          signOutOthers: $('signout-others').checked,
        });
        const {onSaved} = opened;
        close();
        onChanged(result);
        onSaved(password);
      } finally {
        afterChange();
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (running) return;
      running = true;
      save.disabled = true;
      try {
        await submit();
      } catch (cause) {
        if (cause.code === 'invalid_credentials') {
          errors.field(current, 'Wrong password. Try again.');
          current.focus();
        } else if (cause.code === 'starting_password_reused')
          errors.field(next, 'Choose a password that is not in the server’s settings.');
        else errors.alert(explain(cause), 'Could not change your password');
      } finally {
        running = false;
        save.disabled = false;
      }
    });
    modal.querySelector('.modal-backdrop').addEventListener('click', () => dismiss());
    modal.querySelector('.modal-close').addEventListener('click', () => dismiss());
    $('cancel').addEventListener('click', () => dismiss());

    return {busy: () => running, dismiss, open};
  }

  root.VylkPasswordDialog = {check, create, explain};
})(globalThis);
