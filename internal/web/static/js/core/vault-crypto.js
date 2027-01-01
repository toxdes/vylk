(function (root) {
  'use strict';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  // A note may start with a byte order mark, which is part of its text.
  const bodyDecoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  // What a new password costs to guess, as in internal/password, and the least accepted of
  // passwords chosen in older versions. vaultSession.unlock raises those.
  const kdf = Object.freeze({algorithm: 'argon2id13', memoryKiB: 64 * 1024, iterations: 3});
  const leastKDF = Object.freeze({memoryKiB: 19 * 1024, iterations: 2});
  const format = 1;
  let bip39Promise;
  let kdfWorker = null;

  function loadBIP39() {
    if (root.VylkBIP39) return Promise.resolve(root.VylkBIP39);
    if (!bip39Promise) {
      bip39Promise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/vendor/bip39.min.js';
        script.onload = () =>
          root.VylkBIP39
            ? resolve(root.VylkBIP39)
            : reject(new Error('Recovery key tools could not be loaded. Try again.'));
        script.onerror = () =>
          reject(new Error('Recovery key tools could not be loaded. Try again.'));
        document.head.append(script);
      }).catch((error) => {
        bip39Promise = undefined;
        throw error;
      });
    }
    return bip39Promise;
  }

  async function createRecoveryKey(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32)
      throw new Error('invalid recovery key entropy');
    const bip39 = await loadBIP39();
    return bip39.entropyToMnemonic(bytes, bip39.wordlist);
  }

  function randomBytes(length) {
    const bytes = new Uint8Array(length);
    root.crypto.getRandomValues(bytes);
    return bytes;
  }

  function toBase64(bytes) {
    if (typeof bytes.toBase64 === 'function')
      return bytes.toBase64({alphabet: 'base64url', omitPadding: true});
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 32766) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 32766))));
    }
    return chunks.join('').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function fromBase64(value) {
    if (typeof value === 'string' && typeof Uint8Array.fromBase64 === 'function') {
      const bytes = Uint8Array.fromBase64(value, {alphabet: 'base64url'});
      // It skips spaces and accepts padding, which leave fewer bytes than the length promises.
      if (value.length % 4 !== 1 && bytes.length === Math.floor((value.length * 3) / 4))
        return bytes;
    }
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value))
      throw new Error('invalid base64url value');
    const padded = value.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    return Uint8Array.from(bytes, (character) => character.charCodeAt(0));
  }

  // Loads the worker that turns a password into a key while the password is being typed.
  function prepareKDF() {
    if (kdfWorker) return;
    kdfWorker = new Worker('/js/core/vault-kdf-worker.js', {type: 'module'});
    // One that could not load would never answer; the next use starts another.
    kdfWorker.onerror = () => {
      kdfWorker = null;
    };
  }

  function releaseKDF() {
    kdfWorker?.terminate();
    kdfWorker = null;
  }

  async function deriveMaster(passphrase, salt, params = kdf, passwordID = null) {
    if (
      params.algorithm !== 'argon2id13' ||
      params.memoryKiB < leastKDF.memoryKiB ||
      params.memoryKiB > 256 * 1024 ||
      params.iterations < leastKDF.iterations ||
      params.iterations > 10 ||
      fromBase64(salt).length !== 16 ||
      (passwordID && fromBase64(passwordID).length !== 16)
    ) {
      throw new Error('unsupported or weak vault KDF parameters');
    }
    prepareKDF();
    const worker = kdfWorker;
    kdfWorker = null;
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = ({data}) =>
          data.error ? reject(new Error(data.error)) : resolve(new Uint8Array(data.key));
        worker.onerror = (event) =>
          reject(new Error(event.message || 'key derivation worker failed'));
        worker.postMessage({
          id: 1,
          passphrase,
          salt: fromBase64(salt),
          memoryKiB: params.memoryKiB,
          iterations: params.iterations,
          passwordID: passwordID && fromBase64(passwordID),
        });
      });
    } finally {
      worker.terminate();
    }
  }

  async function importRoot(bytes) {
    if (bytes.length !== 32) throw new Error('invalid vault key length');
    return root.crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey', 'deriveBits']);
  }

  async function deriveBytes(rootKey, vaultID, label) {
    return new Uint8Array(
      await root.crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: fromBase64(vaultID),
          info: encoder.encode(`vylk/v1/${label}`),
        },
        rootKey,
        256,
      ),
    );
  }

  async function aesKey(rootKey, vaultID, label) {
    return root.crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: fromBase64(vaultID),
        info: encoder.encode(`vylk/v1/${label}`),
      },
      rootKey,
      {name: 'AES-GCM', length: 256},
      false,
      ['encrypt', 'decrypt'],
    );
  }

  async function encrypt(key, plain, context) {
    const nonce = randomBytes(12);
    const ciphertext = await root.crypto.subtle.encrypt(
      {name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(JSON.stringify(context))},
      key,
      plain,
    );
    return {v: format, nonce: toBase64(nonce), ciphertext: toBase64(new Uint8Array(ciphertext))};
  }

  async function decrypt(key, envelope, context) {
    const nonce = envelope?.v === format ? fromBase64(envelope.nonce) : null;
    if (nonce?.length !== 12) throw new Error('unsupported or corrupt encrypted note');
    try {
      return new Uint8Array(
        await root.crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: nonce,
            additionalData: encoder.encode(JSON.stringify(context)),
          },
          key,
          fromBase64(envelope.ciphertext),
        ),
      );
    } catch (cause) {
      throw new Error('encrypted data failed authentication', {cause});
    }
  }

  function noteContext(vaultID, noteID, field, epoch) {
    return ['vylk', format, vaultID, noteID, field, epoch];
  }

  async function noteKeys(rootKey, vaultID) {
    const [summary, body] = await Promise.all(
      ['summary', 'body'].map((label) => aesKey(rootKey, vaultID, label)),
    );
    return {summary, body};
  }

  const bodyHash = async (bytes) =>
    toBase64(new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes)));

  // The summary names the text it was saved with, so that the server cannot show the title of
  // one version above the text of another.
  async function encryptNote(note, keys, vaultID, epoch) {
    const content = encoder.encode(note.content);
    const details = {
      title: note.title,
      tags: note.tags,
      sensitive: Boolean(note.sensitive),
      body_sha256: await bodyHash(content),
    };
    const [summary, body] = await Promise.all([
      encrypt(
        keys.summary,
        encoder.encode(JSON.stringify(details)),
        noteContext(vaultID, note.id, 'summary', epoch),
      ),
      encrypt(keys.body, content, noteContext(vaultID, note.id, 'body', epoch)),
    ]);
    return {summary, body};
  }

  // Tag settings share the summary key; their context binds the record id, so a sealed tag
  // cannot be replayed as a note field or under another id.
  function tagSettingContext(vaultID, id, epoch) {
    return ['vylk', format, vaultID, 'tag-setting', id, epoch];
  }

  async function encryptTagSetting(setting, keys, vaultID, id, epoch) {
    return encrypt(
      keys.summary,
      encoder.encode(
        JSON.stringify({name: setting.name, color: setting.color, bar: setting.bar ?? undefined}),
      ),
      tagSettingContext(vaultID, id, epoch),
    );
  }

  async function decryptTagSetting(envelope, keys, vaultID, id, epoch) {
    const setting = JSON.parse(
      decoder.decode(await decrypt(keys.summary, envelope, tagSettingContext(vaultID, id, epoch))),
    );
    if (
      typeof setting.name !== 'string' ||
      typeof setting.color !== 'string' ||
      (setting.bar !== undefined && !(Number.isFinite(setting.bar) && setting.bar >= 0))
    )
      throw new Error('invalid encrypted tag setting');
    return setting;
  }

  // The title and tags of a note, and its text if the note came with it.
  async function decryptNote(note, keys, vaultID, epoch) {
    const open = (field) =>
      decrypt(keys[field], note[field], noteContext(vaultID, note.id, field, epoch));
    const [summaryBytes, bodyBytes] = await Promise.all([
      open('summary'),
      note.body === undefined ? undefined : open('body'),
    ]);
    const {
      title,
      tags,
      sensitive = false,
      body_sha256: hash,
    } = JSON.parse(decoder.decode(summaryBytes));
    if (typeof title !== 'string' || typeof tags !== 'string' || typeof sensitive !== 'boolean')
      throw new Error('invalid encrypted note summary');
    const summary = sensitive ? {title, tags, sensitive} : {title, tags};
    if (!bodyBytes) return summary;
    // Earlier versions of vylk saved no hash.
    if (hash !== undefined && hash !== (await bodyHash(bodyBytes)))
      throw new Error('the server sent the title and the text of different versions of a note');
    return {...summary, content: bodyDecoder.decode(bodyBytes)};
  }

  // Files: the marker, then 1 MiB plaintext chunks, each sealed as [12-byte nonce][ciphertext
  // and tag]. The context binds each chunk's place and whether it ends the file, so chunks
  // cannot be reordered, dropped or appended to.
  const assetMarker = encoder.encode('VYLKAST1');
  const assetChunk = 1 << 20;
  const sealedChunk = assetChunk + 28;

  async function assetKeys(rootKey, vaultID) {
    const [content, meta] = await Promise.all(
      ['asset-content', 'asset-meta'].map((label) => aesKey(rootKey, vaultID, label)),
    );
    return {content, meta};
  }

  function assetChunkContext({vaultID, id, epoch, label = 'chunk'}, index, final) {
    return ['vylk', format, vaultID, id, label, assetChunk, index, final, epoch];
  }

  const assetChunks = (size) => Math.max(1, Math.ceil(size / assetChunk));
  const chunkOffset = (index) => assetMarker.length + index * sealedChunk;

  function sealedAssetSize(size) {
    return assetMarker.length + assetChunks(size) * 28 + size;
  }

  async function sealAssetChunk(key, scope, plain, index, final, nonce) {
    const context = assetChunkContext(scope, index, final);
    const sealed = await root.crypto.subtle.encrypt(
      {name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(JSON.stringify(context))},
      key,
      plain,
    );
    return [nonce, new Uint8Array(sealed)];
  }

  // Reads the file one chunk at a time; `scope` is {vaultID, id, epoch, label?}. Each sealed
  // chunk becomes a Blob, which the browser can keep on disk: a file may be larger than memory.
  async function sealAsset(blob, key, scope) {
    const parts = [assetMarker];
    const count = assetChunks(blob.size);
    for (let index = 0; index < count; index++) {
      const plain = await blob.slice(index * assetChunk, (index + 1) * assetChunk).arrayBuffer();
      const last = index === count - 1;
      parts.push(new Blob(await sealAssetChunk(key, scope, plain, index, last, randomBytes(12))));
    }
    return new Blob(parts, {type: 'application/octet-stream'});
  }

  // The key that nonces come from when a file is sealed in parts.
  function assetNonceKey(rootKey, vaultID) {
    return root.crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: fromBase64(vaultID),
        info: encoder.encode('vylk/v1/asset-nonce'),
      },
      rootKey,
      {name: 'HMAC', hash: 'SHA-256', length: 256},
      false,
      ['sign'],
    );
  }

  // Seals only bytes `start` to `end` (not included) of what a file of `size` bytes becomes.
  // `read` gives the plaintext for such a span. A chunk always seals to the same bytes, on any
  // device, so parts sealed at different times fit together. Its nonce is a keyed hash of its
  // place and content: other content never meets a used nonce, even when the source was
  // changed between two reads.
  async function sealAssetRange(read, key, nonceKey, scope, size, {start, end}) {
    const last = assetChunks(size) - 1;
    const chunkAt = (offset) =>
      Math.min(last, Math.max(0, Math.floor((offset - assetMarker.length) / sealedChunk)));
    const first = chunkAt(start);
    const to = chunkAt(end - 1);
    const from = first * assetChunk;
    const plain = await read({start: from, end: Math.min(size, (to + 1) * assetChunk)});
    const out = new Uint8Array(end - start);
    // Copies what falls inside the span; `at` is the place in the whole sealed file.
    const place = (bytes, at) => {
      const inside = bytes.subarray(Math.max(0, start - at), Math.max(0, end - at));
      if (inside.length) out.set(inside, Math.max(0, at - start));
    };
    if (!first) place(assetMarker, 0);
    for (let index = first; index <= to; index++) {
      const chunk = plain.subarray(index * assetChunk - from, (index + 1) * assetChunk - from);
      const context = encoder.encode(
        `${JSON.stringify(assetChunkContext(scope, index, index === last))}\0`,
      );
      const named = new Uint8Array(context.length + chunk.length);
      named.set(context);
      named.set(chunk, context.length);
      const nonce = new Uint8Array(await root.crypto.subtle.sign('HMAC', nonceKey, named), 0, 12);
      const [, sealed] = await sealAssetChunk(key, scope, chunk, index, index === last, nonce);
      place(nonce, chunkOffset(index));
      place(sealed, chunkOffset(index) + nonce.length);
    }
    return out;
  }

  // Bytes as they arrive, taken out in the lengths a reader needs.
  function byteQueue() {
    const pieces = [];
    return {
      length: 0,
      push(chunk) {
        pieces.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
        this.length += chunk.byteLength;
      },
      take(length) {
        // Most often one piece holds it all; a view saves the copy.
        const [head] = pieces;
        if (head && head.length >= length) {
          if (head.length === length) pieces.shift();
          else pieces[0] = head.subarray(length);
          this.length -= length;
          return head.subarray(0, length);
        }
        const out = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          const piece = pieces[0];
          const used = Math.min(piece.length, length - filled);
          out.set(piece.subarray(0, used), filled);
          filled += used;
          if (used === piece.length) pieces.shift();
          else pieces[0] = piece.subarray(used);
        }
        this.length -= length;
        return out;
      },
    };
  }

  async function openAssetChunk(key, scope, sealed, index, final) {
    const context = assetChunkContext(scope, index, final);
    try {
      return new Uint8Array(
        await root.crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: sealed.subarray(0, 12),
            additionalData: encoder.encode(JSON.stringify(context)),
          },
          key,
          sealed.subarray(12),
        ),
      );
    } catch (cause) {
      throw new Error('encrypted file failed authentication', {cause});
    }
  }

  // Reads bytes `start` to `end` of a sealed file: `sealed` is the span of the stored file to
  // pipe through `stream`, whole chunks, each checked for its place in the file.
  function openAssetRange(key, scope, size, {start, end}) {
    const last = assetChunks(size) - 1;
    const to = Math.floor(end / assetChunk);
    let index = Math.floor(start / assetChunk);
    const queue = byteQueue();
    const stream = new TransformStream({
      async transform(chunk, controller) {
        queue.push(chunk);
        while (index <= to) {
          const length = index === last ? sealedAssetSize(size) - chunkOffset(last) : sealedChunk;
          if (queue.length < length) return;
          const plain = await openAssetChunk(key, scope, queue.take(length), index, index === last);
          const base = index++ * assetChunk;
          controller.enqueue(plain.subarray(Math.max(0, start - base), end + 1 - base));
        }
      },
      flush() {
        if (index <= to) throw new Error('encrypted file is incomplete');
      },
    });
    const sealed = {
      start: chunkOffset(index),
      end: Math.min(chunkOffset(to + 1), sealedAssetSize(size)) - 1,
    };
    return {sealed, stream};
  }

  // Decrypts a sealed file as it streams. The stream errors when a chunk fails to
  // authenticate, the file ends early, or its length is not `size`.
  function openAssetStream(key, scope, size) {
    const queue = byteQueue();
    let markerSeen = false;
    let index = 0;
    let total = 0;

    async function open(sealed, final) {
      const plain = await openAssetChunk(key, scope, sealed, index, final);
      index++;
      total += plain.length;
      if (total > size) throw new Error('encrypted file is longer than its metadata says');
      return plain;
    }

    return new TransformStream({
      async transform(chunk, controller) {
        queue.push(chunk);
        if (!markerSeen) {
          if (queue.length < assetMarker.length) return;
          const marker = queue.take(assetMarker.length);
          if (marker.some((byte, i) => byte !== assetMarker[i]))
            throw new Error('unsupported encrypted file format');
          markerSeen = true;
        }
        // A full chunk with bytes after it is not the last one.
        while (queue.length > sealedChunk)
          controller.enqueue(await open(queue.take(sealedChunk), false));
      },
      async flush(controller) {
        if (queue.length < 28) throw new Error('encrypted file is incomplete');
        controller.enqueue(await open(queue.take(queue.length), true));
        if (total !== size) throw new Error('encrypted file is shorter than its metadata says');
      },
    });
  }

  function assetMetaContext({vaultID, id, epoch}) {
    return ['vylk', format, vaultID, id, 'meta', epoch];
  }

  async function sealAssetMeta(meta, key, scope) {
    return encrypt(key, encoder.encode(JSON.stringify(meta)), assetMetaContext(scope));
  }

  async function openAssetMeta(envelope, key, scope) {
    const meta = JSON.parse(decoder.decode(await decrypt(key, envelope, assetMetaContext(scope))));
    if (
      typeof meta?.name !== 'string' ||
      typeof meta.mime !== 'string' ||
      !Number.isSafeInteger(meta.size) ||
      meta.size < 0
    )
      throw new Error('invalid encrypted file metadata');
    return meta;
  }

  async function credential(passphrase, salt, vaultID, params = kdf) {
    const derived = await deriveMaster(passphrase, salt, params);
    try {
      const rootKey = await importRoot(derived);
      const [loginProof, wrappingKey] = await Promise.all([
        deriveBytes(rootKey, vaultID, 'login'),
        aesKey(rootKey, vaultID, 'wrap'),
      ]);
      return {loginProof: toBase64(loginProof), wrappingKey};
    } finally {
      derived.fill(0);
    }
  }

  const weakerKDF = (params) =>
    params.memoryKiB < kdf.memoryKiB || params.iterations < kdf.iterations;

  // What signs in to unencrypted notes in place of a chosen password. It is the loginProof of
  // credential(), so the same password can encrypt the notes later.
  async function passwordProof(passphrase, settings) {
    return toBase64(await deriveMaster(passphrase, settings.salt, settings, settings.id));
  }

  // The settings and the proof of a new password, as the server stores them.
  async function newPassword(passphrase) {
    const settings = {...kdf, id: toBase64(randomBytes(16)), salt: toBase64(randomBytes(16))};
    return {
      password_id: settings.id,
      salt: settings.salt,
      memory_kib: settings.memoryKiB,
      iterations: settings.iterations,
      proof: await passwordProof(passphrase, settings),
    };
  }

  async function recoveryCredential(code, vaultID) {
    let bytes;
    if (/^[A-Za-z0-9_-]{43}$/.test(code)) {
      // Accept recovery keys created by earlier pre-release builds.
      bytes = fromBase64(code);
    } else {
      try {
        const bip39 = await loadBIP39();
        bytes = bip39.mnemonicToEntropy(
          code.trim().toLowerCase().replace(/\s+/g, ' '),
          bip39.wordlist,
        );
      } catch (_) {
        throw new Error('Enter all 24 recovery words.');
      }
    }
    if (bytes.length !== 32) throw new Error('Enter all 24 recovery words.');
    const rootKey = await importRoot(bytes);
    return {
      loginProof: toBase64(await deriveBytes(rootKey, vaultID, 'recovery-login')),
      wrappingKey: await aesKey(rootKey, vaultID, 'recovery-wrap'),
    };
  }

  async function wrapVaultKey(rawVaultKey, wrappingKey, vaultID) {
    return encrypt(wrappingKey, rawVaultKey, ['vylk', format, vaultID, 'vault-key']);
  }

  async function unwrapRawVaultKey(envelope, wrappingKey, vaultID) {
    const raw = await decrypt(wrappingKey, envelope, ['vylk', format, vaultID, 'vault-key']);
    if (raw.length !== 32) throw new Error('invalid wrapped vault key');
    return raw;
  }

  async function unwrapVaultKey(envelope, wrappingKey, vaultID) {
    const raw = await unwrapRawVaultKey(envelope, wrappingKey, vaultID);
    try {
      return importRoot(raw);
    } finally {
      raw.fill(0);
    }
  }

  root.VylkVaultCrypto = Object.freeze({
    assetKeys,
    assetNonceKey,
    credential,
    decrypt,
    decryptNote,
    decryptTagSetting,
    deriveBytes,
    encrypt,
    encryptNote,
    encryptTagSetting,
    fromBase64,
    importRoot,
    kdf,
    noteContext,
    newPassword,
    noteKeys,
    passwordProof,
    openAssetMeta,
    openAssetRange,
    openAssetStream,
    randomBytes,
    recoveryCredential,
    createRecoveryKey,
    sealAsset,
    sealAssetMeta,
    prepareKDF,
    releaseKDF,
    sealAssetRange,
    sealedAssetSize,
    toBase64,
    unwrapRawVaultKey,
    unwrapVaultKey,
    weakerKDF,
    wrapVaultKey,
  });
})(globalThis);
