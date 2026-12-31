(function (root) {
  'use strict';

  // Serves /assets/<id> in the service worker. In an encrypted vault the server holds only
  // sealed bytes, so the worker opens them with keys from a remembered vault or an unlocked
  // tab and streams the file out.
  const KEY_WAIT_MS = 2_000;
  const VAULT_HEADERS = {'X-Vylk-Vault-Protocol': '1'};
  // The most one ranged answer carries. A player asks again for the rest, so no answer keeps
  // the worker alive while playback is paused.
  const RANGE_LIMIT = 4 * 1024 * 1024;
  const CHUNK = 1024 * 1024;

  // Opening without a version would create the database; aborting the upgrade leaves it absent.
  function readRecord(indexedDB, name, storeName, key) {
    return new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(name);
      } catch (_) {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => request.transaction.abort();
      request.onerror = () => resolve(null);
      request.onsuccess = () => {
        const database = request.result;
        const done = (value) => {
          database.close();
          resolve(value);
        };
        if (!database.objectStoreNames.contains(storeName)) return done(null);
        const read = database.transaction(storeName).objectStore(storeName).get(key);
        read.onsuccess = () => done(read.result ?? null);
        read.onerror = () => done(null);
      };
    });
  }

  function text(status, message) {
    return new Response(message, {
      status,
      headers: {'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff'},
    });
  }

  // A range of at most RANGE_LIMIT bytes for the server, which knows the file's size.
  function boundedRange(header) {
    const [, start, end] = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(header || '') || [];
    if (!start) return header;
    const last = Number(start) + RANGE_LIMIT - 1;
    return `bytes=${start}-${end ? Math.min(Number(end), last) : last}`;
  }

  // What the saved index says of a file no longer holds.
  const STALE = Symbol('stale');

  const storedLength = ({headers}) =>
    Number(headers.get('Content-Range')?.split('/')[1] ?? headers.get('Content-Length'));

  const isKey = (value) => value?.type === 'secret' && typeof value.algorithm === 'object';

  function create({indexedDB, fetch, clients, origin, setTimeout}) {
    const vault = root.VylkVaultCrypto;
    const policy = root.VylkAssetResponsePolicy;
    // The page finds out whether this browser reaches the server's bucket.
    const fetchFile = root.VylkAssetFetch.create(
      fetch,
      async () => (await readRecord(indexedDB, 'vylk-assets', 'index', '#'))?.bucket === true,
    );
    let keys = null;
    // Counts how often the keys were cleared, so that none being read then are kept.
    let clears = 0;
    const waiters = new Set();

    // Only this origin's pages may hand over or clear keys.
    function receive(data, source) {
      if (source?.type !== 'window' || new URL(source.url).origin !== origin) return;
      if (data?.type === 'vylk-asset-keys-clear') {
        keys = null;
        clears++;
        return;
      }
      if (data?.type !== 'vylk-asset-keys') return;
      const {vaultID, epoch, content, meta} = data;
      if (
        typeof vaultID !== 'string' ||
        !Number.isSafeInteger(epoch) ||
        !isKey(content) ||
        !isKey(meta)
      )
        return;
      keys = {vaultID, epoch, content, meta};
      for (const wake of waiters) wake();
    }

    async function keysFor(vaultID, epoch) {
      const matches = () => keys?.vaultID === vaultID && keys.epoch === epoch;
      if (matches()) return keys;
      const since = clears;
      const saved = await root.VylkRememberedKey.open(
        await readRecord(indexedDB, 'vylk-offline', 'keys', 'root'),
      );
      if (saved?.vaultID === vaultID && saved.epoch === epoch) {
        const read = {vaultID, epoch, ...(await vault.assetKeys(saved.key, vaultID))};
        if (since !== clears) return null;
        keys = read;
        return keys;
      }
      let wake;
      const arrived = new Promise((resolve) => {
        wake = resolve;
        waiters.add(wake);
        setTimeout(resolve, KEY_WAIT_MS);
      });
      for (const client of await clients.matchAll({type: 'window'}))
        client.postMessage({type: 'vylk-asset-keys-request'});
      await arrived;
      waiters.delete(wake);
      return matches() ? keys : null;
    }

    // Answers a request for a file of `size` bytes, or for the part of it a player asked for.
    // `open` gets the span to send, or null for the whole file.
    async function answer(request, meta, size, open) {
      const headers = {...policy.responseHeaders(meta), 'Accept-Ranges': 'bytes'};
      const span = policy.parseRange(request.headers.get('Range'), size);
      if (span === false)
        return new Response(null, {status: 416, headers: {'Content-Range': `bytes */${size}`}});
      if (!span) return new Response(await open(null), {headers});
      const {start} = span;
      // Ends with a chunk of an encrypted file, so that the next request need not open it again.
      const limit = start + RANGE_LIMIT;
      const end = Math.min(span.end, limit - (limit % CHUNK) - 1);
      return new Response(await open({start, end}), {
        status: 206,
        headers: {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(end + 1 - start),
        },
      });
    }

    async function plain(request, id, record) {
      if (record)
        return answer(
          request,
          {mime: record.meta?.mime, name: record.meta?.name},
          record.blob.size,
          (span) => (span ? record.blob.slice(span.start, span.end + 1) : record.blob),
        );
      try {
        const range = boundedRange(request.headers.get('Range'));
        if (!range) return await fetchFile(`/assets/${id}`);
        // Chromium cannot seek in a player's own request passed on; a new response can.
        const {body, status, headers} = await fetchFile(`/assets/${id}`, {headers: {Range: range}});
        return new Response(body, {status, headers});
      } catch (_) {
        return text(503, 'This file is unavailable offline.');
      }
    }

    async function sealed(request, id, {vault_id: vaultID, epoch}, record) {
      // The file index the page saved spares asking for each file, and each part of one.
      const known = record || (await readRecord(indexedDB, 'vylk-assets', 'index', id));
      const saved = record || (known?.state === 'ready' && known.epoch === epoch);
      const result = await openSealed(request, id, vaultID, saved ? known : null, record);
      return result === STALE ? openSealed(request, id, vaultID, null, null) : result;
    }

    async function openSealed(request, id, vaultID, saved, record) {
      let row = saved;
      try {
        if (!row) {
          const response = await fetch(`/api/assets/${id}/meta`, {headers: VAULT_HEADERS});
          if (response.status === 401) return null;
          if (response.status === 404) return text(404, 'This file does not exist.');
          if (!response.ok) return text(502, 'Could not open this file.');
          row = await response.json();
          if (row.state !== 'ready') return text(409, 'This file is not uploaded yet.');
        }
        const found = await keysFor(vaultID, row.epoch);
        if (!found) return null;
        const scope = {vaultID, id, epoch: row.epoch};
        const meta = await vault.openAssetMeta(row.meta, found.meta, scope);
        // A file from before encryption, which its sealed metadata must say too.
        const isPlain = Boolean(row.plain && meta.plain);
        // The stored bytes, or the span of them that holds the chunks to open.
        async function stored(span) {
          if (record)
            return (span ? record.blob.slice(span.start, span.end + 1) : record.blob).stream();
          const response = await fetchFile(`/api/assets/${id}`, {
            headers: span
              ? {...VAULT_HEADERS, Range: `bytes=${span.start}-${span.end}`}
              : VAULT_HEADERS,
          });
          if (response.status !== (span ? 206 : 200)) throw new Error(`HTTP ${response.status}`);
          // Another device has encrypted it since the index was saved.
          if (isPlain && storedLength(response) !== meta.size) {
            void response.body?.cancel();
            throw STALE;
          }
          return response.body;
        }
        return await answer(
          request,
          {mime: meta.mime, name: meta.name},
          meta.size,
          async (span) => {
            if (isPlain) return stored(span);
            if (!span)
              return (await stored(null)).pipeThrough(
                vault.openAssetStream(found.content, scope, meta.size),
              );
            const part = vault.openAssetRange(found.content, scope, meta.size, span);
            return (await stored(part.sealed)).pipeThrough(part.stream);
          },
        );
      } catch (error) {
        if (error === STALE && saved) return STALE;
        return text(503, 'This file is unavailable offline or could not be opened.');
      }
    }

    // The file, an error page, or null when the vault must be unlocked first.
    async function respond(request, id) {
      const [saved, bootstrap] = await Promise.all([
        readRecord(indexedDB, 'vylk-assets', 'uploads', id),
        readRecord(indexedDB, 'vylk-offline', 'keys', 'bootstrap'),
      ]);
      // A cancelled upload leaves a record without its bytes.
      const record = saved?.blob ? saved : null;
      const config = bootstrap?.value;
      const encrypted = record
        ? Boolean(record.epoch)
        : ['encrypted', 'cleaning'].includes(config?.mode);
      if (!encrypted) return plain(request, id, record);
      if (!config?.vault_id) return null;
      return sealed(request, id, config, record);
    }

    return {receive, respond};
  }

  root.VylkAssetReader = Object.freeze({create});
})(globalThis);
