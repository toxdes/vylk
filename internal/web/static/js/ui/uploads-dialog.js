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

  function describe({state, encrypts, sent, checked, size, error}, left) {
    const {formatBytes} = root.VylkAssets;
    if (encrypts && state === 'sending') {
      const [step, bytes] = sent < size ? ['Encrypting', sent] : ['Checking', checked];
      return [`${step}, ${formatBytes(bytes)} of ${formatBytes(size)}`, left]
        .filter(Boolean)
        .join(', ');
    }
    const progress = sent ? `${formatBytes(sent)} of ${formatBytes(size)}` : formatBytes(size);
    if (state === 'failed') return error;
    if (state === 'paused') return `Paused, ${progress}`;
    if (state === 'waiting') return `Waiting, ${progress}`;
    return [progress, left].filter(Boolean).join(', ');
  }

  // An encrypted copy is sent, and then read back to check it.
  const progressOf = ({encrypts, sent, checked, size}) =>
    encrypts ? {done: sent + checked, total: 2 * size} : {done: sent, total: size};

  // What the status says about uploads, or null when there are none.
  function summary(uploads, percent) {
    if (!uploads.length) return null;
    const has = (...states) => uploads.some(({state}) => states.includes(state));
    if (has('sending', 'waiting') && !(has('failed') && !has('sending')))
      return {state: 'uploading', percent};
    return {state: has('failed') ? 'failed' : 'paused'};
  }

  // The files this device is sending: how far they are in the header status, and the dialog
  // it opens, where each can be paused, resumed, tried again or cancelled.
  function create({document, window, assets, showUploads, openModal, closeModal}) {
    const modal = document.querySelector('#uploads-modal');
    const list = modal.querySelector('#uploads-list');
    const empty = modal.querySelector('#uploads-empty');
    const rows = new Map();
    let visible = false;
    let reveal = null;
    let ticking = null;

    function build({id}) {
      const element = document.createElement('li');
      element.innerHTML = [
        '<span class="upload-icon"></span>',
        '<span class="upload-title">',
        '<span class="upload-name"></span>',
        `<span class="upload-direct" title="${DIRECT}" hidden>`,
        `<span class="caps-tag" aria-hidden="true">Direct</span><span class="sr-only">${DIRECT}</span>`,
        '</span>',
        '</span>',
        '<span class="progress upload-progress"></span>',
        '<span class="upload-detail"></span>',
        '<span class="upload-actions">',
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
        (next || modal.querySelector('#uploads-close')).focus();
        void assets.cancelUpload(id);
      });
      return row;
    }

    function label(button, text, name) {
      button.title = text;
      button.setAttribute('aria-label', `${text}: ${name}`);
    }

    function secondsLeft(row, upload) {
      const {done: sent, total: size} = progressOf(upload);
      const {state} = upload;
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
        row.toggle.innerHTML = root.VylkIcon.html(TOGGLES[state].icon);
        row.element.dataset.state = state;
      }
      label(row.toggle, TOGGLES[state].label, name);
      row.direct.hidden = !upload.direct;
      row.bar.hidden = state === 'waiting' || state === 'failed';
      const {done, total} = progressOf(upload);
      row.bar.style.setProperty('--progress', String(done / (total || 1)));
      row.detail.textContent = describe(upload, timeLeft(secondsLeft(row, upload)));
    }

    function drawList(uploads) {
      const ids = new Set(uploads.map(({id}) => id));
      for (const [id, row] of rows)
        if (!ids.has(id)) {
          row.element.remove();
          rows.delete(id);
        }
      for (const upload of uploads) {
        if (!rows.has(upload.id)) {
          rows.set(upload.id, build(upload));
          list.append(rows.get(upload.id).element);
        }
        update(rows.get(upload.id), upload);
      }
      empty.hidden = uploads.length > 0;
    }

    function draw() {
      const uploads = assets.uploads();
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
      showUploads(visible ? summary(uploads, assets.uploadPercent()) : null);
      if (ticking) drawList(uploads);
    }

    function open() {
      ticking ||= window.setInterval(tick, REDRAW_MS);
      drawList(assets.uploads());
      openModal(modal);
    }

    // However the dialog was closed, its clock stops.
    function tick() {
      if (!modal.classList.contains('hidden')) return void drawList(assets.uploads());
      window.clearInterval(ticking);
      ticking = null;
    }

    const close = () => closeModal(modal);
    for (const button of modal.querySelectorAll('.modal-close, #uploads-close, .modal-backdrop'))
      button.addEventListener('click', close);
    for (const button of document.querySelectorAll('.uploads-btn'))
      button.addEventListener('click', open);
    assets.subscribe(draw);
    draw();
  }

  root.VylkUploadsDialog = Object.freeze({create, describe, summary, timeLeft});
})(typeof window !== 'undefined' ? window : globalThis);
