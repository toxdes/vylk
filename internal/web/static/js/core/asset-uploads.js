(function (root) {
  'use strict';

  const UPLOADS_AT_ONCE = 3;
  // Parts of one file sent straight to the bucket.
  const PARTS_AT_ONCE = 3;
  const IDLE_TIMEOUT_MS = 60_000;
  const RETRY_MS = [2_000, 10_000, 30_000, 120_000];
  // The server has forgotten an upload long before this.
  const CANCELLED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const NO_ROOM = 'Not enough space on the server';
  // What goes to the server in one request. The SHA-256 of all of it is sent along, so it is in
  // memory at once.
  const PIECE_BYTES = 16 * 1024 * 1024;
  const ENCRYPTS = 'encrypt:';

  // Thrown out of a transfer that a pause or a cancel ended.
  const STOPPED = Symbol('stopped');

  // An entry that encrypts a stored file names it in its ID.
  const encryptsFile = (id) => (id.startsWith(ENCRYPTS) ? id.slice(ENCRYPTS.length) : '');
  const percentOf = ({sent, size}) => Math.round((sent / (size || 1)) * 100);

  // The files this device has not sent yet. Their records stay in IndexedDB until the server
  // has the bytes, so a reload or a closed browser only interrupts them. One tab sends at a
  // time; every tab shows the same files and can pause, resume or cancel them.
  function create({
    window,
    // Runs a function over the object store of records.
    records,
    openMeta,
    // The encrypted form of a record from before encryption, or null when it needs none.
    seal,
    request,
    extraHeaders,
    // Whether this browser can send files straight to the server's bucket.
    bucket,
    // Whether the server has announced this file.
    known,
    // Makes and commits the encrypted copies of stored files.
    encryption,
    notify,
    // Runs before the local copy of a file goes, once the server has all of it.
    onSent,
    // Runs once the server has let a cancelled file go.
    onCancelled,
    // Reports an upload that can never finish.
    onError,
    // Tells the server of a file again.
    announce,
    // Starts an upload again that the server gave up on. False when its file was deleted.
    restart,
    // Takes back a file the server has not heard of yet. False when it may have.
    withdraw,
    channel,
    XMLHttpRequest,
  }) {
    const {requestValue} = root.VylkIndexedDB;
    const entries = new Map();
    // Cancelled files whose rows the server may still hold.
    const cancelled = new Set();
    let sentBefore = 0;
    let working = 0;
    let stop = '';
    let settle = () => {};
    let session = null;
    let retry = 0;
    let retryTimer = null;

    const read = (id) => records('readonly', (store) => requestValue(store.get(id)));
    const erase = (id) => records('readwrite', (store) => requestValue(store.delete(id)));
    const tell = (message) => channel?.postMessage(message);

    // Writes only what changed: another tab may have written the rest.
    function change(id, values) {
      return records('readwrite', async (store) => {
        const record = await requestValue(store.get(id));
        return record && requestValue(store.put({...record, ...values}));
      });
    }

    function enter(record, meta, more) {
      entries.set(record.id, {
        id: record.id,
        encrypts: encryptsFile(record.id),
        meta,
        size: record.size,
        paused: Boolean(record.paused),
        // The server took no file like this; only the person sends it again.
        refused: Boolean(record.refused),
        sent: 0,
        // The encrypted copy's own ID.
        copy: '',
        percent: 0,
        error: record.refused || '',
        direct: false,
        ...more,
      });
    }

    async function add(record, meta) {
      await records('readwrite', (store) => requestValue(store.put(record)));
      cancelled.delete(record.id);
      enter(record, meta, {fresh: true});
      tell({type: 'changed'});
    }

    // Encrypts files the server already has. No byte of them is kept on this device.
    async function encrypt(ids) {
      const added = [];
      for (const file of ids) {
        const id = ENCRYPTS + file;
        const size = encryption.sizeOf(file);
        if (size === null || entries.has(id)) continue;
        await add({id, size, created_at: new Date().toISOString()});
        added.push(id, file);
      }
      notify(added);
      run();
    }

    // Encrypts a record from before encryption, once: another tab may be sending it already.
    async function sealed(record) {
      const form = record?.blob && (await seal(record));
      if (!form) return record;
      return records('readwrite', async (store) => {
        const now = await requestValue(store.get(record.id));
        if (!now?.blob || now.epoch) return now;
        const next = {...now, ...form};
        await requestValue(store.put(next));
        return next;
      });
    }

    // Takes over what the records say: at the start, and when another tab changed them.
    async function load() {
      const saved = await records('readonly', (store) => requestValue(store.getAll()));
      const changed = new Set();
      const kept = new Set();
      for (const found of saved) {
        // Without room for the encrypted form, sending the file tries again.
        const record = (await sealed(found).catch(() => null)) || found;
        const {id} = record;
        if (record.cancelled) {
          const age = Date.now() - Date.parse(record.created_at);
          if (!record.stored && age > CANCELLED_TTL_MS) await erase(id);
          else if (!cancelled.has(id)) {
            cancelled.add(id);
            changed.add(id);
          }
          continue;
        }
        kept.add(id);
        const entry = entries.get(id);
        if (!entry) enter(record, record.meta && (await openMeta(id, record.meta, record.epoch)));
        else if (
          entry.paused === Boolean(record.paused) &&
          entry.refused === Boolean(record.refused)
        )
          continue;
        else {
          if (entry.refused !== Boolean(record.refused)) entry.error = record.refused || '';
          entry.refused = Boolean(record.refused);
          entry.paused = Boolean(record.paused);
          if (entry.paused) entry.controller?.abort(STOPPED);
        }
        changed.add(id);
      }
      for (const [id, entry] of entries)
        if (!kept.has(id)) {
          if (cancelled.has(id)) entry.controller?.abort(STOPPED);
          // This tab is still busy with a file it finishes itself.
          else if (entry.active) continue;
          entries.delete(id);
          changed.add(id);
        }
      if (changed.size) notify([...changed]);
    }

    channel?.addEventListener('message', ({data}) => {
      if (data?.type === 'changed') void load().then(() => run());
      else if (data?.type === 'retry') tryAgain(data.id);
      else if (data?.type === 'announced') runAnnounced();
      else if (data?.type === 'progress') {
        const entry = entries.get(data.id);
        if (!entry || entry.active) return;
        const {sent, error, direct} = data;
        Object.assign(entry, {sent, error, direct, elsewhere: data.active});
        entry.percent = percentOf(entry);
        notify([data.id], {progress: true});
      }
    });

    function report(entry, options) {
      const {id, sent, active, error, direct} = entry;
      tell({type: 'progress', id, sent, active, error, direct});
      notify([id], options);
    }

    // Whether the file's bytes reach the bucket without passing through the server.
    function setDirect(entry, direct) {
      if (entry.direct === direct) return;
      entry.direct = direct;
      report(entry, {progress: true});
    }

    function showProgress(entry, sent) {
      entry.sent = Math.min(sent, entry.size);
      const percent = percentOf(entry);
      const recovered = Boolean(entry.error);
      entry.error = '';
      if (percent === entry.percent && !recovered) return;
      entry.percent = percent;
      report(entry, {progress: true});
    }

    function run() {
      dropCancelled();
      if (session) {
        // Takes in a file added or resumed while others are on their way.
        fill();
        return;
      }
      if (!next()) return;
      const locks = window.navigator?.locks;
      session = (
        locks
          ? locks.request('vylk-asset-upload', {ifAvailable: true}, (lock) => lock && sendAll())
          : sendAll()
      )
        .catch(() => scheduleRetry())
        .finally(() => (session = null));
    }

    // A sync has told the server of new files, here or in another tab.
    function runAnnounced() {
      for (const entry of entries.values()) entry.unannounced = false;
      run();
    }

    function next() {
      const now = Date.now();
      // One file is encrypted at a time, which bounds the memory it takes.
      const encrypting = [...entries.values()].some((entry) => entry.active && entry.encrypts);
      for (const entry of entries.values())
        if (
          !entry.active &&
          !entry.paused &&
          !entry.refused &&
          !entry.unannounced &&
          !(entry.retryAt > now) &&
          !(encrypting && entry.encrypts)
        )
          return entry;
      return null;
    }

    function sendAll() {
      stop = '';
      for (const entry of entries.values()) entry.elsewhere = false;
      window.clearTimeout(retryTimer);
      retryTimer = null;
      return new Promise((resolve) => {
        settle = () => {
          if (!stop) retry = 0;
          const waits = [...entries.values()].map(({retryAt}) => retryAt - Date.now());
          const soonest = Math.min(...waits.filter((wait) => wait > 0));
          if (stop) scheduleRetry();
          else if (Number.isFinite(soonest)) scheduleRetry(soonest);
          resolve();
        };
        fill();
      });
    }

    // A few files at a time, so small ones do not each wait for the network in turn.
    function fill() {
      while (!stop && working < UPLOADS_AT_ONCE) {
        const entry = next();
        if (!entry) break;
        working++;
        entry.active = true;
        entry.controller = new AbortController();
        report(entry, {progress: true});
        const {signal} = entry.controller;
        void sendOne(entry)
          .catch(() => (signal.aborted ? 'done' : 'retry'))
          .then((outcome) => {
            working--;
            entry.active = false;
            entry.controller = null;
            if (entries.has(entry.id)) report(entry);
            // 'wait': the server has not seen asset.create yet. The next sync resumes this file,
            // and the others go on.
            if (outcome === 'wait') entry.unannounced = true;
            else if (outcome === 'retry') stop = outcome;
            fill();
          });
      }
      if (!working) settle();
    }

    function scheduleRetry(delay = RETRY_MS[Math.min(retry++, RETRY_MS.length - 1)]) {
      if (retryTimer) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        for (const entry of entries.values()) entry.retryAt = 0;
        run();
      }, delay);
    }

    async function sendOne(entry) {
      const {id} = entry;
      const record = await sealed(await read(id));
      if (!record?.blob && !(record && entry.encrypts)) {
        entries.delete(id);
        notify([id]);
        return 'done';
      }
      if (entry.encrypts) {
        const outcome = await startCopy(entry);
        if (outcome !== 'send') return outcome;
      } else {
        entry.size = record.size;
      }
      // The server holds none of a file added on this page until its first upload starts.
      let offset = entry.fresh && !entry.encrypts && known(id) ? 0 : undefined;
      entry.fresh = false;
      // The server takes a file in with its last piece, so an empty file sends one as well.
      let sends = !entry.size;
      for (;;) {
        if (offset === undefined) {
          const head = await sendTo(entry, 'HEAD');
          if (head.status === 404) return missing(entry);
          if (head.status === 410) return giveUp(entry);
          if (head.status !== 200) return 'retry';
          offset = Number(head.offset);
        }
        if (offset >= entry.size && !sends) return finish(entry, record);
        if (entry.size && !offset && (await bucket.takesUploads())) {
          const outcome = await sendParts(entry, record);
          if (outcome !== 'server') return outcome;
        }
        setDirect(entry, false);
        const from = offset;
        const end = Math.min(offset + PIECE_BYTES, entry.size);
        const body = await bytesOf(entry, record, offset, end);
        const result = await sendTo(entry, 'PATCH', offset, body, (bytes) =>
          showProgress(entry, from + bytes),
        );
        if (
          result.status === 204 ||
          (result.status === 409 && result.code === 'upload_offset_mismatch')
        ) {
          offset = Number(result.offset);
          sends = false;
          continue;
        }
        if (result.status === 404) return missing(entry);
        if (result.status === 410) return giveUp(entry);
        // The server expects another file, so this device keeps the only copy of this one.
        if (result.status === 413) {
          await refuse(id, 'This upload cannot be completed');
          return 'done';
        }
        if (result.status !== 507) return 'retry';
        // Room may come back, and other files may fit or have another way.
        bucket.checkAgain();
        return fail(entry, NO_ROOM);
      }
    }

    // Shows what went wrong and tries this file again later, while others go on.
    function fail(entry, error) {
      entry.tries = (entry.tries || 0) + 1;
      entry.error = error;
      entry.retryAt = Date.now() + RETRY_MS[Math.min(entry.tries, RETRY_MS.length - 1)];
      return 'done';
    }

    // Gets the encrypted copy to send: the one that was started before, here or on another
    // device, or a new one.
    async function startCopy(entry) {
      const {status, body} = await transfer(entry, 'POST', `/api/assets/${entry.encrypts}/copy`, {
        headers: extraHeaders(),
      });
      // The file is gone, or another device has encrypted it.
      if (status === 404 || body.code === 'asset_already_encrypted') {
        await forget(entry.id);
        return 'done';
      }
      if (status !== 200 || body.size !== entry.size) return 'retry';
      entry.copy = body.id;
      return 'send';
    }

    async function bytesOf(entry, record, start, end) {
      if (entry.encrypts)
        return encryption.part(entry.encrypts, start, end, entry.controller.signal);
      return new Uint8Array(await record.blob.slice(start, end).arrayBuffer());
    }

    // The server has not seen a new file's asset.create yet. A copy that is gone starts again.
    const missing = (entry) => (entry.encrypts ? 'retry' : 'wait');

    async function finish(entry, record) {
      if (entry.encrypts) {
        showProgress(entry, entry.size);
        await encryption.commit(entry.encrypts, entry.copy);
      } else await onSent(entry.id, record);
      sentBefore += entry.size;
      await forget(entry.id);
      return 'done';
    }

    // Lets go of the local copy of a file the server has.
    async function forget(id) {
      if (!entries.delete(id)) return;
      if (![...entries.values()].some((entry) => !entry.paused)) sentBefore = 0;
      const erased = erase(id);
      notify([id]);
      await erased;
      tell({type: 'changed'});
    }

    // The server gave up on the upload, while this device was signed out or away for a week.
    // The file goes only when it was deleted.
    async function giveUp(entry) {
      if (entry.encrypts) return 'retry';
      if (await restart(entry.id, await read(entry.id))) return 'wait';
      await forget(entry.id);
      onError('This upload cannot be completed.');
      return 'done';
    }

    // Sends a file straight to the server's bucket. The server names the parts still missing
    // until there are none. 'server' means the bucket cannot be reached from here. The bucket
    // refuses a part that is not the one its URL was signed for.
    async function sendParts(entry, record) {
      const path = `/api/assets/${entry.copy || entry.id}/parts`;
      for (let before = -1; ;) {
        const answer = await transfer(entry, 'POST', path, {headers: extraHeaders()});
        if (answer.status === 404) return missing(entry);
        if (answer.status === 410) return giveUp(entry);
        if (answer.body.code === 'upload_through_server') return 'server';
        if (answer.status !== 200) return 'retry';
        const {stored, parts} = answer.body;
        if (!parts.length) return finish(entry, record);
        // Parts that arrived but do not count would otherwise be sent forever.
        if (stored <= before) return 'retry';
        before = stored;
        const sent = new Map();
        const left = [...parts];
        let failed = false;
        let unread = null;
        // Set when something other than the way to the bucket went wrong.
        let again = false;
        const nextPart = async () => {
          for (let part; !failed && (part = left.shift());) {
            const {start, end} = part;
            let body;
            try {
              body = await bytesOf(entry, record, start, end);
            } catch (error) {
              unread = error;
              failed = true;
              return;
            }
            const signed = await transfer(entry, 'POST', `${path}/sign`, {
              headers: {...extraHeaders(), 'Content-Type': 'application/json'},
              body: JSON.stringify({start, sha256: await root.VylkSHA256.hex(body)}),
            });
            if (signed.status !== 200) {
              failed = again = true;
              return;
            }
            const {url, headers} = signed.body;
            const {status} = await transfer(entry, 'PUT', url, {
              headers,
              body,
              onProgress: (bytes) => {
                setDirect(entry, true);
                sent.set(start, bytes);
                showProgress(
                  entry,
                  [...sent.values()].reduce((sum, value) => sum + value, stored),
                );
              },
            });
            if (status === 200) sent.set(start, end - start);
            else {
              sent.delete(start);
              failed = true;
              // It arrived damaged.
              if (status === 400) again = true;
            }
          }
        };
        await Promise.all(Array.from({length: PARTS_AT_ONCE}, nextPart));
        if (!failed) continue;
        // Not the bucket's fault: the file could not be read.
        if (unread) throw unread;
        if (again || stored || sent.size) return 'retry';
        bucket.refused();
        return 'server';
      }
    }

    async function sendTo(entry, method, offset = 0, body = null, onProgress) {
      const headers = {...extraHeaders()};
      if (method === 'PATCH') {
        headers['Upload-Offset'] = String(offset);
        headers['Upload-SHA256'] = await root.VylkSHA256.hex(body);
        headers['Content-Type'] = 'application/offset+octet-stream';
      }
      const result = await transfer(entry, method, `/api/assets/${entry.copy || entry.id}/upload`, {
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
    function transfer(
      {controller: {signal}},
      method,
      url,
      {headers = {}, body = null, onProgress = () => {}},
    ) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return void reject(STOPPED);
        const xhr = new XMLHttpRequest();
        let timer = null;
        const idle = () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => xhr.abort(), IDLE_TIMEOUT_MS);
        };
        const halt = () => {
          window.clearTimeout(timer);
          reject(STOPPED);
          xhr.abort();
        };
        const finish = (status) => {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', halt);
          let answer = {};
          try {
            answer = JSON.parse(xhr.responseText || '{}');
          } catch (_) {}
          resolve({status, body: answer, header: (name) => xhr.getResponseHeader(name)});
        };
        signal.addEventListener('abort', halt);
        xhr.open(method, url);
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
        if (body) {
          xhr.upload.onprogress = (event) => {
            if (signal.aborted) return;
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

    async function setPaused(id, paused) {
      const entry = entries.get(id);
      if (!entry || entry.paused === paused) return;
      entry.paused = paused;
      if (paused) entry.controller?.abort(STOPPED);
      notify([id]);
      await change(id, {paused});
      tell({type: 'changed'});
      if (!paused) run();
    }

    // Keeps a file whose asset.create the server refused, with the reason.
    async function refuse(id, reason) {
      const entry = entries.get(id);
      if (entry) Object.assign(entry, {refused: true, error: reason});
      await change(id, {refused: reason});
      notify([id]);
      tell({type: 'changed'});
    }

    async function sendAgain(entry) {
      const {id} = entry;
      Object.assign(entry, {refused: false, error: ''});
      notify([id]);
      await change(id, {refused: ''});
      tell({type: 'changed'});
      await announce(await read(id));
    }

    function tryAgain(id) {
      const entry = entries.get(id);
      if (!entry) return;
      entry.retryAt = 0;
      run();
    }

    // The note keeps its link. The bytes go at once, and the server's row when it answers. A
    // file whose encryption is cancelled stays as it was.
    async function cancel(id) {
      if (!entries.has(id)) return;
      await discard([id]);
      dropCancelled();
    }

    // Deletes files with the note that used them: this device's copies now, and what the server
    // has with the next sync. It keeps a file that a note still uses.
    async function discard(ids) {
      const marked = ids.filter((id) => entries.has(id) || known(id));
      const created_at = new Date().toISOString();
      for (const id of marked) {
        entries.get(id)?.controller?.abort(STOPPED);
        // The row can outlive the bytes here, so a finished file stays marked until it is gone.
        const stored = !entries.has(id);
        entries.delete(id);
        cancelled.add(id);
        await records('readwrite', (store) =>
          requestValue(store.put({id, cancelled: true, stored, created_at})),
        );
        if (stored || encryptsFile(id) || known(id) || !(await withdraw(id))) continue;
        onCancelled(id);
        await dropped(id);
      }
      notify(marked);
      tell({type: 'changed'});
    }

    // A file added offline has no row to delete until the server announces it.
    function dropCancelled() {
      for (const id of cancelled) if (encryptsFile(id) || known(id)) void drop(id);
    }

    async function drop(id) {
      if (!cancelled.has(id)) return;
      try {
        const encrypts = encryptsFile(id);
        if (encrypts) {
          await encryption.discard(encrypts);
          return void (await dropped(id));
        }
        await request(`/api/assets/${id}`, {method: 'DELETE'});
      } catch (error) {
        // The request this tab ended may still hold the file on the server.
        if (error.code === 'upload_in_progress')
          return void window.setTimeout(() => void drop(id), RETRY_MS[0]);
        // It finished first, and a note uses it: it stays.
        if (error.code === 'asset_in_use') return void (await dropped(id));
        if (error.code !== 'asset_not_found') return;
      }
      onCancelled(id);
      await dropped(id);
    }

    async function dropped(id) {
      if (!cancelled.delete(id)) return;
      await erase(id);
      notify([id]);
    }

    function stateOf({paused, error, active, elsewhere}) {
      if (paused) return 'paused';
      if (error) return 'failed';
      return active || elsewhere ? 'sending' : 'waiting';
    }

    // The files on their way, in the order they were added.
    function list() {
      return [...entries.values()].map((entry) => {
        const {id, encrypts, meta, size, sent, error, direct} = entry;
        const state = stateOf(entry);
        return {id, encrypts, meta, size, sent, error, direct, state};
      });
    }

    // How much of the files that are not paused is sent, with those that went before them.
    function percent() {
      const moving = [...entries.values()].filter((entry) => !entry.paused);
      const sum = (key) => moving.reduce((bytes, entry) => bytes + entry[key], sentBefore);
      return Math.floor((sum('sent') / (sum('size') || 1)) * 100);
    }

    // Locking forgets what was opened with the vault's keys; the files themselves stay.
    function reset() {
      window.clearTimeout(retryTimer);
      retryTimer = null;
      for (const entry of entries.values()) entry.controller?.abort(STOPPED);
      entries.clear();
      cancelled.clear();
      sentBefore = 0;
    }

    return {
      add,
      cancel,
      cancelled: (id) => cancelled.has(id),
      dropCancelled,
      discard,
      dropped,
      encrypt,
      encrypting: (file) => entries.has(ENCRYPTS + file),
      forget,
      get: (id) => entries.get(id),
      has: (id) => entries.has(id),
      // The new files on their way.
      ids: () => [...entries.values()].filter((entry) => !entry.encrypts).map(({id}) => id),
      list,
      load,
      pause: (id) => setPaused(id, true),
      percent,
      read,
      refuse,
      reset,
      resume: (id) => setPaused(id, false),
      run,
      runAnnounced() {
        tell({type: 'announced'});
        runAnnounced();
      },
      tryAgain(id) {
        const entry = entries.get(id);
        if (entry?.refused) return sendAgain(entry);
        tell({type: 'retry', id});
        return tryAgain(id);
      },
    };
  }

  root.VylkAssetUploads = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
