(function (root) {
  'use strict';

  const FILTERS = {
    all: () => true,
    images: (file) => file.image,
    files: (file) => !file.image,
    unused: (file) => file.unused,
    plain: (file) => file.plain,
  };

  const PARTS = [
    ['images', 'Images'],
    ['files', 'Files'],
    ['unused', 'Unused'],
  ];

  const STORAGE = {disk: 'Using server storage', s3: 'Using S3'};

  const NOT_ENCRYPTED = 'Not encrypted. Added before encryption was turned on.';

  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  // A file still uploading from this device is linked by the note it was added to.
  // `unsynced` holds, by file, the notes whose changes the server has not seen.
  function describe(rows, unsynced) {
    return rows.map((row) => {
      const notes = [...new Set([...row.notes, ...(unsynced.get(row.id) || [])])];
      return {...row, notes, unused: row.state !== 'uploading' && !notes.length};
    });
  }

  // One collator: localeCompare with options builds its own on every comparison.
  const names = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
  const byName = (a, b) => names.compare(a.name, b.name);
  // A file still being added sorts as newest.
  const added = (file) => file.createdAt || '\uffff';

  // The Files section of Preferences, the Files dialog it opens, and the dialog with a
  // file's details and the notes that use it.
  const ICONS = {image: 'image', video: 'video', audio: 'music'};
  const iconFor = (kind) => ICONS[kind] || 'file-text';
  const fileIcon = (file) => iconFor(file.kind);

  function create({
    document,
    assets,
    encrypted,
    canEncrypt,
    storage,
    permissions,
    // Whether this browser asks the reader about persistent storage.
    asksForStorage = true,
    openEncryption,
    noteTitles,
    openNote,
    renameFile,
    unsyncedNotes,
    openModal,
    closeModal,
    showToast,
  }) {
    const $ = (selector) => document.querySelector(selector);
    const format = root.VylkAssets.formatBytes;
    const filesModal = $('#files-modal');
    const notesModal = $('#file-notes-modal');
    let filter = 'all';
    let detailed = null;
    // The files the encryption dialog asks about.
    let asked = [];
    // The files as last listed, which filtering and searching reuse.
    let listed = [];
    let unsynced = new Map();

    async function readUnsynced() {
      const uses = new Map();
      for (const {id, content} of await unsyncedNotes())
        for (const file of root.VylkAssetLinks.assetIDsIn(content))
          uses.set(file, [...(uses.get(file) || []), id]);
      unsynced = uses;
    }

    function renderUsage(files) {
      const bytes = {images: 0, files: 0, unused: 0};
      let total = 0;
      for (const file of files) {
        bytes[file.unused ? 'unused' : file.image ? 'images' : 'files'] += file.size;
        total += file.size;
      }
      $('#storage-usage-total').textContent = files.length
        ? `${format(total)} in ${plural(files.length, 'file')}`
        : 'No files';
      $('#storage-manage-files').disabled = !files.length;
      renderArchived();
      const limit = assets.limit();
      $('#storage-limit').textContent = limit ? `Max file size: ${format(limit)}` : '';
      const meter = $('#storage-meter');
      meter.hidden = !total;
      const parts = PARTS.filter(([key]) => bytes[key]);
      const bar = meter.querySelector('.meter');
      bar.setAttribute(
        'aria-label',
        parts.map(([key, label]) => `${label} ${format(bytes[key])}`).join(', '),
      );
      bar.replaceChildren(
        ...parts.map(([key]) => {
          const part = document.createElement('span');
          part.dataset.part = key;
          part.style.width = `${(bytes[key] / total) * 100}%`;
          return part;
        }),
      );
      meter.querySelector('.meter-legend').replaceChildren(
        ...parts.map(([key, label]) => {
          const item = document.createElement('li');
          item.dataset.part = key;
          item.textContent = `${label} ${format(bytes[key])}`;
          return item;
        }),
        ...storageNote(),
      );
    }

    // Beside the bar: where the server keeps the files.
    function storageNote() {
      const place = STORAGE[assets.storage()];
      if (!place) return [];
      const item = document.createElement('li');
      item.className = 'meter-note';
      item.textContent = place;
      return [item];
    }

    function usedIn(file) {
      const opens = file.state !== 'uploading';
      const tag = document.createElement(opens ? 'button' : 'span');
      tag.className = 'tag';
      tag.dataset.color = file.unused ? 'amber' : 'gray';
      tag.textContent = !opens
        ? 'Uploading'
        : file.unused
          ? 'Unused'
          : plural(file.notes.length, 'note');
      if (opens) {
        tag.type = 'button';
        tag.addEventListener('click', () => void showNotes(file));
      }
      return tag;
    }

    // Swaps `placeholder` for the file's thumbnail once it loads, when it has one.
    function showThumb(file, placeholder) {
      if (!file.thumb) return;
      void assets.thumbnail(file.id).then((url) => {
        if (!url || !placeholder.isConnected) return;
        const image = document.createElement('img');
        image.className = 'thumb';
        image.alt = '';
        image.src = url;
        placeholder.replaceWith(image);
      });
    }

    function nameCell(file) {
      const content = document.createDocumentFragment();
      const link = document.createElement('a');
      link.href = `/assets/${file.id}`;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = file.name;
      const slot = document.createElement('span');
      content.append(slot);
      if (file.plain) content.append(plainMark(file));
      content.append(link);
      showThumb(file, slot);
      return content;
    }

    const plainText = (file) => (file.encrypting ? 'Encrypting' : NOT_ENCRYPTED);

    function plainMark(file) {
      const mark = document.createElement('span');
      mark.className = 'file-plain-mark';
      mark.title = plainText(file);
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', plainText(file));
      mark.append(icon('shield-alert'));
      return mark;
    }

    const table = root.VylkDataTable.create({
      document,
      table: $('#files-table'),
      scroller: $('#files-scroller'),
      columns: [
        {key: 'name', label: 'Name', className: 'files-name', cell: nameCell, compare: byName},
        {
          key: 'size',
          label: 'Size',
          numeric: true,
          descending: true,
          cell: (file) => format(file.size),
          compare: (a, b) => a.size - b.size || byName(a, b),
        },
        {
          key: 'used',
          label: 'Used in',
          descending: true,
          cell: usedIn,
          compare: (a, b) => a.notes.length - b.notes.length || byName(a, b),
        },
        {
          key: 'added',
          label: 'Added',
          className: 'files-added',
          descending: true,
          cell: (file) => (file.createdAt ? root.VylkAssetView.formatDate(file.createdAt) : ''),
          compare: (a, b) => added(a).localeCompare(added(b)) || byName(a, b),
        },
      ],
      rowLabel: (file) => file.name,
      sort: {key: 'added', descending: true},
      // A selection is for one action: encrypting on the Not encrypted tab, and elsewhere
      // deleting, which only an unused file can be.
      selectable: (file) => (filter === 'plain' ? !file.encrypting : file.unused),
      onChange: renderActions,
    });

    function renderArchived() {
      const summary = assets.archived();
      const row = $('#storage-archived-row');
      row.hidden = !summary;
      if (!summary) return;
      const confirming = !$('#storage-archived-confirm').hidden;
      const files = `${plural(summary.files, 'file')} (${format(summary.bytes)})`;
      const date = new Date(summary.expires_at).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'long',
      });
      $('#storage-archived-summary').textContent = confirming
        ? `Delete ${files}? This cannot be undone.`
        : `${files}. Deleted on ${date}.`;
    }

    function confirmArchived(confirming) {
      $('#storage-archived-delete').hidden = confirming;
      $('#storage-archived-confirm').hidden = !confirming;
      renderArchived();
    }

    function renderEncryption() {
      const on = encrypted();
      const plain = listed.filter((file) => file.plain).length;
      const state = $('#files-encryption-state');
      state.textContent = on ? 'On' : 'Off';
      state.className = `pill ${on ? 'pill--success' : 'pill--warning'}`;
      $('#files-encryption-status').textContent = !on
        ? 'The server can read your files.'
        : plain
          ? `The server can read ${plural(plain, 'file')} added before encryption was turned on.`
          : 'The server cannot read file names or contents.';
      $('#files-encryption-plain').hidden = !on || !plain;
      $('#files-encryption-setup').hidden = on || !canEncrypt();
    }

    // Whether the browser may clear this device's unsynced changes and waiting uploads. Only
    // some browsers ask the reader; the others decide alone, so there is nothing to allow.
    async function renderPersistence({refused = !asksForStorage} = {}) {
      const row = $('#storage-persist-row');
      row.hidden = !storage?.persisted;
      if (row.hidden) return;
      let kept = await storage.persisted().catch(() => false);
      if (!kept && !asksForStorage) kept = await storage.persist().catch(() => false);
      const blocked =
        !kept &&
        (await permissions
          ?.query({name: 'persistent-storage'})
          .then((status) => status.state === 'denied')
          .catch(() => false));
      const state = $('#storage-persist-state');
      state.textContent = kept ? 'On' : 'Off';
      state.className = `pill ${kept ? 'pill--success' : 'pill--warning'}`;
      const risk = 'This browser may delete unsynced changes on this device when storage is low.';
      $('#storage-persist-status').textContent = kept
        ? 'Unsynced changes stay on this device when storage is low.'
        : blocked
          ? `${risk} Allow storage in the site settings.`
          : refused
            ? `${risk} Installing Vylk as an app usually prevents this.`
            : risk;
      $('#storage-persist').hidden = kept || blocked || refused;
    }

    function renderActions(files) {
      const encrypts = filter === 'plain';
      for (const [selector, label, shown] of [
        ['#files-delete', 'Delete', !encrypts],
        ['#files-encrypt', 'Encrypt', encrypts],
      ]) {
        const button = $(selector);
        button.hidden = !shown;
        button.disabled = !files.length;
        button.textContent = files.length ? `${label} ${plural(files.length, 'file')}` : label;
      }
    }

    function askToEncrypt(files) {
      asked = files.map((file) => file.id);
      const one = files.length === 1;
      const size = format(files.reduce((sum, file) => sum + file.size, 0));
      $('#encrypt-files-title').textContent = `Encrypt ${plural(files.length, 'file')}?`;
      $('#encrypt-files-copy').textContent = one
        ? `Vylk downloads ${files[0].name} (${size}), encrypts it in this browser and uploads it again. The original is deleted once the whole encrypted copy is verified.`
        : `Vylk downloads them (${size}), encrypts them in this browser and uploads them again. Each original is deleted once its whole encrypted copy is verified.`;
      openModal($('#encrypt-files-modal'));
    }

    function renderFiles() {
      const plain = listed.some(FILTERS.plain);
      if (!plain && filter === 'plain') choose('all');
      filesModal.querySelector('[data-filter="plain"]').hidden = !plain;
      for (const button of filesModal.querySelectorAll('[data-filter]')) {
        button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
        button.querySelector('.tabs-count').textContent = String(
          listed.filter(FILTERS[button.dataset.filter]).length,
        );
      }
      const query = $('#files-search').value.trim().toLowerCase();
      const shown = listed.filter(
        (file) => FILTERS[filter](file) && file.name.toLowerCase().includes(query),
      );
      table.setRows(shown);
      $('#files-table').hidden = !shown.length;
      $('#files-empty').hidden = Boolean(shown.length);
    }

    // The tabs scroll sideways on a phone.
    function showChosenTab() {
      filesModal
        .querySelector('[data-filter][aria-pressed="true"]')
        .scrollIntoView?.({block: 'nearest', inline: 'center'});
    }

    // A selection made for one action is not kept for the other.
    function choose(next) {
      if ((next === 'plain') !== (filter === 'plain')) table.reset();
      filter = next;
    }

    // Notes change without telling this list, so it reads them again each time it is drawn.
    function render() {
      draw();
      void refreshUnsynced();
    }

    async function refreshUnsynced() {
      const before = JSON.stringify([...unsynced]);
      try {
        await readUnsynced();
      } catch (_) {
        // Deleting reads them again, and deletes nothing it cannot check.
        return;
      }
      if (JSON.stringify([...unsynced]) !== before) draw();
    }

    function draw() {
      listed = describe(assets.list(), unsynced);
      renderUsage(listed);
      renderEncryption();
      if (!filesModal.classList.contains('hidden')) renderFiles();
    }

    const icon = (name) => root.VylkIcon.element(document, name);

    // The file first, then the notes that use it. Titles are read on opening, so a note
    // linked a moment ago shows its own.
    async function showNotes(file, {renames = true} = {}) {
      const titles = await noteTitles(file.notes);
      detailed = file.id;
      $('#file-notes-title').textContent = file.name;
      const art = $('#file-notes-art');
      art.replaceChildren(icon(fileIcon(file)));
      showThumb(file, art.firstChild);
      $('#file-notes-size').textContent =
        `${format(file.size)}${file.compressed ? ', compressed' : ''}`;
      const from = file.uploaderName ? ` from ${file.uploaderName}` : '';
      $('#file-notes-added').textContent = file.createdAt
        ? `${root.VylkAssetView.addedOn(file)}${from}`
        : '';
      renderPlain(file);
      const open = $('#file-notes-open');
      open.href = `/assets/${file.id}`;
      // An upload that has not finished has nothing to open.
      open.hidden = file.state !== 'ready';
      $('#file-notes-rename').hidden = !renames || !assets.info(file.id)?.meta?.name;
      $('#file-notes-count').textContent = file.unused
        ? 'Not used in any note.'
        : `Used in ${plural(file.notes.length, 'note')}`;
      $('#file-notes-list').hidden = file.unused;
      $('#file-notes-list').replaceChildren(
        ...file.notes.map((id) => {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          const name = document.createElement('span');
          name.className = 'scroll-list-name';
          name.textContent = titles.get(id) || 'Untitled';
          button.append(icon('file-text'), name, icon('chevron-right'));
          button.addEventListener('click', () => openNote(id));
          item.append(button);
          return item;
        }),
      );
      openModal(notesModal);
    }

    function renderPlain(file) {
      const line = $('#file-notes-plain');
      line.hidden = !file.plain;
      line.querySelector('span').textContent = plainText(file);
      $('#file-notes-encrypt').hidden = !file.plain || file.encrypting;
    }

    function showNotesOf(id) {
      const file = describe(assets.list(), unsynced).find((listed) => listed.id === id);
      return file && showNotes(file, {renames: false});
    }

    async function removeFiles(files) {
      $('#files-delete').disabled = true;
      const deleted = [];
      const checked = await readUnsynced().then(
        () => true,
        () => false,
      );
      for (const file of files) {
        try {
          if (!checked) throw new Error('The notes on this device could not be read.');
          if (unsynced.has(file.id)) throw Object.assign(new Error(), {code: 'asset_in_use'});
          await assets.remove(file.id);
          deleted.push(file);
        } catch (error) {
          showToast(
            error?.code === 'asset_in_use'
              ? `${file.name} is used in a note and was not deleted.`
              : `Could not delete ${file.name}.`,
            'warning',
          );
        }
      }
      render();
      if (!deleted.length) return;
      const what = deleted.length === 1 ? deleted[0].name : plural(deleted.length, 'file');
      // An upload that never finished has nothing to restore.
      const restorable = deleted.filter((file) => file.state === 'ready');
      if (!restorable.length) return void showToast(`Deleted ${what}.`, 'success');
      showToast(`Deleted ${what}. Space is freed in 24 hours.`, 'success', {
        label: 'Undo',
        run: () => void restoreFiles(restorable),
      });
    }

    async function restoreFiles(files) {
      for (const file of files) {
        try {
          await assets.restore(file.id);
        } catch (_) {
          showToast(`Could not restore ${file.name}.`, 'warning');
        }
      }
    }

    async function openFiles(shown = 'all') {
      await refreshUnsynced();
      filter = shown;
      $('#files-search').value = '';
      table.reset();
      listed = describe(assets.list(), unsynced);
      renderFiles();
      openModal(filesModal);
      showChosenTab();
    }

    // Edit note lists the files this note links, in the order they appear.
    function showNoteFiles(noteID, content) {
      const byID = new Map(describe(assets.list(), unsynced).map((file) => [file.id, file]));
      const at = (id) => content.indexOf(`assets/${id}`);
      const files = root.VylkAssetLinks.assetIDsIn(content)
        .map((id) => byID.get(id))
        .filter(Boolean)
        .sort((a, b) => at(a.id) - at(b.id));
      const section = $('#note-attachments');
      section.hidden = !files.length;
      section.open = false;
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      $('#note-attachments-summary').textContent =
        `${plural(files.length, 'attachment')} (${format(bytes)})`;
      $('#note-attachments-list').replaceChildren(
        ...files.map((file) => {
          const item = document.createElement('li');
          item.append(icon(fileIcon(file)));
          const link = document.createElement('a');
          link.className = 'scroll-list-name';
          link.href = `/assets/${file.id}`;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = file.name;
          item.append(link);
          showThumb(file, item.querySelector('svg'));
          const others = file.notes.filter((id) => id !== noteID).length;
          if (others) {
            const tag = document.createElement('span');
            tag.className = 'tag';
            tag.dataset.color = 'gray';
            tag.textContent = `Also in ${plural(others, 'note')}`;
            item.append(tag);
          }
          const size = document.createElement('span');
          size.className = 'scroll-list-meta';
          size.textContent = format(file.size);
          item.append(size);
          return item;
        }),
      );
    }

    $('#storage-manage-files').addEventListener('click', () => void openFiles());
    $('#files-encryption-plain').addEventListener('click', () => void openFiles('plain'));
    $('#prefs-tab-files').addEventListener('click', () => {
      render();
      void renderPersistence();
    });
    $('#files-encryption-setup').addEventListener('click', openEncryption);
    $('#storage-archived-delete').addEventListener('click', () => confirmArchived(true));
    $('#storage-archived-cancel').addEventListener('click', () => confirmArchived(false));
    $('#storage-archived-confirm-delete').addEventListener('click', async () => {
      try {
        await assets.deleteArchived();
      } catch (_) {
        showToast('Could not delete the old files.', 'warning');
      }
      confirmArchived(false);
    });
    $('#storage-persist').addEventListener('click', async () => {
      const allowed = await storage.persist().catch(() => false);
      await renderPersistence({refused: !allowed});
    });
    for (const button of filesModal.querySelectorAll('[data-filter]'))
      button.addEventListener('click', () => {
        choose(button.dataset.filter);
        renderFiles();
        showChosenTab();
      });
    $('#files-search').addEventListener('input', renderFiles);
    $('#files-delete').addEventListener('click', () => void removeFiles(table.selected()));
    $('#files-encrypt').addEventListener('click', () => askToEncrypt(table.selected()));
    $('#file-notes-encrypt').addEventListener('click', () =>
      askToEncrypt(listed.filter((file) => file.id === detailed)),
    );
    $('#encrypt-files-confirm').addEventListener('click', () => {
      closeModal($('#encrypt-files-modal'));
      void assets.encrypt(asked);
    });
    for (const id of ['#encrypt-files-close', '#encrypt-files-cancel'])
      $(id).addEventListener('click', () => closeModal($('#encrypt-files-modal')));
    $('#files-close').addEventListener('click', () => closeModal(filesModal));
    $('#file-notes-close').addEventListener('click', () => closeModal(notesModal));
    $('#file-notes-rename').addEventListener('click', () => renameFile(detailed));
    // Drawing the usage and the table adds up every file, so it waits until they are shown.
    const hidden = (element) => element.closest('[hidden], .hidden');
    assets.subscribe((ids, {progress}) => {
      if (progress) return;
      if (!hidden(filesModal) || !hidden($('#prefs-panel-files'))) render();
      const file = detailed && assets.info(detailed);
      if (!file?.meta?.name) return;
      $('#file-notes-title').textContent = file.meta.name;
      renderPlain(file);
    });

    // What setting up encryption leaves for later, or nothing when there are no files.
    function setupNote() {
      const files = assets.list();
      if (!files.length) return '';
      const size = format(files.reduce((sum, file) => sum + file.size, 0));
      const them = files.length === 1 ? 'it' : 'them';
      return `Your notes and file names will be encrypted. The contents of ${plural(files.length, 'file')} (${size}) stay unencrypted until you encrypt ${them} in Preferences, Files.`;
    }

    return {open: openFiles, setupNote, showNoteFiles, showNotesOf};
  }

  // Asks once per device, after sign-in, for storage the browser won't clear under pressure.
  // Chrome and Safari decide without asking; Firefox asks.
  async function keepDeviceData({storage, localStorage}) {
    const key = 'vylk-persist-asked';
    if (!storage?.persist || localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    if (!(await storage.persisted())) await storage.persist();
  }

  root.VylkStorageFiles = Object.freeze({create, iconFor, keepDeviceData});
})(typeof window !== 'undefined' ? window : globalThis);
