(function (root) {
  'use strict';

  // What a link can point at: the notes and files on this device, a new note, or an address.
  // The list at the caret and the link box both choose from here. The list also offers a file
  // that is not in vylk yet.
  const LIMIT = 6;
  let service = null;
  let notes = [];
  // Whether every note is known, so that a title found once names one note.
  let complete = false;
  let loading = null;

  function connect(next) {
    service = next;
    notes = [];
  }

  // Reads the notes again; one read serves every caller waiting for it.
  function load() {
    loading ||= Promise.all([service?.notes() ?? [], service?.complete?.() ?? true])
      .then(([list, all]) => {
        complete = all;
        notes = list.map((note) => ({
          kind: 'note',
          id: note.id,
          icon: 'file-text',
          label: note.title || 'Untitled',
          match: (note.title || 'Untitled').toLocaleLowerCase(),
          updated: note.updated_at || '',
          href: `/${note.id}`,
        }));
      })
      .finally(() => (loading = null));
    return loading;
  }

  const fileIcons = {image: 'image', video: 'video', audio: 'music'};
  const iconOf = (meta) => fileIcons[root.VylkAssets.kindOf(meta)] || 'paperclip';

  function files() {
    return (service?.files() || []).map((file) => ({
      kind: 'file',
      id: file.id,
      icon: fileIcons[file.kind] || 'paperclip',
      label: file.name,
      match: file.name.toLocaleLowerCase(),
      updated: file.createdAt || '',
      detail: root.VylkAssets.formatBytes(file.size),
      href: `/assets/${file.id}`,
    }));
  }

  // How well a name fits, or 0: the whole query first, best at the start
  // of a word, then all its words in any order.
  function score(name, query, terms) {
    if (name === query) return 5;
    if (name.startsWith(query)) return 4;
    for (let at = name.indexOf(query); at > 0; at = name.indexOf(query, at + 1))
      if (!/[\p{L}\p{N}]/u.test(name[at - 1])) return 3;
    if (name.includes(query)) return 2;
    return terms.every((term) => name.includes(term)) ? 1 : 0;
  }

  // The best matches; with nothing typed, the notes edited last. `exact` says whether a note
  // already has that title, and so whether a new one would only repeat it.
  function find(typed) {
    const query = typed.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    const open = service?.currentNoteID();
    const others = notes.filter((note) => note.id !== open);
    const newest = (a, b) => b.updated.localeCompare(a.updated);
    const dated = (item) =>
      item.kind === 'note' ? {...item, detail: service.when(item.updated)} : item;
    if (!query) return {items: others.sort(newest).slice(0, LIMIT).map(dated), exact: false};
    const terms = query.split(' ');
    const items = [...others, ...files()]
      .map((item) => ({item, score: score(item.match, query, terms)}))
      .filter((entry) => entry.score)
      .sort((a, b) => b.score - a.score || newest(a.item, b.item))
      .slice(0, LIMIT)
      .map((entry) => dated(entry.item));
    return {items, exact: notes.some((note) => note.match === query)};
  }

  // The one note with this title, or null.
  function named(title) {
    const {normalizeTitle} = root.VylkNoteLinks;
    const found = notes.filter((note) => normalizeTitle(note.label) === normalizeTitle(title));
    return complete && found.length === 1 ? found[0] : null;
  }

  const createItem = (typed) => ({
    kind: 'create',
    icon: 'plus',
    label: typed.trim().replace(/\s+/g, ' '),
  });

  const newFile = {kind: 'new-file', icon: 'cloud-upload', label: 'New file…'};

  // A web, email, phone or in-app address as a person types it, or null.
  function address(typed) {
    const href = root.VylkMarkdownLinks.inputHref(typed);
    if (!href) return null;
    const note = root.VylkNoteLinks.noteIDFromURL(href);
    const file = root.VylkAssetLinks.assetIDFromURL(href);
    return note ? `/${note}` : file ? `/assets/${file}` : href;
  }

  // Where a chosen row leads and what it is called. A new note is stored first; null when that
  // failed, or when another note is open by then.
  async function create({label}) {
    const open = service.currentNoteID();
    const id = await service.createNote(label);
    return id && service.currentNoteID() === open ? {href: `/${id}`, label} : null;
  }

  // What a link's address is called here: the note's title or the file's name.
  async function nameOf(href) {
    const note = root.VylkNoteLinks.noteIDFromURL(href);
    if (note) return (await service?.note(note))?.title || null;
    const file = root.VylkAssetLinks.assetIDFromURL(href);
    return (file && files().find(({id}) => id === file)?.label) || null;
  }

  // The label with the typed words in bold.
  function emphasize(document, element, label, typed) {
    const query = typed.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    const lower = label.toLocaleLowerCase();
    const words = lower.includes(query) ? [query] : query.split(' ');
    const marks = words
      .filter(Boolean)
      .map((word) => [lower.indexOf(word), word.length])
      .filter(([at]) => at >= 0 && lower.length === label.length)
      .sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [at, length] of marks) {
      if (at < cursor) continue;
      const bold = document.createElement('b');
      bold.textContent = label.slice(at, at + length);
      element.append(label.slice(cursor, at), bold);
      cursor = at + length;
    }
    element.append(label.slice(cursor));
  }

  function draw(row, item, typed) {
    const document = row.ownerDocument;
    const [icon, label] = root.VylkZenSuggest.lead(document, item.icon);
    if (item.kind === 'new-file') label.textContent = item.label;
    else if (item.kind === 'create') label.textContent = `New note “${item.label}”`;
    else if (item.kind === 'address') label.textContent = item.label;
    else emphasize(document, label, item.label, typed);
    row.append(icon, label);
    if (!item.detail) return;
    const detail = document.createElement('small');
    detail.className = 'zen-suggest-detail';
    detail.textContent = item.detail;
    row.append(detail);
  }

  root.VylkLinkTargets = Object.freeze({
    address,
    connect,
    create,
    createItem,
    draw,
    find,
    iconOf,
    load,
    nameOf,
    named,
    newFile,
  });
})(typeof window !== 'undefined' ? window : globalThis);
