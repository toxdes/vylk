(function (global) {
  'use strict';

  function create({
    appearance,
    beforeOpen,
    close,
    closeEncryptionDetail,
    closeModal,
    document,
    getPreferences,
    isManualSync,
    leaveSection,
    linkPreviews,
    setManualSync,
    openModal,
    openEncryptionDetail,
    renderShortcuts,
    restoreDefaults,
    save,
    setRoute,
  }) {
    const $ = (selector) => document.querySelector(selector);
    const $$ = (selector) => document.querySelectorAll(selector);
    const vaultDetails = new Set(['setup', 'passphrase', 'recovery']);
    let suppressSectionRoute = false;
    const choiceFields = [
      ['pref-image-quality', 'imageQuality'],
      ['pref-unused-files', 'unusedFiles'],
    ];

    function updateManualSaveControl() {
      const mode = $('#pref-sync-mode');
      const copy = $('#pref-sync-copy');
      if (!mode || !copy) return;
      const manual = isManualSync();
      mode.value = manual ? 'manual' : 'automatic';
      copy.textContent = manual
        ? 'Sync manually with Ctrl+S or the Pending button.'
        : 'Syncs changes as you type.';
    }

    function render() {
      const preferences = getPreferences();
      appearance.renderOptions();
      $('#pref-reduce-motion').value = preferences.reduceMotion;
      $('#pref-start-view').value = preferences.startView;
      $('#pref-start-zen').checked = preferences.startZen;
      updateManualSaveControl();
      $('#pref-show-tags').checked = preferences.showTags;
      $('#pref-view-controls-position').value = preferences.viewControlsPosition;
      $('#pref-hidecursor').checked = preferences.hideCursorHighlight;
      $('#pref-syntax-highlight').checked = !preferences.hideSyntaxHighlight;
      $('#pref-interactive-preview').checked = preferences.interactivePreview;
      $('#pref-home-hide-content').checked = preferences.homeHideContent;
      $('#pref-home-hide-sensitive').checked = preferences.homeHideSensitive;
      $('#pref-show-app-version').checked = preferences.showAppVersion;
      $('#pref-thumbnails').checked = preferences.thumbnails;
      $('#pref-link-previews').checked = linkPreviews.enabled();
      $('#pref-show-encryption-status').checked = preferences.showEncryptionStatus;
      $('#pref-home-default-layout').value = preferences.homeDefaultLayout;
      $('#pref-status').value = preferences.statusDisplay;
      for (const [name, key] of choiceFields)
        for (const input of $$(`input[name="${name}"]`))
          input.checked = input.value === preferences[key];
      $('#pref-content-width').value = preferences.contentWidth;
      $('#pref-zen-page-width').value = preferences.zenPageWidth;
      $('#pref-theme').value = preferences.theme;
      $('#pref-accent').value =
        preferences.accentColor || appearance.themeAccent(preferences.theme) || '#ae2448';
      $('#pref-accent-mode').value = preferences.accentColor ? 'custom' : 'theme';
      $('#pref-accent').hidden = !preferences.accentColor;
      $('#pref-zen-word-count').checked = preferences.zenWordCount;
      $('#pref-zen-show-title').checked = preferences.zenShowTitle;
      $('#pref-zen-show-controls').checked = preferences.zenShowControls;
      renderShortcuts();
    }

    function selectSection(section) {
      const tab = $(`#prefs-tab-${section}`);
      if (tab) tab.click();
    }

    function selectDetail(detail, {push = false, updateRoute = true} = {}) {
      if (!vaultDetails.has(detail)) detail = null;
      if (updateRoute) setRoute({section: 'encryption', detail, push, replace: !push});
      if (detail) openEncryptionDetail(detail);
      else closeEncryptionDetail();
    }

    function open({route = 'push', section, detail = null, list = !section, initialFocus} = {}) {
      const options = {route, section, detail, list, initialFocus};
      if (route === 'push') {
        const ready = beforeOpen();
        if (ready?.then) {
          return ready.then((allowed) => {
            if (allowed) show(options);
          });
        }
        if (!ready) return;
      }
      show(options);
    }

    /* Phones show the section list or one section; wider screens show both. */
    function setView(view) {
      $('.prefs-page-body').dataset.view = view;
    }

    const onPhone = () => global.matchMedia('(max-width: 640px)').matches;

    function show({route, section = 'appearance', detail, list, initialFocus}) {
      render();
      const modal = $('#prefs-modal');
      const opening = modal.classList.contains('hidden') || modal.classList.contains('is-closing');
      // The list marks the section it was left for.
      if (list && !opening) section = $('.prefs-nav.active').dataset.prefSection;
      rememberSectionScroll();
      setView(list ? 'list' : 'section');
      if (route === 'push') setRoute({section, detail, list});
      else if (route === 'replace') setRoute({section, detail, list, replace: true});
      if (opening) openModal(modal);
      suppressSectionRoute = true;
      selectSection(section);
      suppressSectionRoute = false;
      if (section === 'encryption') selectDetail(detail, {updateRoute: false});
      if (initialFocus) initialFocus.focus();
      else if (opening && !detail) $('#prefs-title').focus({preventScroll: true});
      else if (list && !opening) $('.prefs-nav.active').focus();
    }

    function closeRestoreDefaults() {
      closeModal($('#restore-defaults-modal'));
    }

    function bindCheckbox(selector, key, invert = false, afterSave = null) {
      $(selector).addEventListener('change', function () {
        const task = save(key, invert ? !this.checked : this.checked);
        if (afterSave) void task.then(afterSave);
      });
    }

    // Segmented controls are radio groups named after their field.
    function bindChoice(name, key) {
      for (const input of $$(`input[name="${name}"]`))
        input.addEventListener('change', () => {
          if (input.checked) void save(key, input.value);
        });
    }

    function bindValue(selector, key) {
      $(selector).addEventListener('change', function () {
        void save(key, this.value);
      });
    }

    $('#prefs-btn').addEventListener('click', open);
    $('#editor-prefs-btn').addEventListener('click', open);
    $$('.prefs-close').forEach((button) => button.addEventListener('click', close));
    $('#prefs-back').addEventListener('click', () => {
      if (!leaveSection()) show({route: 'replace', detail: null, list: true});
    });
    $('#prefs-modal .modal-backdrop').addEventListener('click', close);
    $('#prefs-restore-defaults').addEventListener('click', () =>
      openModal($('#restore-defaults-modal')),
    );
    $('#restore-defaults-close').addEventListener('click', closeRestoreDefaults);
    $('#restore-defaults-cancel').addEventListener('click', closeRestoreDefaults);
    $('#restore-defaults-modal .modal-backdrop').addEventListener('click', closeRestoreDefaults);
    $('#restore-defaults-confirm').addEventListener('click', async function () {
      this.disabled = true;
      try {
        await restoreDefaults();
        render();
        closeRestoreDefaults();
      } finally {
        this.disabled = false;
      }
    });
    // Turning automatic sync off is easy to forget, so the first time on this device asks.
    const MANUAL_SYNC_WARNED = 'vylk-manual-sync-warned';
    function manualSyncWarned() {
      try {
        return localStorage.getItem(MANUAL_SYNC_WARNED) === '1';
      } catch {
        return false;
      }
    }
    async function setAutoSync(enabled) {
      await setManualSync(!enabled);
      updateManualSaveControl();
    }
    function closeManualSync() {
      closeModal($('#manual-sync-modal'));
    }
    $('#pref-sync-mode').addEventListener('change', function () {
      const automatic = this.value === 'automatic';
      if (automatic || manualSyncWarned()) {
        void setAutoSync(automatic);
        return;
      }
      this.value = 'automatic';
      openModal($('#manual-sync-modal'));
    });
    $('#manual-sync-close').addEventListener('click', closeManualSync);
    $('#manual-sync-cancel').addEventListener('click', closeManualSync);
    $('#manual-sync-modal .modal-backdrop').addEventListener('click', closeManualSync);
    $('#manual-sync-confirm').addEventListener('click', async () => {
      try {
        localStorage.setItem(MANUAL_SYNC_WARNED, '1');
      } catch {
        // Without storage the warning simply shows again next time.
      }
      $('#pref-sync-mode').value = 'manual';
      closeManualSync();
      await setAutoSync(false);
    });
    bindValue('#pref-start-view', 'startView');
    bindCheckbox('#pref-start-zen', 'startZen');
    bindCheckbox('#pref-show-tags', 'showTags');
    bindValue('#pref-view-controls-position', 'viewControlsPosition');
    bindCheckbox('#pref-hidecursor', 'hideCursorHighlight');
    bindCheckbox('#pref-syntax-highlight', 'hideSyntaxHighlight', true);
    bindCheckbox('#pref-interactive-preview', 'interactivePreview');
    bindCheckbox('#pref-home-hide-content', 'homeHideContent');
    bindCheckbox('#pref-home-hide-sensitive', 'homeHideSensitive');
    bindCheckbox('#pref-show-app-version', 'showAppVersion');
    bindCheckbox('#pref-thumbnails', 'thumbnails');
    $('#pref-link-previews').addEventListener('change', function () {
      void linkPreviews.set(this.checked);
    });
    bindCheckbox('#pref-show-encryption-status', 'showEncryptionStatus');
    bindValue('#pref-home-default-layout', 'homeDefaultLayout');
    bindCheckbox('#pref-zen-word-count', 'zenWordCount');
    bindCheckbox('#pref-zen-show-title', 'zenShowTitle');
    bindCheckbox('#pref-zen-show-controls', 'zenShowControls');
    bindValue('#pref-theme', 'theme');
    bindValue('#pref-reduce-motion', 'reduceMotion');
    bindValue('#pref-accent', 'accentColor');
    bindValue('#pref-status', 'statusDisplay');
    bindValue('#pref-content-width', 'contentWidth');
    bindValue('#pref-zen-page-width', 'zenPageWidth');
    for (const [name, key] of choiceFields) bindChoice(name, key);

    $('#pref-accent-mode').addEventListener('change', function () {
      const color = $('#pref-accent');
      if (this.value === 'theme') {
        void save('accentColor', '');
        color.hidden = true;
        return;
      }
      color.hidden = false;
      void save('accentColor', color.value);
    });
    appearance.bindFontControls((key, value) => void save(key, value));

    const sectionScrollPositions = new WeakMap();
    /* A hidden pane reports no scroll, so only a visible section is remembered. */
    function rememberSectionScroll() {
      const content = $('.prefs-content');
      const previous = $('.prefs-section.active');
      if (previous && content.getClientRects().length) {
        sectionScrollPositions.set(previous, content.scrollTop);
      }
    }
    $$('.prefs-nav').forEach((button) =>
      button.addEventListener('click', () => {
        const section = button.dataset.prefSection;
        document.dispatchEvent(new CustomEvent('vylk:preferences-section', {detail: section}));
        const content = $('.prefs-content');
        rememberSectionScroll();
        $$('.prefs-nav').forEach((item) => {
          const active = item === button;
          item.classList.toggle('active', active);
          item.setAttribute('aria-selected', active ? 'true' : 'false');
          item.tabIndex = active ? 0 : -1;
        });
        $$('.prefs-section').forEach((panel) => {
          const active = panel.dataset.prefPanel === section;
          panel.classList.toggle('active', active);
          panel.hidden = !active;
        });
        $('#prefs-title').textContent = button.querySelector('.prefs-nav-label').textContent;
        // On a phone a section is a step below the list, and Back returns to it.
        const push = onPhone() && $('.prefs-page-body').dataset.view === 'list';
        if (!suppressSectionRoute) setView('section');
        const current = $('.prefs-section.active');
        content.scrollTop = section === 'encryption' ? 0 : sectionScrollPositions.get(current) || 0;
        if (!suppressSectionRoute) closeEncryptionDetail();
        if (!suppressSectionRoute) setRoute({section, detail: null, push, replace: !push});
        button.scrollIntoView?.({block: 'nearest', inline: 'center'});
      }),
    );
    $$('.prefs-nav').forEach((button) =>
      button.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...$$('.prefs-nav')];
        const current = tabs.indexOf(button);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
      }),
    );

    $('#vault-open-setup').addEventListener('click', () => selectDetail('setup', {push: true}));
    $('#vault-open-passphrase').addEventListener('click', () =>
      selectDetail('passphrase', {push: true}),
    );
    $('#vault-open-recovery').addEventListener('click', () =>
      selectDetail('recovery', {push: true}),
    );

    return {open, updateManualSaveControl};
  }

  global.VylkPreferencesDialog = {create};
})(typeof window !== 'undefined' ? window : globalThis);
