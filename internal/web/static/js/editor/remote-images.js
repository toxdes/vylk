(function (root) {
  'use strict';

  // An image on another site tells that site when a note is opened, and from where. Such images
  // therefore stay hidden until someone loads them, for this visit to the note or, by site,
  // always on this device.
  const SITES = 'vylk-image-sites';
  const EVERY_SITE = 'vylk-image-every-site';

  // The open note, and the sites whose images it shows until it is left.
  let note = null;
  const loaded = new Set();
  let withheld = false;
  let schedule = () => {};
  let changed = () => {};

  function sites() {
    try {
      return JSON.parse(root.localStorage.getItem(SITES)) || [];
    } catch (_) {
      return [];
    }
  }

  function everySite() {
    try {
      return root.localStorage.getItem(EVERY_SITE) === '1';
    } catch (_) {
      return false;
    }
  }

  // `*.example.com` stands for example.com and every site under it.
  const covers = (entry, site) =>
    entry.startsWith('*.')
      ? site === entry.slice(2) || site.endsWith(entry.slice(1))
      : site === entry;

  const allowed = (site) =>
    everySite() || loaded.has(site) || sites().some((entry) => covers(entry, site));

  // What someone typed as a site: a name, `*.` and a name, or an address. Null for anything else.
  function parseSite(text) {
    const [, wide, rest] = /^(?:https?:\/\/)?(\*\.)?(.*)$/i.exec(text.trim());
    try {
      const {host, username} = new URL(`https://${rest}`);
      return !username && /^[^.*]+(?:\.[^.*]+)+$/.test(host) ? (wide || '') + host : null;
    } catch (_) {
      return null;
    }
  }

  // An address that is not valid loads nothing. The server's Content-Security-Policy refuses
  // images over plain HTTP.
  function siteOf(source) {
    try {
      const url = new URL(source, root.location.href);
      return url.protocol === 'https:' && url.origin !== root.location.origin ? url.host : '';
    } catch (_) {
      return '';
    }
  }

  // Runs `draw` with every image from another site hidden, whatever this device allows.
  function withhold(draw) {
    withheld = true;
    try {
      return draw();
    } finally {
      withheld = false;
    }
  }

  // Renderers call this on each <img> before it joins the page, where it would start loading.
  function decorate(img) {
    const source = img.getAttribute('src');
    const site = source && siteOf(source);
    if (!site || (!withheld && allowed(site))) return;
    img.removeAttribute('src');
    img.dataset.remote = source;
    let frame = img.closest('.zen-image');
    if (!frame) {
      frame = img.ownerDocument.createElement('span');
      frame.className = 'asset-frame';
      img.replaceWith(frame);
      frame.append(img);
    }
    frame.classList.add('is-remote');
    const button = img.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'remote-load';
    button.innerHTML = root.VylkIcon.html('image');
    // The Rich editor maps every text node in a line to editable text, so CSS writes this.
    button.dataset.text = `Image from ${site}`;
    button.title = 'Load images';
    button.setAttribute('aria-label', `Image from ${site}. Load images`);
    frame.append(button);
    schedule();
  }

  const hiddenIn = (view) => [...(view?.querySelectorAll('img[data-remote]') || [])];
  const sitesOf = (images) => [...new Set(images.map((img) => siteOf(img.dataset.remote)))];

  // Shows the images that wait in `view` for no reason any more.
  function reveal(view) {
    for (const img of hiddenIn(view)) {
      const source = img.dataset.remote;
      if (!allowed(siteOf(source))) continue;
      const frame = img.closest('.is-remote');
      frame.querySelector('.remote-load').remove();
      frame.classList.remove('is-remote');
      delete img.dataset.remote;
      if (!frame.matches('.zen-image')) frame.replaceWith(img);
      img.setAttribute('src', source);
    }
    schedule();
  }

  // Another note is open, or none: what was loaded for this visit hides again.
  function enter(id) {
    if (id === note) return;
    note = id;
    loaded.clear();
  }

  function save(next, every = everySite()) {
    root.localStorage.setItem(SITES, JSON.stringify([...new Set(next)]));
    if (every) root.localStorage.setItem(EVERY_SITE, '1');
    else root.localStorage.removeItem(EVERY_SITE);
    reveal(root.document);
    changed();
  }

  function reset() {
    for (const key of [SITES, EVERY_SITE]) root.localStorage.removeItem(key);
    changed();
  }

  // Each area shows one note: `area` holds everything of it, `view` returns the element its
  // text is in now, or null, and the line that counts the hidden images goes after `after`.
  // `note` returns the area's note.
  function connect({document, window, areas, manage, onChange}) {
    const menu = root.VylkZenMenu.create({document, window});
    const lines = areas.map((area) => ({...area, ...createLine(area)}));
    let frame = 0;
    changed = onChange;

    function createLine(area) {
      const line = document.createElement('div');
      line.className = 'remote-images';
      line.hidden = true;
      line.innerHTML = `${root.VylkIcon.html('eye-off')}<span role="status"></span>
        <span class="split-button"><button type="button" class="btn-secondary">Load images</button
        ><button type="button" class="btn-secondary" title="More options" aria-label="More options for images" aria-haspopup="menu" aria-expanded="false">${root.VylkIcon.html('chevron-down')}</button></span>`;
      area.after.after(line);
      const [now, more] = line.querySelectorAll('button');
      now.addEventListener('click', () => loadNow(area));
      more.addEventListener('click', () =>
        menu.isOpen() ? menu.close({refocus: true}) : openPicker(more, area),
      );
      return {line};
    }

    function loadNow({area, view, note: open}) {
      // The reader can be filled before the editor's note is left.
      note ??= open();
      for (const site of sitesOf(hiddenIn(view()))) loaded.add(site);
      reveal(area);
    }

    function openPicker(trigger, area) {
      const found = sitesOf(hiddenIn(area.view()));
      const one = found.length === 1;
      const always = found.map((site) => ({
        action: `site:${site}`,
        label: one ? `Always allow ${site}` : site,
        name: `Always allow ${site}`,
      }));
      if (!one)
        always.push({
          action: 'all',
          label: found.length === 2 ? 'Both sites' : `All ${found.length} sites`,
          name: `Always allow ${found.length === 2 ? 'both' : `all ${found.length}`} sites`,
        });
      menu.open({
        anchor: trigger,
        editor: null,
        fitted: true,
        items: [
          {action: 'now', label: 'Load this time'},
          ...(one ? [] : [{heading: 'Always allow'}]),
          ...always,
          {separator: true},
          {action: 'manage', label: 'Manage allowed sites…'},
        ],
        label: 'Load images',
        onChoose(action) {
          trigger.focus();
          if (action === 'now') loadNow(area);
          else if (action === 'manage') manage();
          else save([...sites(), ...(action === 'all' ? found : [action.slice(5)])]);
        },
        trigger,
      });
    }

    function update() {
      frame = 0;
      // Typing in a note without such images costs nothing.
      edits.disconnect();
      for (const {line, area, view} of lines) {
        const images = hiddenIn(view());
        if (hiddenIn(area).length) edits.observe(area, {childList: true, subtree: true});
        const count = images.length;
        // Not by touch, where focus in the Rich editor brings up the keyboard.
        const focused =
          !count &&
          line.contains(document.activeElement) &&
          !window.matchMedia('(pointer: coarse)').matches;
        const from = sitesOf(images).length === 1 ? 'another site' : 'other sites';
        const text = line.querySelector('[role="status"]');
        const next = count
          ? `${count === 1 ? '1 image' : `${count} images`} from ${from} ${count === 1 ? 'is' : 'are'} hidden.`
          : '';
        if (text.textContent !== next) text.textContent = next;
        line.hidden = !count;
        if (focused) view()?.focus({preventScroll: true});
      }
    }

    schedule = () => (frame ||= window.requestAnimationFrame(update));
    const edits = new window.MutationObserver(schedule);

    // Before the editors and links see it: they would select the image or follow the link.
    function onPress(event) {
      const button = event.target.closest?.('.remote-load');
      if (!button) return;
      event.stopPropagation();
      if (event.type !== 'click') return;
      event.preventDefault();
      loadNow(lines.find(({area}) => area.contains(button)));
    }
    for (const type of ['pointerdown', 'mousedown', 'click'])
      document.addEventListener(type, onPress, true);
  }

  root.VylkRemoteImages = Object.freeze({
    KEYS: [SITES, EVERY_SITE],
    connect,
    decorate,
    enter,
    everySite,
    parseSite,
    refresh: () => schedule(),
    reset,
    save,
    sites,
    withhold,
  });
})(typeof window !== 'undefined' ? window : globalThis);
