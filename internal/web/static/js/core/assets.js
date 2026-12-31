(function (root) {
  'use strict';

  // Files waiting to upload live in their own database, so the service worker can serve
  // them at /assets/<id> without the offline store's schema.
  const DATABASE = 'vylk-assets';
  const UPLOADS = 'uploads';
  // The server's file index as it was sent, sealed in a vault, so a page load asks only for
  // what changed since. One more record, under an ID no file has, keeps the sequence.
  const INDEX = 'index';
  const INDEX_STATE = '#';
  // The least time between two listings for changes made elsewhere.
  const FOLLOW_MS = 500;
  // Thumbnails kept ready to show; the Files table draws at most 122 rows.
  const MAX_THUMBS = 300;

  class AssetError extends Error {}

  function openDatabase(indexedDB) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 2);
      request.onupgradeneeded = () => {
        for (const name of [UPLOADS, INDEX])
          if (!request.result.objectStoreNames.contains(name))
            request.result.createObjectStore(name, {keyPath: 'id'});
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('the file store is open in an older tab'));
    });
  }

  // A larger file that is not opened in the image editor is added only once confirmed.
  const LARGE_ADD_BYTES = 5 * 1024 * 1024;

  const kindOf = (meta) => root.VylkAssetResponsePolicy.kindOf(meta?.mime);

  function formatBytes(bytes) {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return `${unit ? Number(value.toFixed(value < 10 ? 1 : 0)) : value} ${units[unit]}`;
  }

  function create({
    window,
    indexedDB = window.indexedDB,
    queueOperation,
    // This device's changes to files that the server has not taken yet.
    queuedOperations = async () => [],
    // Takes a file's operations out of the queue. False when one may have reached the server.
    withdrawOperations = async () => false,
    // Whether the files here belong to notes this device has discarded, and done() once they went.
    discarded = {pending: async () => false, done: async () => {}},
    scheduleSync = () => {},
    prepareFile,
    request,
    // Null for plain files; in an encrypted vault, seals new files and opens metadata.
    cipher = () => null,
    extraHeaders = () => ({}),
    onUploadError = () => {},
    // An image's bytes or a video's URL to a JPEG thumbnail, or null; thumbnails() is the
    // Files preference.
    makeThumb = async () => null,
    makeVideoThumb = async () => null,
    thumbnails = () => false,
    XMLHttpRequest = window.XMLHttpRequest,
    fetch = (...args) => window.fetch(...args),
    channel = null,
  }) {
    const {requestValue} = root.VylkIndexedDB;
    const links = root.VylkAssetLinks;
    const fetchFile = root.VylkAssetFetch.create(fetch, () => bucket.reachable());
    let database = null;
    let sequence = 0;
    // What this device saved is read once, before the first listing.
    let opened = null;
    let following = null;
    let behind = false;
    // From the last listing: the server's per-file limit, which this device saves, where it
    // keeps files, and the files a vault reset left.
    let maxSize = 0;
    let storage = '';
    let archived = null;
    const server = new Map();
    const listeners = new Set();
    // Files being prepared and saved on this device, which a reload would lose.
    let adding = 0;
    // Object URLs of the thumbnails shown last, by ID, and files this page already tried to make one for.
    const thumbURLs = new Map();
    const thumbTried = new Set();
    // IDs the notes link and the index lacks. One is gone only once a listing that started
    // after it was asked for still lacks it, so a file that is still arriving is not.
    const unknown = new Set();
    const gone = new Set();
    let listed = false;
    let verifying = null;

    async function records(name, mode, work) {
      database ||= await openDatabase(indexedDB);
      const transaction = database.transaction(name, mode);
      const done = root.VylkIndexedDB.transactionComplete(transaction);
      const result = await work(transaction.objectStore(name));
      await done;
      return result;
    }

    // Whether this browser reaches the server's bucket: checked once per page, and again when
    // the bucket took no upload or the server ran out of room. The service worker reads the
    // last answer from the index.
    const bucket = {
      answer: null,
      reaches: false,
      refusesUploads: false,
      async reachable() {
        if (storage !== 's3') return false;
        try {
          await (bucket.answer ||= checkBucket());
        } catch (error) {
          bucket.answer = null;
          throw error;
        }
        return bucket.reaches;
      },
      takesUploads: async () => (await bucket.reachable()) && !bucket.refusesUploads,
      refused() {
        bucket.refusesUploads = true;
        bucket.answer = null;
      },
      checkAgain() {
        bucket.refusesUploads = false;
        bucket.answer = null;
      },
    };

    // With no file stored yet there is nothing to read, so the first upload finds out.
    async function checkBucket() {
      const {url} = await request('/api/assets/bucket');
      const read = url && root.VylkAssetFetch.fetchBucket(fetch, url, 'bytes=0-0');
      bucket.reaches = await Promise.resolve(read).then(
        () => true,
        () => false,
      );
      await saveIndexState().catch(() => {});
    }

    // This device's files that are not on the server yet.
    const uploads = root.VylkAssetUploads.create({
      window,
      records: (mode, work) => records(UPLOADS, mode, work),
      openMeta,
      seal,
      request,
      extraHeaders,
      bucket,
      known: (id) => server.has(id),
      encryption: root.VylkAssetEncrypt.create({
        window,
        fetchFile,
        extraHeaders,
        request,
        cipher,
        file: (id) => (isPlain(server.get(id)) ? server.get(id) : null),
        refresh,
        onOriginalKept: (name) =>
          onUploadError(
            `${name} is encrypted, but its original could not be deleted yet. The server tries again every hour.`,
          ),
      }),
      notify,
      onSent,
      onCancelled(id) {
        server.delete(id);
        gone.add(id);
      },
      onError: onUploadError,
      announce,
      async restart(id, record) {
        await refresh();
        if (server.get(id)?.state === 'deleting' || !server.has(id)) return false;
        if (server.get(id).state === 'abandoned') await announce(record);
        else scheduleSync();
        return true;
      },
      withdraw: withdrawOperations,
      channel,
      XMLHttpRequest,
    });

    async function announce({id, size, meta}) {
      const queued = await queuedOperations();
      if (queued.some(({type, asset}) => type === 'asset.create' && asset?.id === id)) return;
      await queueCreate(id, size, meta);
      scheduleSync();
    }

    // The index this device saved. Losing it costs one full listing, so one from before
    // encryption, or from an earlier key, is deleted.
    async function loadIndex() {
      const saved = await records(INDEX, 'readonly', (store) => requestValue(store.getAll()));
      const state = saved.find((row) => row.id === INDEX_STATE);
      if (!state || state.epoch !== (cipher()?.epoch ?? 0)) {
        if (saved.length) await records(INDEX, 'readwrite', (store) => requestValue(store.clear()));
        return;
      }
      const rows = saved.filter((row) => row.id !== INDEX_STATE);
      for (const row of await withQueuedNames(await Promise.all(rows.map(openRow))))
        server.set(row.id, row);
      sequence = state.sequence;
      maxSize = state.max_size || 0;
      bucket.reaches = state.bucket === true;
      notify(rows.map((row) => row.id));
    }

    async function saveIndex(page, fresh) {
      await records(INDEX, 'readwrite', (store) => {
        if (fresh) store.clear();
        for (const row of page.assets || []) store.put(row);
        for (const id of page.deleted || []) store.delete(id);
        return putIndexState(store);
      });
    }

    const putIndexState = (store) =>
      requestValue(
        store.put({
          id: INDEX_STATE,
          sequence,
          epoch: cipher()?.epoch ?? 0,
          max_size: maxSize,
          bucket: bucket.reaches,
        }),
      );
    const saveIndexState = () => records(INDEX, 'readwrite', putIndexState);

    // `progress` marks a change that is only how much of an upload has been sent.
    function notify(ids, {progress = false} = {}) {
      for (const listener of listeners) listener(ids, {progress});
    }

    // What a renderer needs: null when the ID is unknown, which renders as a plain image.
    // A `gone` file has no bytes left; one with `deleteAfter` can be restored until then.
    function info(id) {
      const pending = uploads.get(id);
      if (pending) {
        const {meta, size, percent, paused, error} = pending;
        return {id, meta, size, percent, paused, error, state: 'ready', local: true};
      }
      const row = server.get(id);
      if (uploads.cancelled(id) || row?.state === 'deleting' || (!row && gone.has(id)))
        return {id, state: 'gone', meta: {}, size: 0, notes: [], local: false};
      if (!row) return null;
      const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
      return {
        id,
        state: row.state,
        meta,
        size: meta.size ?? row.size,
        uploaderName: row.uploader_name,
        notes: row.notes,
        thumb: Boolean(row.thumb) && thumbnails(),
        plain: isPlain(row),
        encrypting: uploads.encrypting(id),
        createdAt: row.created_at || '',
        deleteAfter: row.delete_after || '',
        local: false,
      };
    }

    // Finds out whether an unknown ID a note links still exists. The first listing answers
    // for IDs asked about before it.
    function verify(id) {
      if (unknown.has(id) || gone.has(id) || server.has(id) || uploads.has(id)) return;
      unknown.add(id);
      if (!listed) return;
      verifying ||= Promise.resolve()
        .then(() => {
          verifying = null;
          return refresh();
        })
        .catch(() => {});
    }

    // A file another tab added may not have reached the server yet.
    async function settleUnknown(asked) {
      const lost = [];
      for (const id of asked) {
        if (!server.has(id) && !uploads.has(id)) {
          if ((await uploads.read(id))?.blob) continue;
          gone.add(id);
          lost.push(id);
        }
        unknown.delete(id);
      }
      if (lost.length) notify(lost);
    }

    // Sealed metadata opens with the vault's keys; a file it cannot open shows by name only.
    async function openMeta(id, meta, epoch) {
      try {
        const sealer = cipher();
        if (!sealer) return epoch ? null : meta;
        return await sealer.openMeta(id, meta, epoch);
      } catch (_) {
        return null;
      }
    }

    // The encrypted form of a file added before this device knew of the encryption, or null.
    async function seal({id, blob, meta, epoch}) {
      const sealer = cipher();
      if (!sealer || epoch) return null;
      const sealed = await sealer.seal(id, blob, meta);
      return {blob: sealed.blob, size: sealed.blob.size, meta: sealed.meta, epoch: sealer.epoch};
    }

    // The readable details of a file, also of one this device has not listed yet.
    async function details(id) {
      await open();
      const meta = () => (uploads.get(id) || server.get(id))?.meta;
      if (!meta()) await refresh();
      return meta() || null;
    }

    // A device that renamed a file before it saw it encrypted leaves the mark of a plain one.
    async function openRow(row) {
      const meta = await openMeta(row.id, row.meta, row.epoch);
      return {...row, meta: meta?.plain && !row.plain ? {...meta, plain: undefined} : meta};
    }

    // The server lists a file by its old name until this device has sent the new one.
    async function withQueuedNames(rows) {
      const named = new Map(rows.map((row) => [row.id, row]));
      const queued = rows.length ? await queuedOperations().catch(() => []) : [];
      for (const {type, asset} of queued) {
        const row = type === 'asset.rename' && named.get(asset.id);
        if (!row?.meta) continue;
        const {name} = asset.meta.name
          ? asset.meta
          : (await openMeta(row.id, asset.meta, row.epoch)) || {};
        if (name && name !== row.meta.name) row.meta = links.renamed(row.meta, name);
      }
      return rows;
    }

    // Whether the server holds the file as it was before encryption was turned on. The sealed
    // details must say so too, or the server could pass off other bytes as an encrypted file.
    const isPlain = (row) => Boolean(row?.plain && row.meta?.plain);

    // The files a note links that no other note uses, for "also delete its files". `unsynced`
    // are the texts of other notes here that the server has not seen.
    function filesOnlyIn(noteID, content, unsynced = []) {
      const ids = [];
      let bytes = 0;
      let shared = 0;
      const elsewhere = new Set(unsynced.flatMap((text) => links.assetIDsIn(text)));
      for (const id of links.assetIDsIn(content)) {
        const row = server.get(id);
        const pending = uploads.get(id);
        if ((!row && !pending) || uploads.cancelled(id)) continue;
        if (elsewhere.has(id) || row?.notes?.some((note) => note !== noteID)) {
          shared++;
          continue;
        }
        ids.push(id);
        bytes += pending?.meta?.size ?? row?.meta?.size ?? row?.size ?? 0;
      }
      return {ids, bytes, shared};
    }

    // Every file this account keeps, for Files in Preferences. Files still
    // uploading from this device count as in use by the notes that link them.
    function list() {
      const rows = [];
      for (const id of new Set([...server.keys(), ...uploads.ids()])) {
        const row = server.get(id);
        const pending = uploads.get(id);
        if (uploads.cancelled(id)) continue;
        if (!pending && (row.state === 'deleting' || row.delete_after)) continue;
        const meta = pending
          ? pending.meta
          : row.meta && typeof row.meta === 'object'
            ? row.meta
            : null;
        const mime = typeof meta?.mime === 'string' ? meta.mime : '';
        rows.push({
          id,
          name: meta?.name || 'Encrypted file',
          image: mime.startsWith('image/'),
          kind: kindOf(meta),
          size: meta?.size ?? row?.size ?? pending.size,
          state: pending ? 'uploading' : row.state,
          thumb: Boolean(row?.thumb) && thumbnails(),
          notes: row?.notes || [],
          compressed: Boolean(meta?.compressed),
          plain: isPlain(row),
          encrypting: uploads.encrypting(id),
          createdAt: row?.created_at || '',
          uploaderName: row?.uploader_name || '',
        });
      }
      return rows;
    }

    // The server keeps a deleted file's bytes for a day. It refuses while a note still links
    // the file; the listing then names them.
    async function remove(id) {
      try {
        await request(`/api/assets/${id}`, {method: 'DELETE'});
      } finally {
        await refresh().catch(() => {});
      }
    }

    async function restore(id) {
      try {
        await request(`/api/assets/${id}/restore`, {method: 'POST'});
      } finally {
        await refresh().catch(() => {});
      }
    }

    // Deletes the files a vault reset left; nothing could open them. The server's assets
    // event refreshes the listing.
    function deleteArchived() {
      return request('/api/assets/archived', {method: 'DELETE'});
    }

    // Shows the files this device knows of, without the server.
    function open() {
      opened ||= (async () => {
        await dropDiscarded();
        await uploads.load();
        await loadIndex().catch(() => {});
      })().catch((error) => {
        opened = null;
        throw error;
      });
      return opened;
    }

    // One tab at a time, so that none clears what another has added since.
    async function dropDiscarded() {
      if (!(await discarded.pending())) return;
      const drop = async (held) => {
        if (!held) throw new Error('another tab is deleting files');
        if (!(await discarded.pending())) return;
        await erase();
        await discarded.done();
      };
      const locks = window.navigator?.locks;
      await (locks ? locks.request('vylk-asset-discard', {ifAvailable: true}, drop) : drop(true));
    }

    async function erase() {
      for (const name of [UPLOADS, INDEX])
        await records(name, 'readwrite', (store) => requestValue(store.clear()));
    }

    async function init() {
      await open();
      await refresh().catch(() => {});
      uploads.run();
    }

    // The index comes in pages; each applies before the next is asked for.
    async function refresh() {
      const asked = [...unknown];
      let page;
      do {
        page = await request(`/api/assets?since=${sequence}`);
        // A lower sequence means an older database, so this device's rows no longer match it.
        if (Number(page.sequence) < sequence) {
          sequence = 0;
          page = await request('/api/assets?since=0');
        }
        await applyPage(page);
      } while (page.more);
      listed = true;
      await settleUnknown(asked);
      void bucket.reachable().catch(() => {});
      return page;
    }

    async function applyPage(page) {
      const changed = [];
      const fresh = !sequence;
      if (fresh) server.clear();
      // Once encrypted, a file stays so, whatever the server says later.
      for (const row of page.assets || []) {
        const known = server.get(row.id);
        if (known?.epoch && !known.plain) delete row.plain;
      }
      const rows = await withQueuedNames(await Promise.all((page.assets || []).map(openRow)));
      for (const row of rows) {
        if (!row.thumb) dropThumbURL(row.id);
        server.set(row.id, row);
        changed.push(row.id);
        // The server can list a file before this device has seen its own upload finish, which
        // still needs the copy for the preview.
        if (row.state === 'ready' && !uploads.get(row.id)?.active) await uploads.forget(row.id);
      }
      for (const id of page.deleted || []) {
        dropThumbURL(id);
        server.delete(id);
        gone.add(id);
        void uploads.dropped(id);
        changed.push(id);
      }
      uploads.dropCancelled();
      const before = `${sequence} ${maxSize}`;
      sequence = Number(page.sequence) || 0;
      maxSize = Number(page.max_size) || 0;
      storage = page.storage || '';
      if (JSON.stringify(page.archived || null) !== JSON.stringify(archived)) {
        archived = page.archived || null;
        notify([]);
      }
      if (changed.length) notify(changed);
      if (fresh || changed.length || `${sequence} ${maxSize}` !== before)
        await saveIndex(page, fresh).catch(() => {});
    }

    // An object URL for the file's thumbnail, or null when it has none or cannot load it.
    function thumbnail(id) {
      const row = server.get(id);
      if (!row?.thumb) return Promise.resolve(null);
      const url =
        thumbURLs.get(id) ||
        loadThumb(id, row).catch(() => {
          thumbURLs.delete(id);
          return null;
        });
      // Put last, so the first is the one shown longest ago.
      thumbURLs.delete(id);
      thumbURLs.set(id, url);
      if (thumbURLs.size > MAX_THUMBS) dropThumbURL(thumbURLs.keys().next().value);
      return url;
    }

    async function loadThumb(id, {epoch}) {
      const sealer = cipher();
      const response = await fetch(`/api/assets/${id}/thumb`, {
        credentials: 'same-origin',
        headers: extraHeaders(),
      });
      if (!response.ok) return null;
      const body = await response.blob();
      const jpeg = sealer ? await sealer.open(id, body, epoch, {thumb: true}) : body;
      return window.URL.createObjectURL(new window.Blob([jpeg], {type: 'image/jpeg'}));
    }

    // The bytes the server keeps, sealed in a vault.
    async function storedBytes(id) {
      const response = await fetchFile(`/api/assets/${id}`, {
        credentials: 'same-origin',
        headers: extraHeaders(),
      });
      if (!response.ok) throw new Error(`could not read file: HTTP ${response.status}`);
      return response.blob();
    }

    // The file's own bytes, opened with the vault's keys when it is sealed.
    async function read(id) {
      const record = uploads.has(id) ? await uploads.read(id) : null;
      // Only this device's own copy can be a readable one.
      const sealer = record && !record.epoch ? null : cipher();
      let row = record || server.get(id);
      if (!row) throw new Error('unknown file');
      let stored = record?.blob || (await storedBytes(id));
      if (isPlain(row)) {
        if (stored.size === row.meta.size) return stored;
        // Another device has encrypted it since.
        await refresh();
        row = server.get(id);
        if (!row || isPlain(row)) throw new Error('could not read file');
        stored = await storedBytes(id);
      }
      return sealer ? sealer.open(id, stored, row.epoch, {size: info(id).meta.size}) : stored;
    }

    function dropThumbURL(id) {
      thumbURLs.get(id)?.then((url) => url && window.URL.revokeObjectURL(url));
      thumbURLs.delete(id);
    }

    // Makes the thumbnail and stores it: an image's from its bytes or the picture on the page,
    // and a video's from its URL, which reads only the parts around one frame.
    // The vault decides whether it is sealed, never what the server says of the file.
    async function sendThumb(id, meta, picture) {
      const sealer = cipher();
      const thumb =
        kindOf(meta) === 'video'
          ? await makeVideoThumb(`/assets/${id}`, meta)
          : await makeThumb(await picture());
      if (!thumb) return;
      await fetch(`/api/assets/${id}/thumb`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: extraHeaders(),
        body: sealer ? await sealer.sealThumb(id, thumb) : thumb,
      });
    }

    // Nothing is downloaded for a thumbnail: a file without one gets it from the device that
    // uploads it, or from one that shows it. A failure waits for the next page load.
    async function keepThumb(id, meta, picture) {
      if (!thumbnails() || !meta?.w || thumbTried.has(id)) return;
      thumbTried.add(id);
      await sendThumb(id, meta, picture).catch(() => {});
    }

    // A file that a note shows in full, with the image element when it is an image.
    function shown(id, image) {
      const row = server.get(id);
      if (row?.state === 'ready' && !row.thumb && !uploads.has(id))
        void keepThumb(id, row.meta, () => image);
    }

    // The bytes are stored, so the page keeps showing what it has instead of the preview.
    async function onSent(id, {blob, epoch}) {
      const meta = uploads.get(id)?.meta;
      await keepThumb(id, meta, () =>
        epoch ? cipher().open(id, blob, epoch, {size: meta.size}) : blob,
      );
      const row = server.get(id);
      if (row?.state === 'pending') server.set(id, {...row, state: 'ready'});
    }

    // An `assets` event carries the server's latest sequence.
    function onServerChange(latest) {
      if (Number.isSafeInteger(latest) && latest <= sequence) return;
      // One listing at a time, which also covers the events that arrive until the next one:
      // every file another device adds sends several.
      if (following) {
        behind = true;
        return;
      }
      behind = false;
      following = refresh()
        .catch(() => {})
        .then(() => new Promise((resolve) => window.setTimeout(resolve, FOLLOW_MS)))
        .finally(() => {
          following = null;
          if (behind) onServerChange();
        });
    }

    // Refuses a large file the server has no room for. Offline, the upload finds out later.
    async function checkRoom({name, blob}) {
      if (blob.size <= LARGE_ADD_BYTES) return;
      try {
        if (await bucket.takesUploads()) return;
        await request(`/api/assets/room?size=${blob.size}`);
      } catch (error) {
        if (error.responseStatus === 507)
          throw new AssetError(`Not enough space on the server for ${name}.`);
      }
    }

    // Prepares each file, keeps it locally and queues asset.create. Returns the Markdown to
    // insert; the bytes upload after the next sync.
    async function addFiles(files, options) {
      adding++;
      try {
        return await storeFiles(files, options);
      } finally {
        adding--;
      }
    }

    async function storeFiles(files, {compress = true, prepared: ready = null} = {}) {
      const inserted = [];
      const sealer = cipher();
      for (const file of files) {
        const prepared = ready || (await prepareFile(file, {compress}));
        if (maxSize && prepared.blob.size > maxSize)
          throw new AssetError(
            `${prepared.name} is larger than ${formatBytes(maxSize)}, the limit on this server.`,
          );
        await checkRoom(prepared);
        const id = links.newID();
        const meta = {name: prepared.name, mime: prepared.mime, size: prepared.blob.size};
        if (prepared.image)
          Object.assign(meta, {
            w: prepared.width,
            h: prepared.height,
            thumbhash: prepared.thumbhash,
            compressed: prepared.compressed,
          });
        Object.assign(meta, prepared.media);
        // An encrypted vault keeps and sends only the sealed file and metadata.
        const stored = sealer
          ? await sealer.seal(id, prepared.blob, meta)
          : {blob: prepared.blob, meta};
        const record = {
          id,
          blob: stored.blob,
          size: stored.blob.size,
          meta: stored.meta,
          epoch: sealer?.epoch,
          created_at: new Date().toISOString(),
        };
        try {
          // What an earlier database left is deleted before a new file joins it.
          await open();
          await uploads.add(record, meta);
        } catch (error) {
          if (error?.name === 'QuotaExceededError')
            throw new AssetError('Not enough space on this device to add this file.');
          throw error;
        }
        try {
          await queueCreate(id, record.size, stored.meta);
        } catch (error) {
          // Nothing would ever send it.
          await uploads.forget(id).catch(() => {});
          throw error;
        }
        notify([id]);
        inserted.push(
          links.markdownFor({
            id,
            name: meta.name,
            embed: prepared.image || Boolean(prepared.media),
          }),
        );
      }
      // The upload starts once the sync that pushes asset.create completes.
      return inserted;
    }

    function queueCreate(id, size, meta) {
      return queueOperation({
        type: 'asset.create',
        note_id: '__assets__',
        asset: {id, size, meta},
      });
    }

    // Every note shows the name the file has, so a rename changes no note. It works offline: the
    // server and other devices get it with the next sync. The extension stays.
    async function rename(id, name) {
      const {meta} = uploads.get(id) || server.get(id) || {};
      if (!meta || typeof meta !== 'object') throw new AssetError('This file cannot be renamed.');
      if (links.splitName(name).extension !== links.splitName(meta.name).extension)
        throw new AssetError('The extension of a file cannot be changed.');
      const renamed = links.renamed(meta, name);
      const sealer = cipher();
      const stored = sealer ? await sealer.sealMeta(id, renamed) : renamed;
      await queueOperation({
        type: 'asset.rename',
        note_id: '__assets__',
        asset: {id, meta: sealer ? stored : {name}},
      });
      if (server.has(id)) server.set(id, {...server.get(id), meta: renamed});
      if (uploads.has(id)) uploads.get(id).meta = renamed;
      notify([id]);
      // No note is saved with it, which would send it.
      scheduleSync();
      // The copies this device keeps; without them the next listing still brings the name.
      const keep = async (row, store) => row && requestValue(store.put({...row, meta: stored}));
      await Promise.all(
        [UPLOADS, INDEX].map((kept) =>
          records(kept, 'readwrite', async (store) =>
            keep(await requestValue(store.get(id)), store),
          ).catch(() => {}),
        ),
      );
    }

    // Locking forgets what was opened with the vault's keys; files waiting to upload stay.
    function reset() {
      uploads.reset();
      server.clear();
      for (const id of [...thumbURLs.keys()]) dropThumbURL(id);
      thumbTried.clear();
      unknown.clear();
      gone.clear();
      listed = false;
      opened = null;
      sequence = 0;
      notify([]);
    }

    async function clear() {
      reset();
      await erase();
    }

    return {
      addFiles,
      adding: () => adding > 0,
      archived: () => archived,
      cancelUpload: uploads.cancel,
      deleteArchived,
      clear,
      encrypt: uploads.encrypt,
      filesOnlyIn,
      info,
      init,
      details,
      discard: uploads.discard,
      limit: () => maxSize,
      list,
      onServerChange,
      open,
      pauseUpload: uploads.pause,
      read,
      refresh,
      remove,
      rename,
      reset,
      restore,
      resume: uploads.runAnnounced,
      resumeUpload: uploads.resume,
      retryUpload: uploads.tryAgain,
      shown,
      storage: () => storage,
      thumbnail,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      // Redraws every file, after a change to the preference for thumbnails.
      redraw: () => notify([]),
      refuseUpload: uploads.refuse,
      uploadPercent: uploads.percent,
      uploads: () =>
        uploads
          .list()
          .map((entry) =>
            entry.encrypts ? {...entry, meta: server.get(entry.encrypts)?.meta} : entry,
          ),
      verify,
    };
  }

  root.VylkAssets = Object.freeze({
    AssetError,
    create,
    LARGE_ADD_BYTES,
    formatBytes,
    kindOf,
  });
})(typeof window !== 'undefined' ? window : globalThis);
