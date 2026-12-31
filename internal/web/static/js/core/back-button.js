(function (root) {
  'use strict';

  // While something is open over the page, the Back button or gesture of a phone closes it
  // instead of leaving the page: `target` gets the Escape press that closes it on a keyboard.
  // Returns what to call once it is closed. Browsers without CloseWatcher go back as before.
  function watch(browser, target) {
    if (typeof browser.CloseWatcher !== 'function') return () => {};
    let watcher = null;
    let done = false;
    const arm = () => {
      watcher = new browser.CloseWatcher();
      watcher.addEventListener('close', () => {
        const init = {key: 'Escape', bubbles: true, cancelable: true};
        target.dispatchEvent(new browser.KeyboardEvent('keydown', init));
        // It may stay open, to finish what it is doing.
        if (!done) arm();
      });
    };
    arm();
    return () => {
      done = true;
      watcher.destroy();
    };
  }

  root.VylkBackButton = {watch};
})(typeof window !== 'undefined' ? window : globalThis);
