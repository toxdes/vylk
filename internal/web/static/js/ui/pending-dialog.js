(function (root) {
  'use strict';

  // An upload that ends sooner than this never shows in the status.
  const SHOW_AFTER_MS = 800;
  const REDRAW_MS = 1000;
  // How much a new reading moves the speed that the time left is worked out from.
  const SMOOTHING = 0.3;

  const DIRECT = 'This file goes directly from your device to S3.';

  const TOGGLES = {
    sending: {action: 'pauseUpload', icon: 'player-pause', label: 'Pause'},
    waiting: {action: 'pauseUpload', icon: 'player-pause', label: 'Pause'},
    paused: {action: 'resumeUpload', icon: 'player-play', label: 'Resume'},
    failed: {action: 'retryUpload', icon: 'refresh', label: 'Try again'},
  };

  function timeLeft(seconds) {
    if (!Number.isFinite(seconds)) return '';
    if (seconds < 60) return 'under 1 min left';
    return seconds < 90 * 60
      ? `${Math.round(seconds / 60)} min left`
      : `${Math.round(seconds / 3600)} hr left`;
  }

  function describe({state, encrypts, sent, size, error}, left) {
    if (state === 'renamed') return 'Renamed';
    const {formatBytes} = root.VylkAssets;
    const progress = sent ? `${formatBytes(sent)} of ${formatBytes(size)}` : formatBytes(size);
    if (state === 'failed') return error;
    if (state === 'pending') return formatBytes(size);
    if (state === 'paused') return `Paused, ${progress}`;
    if (state === 'waiting') return `Waiting, ${progress}`;
    return [encrypts && 'Encrypting', progress, left].filter(Boolean).join(', ');
  }

  // What the status says: what needs the person comes first. Null when nothing is left to send.
  // `count` is how many changes wait for a manual sync.
  function summary(uploads, percent, count = 0) {
    const has = (...states) => uploads.some(({state}) => states.includes(state));
    if (has('failed')) return {state: 'failed'};
    if (count) return {state: 'pending', count};
    if (has('sending', 'waiting')) return {state: 'uploading', percent};
    return has('paused') ? {state: 'paused'} : null;
  }

  // What still has to leave this device: how much in the header status, and the dialog it
  // opens. In manual sync that is every changed note and file; otherwise, the files being sent.
  // Each upload can be paused, resumed, tried again or cancelled.
  function create({
    document,
    window,
    assets,
    manualSync,
    pendingChanges,
    noteSummaries,
    openNote,
    sync,
    showPending,
    openModal,
    closeModal,
  }) {
    const modal = document.querySelector('#pending-modal');
    const list = modal.querySelector('#pending-list');
    const empty = modal.querySelector('#pending-empty');
    const syncButton = modal.querySelector('#pending-sync');
    const closeButton = modal.querySelector('#pending-close');
    const rows = new Map();
    const noteRows = new Map();
    // What waits for a manual sync; the notes are read only while the dialog is open.
    let queued = {notes: new Set(), files: new Set()};
    let notes = [];
    let generation = 0;
    let uploadIDs = '';
    let visible = false;
    let reveal = null;
    // From when the dialog is asked for until its clock finds it closed.
    let listing = false;
    let ticking = null;
    let syncing = false;

    function build({id}) {
      const element = document.createElement('li');
      element.innerHTML = [
        '<span class="pending-icon"></span>',
        '<span class="pending-title">',
        '<span class="pending-name"></span>',
        `<span class="pending-direct" title="${DIRECT}" hidden>`,
        `<span class="caps-tag" aria-hidden="true">Direct</span><span class="sr-only">${DIRECT}</span>`,
        '</span>',
        '</span>',
        '<span class="progress pending-progress"></span>',
        '<span class="pending-detail"></span>',
        '<span class="pending-actions">',
        '<button type="button" class="icon-btn"></button>',
        `<button type="button" class="icon-btn">${root.VylkIcon.html('x')}</button>`,
        '</span>',
      ].join('');
      const [icon, title, bar, detail] = element.children;
      const [name, direct] = title.children;
      const [toggle, cancel] = element.querySelectorAll('button');
      const row = {
        element,
        icon,
        name,
        direct,
        bar,
        detail,
        toggle,
        cancel,
        state: '',
        speed: null,
      };
      toggle.addEventListener('click', () => void assets[TOGGLES[row.state].action](id));
      cancel.addEventListener('click', () => {
        // The row goes, so the focus moves to a neighbour's button or stays in the dialog.
        const next = (element.nextElementSibling || element.previousElementSibling)?.querySelector(
          '.icon-btn:last-child',
        );
        (next || closeButton).focus();
        void assets.cancelUpload(id);
      });
      return row;
    }

    function label(button, text, name) {
      button.title = text;
      button.setAttribute('aria-label', `${text}: ${name}`);
    }

    function secondsLeft(row, {state, sent, size}) {
      const at = window.performance.now();
      const {last} = row;
      if (state !== 'sending' || !last || sent < last.sent) {
        Object.assign(row, {last: {at, sent}, speed: null});
        return NaN;
      }
      if (at - last.at >= REDRAW_MS / 2) {
        const reading = (sent - last.sent) / (at - last.at);
        row.speed = row.speed === null ? reading : row.speed + SMOOTHING * (reading - row.speed);
        row.last = {at, sent};
      }
      return row.speed ? (size - sent) / row.speed / 1000 : NaN;
    }

    function update(row, upload) {
      const name = upload.meta?.name || 'Encrypted file';
      const {state} = upload;
      if (row.name.textContent !== name) {
        row.name.textContent = name;
        row.name.title = name;
        const kind = root.VylkAssets.kindOf(upload.meta);
        row.icon.innerHTML = root.VylkIcon.html(root.VylkStorageFiles.iconFor(kind));
        label(row.cancel, 'Cancel', name);
      }
      if (row.state !== state) {
        row.state = state;
        const toggle = TOGGLES[state];
        row.toggle.hidden = !toggle;
        if (toggle) row.toggle.innerHTML = root.VylkIcon.html(toggle.icon);
        row.cancel.hidden = state === 'renamed';
        row.element.dataset.state = state;
      }
      if (TOGGLES[state]) label(row.toggle, TOGGLES[state].label, name);
      row.direct.hidden = !upload.direct;
      row.bar.hidden = !['sending', 'paused'].includes(state);
      row.bar.style.setProperty('--progress', String(upload.sent / (upload.size || 1)));
      row.detail.textContent = describe(upload, timeLeft(secondsLeft(row, upload)));
    }

    function buildNote({id}) {
      const element = document.createElement('li');
      element.innerHTML = [
        `<span class="pending-icon">${root.VylkIcon.html('file-text')}</span>`,
        '<span class="pending-title"></span>',
        '<span class="pending-detail"></span>',
      ].join('');
      const [, title, detail] = element.children;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'pending-name pending-note';
      open.addEventListener('click', () => {
        close();
        void openNote(id);
      });
      const gone = document.createElement('span');
      gone.className = 'pending-name';
      return {element, title, detail, open, gone};
    }

    function updateNote(row, {title, snippet, deleted}) {
      const name = deleted ? row.gone : row.open;
      if (row.title.firstChild !== name) row.title.replaceChildren(name);
      name.textContent = title || (deleted ? 'Deleted note' : 'Untitled');
      // Untitled notes are told apart by their opening text.
      const untitled = !title || title === 'Untitled';
      row.detail.textContent = deleted ? 'Deleted' : (untitled && snippet) || 'Edited';
    }

    // Files as the list shows them: those a manual sync has yet to announce or rename as well.
    function files() {
      const uploads = assets.uploads().map((upload) => ({
        ...upload,
        state:
          queued.files.has(upload.id) && ['sending', 'waiting'].includes(upload.state)
            ? 'pending'
            : upload.state,
      }));
      const sent = new Set(uploads.map(({id}) => id));
      for (const id of queued.files) {
        const file = !sent.has(id) && assets.info(id);
        if (file && file.state !== 'gone') uploads.push({id, meta: file.meta, state: 'renamed'});
      }
      return uploads;
    }

    // Keeps the rows that stay, and so the focus in them.
    function reconcile(shown, items, make, change) {
      const ids = new Set(items.map(({id}) => id));
      for (const [id, row] of shown)
        if (!ids.has(id)) {
          row.element.remove();
          shown.delete(id);
        }
      return items.map((item) => {
        if (!shown.has(item.id)) shown.set(item.id, make(item));
        const row = shown.get(item.id);
        change(row, item);
        return row.element;
      });
    }

    function drawList(items) {
      const elements = [
        ...reconcile(noteRows, notes, buildNote, updateNote),
        ...reconcile(rows, items, build, update),
      ];
      elements.forEach((element, at) => {
        if (list.children[at] !== element) list.insertBefore(element, list.children[at] || null);
      });
      empty.hidden = elements.length > 0;
      syncButton.hidden = !manualSync();
      if (!syncing) syncButton.disabled = !queued.notes.size && !queued.files.size;
    }

    function draw() {
      const items = files();
      const count = queued.notes.size + items.filter(({id}) => queued.files.has(id)).length;
      const uploads = items.filter(({state}) => !['pending', 'renamed'].includes(state));
      if (!uploads.length) {
        window.clearTimeout(reveal);
        reveal = null;
        visible = false;
      } else if (!visible && !reveal)
        reveal = window.setTimeout(() => {
          reveal = null;
          visible = true;
          draw();
        }, SHOW_AFTER_MS);
      showPending(summary(visible ? uploads : [], assets.uploadPercent(), count));
      if (listing) drawList(items);
    }

    // Reads again what waits for a manual sync.
    async function refresh() {
      const run = ++generation;
      let next = {notes: new Set(), files: new Set()};
      let read = [];
      try {
        if (manualSync()) next = await pendingChanges();
        if (next.notes.size && listing) read = await noteSummaries();
      } catch (_) {
        return;
      }
      if (run !== generation) return;
      queued = next;
      const byID = new Map(read.map((note) => [note.id, note]));
      notes = listing ? [...next.notes].map((id) => byID.get(id) || {id, deleted: true}) : [];
      draw();
    }

    async function open() {
      listing = true;
      await refresh();
      openModal(modal);
      ticking ||= window.setInterval(tick, REDRAW_MS);
      (syncButton.hidden || syncButton.disabled ? closeButton : syncButton).focus();
    }

    // However the dialog was closed, its clock stops.
    function tick() {
      if (!modal.classList.contains('hidden')) return void drawList(files());
      window.clearInterval(ticking);
      ticking = null;
      listing = false;
    }

    async function syncNow() {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      syncButton.prepend(spinner);
      syncing = syncButton.disabled = true;
      try {
        if (await sync()) close();
      } finally {
        syncing = false;
        spinner.remove();
        await refresh();
      }
    }

    // A file added or cancelled changes what waits; progress does not.
    function filesChanged() {
      const ids = assets
        .uploads()
        .map(({id}) => id)
        .join();
      if (ids !== uploadIDs && manualSync()) void refresh();
      uploadIDs = ids;
      draw();
    }

    const close = () => closeModal(modal);
    for (const button of modal.querySelectorAll('.modal-close, #pending-close, .modal-backdrop'))
      button.addEventListener('click', close);
    syncButton.addEventListener('click', () => void syncNow());
    for (const button of document.querySelectorAll('.pending-btn'))
      button.addEventListener('click', () => void open());
    assets.subscribe(filesChanged);
    draw();
    return {refresh};
  }

  root.VylkPendingDialog = Object.freeze({create, describe, summary, timeLeft});
})(typeof window !== 'undefined' ? window : globalThis);
