(function (root) {
  'use strict';

  const UPLOADS_AT_ONCE = 3;
  // Parts of one file sent straight to the bucket.
  const PARTS_AT_ONCE = 3;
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
  const IDLE_TIMEOUT_MS = 60_000;
  // Thumbnails kept ready to show; the Files table draws at most 122 rows.
  const MAX_THUMBS = 300;
  const RETRY_MS = [2_000, 10_000, 30_000, 120_000];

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

  // Other devices fetch a larger image only when asked to, to show it or make its thumbnail.
  const LARGE_BYTES = 2 * 1024 * 1024;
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
  }) {
    const {requestValue} = root.VylkIndexedDB;
    const links = root.VylkAssetLinks;
    const fetchFile = root.VylkAssetFetch.create(fetch);
    let database = null;
    let sequence = 0;
    let following = null;
    let behind = false;
    // From the last listing: the server's per-file limit, where it keeps files, the size over
    // which they go straight to its bucket, and the files a vault reset left.
    let maxSize = 0;
    let storage = '';
    let directOver = Infinity;
    let archived = null;
    // Server rows by ID, and this device's files that are not ready yet.
    const server = new Map();
    const local = new Map();
    // Files this page is uploading right now.
    const sending = new Set();
    const listeners = new Set();
    let uploading = null;
    // Set once the bucket could not be reached from here, so the next files skip the wait.
    let bucketBlocked = false;
    let retry = 0;
    let retryTimer = null;
    // Object URLs of the thumbnails shown last, by ID, and images this page already tried to make one for.
    const thumbURLs = new Map();
    const thumbTried = new Set();
    let backfilling = null;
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

    const uploads = (mode, work) => records(UPLOADS, mode, work);

    // The index this device saved. Losing it costs one full listing, so one from before
    // encryption, or from an earlier key, is not read.
    async function loadIndex() {
      const saved = await records(INDEX, 'readonly', (store) => requestValue(store.getAll()));
      const state = saved.find((row) => row.id === INDEX_STATE);
      if (!state || state.epoch !== (cipher()?.epoch ?? 0)) return;
      const rows = saved.filter((row) => row.id !== INDEX_STATE);
      const metas = await Promise.all(rows.map((row) => openMeta(row.id, row.meta, row.epoch)));
      rows.forEach((row, index) => server.set(row.id, {...row, meta: metas[index]}));
      sequence = state.sequence;
      notify(rows.map((row) => row.id));
    }

    async function saveIndex(page, fresh) {
      await records(INDEX, 'readwrite', (store) => {
        if (fresh) store.clear();
        for (const row of page.assets || []) store.put(row);
        for (const id of page.deleted || []) store.delete(id);
        const epoch = cipher()?.epoch ?? 0;
        return requestValue(store.put({id: INDEX_STATE, sequence, epoch}));
      });
    }

    // `progress` marks a change that is only how much of an upload has been sent.
    function notify(ids, {progress = false} = {}) {
      for (const listener of listeners) listener(ids, {progress});
    }

    // What a renderer needs: null when the ID is unknown, which renders as a plain image.
    // A `gone` file has no bytes left; one with `deleteAfter` can be restored until then.
    function info(id) {
      const pending = local.get(id);
      if (pending) return {...pending, state: 'ready', local: true};
      const row = server.get(id);
      if (row?.state === 'deleting' || (!row && gone.has(id)))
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
        thumb: Boolean(row.thumb),
        createdAt: row.created_at || '',
        deleteAfter: row.delete_after || '',
        local: false,
      };
    }

    // Finds out whether an unknown ID a note links still exists. The first listing answers
    // for IDs asked about before it.
    function verify(id) {
      if (unknown.has(id) || gone.has(id) || server.has(id) || local.has(id)) return;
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
        if (!server.has(id) && !local.has(id)) {
          if (await uploads('readonly', (store) => requestValue(store.get(id)))) continue;
          gone.add(id);
          lost.push(id);
        }
        unknown.delete(id);
      }
      if (lost.length) notify(lost);
    }

    // Sealed metadata opens with the vault's keys; a file it cannot open shows by name only.
    async function openMeta(id, meta, epoch) {
      if (!epoch) return meta;
      try {
        return (await cipher()?.openMeta(id, meta, epoch)) ?? null;
      } catch (_) {
        return null;
      }
    }

    // The files a note links that no other note uses, for "also delete its files".
    function filesOnlyIn(noteID, content) {
      let count = 0;
      let bytes = 0;
      let shared = 0;
      for (const id of new Set(links.assetIDsIn(content))) {
        const row = server.get(id);
        const pending = local.get(id);
        if (!row && !pending) continue;
        if (row?.notes?.some((note) => note !== noteID)) {
          shared++;
          continue;
        }
        count++;
        bytes += pending?.meta?.size ?? row?.meta?.size ?? row?.size ?? 0;
      }
      return {count, bytes, shared};
    }

    // Every file this account keeps, for Files in Preferences. Files still
    // uploading from this device count as in use by the notes that link them.
    function list() {
      const rows = [];
      for (const id of new Set([...server.keys(), ...local.keys()])) {
        const row = server.get(id);
        const pending = local.get(id);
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
          thumb: Boolean(row?.thumb),
          notes: row?.notes || [],
          compressed: Boolean(meta?.compressed),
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

    async function init() {
      const pending = await uploads('readonly', (store) => requestValue(store.getAll()));
      for (const record of pending)
        local.set(record.id, {
          id: record.id,
          meta: await openMeta(record.id, record.meta, record.epoch),
          size: record.size,
          percent: 0,
        });
      notify(pending.map((record) => record.id));
      await loadIndex().catch(() => {});
      await refresh().catch(() => {});
      resume();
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
      void backfillThumbs();
      return page;
    }

    async function applyPage(page) {
      const changed = [];
      const fresh = !sequence;
      if (fresh) server.clear();
      const rows = await Promise.all(
        (page.assets || []).map(async (row) => ({
          ...row,
          meta: await openMeta(row.id, row.meta, row.epoch),
        })),
      );
      for (const row of rows) {
        if (!row.thumb) dropThumbURL(row.id);
        server.set(row.id, row);
        changed.push(row.id);
        // The server can list a file before this device has seen its own upload finish, which
        // still needs the copy for the preview.
        if (row.state === 'ready' && local.has(row.id) && !sending.has(row.id))
          await forget(row.id);
      }
      for (const id of page.deleted || []) {
        dropThumbURL(id);
        server.delete(id);
        gone.add(id);
        changed.push(id);
      }
      const before = sequence;
      sequence = Number(page.sequence) || 0;
      maxSize = Number(page.max_size) || 0;
      storage = page.storage || '';
      directOver = page.direct_over || Infinity;
      if (JSON.stringify(page.archived || null) !== JSON.stringify(archived)) {
        archived = page.archived || null;
        notify([]);
      }
      if (changed.length) notify(changed);
      if (fresh || changed.length || sequence !== before)
        await saveIndex(page, fresh).catch(() => {});
    }

    // An object URL for the file's thumbnail, or null when it has none or cannot load it.
    function thumbnail(id) {
      const row = server.get(id);
      if (!row?.thumb) return Promise.resolve(null);
      const url =
        thumbURLs.get(id) ||
        loadThumb(id, row.epoch).catch(() => {
          thumbURLs.delete(id);
          return null;
        });
      // Put last, so the first is the one shown longest ago.
      thumbURLs.delete(id);
      thumbURLs.set(id, url);
      if (thumbURLs.size > MAX_THUMBS) dropThumbURL(thumbURLs.keys().next().value);
      return url;
    }

    async function loadThumb(id, epoch) {
      const response = await fetch(`/api/assets/${id}/thumb`, {
        credentials: 'same-origin',
        headers: extraHeaders(),
      });
      if (!response.ok) return null;
      const body = await response.blob();
      const jpeg = epoch ? await cipher().open(id, body, epoch, {thumb: true}) : body;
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
      const record = local.has(id)
        ? await uploads('readonly', (store) => requestValue(store.get(id)))
        : null;
      const row = record || server.get(id);
      if (!row) throw new Error('unknown file');
      const stored = record?.blob || (await storedBytes(id));
      return row.epoch ? cipher().open(id, stored, row.epoch, {size: info(id).meta.size}) : stored;
    }

    function dropThumbURL(id) {
      thumbURLs.get(id)?.then((url) => url && window.URL.revokeObjectURL(url));
      thumbURLs.delete(id);
    }

    // Makes the thumbnail and stores it: an image's from its stored bytes, sealed or plain, and
    // a video's from its URL, which reads only the parts around one frame.
    async function sendThumb(id, meta, epoch, stored) {
      const sealer = epoch ? cipher() : null;
      let thumb;
      if (kindOf(meta) === 'video') thumb = await makeVideoThumb(`/assets/${id}`, meta);
      else {
        const bytes = await stored();
        thumb = await makeThumb(
          sealer ? await sealer.open(id, bytes, epoch, {size: meta.size}) : bytes,
        );
      }
      if (!thumb) return;
      await fetch(`/api/assets/${id}/thumb`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: extraHeaders(),
        body: sealer ? await sealer.sealThumb(id, thumb) : thumb,
      });
    }

    // With thumbnails on, images and videos without one get one, one tab at a time. One that
    // fails waits for the next page load.
    function backfillThumbs() {
      if (backfilling) return backfilling;
      const work = async () => {
        for (const [id, row] of server) {
          if (!thumbnails()) return;
          if (row.state !== 'ready' || row.thumb || !row.meta?.w || local.has(id)) continue;
          if ((row.meta.size ?? row.size) > LARGE_BYTES) continue;
          if (thumbTried.has(id)) continue;
          thumbTried.add(id);
          try {
            await sendThumb(id, {size: row.size, ...row.meta}, row.epoch, () => storedBytes(id));
          } catch (_) {}
        }
      };
      const locks = window.navigator?.locks;
      backfilling = (
        locks
          ? locks.request('vylk-asset-thumbs', {ifAvailable: true}, (lock) => lock && work())
          : work()
      )
        .catch(() => {})
        .finally(() => (backfilling = null));
      return backfilling;
    }

    // The device that uploads an image or a video makes its thumbnail from its own copy.
    async function thumbFromUpload(id, record) {
      const meta = local.get(id)?.meta;
      if (!thumbnails() || !meta?.w || thumbTried.has(id)) return;
      thumbTried.add(id);
      await sendThumb(id, meta, record.epoch, async () => record.blob).catch(() => {});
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

    async function forget(id) {
      local.delete(id);
      await uploads('readwrite', (store) => requestValue(store.delete(id)));
    }

    // Refuses a large file the server has no room for. Offline, the upload finds out later.
    async function checkRoom({name, blob}) {
      if (blob.size <= LARGE_ADD_BYTES) return;
      try {
        await request(`/api/assets/room?size=${blob.size}`);
      } catch (error) {
        if (error.responseStatus === 507)
          throw new AssetError(`Not enough space on the server for ${name}.`);
      }
    }

    // Prepares each file, keeps it locally and queues asset.create. Returns the Markdown to
    // insert; the bytes upload after the next sync.
    async function addFiles(files, {compress = true, prepared: ready = null} = {}) {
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
          await uploads('readwrite', (store) => requestValue(store.put(record)));
        } catch (error) {
          if (error?.name === 'QuotaExceededError')
            throw new AssetError('Not enough space on this device to add this file.');
          throw error;
        }
        local.set(id, {id, meta, size: record.size, percent: 0, fresh: true});
        await queueOperation({
          type: 'asset.create',
          note_id: '__assets__',
          asset: {id, size: record.size, meta: stored.meta},
        });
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

    // Every note shows the name the file has, so a rename changes no note. It works offline: the
    // server and other devices get it with the next sync. The extension stays.
    async function rename(id, name) {
      const {meta} = local.get(id) || server.get(id) || {};
      if (!meta || typeof meta !== 'object') throw new AssetError('This file cannot be renamed.');
      if (links.splitName(name).extension !== links.splitName(meta.name).extension)
        throw new AssetError('The extension of a file cannot be changed.');
      const renamed = {...meta, name};
      const sealer = cipher();
      const stored = sealer ? await sealer.sealMeta(id, renamed) : renamed;
      await queueOperation({
        type: 'asset.rename',
        note_id: '__assets__',
        asset: {id, meta: sealer ? stored : {name}},
      });
      for (const files of [server, local])
        if (files.has(id)) files.set(id, {...files.get(id), meta: renamed});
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

    function resume() {
      if (uploading || !local.size) return;
      window.clearTimeout(retryTimer);
      retryTimer = null;
      // One tab uploads at a time; the others see progress through the server index.
      const locks = window.navigator?.locks;
      uploading = (
        locks
          ? locks.request('vylk-asset-upload', {ifAvailable: true}, (lock) => lock && uploadAll())
          : uploadAll()
      )
        .catch(() => scheduleRetry())
        .finally(() => (uploading = null));
    }

    function scheduleRetry() {
      if (retryTimer) return;
      retryTimer = window.setTimeout(
        () => {
          retryTimer = null;
          resume();
        },
        RETRY_MS[Math.min(retry++, RETRY_MS.length - 1)],
      );
    }

    // A few files at a time, so small ones do not each wait for the network in turn.
    async function uploadAll() {
      const started = new Set();
      let stop = '';
      const next = async () => {
        // A file added meanwhile takes its turn too.
        for (let id; !stop && (id = [...local.keys()].find((key) => !started.has(key)));) {
          started.add(id);
          sending.add(id);
          const outcome = await uploadOne(id).finally(() => sending.delete(id));
          // 'wait': the server has not seen asset.create yet; the next sync resumes.
          if (outcome !== 'done' && stop !== 'retry') stop = outcome;
        }
      };
      await Promise.all(Array.from({length: UPLOADS_AT_ONCE}, next));
      if (stop === 'retry') scheduleRetry();
      else if (!stop) retry = 0;
    }

    async function uploadOne(id) {
      const record = await uploads('readonly', (store) => requestValue(store.get(id)));
      if (!record) {
        local.delete(id);
        return 'done';
      }
      // The server holds none of a file added on this page until its first upload starts.
      let offset;
      const entry = local.get(id);
      if (entry?.fresh && server.get(id)?.state === 'pending') offset = 0;
      if (entry) entry.fresh = false;
      for (;;) {
        const head = offset === undefined ? await send('HEAD', id) : null;
        if (head) {
          if (head.status === 404) return 'wait';
          if (head.status === 410) return drop(id, 'This upload cannot be completed.');
          if (head.status !== 200) return 'retry';
          offset = Number(head.offset);
        }
        if (offset >= record.size) return finished(id, record);
        if (!offset && record.size > directOver && !bucketBlocked) {
          const outcome = await uploadParts(id, record);
          if (outcome !== 'server') return outcome;
        }
        const result = await send('PATCH', id, offset, record.blob.slice(offset), (sent) =>
          showProgress(id, (offset + sent) / record.size),
        );
        if (
          result.status === 204 ||
          (result.status === 409 && result.code === 'upload_offset_mismatch')
        ) {
          offset = Number(result.offset);
          continue;
        }
        if (result.status === 404) return 'wait';
        if (result.status === 410 || result.status === 413)
          return drop(id, 'This upload cannot be completed.');
        if (result.status === 507) {
          bucketBlocked = false;
          onUploadError(
            `Not enough space on the server for ${formatBytes(record.size - offset)}. Vylk will try again.`,
          );
        }
        return 'retry';
      }
    }

    function showProgress(id, share) {
      const entry = local.get(id);
      const percent = Math.round(share * 100);
      if (!entry || percent === entry.percent) return;
      entry.percent = percent;
      notify([id], {progress: true});
    }

    async function finished(id, record) {
      // The bytes are stored, so the page keeps showing what it has instead of the preview.
      await thumbFromUpload(id, record);
      const row = server.get(id);
      if (row?.state === 'pending') server.set(id, {...row, state: 'ready'});
      const forgotten = forget(id);
      notify([id]);
      await forgotten;
      return 'done';
    }

    // Sends a large file straight to the server's bucket. The server names the parts still
    // missing until there are none. 'server' means the bucket cannot be reached from here.
    async function uploadParts(id, record) {
      for (let before = -1; ;) {
        const answer = await transfer('POST', `/api/assets/${id}/parts`, {headers: extraHeaders()});
        if (answer.status === 404) return 'wait';
        if (answer.status === 410) return drop(id, 'This upload cannot be completed.');
        if (answer.body.code === 'upload_through_server') return 'server';
        if (answer.status !== 200) return 'retry';
        const {stored, parts} = answer.body;
        if (!parts.length) return finished(id, record);
        // Parts that arrived but do not count would otherwise be sent forever.
        if (stored <= before) return 'retry';
        before = stored;
        const sent = new Map();
        const left = [...parts];
        let failed = false;
        const next = async () => {
          for (let part; !failed && (part = left.shift());) {
            const {url, start, end} = part;
            const {status} = await transfer('PUT', url, {
              body: record.blob.slice(start, end),
              onProgress: (bytes) => {
                sent.set(start, bytes);
                const arrived = [...sent.values()].reduce((sum, value) => sum + value, stored);
                showProgress(id, arrived / record.size);
              },
            });
            if (status === 200) sent.set(start, end - start);
            else {
              sent.delete(start);
              failed = true;
            }
          }
        };
        await Promise.all(Array.from({length: PARTS_AT_ONCE}, next));
        if (!failed) continue;
        if (stored || sent.size) return 'retry';
        bucketBlocked = true;
        return 'server';
      }
    }

    async function drop(id, message) {
      await forget(id);
      notify([id]);
      onUploadError(message);
      return 'done';
    }

    async function send(method, id, offset = 0, body = null, onProgress) {
      const headers = {...extraHeaders()};
      if (method === 'PATCH') {
        headers['Upload-Offset'] = String(offset);
        headers['Content-Type'] = 'application/offset+octet-stream';
      }
      const result = await transfer(method, `/api/assets/${id}/upload`, {
        headers,
        body,
        onProgress,
      });
      return {
        status: result.status,
        code: result.body.code,
        offset: result.header('Upload-Offset'),
      };
    }

    // XHR, not fetch: it reports upload progress, which resets the idle timer.
    function transfer(method, url, {headers = {}, body = null, onProgress = () => {}}) {
      return new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        let timer = null;
        const idle = () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => xhr.abort(), IDLE_TIMEOUT_MS);
        };
        const finish = (status) => {
          window.clearTimeout(timer);
          let answer = {};
          try {
            answer = JSON.parse(xhr.responseText || '{}');
          } catch (_) {}
          resolve({status, body: answer, header: (name) => xhr.getResponseHeader(name)});
        };
        xhr.open(method, url);
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
        if (body) {
          xhr.upload.onprogress = (event) => {
            idle();
            onProgress(event.loaded);
          };
        }
        xhr.onload = () => finish(xhr.status);
        xhr.onerror = () => finish(0);
        xhr.onabort = () => finish(0);
        idle();
        xhr.send(body);
      });
    }

    // Locking forgets what was opened with the vault's keys; files waiting to upload stay.
    function reset() {
      window.clearTimeout(retryTimer);
      retryTimer = null;
      server.clear();
      local.clear();
      for (const id of [...thumbURLs.keys()]) dropThumbURL(id);
      thumbTried.clear();
      unknown.clear();
      gone.clear();
      listed = false;
      sequence = 0;
      notify([]);
    }

    async function clear() {
      reset();
      database?.close();
      database = null;
      await new Promise((resolve) => {
        const deletion = indexedDB.deleteDatabase(DATABASE);
        deletion.onsuccess = deletion.onerror = deletion.onblocked = () => resolve();
      });
    }

    return {
      addFiles,
      archived: () => archived,
      backfillThumbs,
      deleteArchived,
      clear,
      filesOnlyIn,
      info,
      init,
      limit: () => maxSize,
      list,
      onServerChange,
      read,
      refresh,
      remove,
      rename,
      reset,
      restore,
      resume,
      storage: () => storage,
      thumbnail,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      verify,
    };
  }

  root.VylkAssets = Object.freeze({
    AssetError,
    create,
    LARGE_ADD_BYTES,
    LARGE_BYTES,
    formatBytes,
    kindOf,
  });
})(typeof window !== 'undefined' ? window : globalThis);
