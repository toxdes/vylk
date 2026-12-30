(function (root) {
  'use strict';

  const KEY = 'vylk-starting-password';

  // Asks for a new password for as long as VYLK_PASSWORD still opens the notes. The answer is
  // kept, so that the notice does not push the notes down after each launch.
  function create({document, localStorage, changePassword}) {
    const notice = document.querySelector('#starting-password-notice');

    function render() {
      notice.hidden = localStorage.getItem(KEY) !== '1';
    }

    // `session` is what /api/check or /api/login answered.
    function update(session) {
      if (typeof session?.starting_password !== 'boolean') return;
      if (session.starting_password) localStorage.setItem(KEY, '1');
      else localStorage.removeItem(KEY);
      render();
    }

    document
      .querySelector('#starting-password-change')
      .addEventListener('click', () => void changePassword());
    render();
    return {update};
  }

  root.VylkStartingPassword = {KEY, create};
})(globalThis);
