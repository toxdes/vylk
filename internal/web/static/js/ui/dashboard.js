(function (root) {
  'use strict';

  const LAYOUTS = ['list', 'grid', 'split'];
  // Below this width the preview has no room, so split shows the plain list.
  const NARROW_QUERY = '(max-width: 40em)';

  function noteTags(tags) {
    return root.VylkTags.split(tags);
  }

  function noteHasTag(note, tag) {
    return noteTags(note.tags).includes(tag);
  }

  function relativeTime(value, now) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const minutes = Math.floor((now - date) / 60000);
    if (date.toDateString() === now.toDateString()) {
      if (minutes < 1) return 'Just now';
      if (minutes < 60) return `${minutes}m ago`;
      return `${Math.floor(minutes / 60)}h ago`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    const options = {month: 'short', day: 'numeric'};
    if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
    return date.toLocaleDateString(undefined, options);
  }

  const {masked, matches, searchTerms, snippet} = root.VylkNoteSummary;

  function displayTitle(note) {
    return note.sensitive ? 'Hidden for privacy' : note.title || 'Untitled';
  }

  /**
   * Notes arrive as summaries (no body). Bodies are read on demand:
   * loadNote(id) for the split reader, searchNotes(terms, {within, signal}) for search,
   * which resolves to a Map of matching ids to the body line that matched.
   */
  function create({
    document,
    emptyState,
    escapeHTML,
    formatDate,
    onCreate,
    onManageTags,
    onOpen,
    onOpenPreferences,
    onPin,
    renderNote,
    onRead,
    deviceState,
    tagColors,
    loadNote = null,
    searchNotes,
    now = () => new Date(),
    // Typing waits this long before filtering, so a burst of keys filters once.
    searchDelay = 100,
    // A body scan faster than this shows its results directly, with no "Searching…"
    // flash; a slower one shows title and tag matches first.
    partialDelay = 120,
  }) {
    const list = document.querySelector('#note-list');
    const tagBar = document.querySelector('#tag-bar');
    const search = document.querySelector('#note-search');
    const sort = document.querySelector('#note-sort');
    const scopeGroup = document.querySelector('.note-scope');
    const count = document.querySelector('#note-count');
    const browser = document.querySelector('#note-browser');
    const layoutGroup = document.querySelector('.note-layout');
    const reader = document.querySelector('#note-reader');
    const notice = reader?.querySelector('.note-reader-titles');
    const sensitiveNotice = reader?.querySelector('.note-reader-sensitive');
    const filters = document.querySelector('#dashboard-filters');
    const filtersToggle = document.querySelector('#filters-toggle');
    const narrow = document.defaultView?.matchMedia?.(NARROW_QUERY);
    // The Home preference's layout, for devices where none was picked.
    let defaultLayout = 'list';
    let layout = readLayout();
    sort.value = readSort();
    let selectedID = null;
    let currentButton = null;
    let mounted = new Map();
    let ranked = [];
    let shownNotes = [];
    let tagFit = null;
    const allTagsShown = new Set();
    let activeTag = null;
    let scope = 'all';
    let terms = [];
    let allNotes = [];
    let hideSensitive = false;
    let currentNotes = [];
    let currentConflicts = new Set();
    // Search: title and tag matches show at once; body matches arrive when the scan of
    // stored bodies finishes. `lastScan` lets a longer query re-check only earlier matches.
    let bodyMatches = null;
    // Title only: rows drop the body preview, except a search match's line.
    let titleOnly = false;
    let scan = null;
    let lastScan = null;
    let partialTimer = null;
    let readerLoad = 0;
    // Rows render a page at a time; scrolling near the end appends the next page.
    const PAGE = 100;
    let rowLimit = PAGE;
    let searchTimer = null;
    const searchingRow = document.createElement('li');
    searchingRow.className = 'note-searching';
    // A list may hold only list items, so the live region sits inside the row.
    const searchingStatus = document.createElement('span');
    searchingStatus.className = 'note-status';
    searchingStatus.setAttribute('role', 'status');
    searchingStatus.append(spinner(), 'Searching note text…');
    searchingRow.append(searchingStatus);
    const moreRows = document.createElement('li');
    moreRows.className = 'note-more';
    moreRows.setAttribute('aria-hidden', 'true');
    const hiddenFooter = document.createElement('li');
    hiddenFooter.className = 'note-hidden-count';
    const hiddenCount = document.createTextNode('');
    const preferencesLink = document.createElement('a');
    preferencesLink.href = '/preferences/home';
    preferencesLink.textContent = 'Preferences';
    preferencesLink.addEventListener('click', (event) => {
      if (!onOpenPreferences || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpenPreferences('hide-sensitive');
    });
    hiddenFooter.append(hiddenCount, ' · ', preferencesLink);
    const IntersectionObserverType = document.defaultView?.IntersectionObserver;
    const moreObserver =
      IntersectionObserverType &&
      new IntersectionObserverType(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          rowLimit += PAGE;
          reconcileRows(shownNotes);
        },
        // The second is for the split layout, where the list itself scrolls.
        {rootMargin: '0px 0px 600px 0px', scrollMargin: '0px 0px 600px 0px'},
      );

    const chips = document.createElement('div');
    chips.className = 'tag-chips';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'tag-more';
    more.setAttribute('aria-haspopup', 'dialog');
    more.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.className = 'tag-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Tags');
    menu.hidden = true;
    menu.innerHTML =
      '<input class="tag-menu-search" type="search" placeholder="Filter tags" aria-label="Filter tags" autocomplete="off" /><ul class="tag-menu-list"></ul><button type="button" class="tag-menu-manage"><svg class="icon" aria-hidden="true"><use href="#icon-settings-2"></use></svg>Manage tags</button>';
    let releaseMenu = null;
    const menuSearch = menu.querySelector('.tag-menu-search');
    const menuList = menu.querySelector('.tag-menu-list');
    const manage = menu.querySelector('.tag-menu-manage');
    const moreWrap = document.createElement('div');
    moreWrap.className = 'tag-more-wrap';
    moreWrap.append(more, menu);
    tagBar.replaceChildren(chips, moreWrap);

    function colorOf(tag) {
      return tagColors?.get(tag) || '';
    }

    // `escapeHTML` leaves quotes alone, which attribute values need escaped.
    function attr(value) {
      return escapeHTML(value).replace(/"/g, '&quot;');
    }

    function tagChip(tag, className) {
      const color = colorOf(tag);
      return `<span class="${className}" data-color="${attr(color)}"><span class="tag-dot" aria-hidden="true"></span>${escapeHTML(tag)}</span>`;
    }

    function inScope(note) {
      return (scope === 'all' || note.pinned) && (!activeTag || noteHasTag(note, activeTag));
    }

    function visibleNotes(notes) {
      const shown = notes.filter(
        (note) =>
          inScope(note) &&
          (!terms.length ||
            (!note.sensitive && (matches(note, terms) || Boolean(bodyMatches?.has(note.id))))),
      );
      if (sort.value !== 'title') return shown;
      return [...shown].sort(
        (left, right) =>
          Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) ||
          (left.title || 'Untitled').localeCompare(right.title || 'Untitled'),
      );
    }

    function fingerprint(note, preview, when) {
      return JSON.stringify([
        note.id,
        note.title || '',
        note.updated_at || '',
        note.tags || '',
        noteTags(note.tags).map(colorOf),
        preview,
        when,
        Boolean(note.pinned),
        Boolean(note.sensitive),
        currentConflicts.has(note.id),
      ]);
    }

    function previewOf(note) {
      if (note.sensitive) return '';
      if (!titleOnly) return note.snippet ?? snippet(note.content, note.title);
      return (terms.length && bodyMatches?.get(note.id)) || '';
    }

    function updateRow(row, note) {
      const preview = previewOf(note);
      const when = relativeTime(note.updated_at, now());
      const nextFingerprint = fingerprint(note, preview, when);
      if (row.dataset.fingerprint === nextFingerprint) return;
      row.dataset.noteId = note.id;
      row.dataset.fingerprint = nextFingerprint;

      const noteButton = row.querySelector(':scope > .note-item');
      noteButton.dataset.id = note.id;
      const title = noteButton.querySelector('.note-title');
      title.textContent = displayTitle(note);
      if (currentConflicts.has(note.id)) {
        const conflict = document.createElement('span');
        conflict.className = 'note-conflict';
        conflict.textContent = 'Conflict';
        title.append(conflict);
      }
      noteButton.querySelector('.note-snippet').textContent = preview;
      const meta = noteButton.querySelector('.note-meta');
      const time = document.createElement('span');
      time.textContent = when;
      meta.replaceChildren(time);
      if (note.sensitive) meta.prepend(root.VylkIcon.element(document, 'lock'));
      meta.title = formatDate(note.updated_at);
      noteButton.querySelector('.note-tags').innerHTML = noteTags(note.tags)
        .map((tag) => tagChip(tag, 'tag'))
        .join('');

      const pin = row.querySelector(':scope > .note-pin');
      const pinned = Boolean(note.pinned);
      pin.dataset.id = note.id;
      pin.setAttribute('aria-pressed', String(pinned));
      pin.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} note`);
      pin.title = `${pinned ? 'Unpin' : 'Pin'} note`;
      pin.innerHTML = `<svg class="icon pin-icon" aria-hidden="true"><use href="#icon-${pinned ? 'pinned' : 'pin'}"></use></svg><svg class="icon unpin-icon" aria-hidden="true"><use href="#icon-pinned-off"></use></svg>`;
    }

    function createRow(note) {
      const row = document.createElement('li');
      row.className = 'note-item-row';
      row.dataset.noteId = note.id;

      const noteButton = document.createElement('button');
      noteButton.type = 'button';
      noteButton.className = 'note-item';
      noteButton.dataset.id = note.id;
      noteButton.innerHTML =
        '<span class="note-main"><span class="note-title"></span><span class="note-snippet"></span></span><span class="note-tags"></span><span class="note-meta"></span>';

      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'note-pin';
      row.append(noteButton, pin);
      updateRow(row, note);
      return row;
    }

    // Phones give a note's tags one line. A button after the last tag that fits counts the
    // rest and shows them. It sits beside the note's button, as a button cannot hold another.
    function fitTags() {
      tagFit = null;
      if (!narrow?.matches || activeLayout() !== 'list') return;
      const lines = [];
      for (const [id, row] of mounted) {
        const tags = [...row.querySelector('.note-tags').children];
        row.classList.toggle('shows-all-tags', allTagsShown.has(id));
        row.classList.remove('has-more-tags');
        if (tags.length > 1 && !allTagsShown.has(id)) lines.push({row, tags});
      }
      const top = (element) => element.getBoundingClientRect().top;
      const cut = lines.filter(({tags}) => top(tags.at(-1)) > top(tags[0]));
      // The class keeps room for the button, which can push one more tag off the line.
      for (const {row} of cut) row.classList.add('has-more-tags');
      const places = cut.map(({row, tags}) => {
        const fitting = tags.filter((tag) => top(tag) === top(tags[0]));
        const last = fitting.at(-1).getBoundingClientRect();
        const box = row.getBoundingClientRect();
        // Home scales up as it appears.
        const scale = box.width / row.offsetWidth || 1;
        return {
          row,
          hidden: tags.length - fitting.length,
          left: (last.right - box.left) / scale,
          top: (last.top - box.top) / scale - row.clientTop,
        };
      });
      for (const {row, hidden, left, top} of places) {
        let button = row.querySelector(':scope > .note-tags-more');
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'tag note-tags-more';
          button.dataset.color = '';
          row.querySelector(':scope > .note-item').after(button);
        }
        button.textContent = `+${hidden}`;
        button.setAttribute('aria-label', `Show ${hidden} more ${hidden === 1 ? 'tag' : 'tags'}`);
        button.style.left = `${left}px`;
        button.style.top = `${top}px`;
      }
    }

    function scheduleTagFit() {
      if (narrow?.matches) tagFit ??= document.defaultView.requestAnimationFrame(fitTags);
    }

    // The layout last picked on this device, else the Home preference's default.
    function readLayout() {
      const saved = deviceState?.get('noteLayout');
      return LAYOUTS.includes(saved) ? saved : defaultLayout;
    }

    function readSort() {
      return deviceState?.get('noteSort') === 'title' ? 'title' : 'updated';
    }

    function activeLayout() {
      return layout === 'split' && narrow?.matches ? 'list' : layout;
    }

    function applyLayout() {
      browser?.setAttribute('data-layout', activeLayout());
      for (const option of layoutGroup?.querySelectorAll('[data-layout]') || [])
        option.setAttribute('aria-pressed', String(option.dataset.layout === activeLayout()));
      renderReader();
      scheduleTagFit();
    }

    function setLayout(next) {
      layout = next;
      deviceState?.set('noteLayout', next);
      applyLayout();
    }

    function refreshTimes() {
      const time = now();
      for (let i = 0; i < mounted.size; i++) {
        const note = shownNotes[i];
        const value = relativeTime(note.updated_at, time);
        const stamp = mounted.get(note.id).querySelector('.note-meta > span');
        if (stamp.textContent !== value) stamp.textContent = value;
      }
      const shown = shownNotes.find((note) => note.id === reader?.dataset.noteId);
      if (shown) fillReaderTime(shown, time);
    }

    function renderReader() {
      if (!reader) return;
      const splitting = activeLayout() === 'split' && shownNotes.length > 0;
      reader.hidden = !splitting;
      const note = splitting
        ? shownNotes.find((item) => item.id === selectedID) || shownNotes[0]
        : null;
      if (note) selectedID = note.id;
      const button = note ? mounted.get(note.id)?.querySelector('.note-item') : null;
      if (currentButton !== button) {
        currentButton?.removeAttribute('aria-current');
        button?.setAttribute('aria-current', 'true');
        currentButton = button;
      }
      // An earlier preview can become private while the next body is loading.
      const previous = reader.dataset.noteId;
      if (
        !note ||
        (previous &&
          previous !== note.id &&
          !shownNotes.some((item) => item.id === previous && !item.sensitive))
      ) {
        if (!note && !reader.dataset.key && !previous) return;
        ++readerLoad;
        delete reader.dataset.key;
        delete reader.dataset.noteId;
        reader.querySelector('.note-reader-body').replaceChildren();
        reader.querySelector('.note-reader-title').textContent = '';
        reader.querySelector('.note-reader-tags').replaceChildren();
        reader.querySelector('.note-reader-time').textContent = '';
        if (sensitiveNotice) sensitiveNotice.hidden = true;
        if (notice) notice.hidden = true;
        if (!note) return;
      }
      // The server's times are whole seconds, so two edits can share one.
      const {id, revision, updated_at, title, tags} = note;
      const key = JSON.stringify([
        id,
        revision,
        updated_at,
        title,
        tags,
        titleOnly,
        note.sensitive,
      ]);
      if (reader.dataset.key === key) return;
      reader.dataset.key = key;
      const load = ++readerLoad;
      // Title only: the reader keeps the heading and never reads the body.
      if (titleOnly || note.sensitive) {
        fillReader(note);
        return;
      }
      // Summaries carry no body: read it, then swap title and body together so the
      // reader never shows one note's title over another's text.
      if (note.content !== undefined) {
        fillReader(note);
        return;
      }
      void Promise.resolve(loadNote?.(note.id))
        .catch(() => null)
        .then((full) => {
          if (load !== readerLoad) return;
          // The next render tries a body that could not be read again.
          if (!full) delete reader.dataset.key;
          fillReader(masked(full || note));
        });
    }

    function fillReaderTime({updated_at}, time) {
      const label = reader.querySelector('.note-reader-time');
      label.textContent = `Edited ${relativeTime(updated_at, time).toLocaleLowerCase()}`;
      label.title = formatDate(updated_at);
    }

    function fillReader(note) {
      const body = reader.querySelector('.note-reader-body');
      if (reader.dataset.noteId !== note.id) body.scrollTop = 0;
      reader.dataset.noteId = note.id;
      onRead?.(note.id);
      reader.querySelector('.note-reader-title').textContent = displayTitle(note);
      reader.querySelector('.note-reader-tags').innerHTML = noteTags(note.tags)
        .map((tag) => tagChip(tag, 'tag'))
        .join('');
      fillReaderTime(note, now());
      body.hidden = titleOnly || Boolean(note.sensitive);
      if (notice) notice.hidden = !titleOnly || Boolean(note.sensitive);
      if (sensitiveNotice) sensitiveNotice.hidden = !note.sensitive;
      if (body.hidden) {
        body.replaceChildren();
        return;
      }
      body.replaceChildren(renderNote ? renderNote(note.content || '') : '');
      const lead = body.firstElementChild;
      const title = (note.title || '').trim().toLocaleLowerCase();
      if (lead?.tagName === 'H1' && lead.textContent.trim().toLocaleLowerCase() === title)
        lead.remove();
    }

    // What an empty list shows: a busy status, the first-note prompt, or a message.
    function emptyContent() {
      if (terms.length && scan) return {kind: 'busy', text: 'Searching…'};
      if (terms.length) return {kind: 'text', text: `No notes match "${search.value.trim()}"`};
      if (scope === 'pinned' || activeTag) return {kind: 'text', text: 'No notes'};
      const state = emptyState();
      if (state === 'loading') return {kind: 'busy', text: 'Loading notes…'};
      if (state === 'offline-empty') return {kind: 'text', text: 'No notes on this device.'};
      return {kind: 'start', text: 'No notes'};
    }

    function spinner() {
      const element = document.createElement('span');
      element.className = 'spinner';
      element.setAttribute('aria-hidden', 'true');
      return element;
    }

    function emptyItem({kind, text}) {
      const item = document.createElement('li');
      item.className = 'note-empty';
      item.dataset.key = `${kind}:${text}`;
      if (kind === 'busy') {
        // A list may hold only list items, so the live region sits inside the item.
        const status = document.createElement('span');
        status.className = 'note-status';
        status.setAttribute('role', 'status');
        const label = document.createElement('span');
        label.textContent = text;
        status.append(spinner(), label);
        item.append(status);
      } else if (kind === 'start') {
        item.classList.add('note-start');
        item.innerHTML =
          '<span class="note-start-icon" aria-hidden="true"><svg class="icon"><use href="#icon-edit"></use></svg></span><h2 class="note-start-title"></h2><p class="note-start-text">Notes you write will appear here.</p><button type="button" class="btn-primary btn-lg note-start-create"><svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>New note</button>';
        item.querySelector('.note-start-title').textContent = text;
        item.querySelector('.note-start-create').addEventListener('click', () => onCreate?.());
      } else {
        item.textContent = text;
      }
      return item;
    }

    function reconcileNotes(notes, {resetPage = false} = {}) {
      if (resetPage) rowLimit = PAGE;
      shownNotes = notes;
      // While searching, the count confirms the query ran even when results are instant.
      if (terms.length)
        count.textContent = `${notes.length} ${notes.length === 1 ? 'match' : 'matches'} for "${search.value.trim()}"`;
      else renderCount(currentNotes);
      // Phones fold the filters behind one button, which shows when any is applied.
      filtersToggle.classList.toggle('is-active', scope !== 'all' || Boolean(activeTag));
      reconcileRows(notes);
      renderReader();
    }

    function reconcileRows(notes) {
      const existing = mounted;
      mounted = new Map();
      // Without an observer to page in more, every row renders.
      const paged = moreObserver ? notes.slice(0, rowLimit) : notes;
      const rows = paged.map((note) => {
        const row = existing.get(note.id) || createRow(note);
        mounted.set(note.id, row);
        updateRow(row, note);
        return row;
      });
      const hidden = allNotes.length - currentNotes.length;
      if (!notes.length) {
        const content = emptyContent();
        if (!hidden || content.kind !== 'start') {
          const empty = list.querySelector(':scope > .note-empty');
          rows.push(
            empty?.dataset.key === `${content.kind}:${content.text}` ? empty : emptyItem(content),
          );
        }
      } else if (scan) rows.push(searchingRow);
      if (paged.length < notes.length) rows.push(moreRows);
      else if (hidden) {
        hiddenCount.textContent = `${hidden} sensitive ${hidden === 1 ? 'note' : 'notes'} hidden`;
        rows.push(hiddenFooter);
      }
      rows.forEach((row, index) => {
        if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
      });
      const desiredRows = new Set(rows);
      [...list.children].forEach((row) => {
        if (!desiredRows.has(row)) row.remove();
      });
      scheduleTagFit();
      if (!moreObserver) return;
      moreObserver.disconnect();
      if (moreRows.isConnected) moreObserver.observe(moreRows);
    }

    function renderMenu(ranked) {
      const query = menuSearch.value.trim().toLocaleLowerCase();
      menuList.innerHTML = ranked
        .filter(([tag]) => tag.toLocaleLowerCase().includes(query))
        .map(
          ([tag, tagCount]) =>
            `<li class="tag-option" data-color="${attr(colorOf(tag))}"><button type="button" class="tag-option-pick" data-tag="${attr(tag)}" aria-pressed="${tag === activeTag}"><span class="tag-dot" aria-hidden="true"></span><span class="tag-option-name">${escapeHTML(tag)}</span><span class="tag-option-count">${tagCount}</span></button></li>`,
        )
        .join('');
      if (!menuList.childElementCount)
        menuList.innerHTML = `<li class="tag-menu-empty">${ranked.length ? 'No matching tags' : 'No tags on notes yet'}</li>`;
    }

    function renderTags() {
      tagColors?.assign(ranked.map(([tag]) => tag));
      if (activeTag && !ranked.some(([tag]) => tag === activeTag)) activeTag = null;
      const used = new Set(ranked.map(([tag]) => tag));
      // The bar shows its arranged tags; the rest stay one search away in the tag menu.
      const shown = root.VylkTags.bar(ranked, tagColors?.bar()).filter((tag) => used.has(tag));
      if (activeTag && !shown.includes(activeTag)) shown.push(activeTag);
      chips.innerHTML = shown
        .map((tag) => {
          const color = colorOf(tag);
          return `<button type="button" class="tag-chip" data-tag="${attr(tag)}" data-color="${attr(color)}" aria-pressed="${tag === activeTag}"><span class="tag-dot" aria-hidden="true"></span>${escapeHTML(tag)}</button>`;
        })
        .join('');
      const hidden = ranked.length - shown.length;
      more.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-filter"></use></svg>${!ranked.length ? 'Tags' : hidden > 0 ? `${hidden} more` : 'All tags'}`;
      if (!menu.hidden) renderMenu(ranked);
      else menuList.replaceChildren();
    }

    function renderCount(notes) {
      const pinned = notes.filter((note) => note.pinned).length;
      const total = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`;
      count.textContent = pinned ? `${total}, ${pinned} pinned` : total;
    }

    function refresh() {
      renderTags();
      reconcileNotes(visibleNotes(currentNotes));
    }

    function render(notes, conflicts) {
      allNotes = notes;
      currentNotes = hideSensitive ? notes.filter((note) => !note.sensitive) : notes.map(masked);
      ranked = root.VylkTags.rank(root.VylkTags.count(currentNotes));
      clearMissingActiveTag(currentNotes);
      currentConflicts = conflicts;
      renderCount(currentNotes);
      // Notes changed, so earlier body matches may be stale: search again in place.
      lastScan = null;
      if (terms.length) void scanBodies();
      refresh();
    }

    function clearMissingActiveTag(notes) {
      if (activeTag && !notes.some((note) => noteHasTag(note, activeTag))) activeTag = null;
    }

    function setMenuOpen(open) {
      menu.hidden = !open;
      releaseMenu?.();
      releaseMenu = open ? root.VylkBackButton.watch(document.defaultView, menu) : null;
      more.setAttribute('aria-expanded', String(open));
      if (!open) return;
      menuSearch.value = '';
      renderMenu(ranked);
      menuSearch.focus();
    }

    function applySearch() {
      searchTimer = null;
      const next = searchTerms(search.value);
      if (next.join(' ') === terms.join(' ')) return;
      terms = next;
      bodyMatches = null;
      if (!terms.length) stopScan();
      else void scanBodies();
      if (scan && partialDelay > 0) {
        document.defaultView.clearTimeout(partialTimer);
        partialTimer = document.defaultView.setTimeout(showPartial, partialDelay);
        return;
      }
      reconcileNotes(visibleNotes(currentNotes), {resetPage: true});
    }

    function showPartial() {
      partialTimer = null;
      reconcileNotes(visibleNotes(currentNotes), {resetPage: true});
    }

    // Notes holding every earlier term are the only ones that can hold a longer query.
    function narrows(previous, next) {
      return previous.every((term) => next.some((candidate) => candidate.includes(term)));
    }

    function changeScope() {
      if (!terms.length) return;
      bodyMatches = null;
      void scanBodies();
    }

    function stopScan() {
      document.defaultView?.clearTimeout(partialTimer);
      partialTimer = null;
      scan?.abort();
      scan = null;
      list.removeAttribute('aria-busy');
    }

    async function scanBodies() {
      scan?.abort();
      const controller = new AbortController();
      scan = controller;
      const query = terms;
      const scopeKey = JSON.stringify([scope, activeTag]);
      const within =
        lastScan?.scopeKey === scopeKey && narrows(lastScan.terms, query)
          ? lastScan.found
          : scope === 'all' && !activeTag && !allNotes.some((note) => note.sensitive)
            ? null
            : new Set(
                currentNotes
                  .filter((note) => !note.sensitive && inScope(note))
                  .map((note) => note.id),
              );
      list.setAttribute('aria-busy', 'true');
      let found = null;
      try {
        found = await searchNotes(query, {within, signal: controller.signal});
      } catch (error) {
        console.warn('note search failed; showing title and tag matches', error);
      }
      if (scan !== controller) return;
      // Results replace the previous query's list only now if partial ones never showed.
      const fresh = partialTimer !== null;
      stopScan();
      if (found) {
        bodyMatches = found;
        lastScan = {terms: query, found, scopeKey};
      }
      // Otherwise keep the page and scroll position the reader already has.
      reconcileNotes(visibleNotes(currentNotes), {resetPage: fresh});
    }
    search.addEventListener('input', () => {
      document.defaultView?.clearTimeout(searchTimer);
      if (searchDelay <= 0 || !search.value) applySearch();
      else searchTimer = document.defaultView.setTimeout(applySearch, searchDelay);
    });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !search.value) return;
      event.stopPropagation();
      search.value = '';
      search.dispatchEvent(new document.defaultView.Event('input'));
    });
    filtersToggle.addEventListener('click', () => {
      const open = filtersToggle.getAttribute('aria-expanded') !== 'true';
      filtersToggle.setAttribute('aria-expanded', String(open));
      filters.classList.toggle('is-open', open);
    });
    sort.addEventListener('change', () => {
      deviceState?.set('noteSort', sort.value);
      reconcileNotes(visibleNotes(currentNotes), {resetPage: true});
    });

    // Re-reads layout and sort after this device's saved state arrives from the server.
    function applyDeviceState() {
      const nextSort = readSort();
      layout = readLayout();
      applyLayout();
      if (sort.value === nextSort) return;
      sort.value = nextSort;
      reconcileNotes(visibleNotes(currentNotes), {resetPage: true});
    }
    scopeGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-scope]');
      if (!button) return;
      scope = button.dataset.scope;
      changeScope();
      for (const option of scopeGroup.querySelectorAll('[data-scope]'))
        option.setAttribute('aria-pressed', String(option === button));
      reconcileNotes(visibleNotes(currentNotes), {resetPage: true});
    });
    chips.addEventListener('click', (event) => {
      const chip = event.target.closest('.tag-chip');
      if (!chip) return;
      activeTag = chip.dataset.tag === activeTag ? null : chip.dataset.tag;
      changeScope();
      refresh();
    });
    more.addEventListener('click', () => setMenuOpen(menu.hidden));
    menuSearch.addEventListener('input', () => renderMenu(ranked));
    menu.addEventListener('click', (event) => {
      const pick = event.target.closest('.tag-option-pick');
      if (!pick) return;
      activeTag = pick.dataset.tag === activeTag ? null : pick.dataset.tag;
      changeScope();
      setMenuOpen(false);
      refresh();
    });
    manage.addEventListener('click', () => {
      setMenuOpen(false);
      // The dialog returns focus to its opener, and the menu is about to hide.
      more.focus();
      onManageTags?.();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!menu.hidden && !moreWrap.contains(event.target)) setMenuOpen(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || menu.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      more.focus();
    });
    // "/" jumps to search unless the user is already typing somewhere.
    document.addEventListener('keydown', (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (!search.getClientRects().length) return;
      event.preventDefault();
      search.focus();
    });
    list.addEventListener('click', (event) => {
      const pin = event.target.closest('.note-pin');
      if (pin) {
        event.stopPropagation();
        onPin(pin.dataset.id);
        return;
      }
      const note = event.target.closest('.note-item-row')?.querySelector('.note-item');
      if (!note) return;
      if (event.target.closest('.note-tags-more')) {
        allTagsShown.add(note.dataset.id);
        note.focus({preventScroll: true});
        fitTags();
        return;
      }
      // In the split layout a click previews. A double click, Enter on the previewed note, or the
      // preview's Edit button opens it.
      const reopen = event.detail === 0 && note.dataset.id === selectedID;
      if (activeLayout() !== 'split' || event.detail > 1 || reopen) onOpen(note.dataset.id);
      else {
        selectedID = note.dataset.id;
        renderReader();
      }
    });
    reader
      ?.querySelector('.note-reader-open')
      .addEventListener('click', () => selectedID && onOpen(selectedID));
    notice
      ?.querySelector('.note-reader-notice-action')
      .addEventListener('click', () => onOpenPreferences?.());
    layoutGroup?.addEventListener('click', (event) => {
      const option = event.target.closest('[data-layout]');
      if (option) setLayout(option.dataset.layout);
    });
    narrow?.addEventListener?.('change', applyLayout);
    // Also runs once Home shows, and when a font arrives.
    const ResizeObserverType = document.defaultView?.ResizeObserver;
    if (ResizeObserverType) new ResizeObserverType(fitTags).observe(list);
    applyLayout();

    function setDefaultLayout(value) {
      defaultLayout = LAYOUTS.includes(value) ? value : 'list';
      layout = readLayout();
      applyLayout();
    }

    function setHideSensitive(value) {
      if (hideSensitive === value) return;
      hideSensitive = value;
      render(allNotes, currentConflicts);
    }

    function setTitleOnly(value) {
      if (titleOnly === value) return;
      titleOnly = value;
      browser.toggleAttribute('data-title-only', value);
      reconcileNotes(visibleNotes(currentNotes));
      renderReader();
    }

    return {
      applyDeviceState,
      clearMissingActiveTag,
      refreshTimes,
      render,
      setDefaultLayout,
      setHideSensitive,
      setTitleOnly,
    };
  }

  root.VylkDashboard = {create, relativeTime};
})(typeof window !== 'undefined' ? window : globalThis);
