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
      if (!config || !chosen() || requiresSecureContext()) return;
      try {
        cryptography.prepareKDF();
        if (encrypted()) root.VylkVaultLocal.preload().catch(() => {});
      } catch (_) {
        // Signing in starts it again and reports the problem.
      }
    }

    // How the password someone chose is turned into what signs in; undefined while that is
    // VYLK_PASSWORD, which is sent as it is.
    const chosen = () => (encrypted() ? config.kdf : config.password);
    const kdfInputs = () => JSON.stringify([config.mode, config.vault_id, chosen()]);
    const derive = (passphrase) =>
      encrypted()
        ? cryptography.credential(passphrase, config.kdf.salt, config.vault_id, config.kdf)
        : cryptography.passwordProof(passphrase, config.password);

    // Derives the credential while the server's vault settings are still being checked. Nothing
    // is sent, and unlock() ignores it if the settings turn out to have changed.
    function deriveEarly(passphrase) {
      if (!config || !chosen() || requiresSecureContext()) return null;
      const credential = derive(passphrase);
      credential.catch(() => {});
      return {inputs: kdfInputs(), credential};
    }

    const login = (body) =>
      apiClient.request('/api/login', {method: 'POST', body: JSON.stringify(body)});

    async function signIn(passphrase, {early = null} = {}) {
      if (encrypted()) return unlock(passphrase, {remember: true, early});
      if (!chosen()) return login({password: passphrase});
      const proof = await (early?.inputs === kdfInputs() ? early.credential : derive(passphrase));
      const result = await login({proof});
      cryptography.releaseKDF();
      return result;
    }

    // Changes the password while encryption is off. changeCredential does it afterwards.
    async function changePassword({current, next, signOutOthers = true}) {
      const settings = await cryptography.newPassword(next);
      const proof = config.password && (await derive(current));
      try {
        await apiClient.request('/api/password', {
          method: 'POST',
          body: JSON.stringify({
            ...(proof ? {current_proof: proof} : {current_password: current}),
            ...settings,
            sign_out_other_devices: signOutOthers,
          }),
        });
      } catch (error) {
        if (!['network', 'timeout'].includes(error.kind)) throw error;
        throw new Error(
          'The server may have saved the new password. Reload, then try signing in with it.',
        );
      }
      try {
        const result = await login({proof: settings.proof});
        await bootstrap();
        return result;
      } catch (_) {
        throw new Error('Password saved, but sign-in did not finish. Reload and sign in with it.');
      }
    }

    const cacheWrappers = (wrappers) =>
      offlineStore.cacheVaultWrappers({...wrappers, kdf: config.kdf});

    // Wraps the vault key for a new password, and proves that the password opens it.
    async function wrapVerified(raw, credential, vaultID) {
      const wrapped = await cryptography.wrapVaultKey(raw, credential.wrappingKey, vaultID);
      const opened = await cryptography.unwrapRawVaultKey(wrapped, credential.wrappingKey, vaultID);
      const same = opened.every((byte, index) => byte === raw[index]);
      opened.fill(0);
      if (!same) throw new Error('new vault credential did not verify');
      return wrapped;
    }

    async function newMaster(passphrase, raw, vaultID) {
      const salt = cryptography.toBase64(cryptography.randomBytes(16));
      const credential = await cryptography.credential(passphrase, salt, vaultID);
      return {
        credential,
        request: {
          kind: 'master',
          new_proof: credential.loginProof,
          wrapped_key: await wrapVerified(raw, credential, vaultID),
          kdf_salt: salt,
          kdf_memory_kib: cryptography.kdf.memoryKiB,
          kdf_iterations: cryptography.kdf.iterations,
        },
      };
    }

    // Guessing a password chosen in an older version is cheaper than it could be. Signing in is
    // when that can change, as only the person knows the password. A failure waits for the next.
    async function strengthen(passphrase, proof, raw, {vault_id: vaultID}) {
      try {
        const {request: change} = await newMaster(passphrase, raw, vaultID);
        await apiClient.request('/api/vault/credentials', {
          method: 'POST',
          body: JSON.stringify({...change, current_proof: proof, rewrap: true}),
        });
        await bootstrap();
        const wrappers = await offlineStore.cachedVaultWrappers();
        if (wrappers?.vault_id === vaultID)
          await cacheWrappers({...wrappers, wrapped_key: change.wrapped_key});
      } catch (error) {
        console.warn('could not strengthen the password', error);
      } finally {
        raw.fill(0);
      }
    }

    async function unlock(passphrase, {remember = false, recovery = false, early = null} = {}) {
      if (!encrypted()) throw new Error('vault encryption is not active');
      const since = locks;
      let credential = recovery
        ? await cryptography.recoveryCredential(passphrase, config.vault_id)
        : await (early?.inputs === kdfInputs() ? early.credential : derive(passphrase));
      let result;
      let wrappers;
      try {
        result = await login(
          recovery ? {recovery_proof: credential.loginProof} : {proof: credential.loginProof},
        );
        wrappers = result.vault_keys;
        await cacheWrappers(wrappers);
      } catch (error) {
        if (!['network', 'timeout'].includes(error.kind)) throw error;
        wrappers = await offlineStore.cachedVaultWrappers();
        if (!wrappers) throw error;
        result = {ok: true, offline: true};
        // Another device changed the password since this one last signed in.
        const {kdf} = wrappers;
        if (!recovery && kdf && kdf.salt !== config.kdf.salt)
          credential = await cryptography.credential(passphrase, kdf.salt, config.vault_id, kdf);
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
        const settled = config.mode === 'encrypted' && !result.offline && !recovery;
        if (settled && cryptography.weakerKDF(config.kdf))
          void strengthen(passphrase, credential.loginProof, rawKey.slice(), config);
      } finally {
        rawKey.fill(0);
      }
      return result;
    }

    // The server hands out the wrapped keys only for a correct password or recovery key.
    const requestKeys = (proof) =>
      apiClient.request('/api/vault/keys', {method: 'POST', body: JSON.stringify(proof)});

    async function unwrapVerifiedCurrentCredential(currentSecret, currentRecovery) {
      if (!encrypted() || !unlocked() || config.mode !== 'encrypted')
        throw new Error('unlock the encrypted vault before changing credentials');
      const vaultID = config.vault_id;
      const currentCredential = currentRecovery
        ? await cryptography.recoveryCredential(currentSecret, vaultID)
        : await cryptography.credential(currentSecret, config.kdf.salt, vaultID, config.kdf);
      const wrappers = await requestKeys(
        currentRecovery
          ? {recovery_proof: currentCredential.loginProof}
          : {proof: currentCredential.loginProof},
      );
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
        let nextCredential;
        let change;
        if (kind === 'master') {
          ({credential: nextCredential, request: change} = await newMaster(
            newSecret,
            raw,
            vaultID,
          ));
        } else {
          nextCredential = await cryptography.recoveryCredential(newSecret, vaultID);
          change = {
            kind,
            new_proof: nextCredential.loginProof,
            wrapped_key: await wrapVerified(raw, nextCredential, vaultID),
          };
        }
        const changeRequest = {
          ...change,
          current_proof: currentCredential.loginProof,
          current_recovery: currentRecovery,
          sign_out_other_devices: signOutOthers,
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
          const result = await login(
            kind === 'recovery' && currentRecovery
              ? {recovery_proof: loginProof}
              : {proof: loginProof},
          );
          await bootstrap();
          await cacheWrappers(result.vault_keys);
          return result;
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
      const {
        summary: _s,
        body: _b,
        title: _t,
        tags: _g,
        sensitive: _sensitive,
        content: _c,
        ...routing
      } = note;
      return {
        ...routing,
        ...(await cryptography.decryptNote(note, keys, config.vault_id, note.epoch)),
      };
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
          const {title, tags, sensitive, content, ...routing} = operation;
          if (operation.type === 'note.save') {
            const envelopes = await cryptography.encryptNote(
              {id: operation.note_id, title, tags, sensitive, content},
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

    // Checks the password before setup shows a recovery key.
    async function verifySetupPassword(password) {
      const settings = config.mode === 'preparing' ? config.kdf : config.password;
      const proof = await cryptography.passwordProof(password, settings);
      await apiClient.request('/api/vault/setup/verify-password', {
        method: 'POST',
        body: JSON.stringify({proof}),
      });
    }

    async function migrate({password, recoveryKey, onProgress = () => {}}) {
      const resuming = config?.mode === 'preparing';
      // The password that signs in now also opens the encrypted notes.
      const settings = resuming ? config.kdf : config.password;
      const vaultID = settings.id;
      const credential = await cryptography.credential(password, settings.salt, vaultID, settings);
      const recovery = await cryptography.recoveryCredential(recoveryKey, vaultID);
      let key;
      if (resuming) {
        const wrappers = await requestKeys({proof: credential.loginProof});
        key = await cryptography.unwrapVaultKey(
          wrappers.wrapped_key,
          credential.wrappingKey,
          vaultID,
        );
        await cryptography.unwrapVaultKey(
          wrappers.wrapped_recovery_key,
          recovery.wrappingKey,
          vaultID,
        );
        await longRequest('/api/vault/migration/start', {auth_proof: credential.loginProof});
      } else {
        const rawKey = cryptography.randomBytes(32);
        key = await cryptography.importRoot(rawKey);
        const [wrappedKey, wrappedRecoveryKey] = await Promise.all([
          cryptography.wrapVaultKey(rawKey, credential.wrappingKey, vaultID),
          cryptography.wrapVaultKey(rawKey, recovery.wrappingKey, vaultID),
        ]);
        rawKey.fill(0);
        onProgress('Making a temporary local copy of the vault…');
        await longRequest('/api/vault/migration/start', {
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
          onProgress(
            source.sensitive
              ? 'Encrypting sensitive note'
              : `Encrypting note ${source.title || 'Untitled'}`,
            sealedNotes / notes,
          );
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
            Boolean(decrypted.sensitive) !== Boolean(source.sensitive) ||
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
      const result = await login({proof: credential.loginProof});
      await cacheWrappers(result.vault_keys);
      fileKeys = await cryptography.assetKeys(key, vaultID);
      rootKey = key;
      keys = noteKeys;
      return result;
    }

    return {
      assetCipher,
      assetKeys,
      bootstrap,
      changeCredential,
      changePassword,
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
      sealTagSetting,
      signIn,
      syncFetch,
      unlock,
      unlocked,
      verifyCredential,
      verifySetupPassword,
    };
  }

  root.VylkVaultSession = {create};
})(globalThis);
