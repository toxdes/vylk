// Local panel geometry and selection affordances share the editor's existing
// separator and caret measurement patterns. Nothing here edits note content.
export function create({
  deviceState,
  document,
  // The element of the editor that the note is open in, which can change.
  source,
  mount,
  surface,
  selectButton,
  measureSelection,
  review,
  getSelection,
  getState,
  onSelect,
  onSelectionChange,
}) {
  const window = document.defaultView;
  const lifetime = new AbortController();
  const {signal} = lifetime;
  const mobile = window.matchMedia('(max-width: 640px)');
  const divider = document.createElement('div');
  divider.className = 'panel-resizer ai-panel-resizer';
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', 'vertical');
  divider.setAttribute('aria-label', 'Resize AI sidebar');
  divider.tabIndex = 0;
  mount.insertBefore(divider, surface);
  const toolbar = document.createElement('div');
  toolbar.className = 'popover icon-toolbar zen-selection-toolbar';
  toolbar.hidden = true;
  toolbar.append(selectButton);
  source().parentElement.append(toolbar);
  let width = Number(deviceState.get('aiPanelWidth')) || Math.min(400, window.innerWidth * 0.3);
  let frame = null;
  let destroyed = false;
  let candidate = null;

  function setWidth(next, persist = false) {
    const maximum = Math.max(240, Math.min(640, mount.clientWidth - 280));
    width = Math.max(240, Math.min(maximum, next));
    surface.style.setProperty('--ai-panel-width', `${width}px`);
    divider.setAttribute('aria-valuemin', '240');
    divider.setAttribute('aria-valuemax', String(Math.round(maximum)));
    divider.setAttribute('aria-valuenow', String(Math.round(width)));
    divider.setAttribute('aria-valuetext', `${Math.round(width)} pixels`);
    if (persist) deviceState.set('aiPanelWidth', width);
  }
  function update() {
    frame = null;
    if (destroyed) return;
    const state = getState();
    const selected = getSelection?.();
    const focused =
      Boolean(selected) ||
      document.activeElement === source() ||
      document.activeElement === selectButton;
    const start = selected?.start ?? source().selectionStart;
    const end = selected?.end ?? source().selectionEnd;
    if (focused && (!source().hidden || selected))
      onSelectionChange?.(
        start === end
          ? null
          : {start, end, direction: selected?.direction ?? source().selectionDirection},
      );
    const different = state.scope !== 'selection' || start !== state.start || end !== state.end;
    selectButton.hidden =
      !focused ||
      start === end ||
      !different ||
      (source().hidden && !selected) ||
      (mobile.matches && state.pending);
    selectButton.disabled = state.busy;
    candidate = selectButton.hidden
      ? null
      : {start, end, direction: selected?.direction ?? source().selectionDirection};
    if (!candidate || mobile.matches) {
      toolbar.hidden = true;
      return;
    }
    const anchor = selected ? selected.rect : measureSelection();
    toolbar.hidden = !anchor;
    if (!anchor) return;
    const top = selected?.topBoundary ?? source().getBoundingClientRect().top;
    window.VylkZenToolbar.placeNearSelection(window, toolbar, anchor, top);
  }
  function schedule() {
    if (!destroyed && frame === null) frame = window.requestAnimationFrame(update);
  }
  divider.addEventListener(
    'pointerdown',
    (event) => {
      if (mobile.matches || event.button !== 0) return;
      event.preventDefault();
      divider.setPointerCapture(event.pointerId);
      mount.classList.add('resizing');
    },
    {signal},
  );
  divider.addEventListener(
    'pointermove',
    (event) => {
      if (!divider.hasPointerCapture(event.pointerId)) return;
      setWidth(mount.getBoundingClientRect().right - event.clientX);
      schedule();
    },
    {signal},
  );
  function finish(event) {
    if (divider.hasPointerCapture(event.pointerId)) {
      divider.releasePointerCapture(event.pointerId);
      setWidth(width, true);
    }
    mount.classList.remove('resizing');
  }
  divider.addEventListener('pointerup', finish, {signal});
  divider.addEventListener('pointercancel', finish, {signal});
  divider.addEventListener(
    'keydown',
    (event) => {
      const next = {
        ArrowLeft: width + 24,
        ArrowRight: width - 24,
        Home: 240,
        End: mount.clientWidth,
      };
      if (!(event.key in next)) return;
      event.preventDefault();
      setWidth(next[event.key], true);
      schedule();
    },
    {signal},
  );
  selectButton.addEventListener('pointerdown', (event) => event.preventDefault(), {signal});
  selectButton.addEventListener(
    'click',
    () => {
      if (candidate && !getState().busy) onSelect(candidate);
      schedule();
    },
    {signal},
  );
  review.addEventListener('scroll', schedule, {signal, passive: true});
  window.visualViewport?.addEventListener('resize', schedule, {signal});
  window.visualViewport?.addEventListener('scroll', schedule, {signal});
  document.addEventListener('selectionchange', schedule, {signal});
  document.addEventListener('focusin', schedule, {signal});
  window.addEventListener(
    'resize',
    () => {
      setWidth(width);
      schedule();
    },
    {signal},
  );
  const resize = new window.ResizeObserver(schedule);
  let watched = null;
  function changeSource() {
    for (const name of ['select', 'keyup', 'pointerup', 'scroll']) {
      watched?.removeEventListener(name, schedule);
      source().addEventListener(name, schedule, {signal, passive: true});
    }
    if (watched) resize.unobserve(watched);
    watched = source();
    resize.observe(watched);
    schedule();
  }
  resize.observe(review);
  setWidth(width);
  changeSource();
  return {
    changeSource,
    update: schedule,
    destroy() {
      destroyed = true;
      lifetime.abort();
      resize.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
      mount.classList.remove('resizing');
      divider.remove();
      toolbar.remove();
    },
  };
}
