(function (global) {
  'use strict';

  const VIEWS = ['rich', 'editor', 'preview', 'both'];
  const EDIT_VIEWS = ['rich', 'editor'];

  // A view picks the panes; Zen hides the app chrome around whichever view is showing.
  function create({
    activateRich,
    cancelDrag,
    cancelZenCaret,
    cancelZenWordCount,
    deviceState,
    document,
    focusPreview,
    focusSource,
    getPreviewSource,
    getSource,
    onExecuteCommand,
    onPanelChanged,
    renderPreview,
    scheduleCaret,
    schedulePreviewCheck,
    updateZenOverlays,
    window,
  }) {
    let view = 'both';
    // Split has no room on a phone, where it shows its Markdown pane until the window is wider.
    let wanted = view;
    const phone = window.matchMedia('(max-width: 640px)');
    let zen = false;
    // The editing view that preview returns to.
    let editView = 'editor';
    let panelRatio = storedRatio();
    const viewCommands = {
      rich: 'view.rich',
      editor: 'view.write',
      preview: 'view.preview',
      both: 'view.split',
      zen: 'view.zen',
    };
    const onChoose = (action) => void onExecuteCommand(viewCommands[action]);
    const viewSwitches = [
      ...[...document.querySelectorAll('[data-view-switch]')].map((anchor) =>
        global.VylkViewSwitch.create({anchor, onChoose}),
      ),
      global.VylkViewSwitch.createMenu({
        document,
        window,
        trigger: document.querySelector('[data-view-menu]'),
        onChoose,
      }),
    ];

    function storedRatio() {
      return Math.min(0.8, Math.max(0.2, Number(deviceState.get('panelRatio')) || 0.5));
    }

    const query = (selector) => document.querySelector(selector);
    function applyRatio() {
      query('#editor-panels').style.setProperty(
        '--editor-panel-width',
        `${Math.round(panelRatio * 1000) / 10}%`,
      );
      query('#panel-resizer').setAttribute('aria-valuenow', String(Math.round(panelRatio * 100)));
    }

    function setRatio(ratio) {
      panelRatio = Math.min(0.8, Math.max(0.2, ratio));
      deviceState.set('panelRatio', panelRatio);
      applyRatio();
    }

    function setState(next, {focus = false} = {}) {
      cancelDrag();
      if (VIEWS.includes(next.view)) wanted = next.view;
      const nextView = wanted === 'both' && phone.matches ? 'editor' : wanted;
      const nextZen = typeof next.zen === 'boolean' ? next.zen : zen;
      if (view === 'rich' && nextView !== 'rich') activateRich(false);
      if (EDIT_VIEWS.includes(nextView)) editView = nextView;
      view = nextView;
      zen = nextZen;
      if (view === 'rich') activateRich(true);

      const wrap = query('#editor-panels');
      const editor = query('.panel-editor');
      const preview = query('.panel-preview');
      wrap.classList.remove('panels-single');
      editor.classList.remove('panel-hidden');
      preview.classList.remove('panel-hidden');
      if (view === 'rich' || view === 'editor') {
        preview.classList.add('panel-hidden');
        wrap.classList.add('panels-single');
      } else if (view === 'preview') {
        editor.classList.add('panel-hidden');
        wrap.classList.add('panels-single');
      }
      // Classes, not `:has()` on an ancestor: that restyles the editor on every DOM insert.
      const body = query('.editor-body');
      body.classList.toggle('is-single-panel', wrap.classList.contains('panels-single'));
      body.classList.toggle('is-preview-only', view === 'preview');
      document.body.classList.toggle('is-zen', zen);
      document.documentElement.classList.toggle('is-zen', zen);
      const root = query('#editor');
      root.classList.toggle('is-rich', view === 'rich');
      root.classList.toggle('zen-mode', zen);
      root.classList.toggle('header-hidden', zen);
      const interactiveModeChanged = onPanelChanged();
      viewSwitches.forEach((menu) => menu.update(view));
      document.querySelectorAll('.zen-toggle').forEach((button) => {
        button.setAttribute('aria-pressed', String(zen));
      });
      if (zen) updateZenOverlays();
      else {
        cancelZenCaret();
        cancelZenWordCount();
      }
      applyRatio();
      scheduleCaret();
      if (view === 'preview' || view === 'both') {
        if (zen || interactiveModeChanged || getSource() !== getPreviewSource()) {
          renderPreview();
        } else schedulePreviewCheck();
      }
      // Only explicit view changes transfer focus; restoring layout/preferences
      // must leave fields and dialogs in control of their own focus.
      if (focus) {
        if (view === 'preview') focusPreview();
        else focusSource();
      }
    }

    query('.zen-toggle').addEventListener('click', () => void onExecuteCommand('view.zen'));
    query('[data-zen-action="exit"]').addEventListener('click', () =>
      setState({zen: false}, {focus: true}),
    );

    const resizer = query('#panel-resizer');
    resizer.addEventListener('pointerdown', (event) => {
      if (view !== 'both') return;
      event.preventDefault();
      resizer.setPointerCapture(event.pointerId);
      query('#editor-panels').classList.add('resizing');
    });
    resizer.addEventListener('pointermove', (event) => {
      if (!resizer.hasPointerCapture(event.pointerId)) return;
      const bounds = query('#editor-panels').getBoundingClientRect();
      setRatio((event.clientX - bounds.left) / bounds.width);
    });
    const finishResize = (event) => {
      if (resizer.hasPointerCapture(event.pointerId))
        resizer.releasePointerCapture(event.pointerId);
      query('#editor-panels').classList.remove('resizing');
    };
    resizer.addEventListener('pointerup', finishResize);
    resizer.addEventListener('pointercancel', finishResize);
    resizer.addEventListener('keydown', (event) => {
      const ratios = {
        ArrowLeft: panelRatio - 0.05,
        ArrowRight: panelRatio + 0.05,
        Home: 0.2,
        End: 0.8,
      };
      if (!(event.key in ratios)) return;
      event.preventDefault();
      setRatio(ratios[event.key]);
    });
    applyRatio();
    phone.addEventListener('change', () => {
      if (wanted === 'both') setState({});
    });

    return {
      // Applies this device's saved ratio after it arrives from the server.
      reloadRatio: () => {
        panelRatio = storedRatio();
        applyRatio();
      },
      editView: () => editView,
      setState,
      view: () => view,
      zen: () => zen,
    };
  }

  global.VylkPanelController = {create};
})(typeof window !== 'undefined' ? window : globalThis);
