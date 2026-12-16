(function (root) {
  'use strict';

  function countWords(source) {
    const matcher = /\S+/g;
    let count = 0;
    while (matcher.exec(source)) count++;
    return count;
  }

  function create({document, getPreferences, getSource, getWordCount, isZen, window}) {
    let wordCountHandle = null;

    // Zen chrome fades while the writer types and returns when the pointer
    // moves, is pressed, or focus reaches the chrome.
    function setQuiet(quiet) {
      document.querySelector('#editor')?.classList.toggle('is-quiet', quiet);
    }
    // Rich handles beforeinput itself, so no input event follows its edits.
    for (const type of ['beforeinput', 'input']) {
      document.addEventListener(
        type,
        (event) => {
          if (isZen() && event.target?.closest?.('#editor')) setQuiet(true);
        },
        true,
      );
    }
    document.addEventListener('pointermove', (event) => {
      if (event.movementX || event.movementY) setQuiet(false);
    });
    document.addEventListener('pointerdown', () => setQuiet(false));
    document.addEventListener('focusin', (event) => {
      if (event.target?.closest?.('.zen-overlays')) setQuiet(false);
    });

    function cancelWordCount() {
      if (!wordCountHandle) return;
      if (wordCountHandle.idle) window.cancelIdleCallback(wordCountHandle.id);
      else window.clearTimeout(wordCountHandle.id);
      wordCountHandle = null;
    }

    function updateWordCount() {
      wordCountHandle = null;
      const element = document.querySelector('#zen-word-count');
      if (!element) return;
      const preferences = getPreferences();
      element.hidden = !preferences.zenWordCount;
      if (!preferences.zenWordCount) return;
      const countedWords = getWordCount?.() ?? countWords(getSource());
      const label = `${countedWords} ${countedWords === 1 ? 'word' : 'words'}`;
      if (element.textContent !== label) element.textContent = label;
    }

    function scheduleWordCount() {
      cancelWordCount();
      if (!getPreferences().zenWordCount || !isZen()) return;
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(updateWordCount, {timeout: 400});
        wordCountHandle = {id, idle: true};
      } else {
        const id = window.setTimeout(updateWordCount, 120);
        wordCountHandle = {id, idle: false};
      }
    }

    function updateTitle() {
      const title = document.querySelector('#zen-note-title');
      if (!title) return;
      const label = document.querySelector('#note-title')?.value.trim() || 'Untitled note';
      if (title.textContent !== label) title.textContent = label;
      title.hidden = !getPreferences().zenShowTitle;
    }

    function update() {
      const title = document.querySelector('#zen-note-title');
      const count = document.querySelector('#zen-word-count');
      const controls = document.querySelector('.zen-controls');
      if (!title || !count || !controls) return;
      const preferences = getPreferences();
      setQuiet(false);
      updateTitle();
      cancelWordCount();
      updateWordCount();
      controls.classList.toggle('is-minimal', !preferences.zenShowControls);
      document
        .querySelector('#zen-exit-icon')
        ?.setAttribute('href', preferences.zenShowControls ? '#icon-minimize' : '#icon-x');
    }

    return {cancelWordCount, countWords, scheduleWordCount, update, updateTitle};
  }

  root.VylkZenOverlays = {create, countWords};
})(typeof window !== 'undefined' ? window : globalThis);
