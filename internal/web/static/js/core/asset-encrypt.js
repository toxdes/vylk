(function (root) {
  'use strict';

  const IDLE_TIMEOUT_MS = 60_000;

  // Encrypts files from before encryption was turned on, one part at a time: a part is read
  // from the stored file, sealed, and sent as part of an encrypted copy. Once complete, the
  // copy is read back and checked, and takes the file's place.
  function create({window, fetchFile, extraHeaders, request, cipher, file, refresh}) {
    // Reads bytes `start` to `end` (not included) of a stored file that is `total` bytes long.
    async function readStored(id, {start, end}, total, signal) {
      const bytes = new Uint8Array(end - start);
      if (!bytes.length) return bytes;
      signal.throwIfAborted();
      const controller = new AbortController();
      const halt = () => controller.abort();
      let timer = null;
      const idle = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(halt, IDLE_TIMEOUT_MS);
      };
      signal.addEventListener('abort', halt);
      try {
        idle();
        const response = await fetchFile(`/api/assets/${id}`, {
          credentials: 'same-origin',
          headers: {...extraHeaders(), Range: `bytes=${start}-${end - 1}`},
          signal: controller.signal,
        });
        // Another length means that another device has already encrypted the file.
        const range = `bytes ${start}-${end - 1}/${total}`;
        if (response.status !== 206 || response.headers.get('Content-Range') !== range)
          throw new Error(`could not read file: HTTP ${response.status}`);
        const reader = response.body.getReader();
        let at = 0;
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          idle();
          bytes.set(value, at);
          at += value.length;
        }
        if (at !== bytes.length) throw new Error('the file ended early');
        return bytes;
      } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', halt);
      }
    }

    // The bytes of the encrypted copy from `start` to `end`.
    function part(id, start, end, signal) {
      const {size} = file(id).meta;
      return cipher().sealPart(id, size, {start, end}, (span) =>
        readStored(id, span, size, signal),
      );
    }

    // Reads the next part of the stored copy and returns where it ends, or null when the part
    // does not open.
    async function check(id, copy, start, signal) {
      const {size} = file(id).meta;
      const {sealedSize, storedPart, checkPart} = cipher();
      const span = storedPart(size, start);
      const bytes = await readStored(copy, span, sealedSize(size), signal);
      try {
        await checkPart(id, size, start, bytes);
      } catch (_) {
        return null;
      }
      return span.end;
    }

    // Puts the checked copy in the file's place. A file that was renamed or linked meanwhile
    // is read again first, so its new name stays.
    async function commit(id, copy) {
      for (let tries = 0; ; tries++) {
        const row = file(id);
        if (!row) return;
        const {plain, ...meta} = row.meta;
        try {
          await request(`/api/assets/${id}/copy/commit`, {
            method: 'POST',
            body: JSON.stringify({
              copy,
              meta: await cipher().sealMeta(id, meta),
              sequence: row.sequence,
            }),
          });
          break;
        } catch (error) {
          if (error.code === 'asset_already_encrypted') break;
          if (error.code !== 'asset_changed' || tries === 4) throw error;
          await refresh();
        }
      }
      await refresh().catch(() => {});
    }

    const discard = (id) => request(`/api/assets/${id}/copy`, {method: 'DELETE'});

    // The size of a file's encrypted copy, or null when it needs none.
    const sizeOf = (id) => (file(id) ? cipher().sealedSize(file(id).meta.size) : null);

    return {check, commit, discard, part, sizeOf};
  }

  root.VylkAssetEncrypt = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
