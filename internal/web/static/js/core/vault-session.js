(function (root) {
  'use strict';

  const LOCKED = 'The vault was locked. Sign in again.';

  // An answer that must never replace the saved one is refused.
  function isBootstrap(answer) {
    if (answer?.mode === 'legacy') return true;
    return (
      ['preparing', 'cleaning', 'encrypted'].includes(answer?.mode) &&
      typeof answer.vault_id === 'string' &&
      Number.isSafeInteger(answer.epoch)
    );
  }

  function create({
    apiClient,
    offlineStore,
    // The readable details of a file, or null when there is no such file.
    fileDetails = async () => null,
    onBootstrap = async () => {},
    onLock = () => {},
  }) {
    const cryptography = root.VylkVaultCrypto;
    let config = null;
    let rootKey = null;
    let keys = null;
    let fileKeys = null;
    // Counts locks, so that keys that were still being read then are not put in place.
    let locks = 0;

    function encrypted() {
      return config && ['encrypted', 'cleaning'].includes(config.mode);
    }

    function requiresSecureContext() {
      return config && config.mode !== 'legacy' && root.isSecureContext === false;
    }

    function unlocked() {
      return Boolean(rootKey && keys);
    }

    async function bootstrap() {
      try {
        const incoming = await apiClient.request('/api/vault/bootstrap', {cache: 'no-store'});
        if (!isBootstrap(incoming)) throw new Error('the server gave an incomplete answer');
        await onBootstrap(incoming);
        config = incoming;
        await offlineStore.cacheVaultBootstrap(config);
      } catch (error) {
        if (!['network', 'timeout'].includes(error.kind)) throw error;
        config = await offlineStore.cachedVaultBootstrap();
        if (!config) throw error;
      }
      return config;
    }

    // Launch renders from the saved configuration while bootstrap() is in flight; a
    // response that has already arrived wins.
    async function restoreCached() {
      const cached = await offlineStore.cachedVaultBootstrap();
      config ||= cached;
      return cached;
    }

    async function setRoot(key, {remember = null, resuming = false, since = locks} = {}) {
      // The server's answer may replace the configuration while this waits.
      const {vault_id: vaultID, epoch} = config;
      const [noteKeys, assetKeys] = await Promise.all([
        cryptography.noteKeys(key, vaultID),
        cryptography.assetKeys(key, vaultID),
      ]);
      const locked = () => since !== locks;
      if (locked()) throw new Error(LOCKED);
      await offlineStore.unlockVaultLocal(key, vaultID, remember, epoch, {resuming});
      if (locked()) {
        offlineStore.lockVaultLocal();
        if (!resuming) await offlineStore.forgetRememberedVaultRoot();
        throw new Error(LOCKED);
      }
      cryptography.releaseKDF();
      rootKey = key;
      keys = noteKeys;
      fileKeys = assetKeys;
    }

    // The remembered key, and whether it opens the notes on this device.
    async function remembered() {
      const saved = await offlineStore.rememberedVaultRoot();
      if (!saved) return {};
      const marker = await offlineStore.vaultLocalMetadata();
      const fits =
        saved.vaultID === config.vault_id &&
        saved.epoch === config.epoch &&
        marker?.value === 1 &&
        marker.vaultID === saved.vaultID &&
        marker.epoch === saved.epoch;
      return {saved, fits};
    }

    // Whether a session the server confirmed is one for the vault that is open here.
    const accepts = (session) =>
      ['encrypted', 'cleaning'].includes(session.vault_mode) &&
      session.vault_epoch === config.epoch;

    // Opens the notes on this device without asking the server, as it can be done offline.
    // The caller checks the session afterwards.
    async function openRemembered() {
      if (!encrypted() || requiresSecureContext()) return false;
      const since = locks;
      const {saved, fits} = await remembered();
      if (!fits) return false;
      await setRoot(saved.key, {resuming: true, since});
      return true;
    }

    async function resumeRemembered() {
      if (!encrypted() || requiresSecureContext()) return null;
      const since = locks;
      const {saved, fits} = await remembered();
      if (!saved) return null;
      if (!fits) {
        await offlineStore.forgetRememberedVaultRoot();
        return null;
      }
      let session;
      try {
        session = await apiClient.request('/api/check');
      } catch (error) {
        if (error.status === 401 || error.responseStatus === 401) {
          await offlineStore.forgetRememberedVaultRoot();
          return null;
        }
        if (!['network', 'timeout'].includes(error.kind)) throw error;
        session = {offline: true};
      }
      if (!session.offline && !accepts(session)) {
        await offlineStore.forgetRememberedVaultRoot();
        return null;
      }
      try {
        await setRoot(saved.key, {resuming: true, since});
      } catch (error) {
        // Signed out meanwhile, here or in another tab.
        if (since !== locks || !(await offlineStore.rememberedVaultRoot())) return null;
        throw error;
      }
      return session;
    }

    // Called when the password is about to be typed.
    function prepareUnlock() {
      if (!encrypted() || requiresSecureContext()) return;
      try {
        cryptography.prepareKDF();
        root.VylkVaultLocal.preload().catch(() => {});
      } catch (_) {
        // Signing in starts it again and reports the problem.
      }
    }

    const kdfInputs = () => JSON.stringify([config.kdf, config.vault_id]);

    // Derives the credential while the server's vault settings are still being checked. Nothing
    // is sent, and unlock() ignores it if the settings turn out to have changed.
    function deriveEarly(passphrase) {
      if (!encrypted() || requiresSecureContext()) return null;
      const credential = cryptography.credential(
        passphrase,
        config.kdf.salt,
        config.vault_id,
        config.kdf,
      );
      credential.catch(() => {});
      return {inputs: kdfInputs(), credential};
    }

    async function unlock(passphrase, {remember = false, recovery = false, early = null} = {}) {
      if (!encrypted()) throw new Error('vault encryption is not active');
      const since = locks;
      const credential = recovery
        ? await cryptography.recoveryCredential(passphrase, config.vault_id)
        : await (early?.inputs === kdfInputs()
            ? early.credential
            : cryptography.credential(passphrase, config.kdf.salt, config.vault_id, config.kdf));
      let login;
      let wrappers;
      try {
        login = await apiClient.request('/api/login', {
          method: 'POST',
          body: JSON.stringify(
            recovery ? {recovery_proof: credential.loginProof} : {proof: credential.loginProof},
          ),
        });
        wrappers = login.vault_keys || (await apiClient.request('/api/vault/keys'));
        await offlineStore.cacheVaultWrappers(wrappers);
      } catch (error) {
        if (!['network', 'timeout'].includes(error.kind)) throw error;
        wrappers = await offlineStore.cachedVaultWrappers();
        if (!wrappers) throw error;
        login = {ok: true, offline: true};
      }
      if (wrappers.vault_id !== config.vault_id || wrappers.epoch !== config.epoch)
        throw new Error('vault keys changed during sign-in');
      const rawKey = await cryptography.unwrapRawVaultKey(
        recovery ? wrappers.wrapped_recovery_key : wrappers.wrapped_key,
        credential.wrappingKey,
        config.vault_id,
      );
      try {
        const key = await cryptography.importRoot(rawKey);
        await setRoot(key, {remember: remember ? rawKey : null, since});
      } finally {
        rawKey.fill(0);
      }
      return login;
    }

    async function unwrapVerifiedCurrentCredential(currentSecret, currentRecovery) {
      if (!encrypted() || !unlocked() || config.mode !== 'encrypted')
        throw new Error('unlock the encrypted vault before changing credentials');
      const vaultID = config.vault_id;
      const currentCredential = currentRecovery
        ? await cryptography.recoveryCredential(currentSecret, vaultID)
        : await cryptography.credential(currentSecret, config.kdf.salt, vaultID, config.kdf);
      const wrappers = await apiClient.request('/api/vault/keys');
      if (wrappers.vault_id !== vaultID || wrappers.epoch !== config.epoch)
        throw new Error('vault keys changed while updating credentials');
      const raw = await cryptography.unwrapRawVaultKey(
        currentRecovery ? wrappers.wrapped_recovery_key : wrappers.wrapped_key,
        currentCredential.wrappingKey,
        vaultID,
      );
      try {
        const label = 'credential-change-check';
        const candidateRoot = await cryptography.importRoot(raw);
        const [candidate, active] = await Promise.all([
          cryptography.deriveBytes(candidateRoot, vaultID, label),
          cryptography.deriveBytes(rootKey, vaultID, label),
        ]);
        if (candidate.some((byte, index) => byte !== active[index]))
          throw new Error('vault key changed while updating credentials');
        return {currentCredential, raw, vaultID};
      } catch (error) {
        raw.fill(0);
        throw error;
      }
    }

    async function verifyCredential(currentSecret, currentRecovery = false) {
      const {raw} = await unwrapVerifiedCurrentCredential(currentSecret, currentRecovery);
      raw.fill(0);
    }

    async function changeCredential({
      kind,
      currentSecret,
      currentRecovery = false,
      newSecret,
      signOutOthers = true,
    }) {
      if (kind !== 'master' && kind !== 'recovery') throw new Error('invalid credential type');
      const {currentCredential, raw, vaultID} = await unwrapVerifiedCurrentCredential(
        currentSecret,
        currentRecovery,
      );
      try {
        const salt = kind === 'master' ? cryptography.toBase64(cryptography.randomBytes(16)) : '';
        const nextCredential =
          kind === 'master'
            ? await cryptography.credential(newSecret, salt, vaultID)
            : await cryptography.recoveryCredential(newSecret, vaultID);
        const wrapped = await cryptography.wrapVaultKey(raw, nextCredential.wrappingKey, vaultID);
        const roundTrip = await cryptography.unwrapRawVaultKey(
          wrapped,
          nextCredential.wrappingKey,
          vaultID,
        );
        try {
          if (roundTrip.some((byte, index) => byte !== raw[index]))
            throw new Error('new vault credential did not verify');
        } finally {
          roundTrip.fill(0);
        }
        const changeRequest = {
          kind,
          current_proof: currentCredential.loginProof,
          current_recovery: currentRecovery,
          new_proof: nextCredential.loginProof,
          wrapped_key: wrapped,
          sign_out_other_devices: signOutOthers,
          ...(kind === 'master'
            ? {
                kdf_salt: salt,
                kdf_memory_kib: cryptography.kdf.memoryKiB,
                kdf_iterations: cryptography.kdf.iterations,
              }
            : {}),
        };
        try {
          await apiClient.request('/api/vault/credentials', {
            method: 'POST',
            body: JSON.stringify(changeRequest),
          });
        } catch (error) {
          if (!['network', 'timeout'].includes(error.kind)) throw error;
          throw new Error(
            'The server may have saved the new credential. Reconnect, then try signing in with it before repeating this change.',
          );
        }
        const loginProof =
          kind === 'master'
            ? nextCredential.loginProof
            : currentRecovery
              ? nextCredential.loginProof
              : currentCredential.loginProof;
        try {
          const login = await apiClient.request('/api/login', {
            method: 'POST',
            body: JSON.stringify(
              kind === 'recovery' && currentRecovery
                ? {recovery_proof: loginProof}
                : {proof: loginProof},
            ),
          });
          await bootstrap();
          await offlineStore.cacheVaultWrappers(await apiClient.request('/api/vault/keys'));
          return login;
        } catch (_) {
          throw new Error(
            'Credential saved, but sign-in did not finish. Reload and use the new credential.',
          );
        }
      } finally {
        raw.fill(0);
      }
    }

    function lock() {
      locks++;
      rootKey = null;
      keys = null;
      fileKeys = null;
      offlineStore.lockVaultLocal();
      onLock();
    }

    async function decryptWire(note) {
      if (!unlocked()) throw new Error('vault is locked');
      if (note.epoch !== config.epoch) throw new Error('note uses an unavailable vault key epoch');
      // Only the envelopes speak for the note; the server writes the rest.
      const {summary, body, title: _title, tags: _tags, content: _content, ...routing} = note;
      const [metadata, content] = await Promise.all([
        cryptography.decryptSummary(note, keys, config.vault_id, note.epoch),
        body === undefined
          ? undefined
          : cryptography.decryptBody(note, keys, config.vault_id, note.epoch),
      ]);
      if (body === undefined) return {...routing, ...metadata};
      return {...routing, ...metadata, content};
    }

    // A note asked for in full, which must come with both envelopes.
    function decryptFull(note, id = note?.id) {
      if (!note?.summary || !note.body || note.id !== id)
        throw new Error('the server sent a note that is not encrypted');
      return decryptWire(note);
    }

    async function decryptNotes(notes, decryptOne = decryptWire) {
      const result = [];
      for (let i = 0; i < notes.length; i += 25)
        result.push(...(await Promise.all(notes.slice(i, i + 25).map((note) => decryptOne(note)))));
      return result;
    }

    // Tag settings travel sealed in encrypted vaults: {epoch, envelope} on the wire.
    async function sealTagSetting(id, setting) {
      if (!unlocked()) throw new Error('vault is locked');
      return {
        epoch: config.epoch,
        envelope: await cryptography.encryptTagSetting(
          setting,
          keys,
          config.vault_id,
          id,
          config.epoch,
        ),
      };
    }

    async function openTagSetting(row) {
      if (!unlocked()) throw new Error('vault is locked');
      if (row.epoch !== config.epoch)
        throw new Error('tag setting uses an unavailable vault key epoch');
      return cryptography.decryptTagSetting(row.envelope, keys, config.vault_id, row.id, row.epoch);
    }

    // Keys for files, as the service worker needs them; null when files are not encrypted.
    function assetKeys() {
      if (!encrypted() || !unlocked()) return null;
      return {vaultID: config.vault_id, epoch: config.epoch, ...fileKeys};
    }

    // Seals files as they are added and opens their metadata; null when files are plain.
    function assetCipher() {
      if (!encrypted()) return null;
      if (!unlocked()) throw new Error('vault is locked');
      const vaultID = config.vault_id;
      const epoch = config.epoch;
      const {content, meta: metaKey} = fileKeys;
      return {
        epoch,
        async seal(id, blob, meta) {
          const scope = {vaultID, id, epoch};
          const [sealed, envelope] = await Promise.all([
            cryptography.sealAsset(blob, content, scope),
            cryptography.sealAssetMeta(meta, metaKey, scope),
          ]);
          return {blob: sealed, meta: envelope};
        },
        sealMeta(id, meta) {
          return cryptography.sealAssetMeta(meta, metaKey, {vaultID, id, epoch});
        },
        openMeta(id, envelope, rowEpoch) {
          if (rowEpoch !== epoch) throw new Error('file uses an unavailable vault key epoch');
          return cryptography.openAssetMeta(envelope, metaKey, {vaultID, id, epoch});
        },
        // Opens the file, of `size` bytes, or its thumbnail, which always fits in one chunk.
        open(id, sealed, rowEpoch, {size, thumb = false}) {
          if (rowEpoch !== epoch) throw new Error('file uses an unavailable vault key epoch');
          const scope = {vaultID, id, epoch, label: thumb ? 'thumb-chunk' : 'chunk'};
          const length = thumb ? sealed.size - cryptography.sealedAssetSize(0) : size;
          const stream = cryptography.openAssetStream(content, scope, length);
          return new Response(sealed.stream().pipeThrough(stream)).blob();
        },
        sealThumb(id, blob) {
          return cryptography.sealAsset(blob, content, {vaultID, id, epoch, label: 'thumb-chunk'});
        },
        // For a file that is encrypted in parts: its stored size, and one part of it.
        sealedSize: cryptography.sealedAssetSize,
        async sealPart(id, size, span, readPlain) {
          const nonceKey = await cryptography.assetNonceKey(rootKey, vaultID);
          const scope = {vaultID, id, epoch};
          return cryptography.sealAssetRange(readPlain, content, nonceKey, scope, size, span);
        },
      };
    }

    async function request(path, options = {}) {
      if (!encrypted() || !path.startsWith('/api/') || path.startsWith('/api/vault/'))
        return apiClient.request(path, options);
      const routed = {...options, headers: {...options.headers, 'X-Vylk-Vault-Protocol': '1'}};
      if (path === '/api/notes' && (options.method || 'GET') === 'POST') {
        if (!unlocked()) throw new Error('vault is locked');
        const note = JSON.parse(options.body);
        const envelopes = await cryptography.encryptNote(note, keys, config.vault_id, config.epoch);
        routed.body = JSON.stringify({
          id: note.id,
          base_revision: note.base_revision,
          epoch: config.epoch,
          ...envelopes,
        });
      }
      const result = await apiClient.request(path, routed);
      if (path.startsWith('/api/sync/notes?')) {
        return {...result, notes: await decryptNotes(result.notes, decryptFull)};
      }
      if (path === '/api/notes' && Array.isArray(result)) return decryptNotes(result);
      if (path.startsWith('/api/notes?') && Array.isArray(result.notes))
        return {...result, notes: await decryptNotes(result.notes)};
      const [, id] = /^\/api\/notes\/([^/?]+)$/.exec(path) || [];
      if (id && (options.method || 'GET') === 'GET') return decryptFull(result, id);
      return result;
    }

    // What to send of a file. One queued before this device knew of the encryption is readable.
    async function sealFileOperation({type, asset}) {
      if (asset.meta?.ciphertext) return asset;
      const create = type === 'asset.create';
      const details = create ? {} : await fileDetails(asset.id);
      if (!details) return null;
      const meta = await assetCipher().sealMeta(asset.id, {...details, ...asset.meta});
      return create
        ? {...asset, size: cryptography.sealedAssetSize(asset.size), meta}
        : {...asset, meta};
    }

    async function syncFetch(path, options = {}) {
      if (path !== '/api/sync/push') return apiClient.syncFetch(path, options);
      if (!encrypted())
        return apiClient.syncFetch(path, {...options, body: JSON.stringify(options.body)});
      if (!unlocked()) throw new Error('vault is locked');
      const outgoing = {...options.body};
      outgoing.operations = await Promise.all(
        outgoing.operations.map(async (operation) => {
          const {title, tags, content, ...routing} = operation;
          if (operation.type === 'note.save') {
            const envelopes = await cryptography.encryptNote(
              {id: operation.note_id, title, tags, content},
              keys,
              config.vault_id,
              config.epoch,
            );
            return {...routing, ...envelopes, epoch: config.epoch};
          }
          if (['asset.create', 'asset.rename'].includes(operation.type)) {
            const asset = await sealFileOperation(operation);
            // The file is gone; the operation only uses its sequence number.
            if (!asset) return {...routing, asset: undefined, type: 'noop'};
            return {...routing, asset, epoch: config.epoch};
          }
          if (['note.delete', 'note.pin'].includes(operation.type))
            return {...routing, epoch: config.epoch};
          return routing;
        }),
      );
      const sent = await apiClient.syncFetch(path, {
        ...options,
        headers: {...options.headers, 'X-Vylk-Vault-Protocol': '1'},
        body: JSON.stringify(outgoing),
      });
      // The server cannot read tags, so it has none to correct.
      for (const acknowledgement of sent.data?.acknowledged || []) delete acknowledgement.tags;
      return sent;
    }

    async function longRequest(path, body) {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
      const value = await response.json().catch(() => ({}));
      if (response.ok) return value;
      const error = new Error(value.error || 'vault migration request failed');
      error.status = response.status;
      error.code = value.code;
      throw error;
    }

    // Encrypts the details of each file, its name among them. The bytes stay as they are, which
    // the details say too: the server alone cannot pass off a file as one from before encryption.
    async function sealFileDetails(key, vaultID, onProgress) {
      const {meta: metaKey} = await cryptography.assetKeys(key, vaultID);
      onProgress('Encrypting file names…');
      for (;;) {
        const files = await apiClient.request('/api/vault/migration/assets/next');
        if (!files.length) return;
        const staged = await Promise.all(
          files.map(async ({id, size, meta}) => {
            const scope = {vaultID, id, epoch: 1};
            const details = {...meta, mime: meta.mime || '', size, plain: true};
            const envelope = await cryptography.sealAssetMeta(details, metaKey, scope);
            const opened = await cryptography.openAssetMeta(envelope, metaKey, scope);
            if (JSON.stringify(opened) !== JSON.stringify(details))
              throw new Error('encrypted file details did not round-trip');
            return {id, meta: envelope};
          }),
        );
        await apiClient.request('/api/vault/migration/assets', {
          method: 'POST',
          body: JSON.stringify({files: staged}),
        });
      }
    }

    async function migrate({oldPassword, master, recoveryKey, onProgress = () => {}}) {
      const existing = config?.mode === 'preparing';
      let vaultID;
      let salt;
      let credential;
      let key;
      if (existing) {
        vaultID = config.vault_id;
        salt = config.kdf.salt;
        credential = await cryptography.credential(master, salt, vaultID, config.kdf);
        const wrappers = await apiClient.request('/api/vault/keys');
        key = await cryptography.unwrapVaultKey(
          wrappers.wrapped_key,
          credential.wrappingKey,
          vaultID,
        );
        const recovery = await cryptography.recoveryCredential(recoveryKey, vaultID);
        await cryptography.unwrapVaultKey(
          wrappers.wrapped_recovery_key,
          recovery.wrappingKey,
          vaultID,
        );
        await longRequest('/api/vault/migration/start', {
          old_password: oldPassword,
          vault_id: vaultID,
          kdf_salt: salt,
          kdf_memory_kib: config.kdf.memoryKiB,
          kdf_iterations: config.kdf.iterations,
          auth_proof: credential.loginProof,
          recovery_proof: recovery.loginProof,
          wrapped_key: wrappers.wrapped_key,
          wrapped_recovery_key: wrappers.wrapped_recovery_key,
        });
      } else {
        vaultID = cryptography.toBase64(cryptography.randomBytes(16));
        salt = cryptography.toBase64(cryptography.randomBytes(16));
        credential = await cryptography.credential(master, salt, vaultID);
        const rawKey = cryptography.randomBytes(32);
        key = await cryptography.importRoot(rawKey);
        const recovery = await cryptography.recoveryCredential(recoveryKey, vaultID);
        const [wrappedKey, wrappedRecoveryKey] = await Promise.all([
          cryptography.wrapVaultKey(rawKey, credential.wrappingKey, vaultID),
          cryptography.wrapVaultKey(rawKey, recovery.wrappingKey, vaultID),
        ]);
        rawKey.fill(0);
        onProgress('Making a temporary local copy of the vault…');
        await longRequest('/api/vault/migration/start', {
          old_password: oldPassword,
          vault_id: vaultID,
          kdf_salt: salt,
          kdf_memory_kib: cryptography.kdf.memoryKiB,
          kdf_iterations: cryptography.kdf.iterations,
          auth_proof: credential.loginProof,
          recovery_proof: recovery.loginProof,
          wrapped_key: wrappedKey,
          wrapped_recovery_key: wrappedRecoveryKey,
        });
        await bootstrap();
      }
      const noteKeys = await cryptography.noteKeys(key, vaultID);
      onProgress('Encrypting notes…');
      const status = await apiClient.request('/api/vault/migration/status');
      const notes = Number(status.source_notes) || 0;
      let sealedNotes = Number(status.verified_notes) || 0;
      for (;;) {
        const remaining = await apiClient.request('/api/vault/migration/next');
        if (!remaining.length) break;
        for (const item of remaining) {
          const source = await apiClient.request(`/api/notes/${encodeURIComponent(item.id)}`);
          if (source.revision !== item.revision) throw new Error('note changed during migration');
          onProgress(`Encrypting note ${source.title || 'Untitled'}`, sealedNotes / notes);
          const envelopes = await cryptography.encryptNote(source, noteKeys, vaultID, 1);
          await apiClient.request('/api/vault/migration/stage', {
            method: 'POST',
            body: JSON.stringify({id: item.id, revision: item.revision, ...envelopes}),
          });
          const staged = await apiClient.request(
            `/api/vault/migration/staged/${encodeURIComponent(item.id)}`,
          );
          const decrypted = await cryptography.decryptNote(staged, noteKeys, vaultID, 1);
          if (
            decrypted.title !== source.title ||
            decrypted.tags !== source.tags ||
            decrypted.content !== source.content
          )
            throw new Error('encrypted note did not round-trip');
          await apiClient.request('/api/vault/migration/verify', {
            method: 'POST',
            body: JSON.stringify({id: item.id, body_hash: staged.body_hash}),
          });
          sealedNotes++;
        }
      }
      await sealFileDetails(key, vaultID, onProgress);
      onProgress('Encrypting local offline edits…');
      await offlineStore.unlockVaultLocal(key, vaultID, null, 1);
      onProgress('Removing active plaintext copies…');
      await longRequest('/api/vault/migration/commit', {});
      await bootstrap();
      const login = await apiClient.request('/api/login', {
        method: 'POST',
        body: JSON.stringify({proof: credential.loginProof}),
      });
      await offlineStore.cacheVaultWrappers(await apiClient.request('/api/vault/keys'));
      fileKeys = await cryptography.assetKeys(key, vaultID);
      rootKey = key;
      keys = noteKeys;
      return login;
    }

    async function reset({password, master, recoveryKey}) {
      if (!encrypted() || !config.reset_available)
        throw new Error('Starting a new vault is not available on this server.');

      const vaultID = cryptography.toBase64(cryptography.randomBytes(16));
      const salt = cryptography.toBase64(cryptography.randomBytes(16));
      const credential = await cryptography.credential(master, salt, vaultID);
      const recovery = await cryptography.recoveryCredential(recoveryKey, vaultID);
      const rawKey = cryptography.randomBytes(32);
      let requestStarted = false;
      let resetCommitted = false;
      try {
        const [wrappedKey, wrappedRecoveryKey] = await Promise.all([
          cryptography.wrapVaultKey(rawKey, credential.wrappingKey, vaultID),
          cryptography.wrapVaultKey(rawKey, recovery.wrappingKey, vaultID),
        ]);
        requestStarted = true;
        const result = await longRequest('/api/vault/reset', {
          password,
          vault_id: vaultID,
          kdf_salt: salt,
          kdf_memory_kib: cryptography.kdf.memoryKiB,
          kdf_iterations: cryptography.kdf.iterations,
          auth_proof: credential.loginProof,
          recovery_proof: recovery.loginProof,
          wrapped_key: wrappedKey,
          wrapped_recovery_key: wrappedRecoveryKey,
        });
        resetCommitted = true;

        await offlineStore.discardVaultLocalData();
        await bootstrap();
        const wrappers = await apiClient.request('/api/vault/keys');
        if (
          wrappers.vault_id !== vaultID ||
          wrappers.epoch !== result.epoch ||
          config.vault_id !== vaultID ||
          config.epoch !== result.epoch
        ) {
          throw new Error('The new vault could not be verified. Reload and sign in again.');
        }
        await offlineStore.cacheVaultWrappers(wrappers);
        await setRoot(await cryptography.importRoot(rawKey));
        return result;
      } catch (cause) {
        if (resetCommitted) {
          const error = new Error(
            'The new vault was created, but this device could not finish setup.',
          );
          error.vaultResetState = 'created';
          throw error;
        }
        if (requestStarted && !cause.status) {
          const error = new Error('Vylk could not confirm whether the new vault was created.');
          error.vaultResetState = 'unknown';
          throw error;
        }
        throw cause;
      } finally {
        rawKey.fill(0);
      }
    }

    return {
      assetCipher,
      assetKeys,
      bootstrap,
      changeCredential,
      config: () => config,
      encrypted,
      lock,
      migrate,
      openTagSetting,
      request,
      requiresSecureContext,
      restoreCached,
      deriveEarly,
      prepareUnlock,
      accepts,
      openRemembered,
      resumeRemembered,
      reset,
      sealTagSetting,
      syncFetch,
      unlock,
      unlocked,
      verifyCredential,
    };
  }

  root.VylkVaultSession = {create};
})(globalThis);
