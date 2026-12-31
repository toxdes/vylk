(function (root) {
  'use strict';

  // The player that stands in an image's frame for a video or audio file. Nothing loads until
  // it is played: a video shows its size, blurred preview and thumbnail, audio its waveform.
  // It holds no text, because the Rich editor maps every text node in a line to editable
  // text: labels are attributes that CSS shows.
  const SEEK_SECONDS = 5;
  // The places the track shows; more would move it by less than a pixel.
  const STEPS = 1000;
  const [FASTEST_MS, SLOWEST_MS] = [16, 250];
  const WAVE_MIDDLE = 50;
  const players = new WeakMap();
  // The player used last, paused when another starts.
  let active = null;
  const HIDDEN = '[hidden], .hidden, .panel-hidden, #editor:not(.is-rich) .zen-source-editor';
  const DEFAULT_VOLUME = 0.5;
  // The sound of each file whose volume was changed, by its id, until the page closes.
  const sounds = new Map();
  const soundOf = (id) => sounds.get(id) || {volume: DEFAULT_VOLUME, muted: false};

  function clock(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const two = (value) => String(value).padStart(2, '0');
    const [hours, minutes] = [Math.floor(total / 3600), Math.floor(total / 60) % 60];
    return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(total % 60)}`;
  }

  const seconds = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  const icon = (name) => root.VylkIcon.html(name);

  // One bar for each level; a silent part, or a sound without a waveform, is a dot.
  function wavePath(peaks) {
    const levels = /^[0-9a-z]{2,128}$/.test(peaks || '')
      ? [...peaks].map((digit) => parseInt(digit, 36) / 35)
      : new Array(root.VylkMediaFiles.PEAKS).fill(0);
    const bars = levels.map((level, index) => {
      const half = Math.round(level * WAVE_MIDDLE);
      return `M${index + 0.5} ${WAVE_MIDDLE - half}V${WAVE_MIDDLE + half}`;
    });
    return {path: bars.join(''), box: `0 0 ${levels.length} ${2 * WAVE_MIDDLE}`};
  }

  function build(document, id, kind) {
    const element = document.createElement('span');
    element.className = `media-player is-${kind}`;
    element.setAttribute('role', 'group');
    const wave =
      '<svg class="media-wave" aria-hidden="true" preserveAspectRatio="none"><path></path></svg>';
    const status = `<span class="media-note${kind === 'video' ? ' media-label' : ''}" role="status" hidden></span>`;
    element.innerHTML = [
      `<${kind} preload="none" playsinline></${kind}>`,
      kind === 'video'
        ? `<button type="button" class="media-start">${icon('player-play')}</button>${status}`
        : '',
      '<span class="media-controls">',
      `<button type="button" class="btn-text icon-btn media-toggle">${icon('player-play')}</button>`,
      `<span class="media-track">${kind === 'audio' ? wave + wave : ''}`,
      '<input type="range" class="slider media-seek" min="0" step="0.01" value="0" aria-label="Position"></span>',
      '<span class="media-time"></span>',
      `<button type="button" class="btn-text icon-btn media-mute">${icon('volume')}</button>`,
      '<input type="range" class="slider media-volume" min="0" max="1" step="0.05" aria-label="Volume">',
      kind === 'audio' &&
        `<button type="button" class="btn-text icon-btn media-more" data-asset-menu aria-label="File actions" title="File actions" aria-haspopup="menu">${icon('dots')}</button>`,
      '</span>',
      kind === 'audio' && status,
    ]
      .filter(Boolean)
      .join('');
    const $ = (selector) => element.querySelector(selector);
    const media = $(kind);
    const [start, toggle, seek] = [$('.media-start'), $('.media-toggle'), $('.media-seek')];
    const [mute, volume, time, note] = [
      $('.media-mute'),
      $('.media-volume'),
      $('.media-time'),
      $('.media-note'),
    ];
    // Only the part that shows the progress takes it: the whole player would be styled again.
    const played = $('.media-wave + .media-wave') || seek;
    let drawn = '';
    let view = {meta: {}};
    let failed = false;
    // Where to begin, when a place was picked before the file loaded.
    let pending = null;
    let ticking = 0;
    let wanted = '';

    const duration = () => seconds(media.duration) || seconds(view.meta.duration);
    const position = () => pending ?? media.currentTime;

    function drawTime() {
      const total = duration();
      const at = Math.min(position(), total || Infinity);
      const share = total ? Math.round((at / total) * STEPS) / STEPS : 0;
      const place = `${share} of ${total}`;
      if (place !== drawn) {
        drawn = place;
        seek.max = String(total || 1);
        seek.value = String(at);
        played.style.setProperty('--progress', String(share));
      }
      // The clock changes once a second.
      const text = total ? `${clock(at)} / ${clock(total)}` : clock(at);
      if (text === time.dataset.text) return;
      time.dataset.text = text;
      seek.setAttribute('aria-valuetext', `${clock(at)} of ${clock(total)}`);
    }

    function drawState() {
      const playing = !media.paused && !media.ended;
      element.classList.toggle('is-playing', playing);
      element.classList.toggle('is-started', media.hasAttribute('src'));
      const label = playing ? 'Pause' : 'Play';
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
      toggle
        .querySelector('use')
        .setAttribute('href', `#icon-player-${playing ? 'pause' : 'play'}`);
      for (const control of [start, toggle, seek]) if (control) control.disabled = !view.playable;
      const text =
        view.note ||
        (failed ? 'Could not play this file.' : '') ||
        (kind === 'video' && !media.hasAttribute('src')
          ? [clock(view.meta.duration), view.size].filter(Boolean).join(', ')
          : '');
      note.hidden = !text;
      note.dataset.text = text;
      element.classList.toggle('has-note', Boolean(view.note || failed));
      window.clearTimeout(ticking);
      if (playing) step();
    }

    function step() {
      drawTime();
      // As often as the track moves a step.
      const wait = (duration() * 1000) / STEPS;
      ticking = window.setTimeout(step, Math.min(SLOWEST_MS, Math.max(FASTEST_MS, wait)));
    }

    function drawSound() {
      const sound = soundOf(id);
      media.volume = sound.volume;
      media.muted = sound.muted;
      const silent = sound.muted || !sound.volume;
      volume.value = String(silent ? 0 : sound.volume);
      volume.style.setProperty('--progress', volume.value);
      const label = silent ? 'Unmute' : 'Mute';
      mute.setAttribute('aria-label', label);
      mute.title = label;
      mute.querySelector('use').setAttribute('href', `#icon-volume${silent ? '-off' : ''}`);
    }

    // A file can show more than once, such as in both panes of Split.
    function setSound(next) {
      sounds.set(id, next);
      for (const other of element.ownerDocument.querySelectorAll('.media-player')) {
        const player = players.get(other);
        if (player?.id === id) player.drawSound();
      }
    }

    function load() {
      if (media.hasAttribute('src') && !failed) return;
      failed = false;
      media.preload = 'auto';
      media.src = `/assets/${view.id}`;
      media.load();
    }

    function play() {
      if (!view.playable) return;
      if (!media.paused) return media.pause();
      load();
      drawSound();
      if (active && active !== player) active.media.pause();
      active = player;
      // A failure shows through the error event; a pause right after is not one.
      Promise.resolve(media.play()).catch(() => {});
      drawState();
      if (start?.ownerDocument.activeElement === start) toggle.focus();
    }

    function seekTo(at) {
      const target = Math.min(Math.max(0, at), duration() || 0);
      load();
      if (media.readyState > 0) media.currentTime = target;
      else pending = target;
      drawTime();
      drawState();
    }

    function reset() {
      media.pause();
      media.removeAttribute('src');
      media.load();
      failed = false;
      pending = null;
      drawTime();
      drawState();
    }

    media.addEventListener('loadedmetadata', () => {
      if (pending !== null) media.currentTime = pending;
      pending = null;
      drawTime();
    });
    media.addEventListener('playing', () => view.onPlaying?.(), {once: true});
    media.addEventListener('error', () => {
      if (!media.hasAttribute('src')) return;
      failed = true;
      drawState();
    });
    for (const type of ['play', 'playing', 'pause', 'ended'])
      media.addEventListener(type, drawState);
    for (const type of ['timeupdate', 'seeked', 'durationchange'])
      media.addEventListener(type, drawTime);
    seek.addEventListener('input', () => seekTo(Number(seek.value)));
    seek.addEventListener('keydown', (event) => {
      const move = {ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1}[event.key];
      if (!move) return;
      event.preventDefault();
      seekTo(position() + move * SEEK_SECONDS);
    });
    volume.addEventListener('input', () => {
      setSound({volume: Number(volume.value), muted: false});
    });
    mute.addEventListener('click', () => {
      const sound = soundOf(id);
      const silent = sound.muted || !sound.volume;
      setSound({muted: !silent, volume: sound.volume || DEFAULT_VOLUME});
    });
    toggle.addEventListener('click', play);
    start?.addEventListener('click', play);
    media.addEventListener('click', (event) => {
      // Rich view selects a video like an image; elsewhere a click plays or pauses it.
      if (element.closest('.zen-source-editor')) return;
      event.stopPropagation();
      play();
    });
    // The controls are the player's own: the editors must not see typing, a selection or a drag.
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'keydown', 'keyup'])
      element.addEventListener(type, (event) => {
        if (event.ctrlKey || event.metaKey || event.key === 'Escape') return;
        if (event.target.closest('button, input')) event.stopPropagation();
      });
    for (const type of ['beforeinput', 'input', 'change'])
      element.addEventListener(type, (event) => event.stopPropagation());

    function update(next) {
      view = next;
      element.setAttribute('aria-label', `${kind === 'video' ? 'Video' : 'Audio'}, ${view.name}`);
      start?.setAttribute('aria-label', `Play ${view.name}`);
      const {w, h} = view.meta;
      if (kind === 'audio') {
        const {path, box} = wavePath(view.meta.peaks);
        for (const svg of element.querySelectorAll('.media-wave')) {
          svg.setAttribute('viewBox', box);
          svg.firstChild.setAttribute('d', path);
        }
      } else if (w > 0 && h > 0) {
        media.setAttribute('width', String(w));
        media.setAttribute('height', String(h));
      }
      if (view.preview) media.style.setProperty('--asset-preview', `url("${view.preview}")`);
      showPoster();
      drawSound();
      drawTime();
      drawState();
    }

    function showPoster() {
      const thumbnail = kind === 'video' && view.thumbnail;
      if (!thumbnail) {
        wanted = '';
        media.removeAttribute('poster');
        return;
      }
      const asked = (wanted = view.id);
      void thumbnail().then((url) => {
        if (asked !== wanted) return;
        if (url) media.setAttribute('poster', url);
        else media.removeAttribute('poster');
      });
    }

    const player = {drawSound, element, id, kind, media, reset, update, view: () => view};
    players.set(element, player);
    return player;
  }

  // Shows the file `view` describes in `frame`, keeping the player that is already there.
  function mount(frame, view) {
    let player = players.get(frame.querySelector('.media-player'));
    if (player && (player.id !== view.id || player.kind !== view.kind)) {
      player.element.remove();
      player = null;
    }
    if (!player) {
      player = build(frame.ownerDocument, view.id, view.kind);
      frame.append(player.element);
    }
    player.update(view);
  }

  // The Rich editor draws an edited line again: `current` stays, still playing, when `next`
  // shows the same file, and gives way to it otherwise.
  function settle(current, next) {
    const [player, fresh] = [players.get(current), players.get(next)];
    if (player && fresh && player.id === fresh.id && player.kind === fresh.kind) {
      player.update(fresh.view());
      return;
    }
    player?.reset();
    current.replaceWith(next);
  }

  function unmount(frame) {
    const player = players.get(frame.querySelector('.media-player'));
    if (!player) return;
    player.reset();
    player.element.remove();
    if (active === player) active = null;
  }

  // A player that is no longer shown has no controls to stop it with.
  function pauseHidden() {
    if (active?.element.closest(HIDDEN)) active.media.pause();
  }

  // Locking a vault lets go of every decrypted file a player holds.
  function release(document = root.document) {
    for (const element of document.querySelectorAll('.media-player')) players.get(element)?.reset();
    active?.reset();
    active = null;
  }

  root.VylkMediaPlayer = Object.freeze({mount, pauseHidden, release, settle, unmount});
})(typeof window !== 'undefined' ? window : globalThis);
