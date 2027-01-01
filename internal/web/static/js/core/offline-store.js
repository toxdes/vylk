(function (root) {
  'use strict';

  const SUMMARY_PAGE = 200;
  // Raised when excerpts read differently, so that devices write theirs again.
  const SUMMARY_VERSION = 2;

  function create({
    databaseName = 'vylk-offline',
    databaseVersion = 6,
    indexedDB: configuredIndexedDB,
    createID,
    onBlocked = () => {},
    onFailure = () => {},
    onSyncRequested = () => {},
    beforeClear = () => {},
  }) {
    const operationIDPattern = /^[A-Za-z0-9_-]{1,128}$/;
    const {encryptedStores, requestValue, transactionComplete, withTransaction} =
      root.VylkIndexedDB;
    let databasePromise;
    let localCryptor = null;
    let localVaultID = null;
    let localVaultEpoch = null;
    let expectedInstanceID = null;
    let boundDatasetIdentity;
    const databaseAPI = () => configuredIndexedDB || root.indexedDB;
    const {excerpt, matches, summarize} = root.VylkNoteSummary;
    // Bodies read per transaction while searching; small enough to keep memory flat.
    const SEARCH_BATCH = 200;
    // Marks storage that never held readable notes. See VylkFreshStorage.
    const CLEAN_STORAGE = 'clean-storage';
    // Marks tag settings that the server holds, encrypted. Their record is sealed, so whether
    // it waits to be sent is kept beside it.
    const TAG_SETTINGS_SENT = 'tagSettingsSent';
    // Set when the notes of this storage were discarded, until their unsent files are as well.
    // Those are in a database of their own.
    const FILES_DISCARDED = 'filesDiscarded';
    // Set while changed notes are stored in parts, until the last part.
    const NOTES_COMING = 'notesComing';
    const TAG_RENAMES = 'tagRenames';
    const onlyOnThisDevice = (key) => /^(unresolvedConflict|rejectedSync):/.test(key);
    let summariesReady = null;

    function openOfflineDB() {
      if (databasePromise) return databasePromise;
      let repairRequired = false;
      databasePromise = new Promise((resolve, reject) => {
        // Do not request a fixed database version here. A browser may have a
        // newer local schema from a prior build; opening it with an older version
        // fails before the app can read its offline notes.
        const request = databaseAPI().open(databaseName, databaseVersion);
        request.onupgradeneeded = (event) => {
          const db = request.result;
          repairRequired = event.oldVersion > 0 && event.oldVersion < 5;
          if (event.oldVersion < 1 && !db.objectStoreNames.contains('notes')) {
            db.createObjectStore('notes', {keyPath: 'id'});
          }
          if (event.oldVersion < 1 && !db.objectStoreNames.contains('queue')) {
            const queue = db.createObjectStore('queue', {keyPath: 'id', autoIncrement: true});
            queue.createIndex('note_id', 'note_id', {unique: false});
          }
          if (event.oldVersion < 1 && !db.objectStoreNames.contains('state')) {
            db.createObjectStore('state', {keyPath: 'key'});
          }
          if (event.oldVersion < 3 && db.objectStoreNames.contains('queue')) {
            const queue = event.target.transaction.objectStore('queue');
            if (!queue.indexNames.contains('note_id'))
              queue.createIndex('note_id', 'note_id', {unique: false});
            if (!queue.indexNames.contains('client_sequence'))
              queue.createIndex('client_sequence', 'client_sequence', {unique: false});
          }
          if (event.oldVersion < 5 && !db.objectStoreNames.contains('keys')) {
            db.createObjectStore('keys', {keyPath: 'id'});
          }
          // Note summaries, filled from `notes` on first use (see ensureSummaries).
          if (event.oldVersion < 6 && !db.objectStoreNames.contains('note_meta')) {
            db.createObjectStore('note_meta', {keyPath: 'id'});
          }
        };
        request.onsuccess = async () => {
          request.result.onversionchange = () => {
            request.result.close();
            databasePromise = undefined;
          };
          try {
            const marker = await requestValue(
              request.result
                .transaction('state', 'readonly')
                .objectStore('state')
                .get('vault-local-format'),
            );
            if (!marker?.value && repairRequired) await repairOfflineQueue(request.result);
            resolve(request.result);
          } catch (error) {
            request.result.close();
            databasePromise = undefined;
            reportOfflineStorageFailure(error);
            reject(error);
          }
        };
        request.onerror = () => {
          databasePromise = undefined;
          const error =
            request.error?.name === 'VersionError'
              ? new Error('offline data was created by a newer app version')
              : request.error;
          reportOfflineStorageFailure(error);
          reject(error);
        };
        request.onblocked = onBlocked;
      });
      return databasePromise;
    }

    function reportOfflineStorageFailure(error) {
      onFailure(error);
    }

    // A previous development build could leave an operation without the replay
    // metadata introduced in version 2. Repair it in place: the note snapshot is
    // kept, and the operation can be acknowledged normally instead of making a
    // healthy server look offline forever.
    async function repairOfflineQueue(db) {
      if (!db.objectStoreNames.contains('queue') || !db.objectStoreNames.contains('state')) {
        throw new Error('offline database is missing required stores');
      }

      // Repair in two cursor passes instead of loading the complete queue into
      // memory. The queue can contain a large backlog after a long offline period.
      let largestSequence = 0;
      await withQueueCursor(db, 'readonly', (operation) => {
        if (
          Number.isSafeInteger(operation.client_sequence) &&
          operation.client_sequence > largestSequence
        ) {
          largestSequence = operation.client_sequence;
        }
      });

      const transaction = db.transaction(['queue', 'state'], 'readwrite');
      const queue = transaction.objectStore('queue');
      const state = transaction.objectStore('state');
      const complete = transactionComplete(transaction);
      const savedSequenceRequest = state.get('clientSequence');
      savedSequenceRequest.onsuccess = () => {
        const previousSequence = Number(savedSequenceRequest.result?.value || 0);
        largestSequence = Math.max(largestSequence, previousSequence);
        const cursorRequest = queue.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (cursor) {
            const operation = cursor.value;
            if (!Number.isSafeInteger(operation.client_sequence) || operation.client_sequence < 1) {
              operation.client_sequence = ++largestSequence;
            }
            if (!operationIDPattern.test(operation.op_id || ''))
              operation.op_id = `legacy-${operation.id}`;
            if (operation.type === 'save') operation.type = 'note.save';
            if (operation.type === 'delete') operation.type = 'note.delete';
            if (operation.type === 'preferences') operation.type = 'prefs.save';
            if (!operation.type)
              operation.type =
                operation.kind === 'save'
                  ? 'note.save'
                  : operation.kind === 'delete'
                    ? 'note.delete'
                    : 'prefs.save';
            if (operation.type === 'note.save' && !operation.note) operation.note = operation.data;
            if (operation.type === 'note.save' && !operation.note_id)
              operation.note_id = operation.note?.id;
            if (operation.type === 'prefs.save') operation.note_id = '__prefs__';
            queue.put(operation);
            cursor.continue();
            return;
          }
          state.put({key: 'clientSequence', value: Math.max(previousSequence, largestSequence)});
        };
      };
      await complete;
    }

    function withQueueCursor(db, mode, visit) {
      const transaction = db.transaction(['queue'], mode);
      const cursorRequest = transaction.objectStore('queue').openCursor();
      const complete = transactionComplete(transaction);
      return new Promise((resolve, reject) => {
        cursorRequest.onerror = () => reject(cursorRequest.error);
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            complete.then(resolve, reject);
            return;
          }
          visit(cursor.value, cursor);
          cursor.continue();
        };
      });
    }

    function datasetChangedError() {
      const error = new Error('The notes database changed. Local data has been preserved.');
      error.code = 'server_instance_changed';
      return error;
    }

    function bindDatasetIdentity(identity) {
      // Initial assignment enriches an existing cache, unlike Switch, which
      // clears it. Only that explicitly marked first assignment is adoptable by
      // tabs that read the cache before it had a public identity.
      if (
        boundDatasetIdentity === undefined ||
        (boundDatasetIdentity === null && identity?.initial === true)
      )
        boundDatasetIdentity = identity?.value || null;
    }

    async function assertDataset(keys) {
      const identity = await requestValue(keys.get('dataset-identity'));
      const current = identity?.value || null;
      // Offline startup also binds its tab before using remembered keys or notes.
      bindDatasetIdentity(identity);
      if (current !== boundDatasetIdentity) throw datasetChangedError();
    }

    function withBoundTransaction(names, mode, work) {
      return withTransaction(
        openOfflineDB,
        [...new Set([...names, 'keys'])],
        mode,
        async (stores) => {
          await assertDataset(stores.keys);
          return work(stores, stores.keys.transaction);
        },
      );
    }

    // These records must remain readable while the previous local vault is locked.
    async function inspectDataset(config) {
      return withTransaction(openOfflineDB, ['keys', 'state'], 'readwrite', async (stores) => {
        const identity = await requestValue(stores.keys.get('dataset-identity'));
        bindDatasetIdentity(identity);
        const previous =
          identity?.value || (await requestValue(stores.state.get('serverInstanceID')))?.value;
        const marker = await requestValue(stores.state.get('vault-local-format'));
        const sealed = (mode) => ['encrypted', 'cleaning'].includes(mode);
        const seen = (await requestValue(stores.keys.get('bootstrap')))?.value;
        // Encryption never turns off, and a new epoch comes with a new vault. A server that says
        // otherwise must not get the password, or notes that are not encrypted.
        const lostEncryption = sealed(seen?.mode) && !sealed(config.mode);
        const vaultChanged =
          lostEncryption ||
          Boolean(
            marker?.vaultID &&
            (config.mode === 'legacy' ||
              marker.vaultID !== config.vault_id ||
              (marker.epoch ?? config.epoch) !== config.epoch),
          );
        const changed = Boolean(
          (config.instance_id &&
            ((previous && previous !== config.instance_id) ||
              (expectedInstanceID && expectedInstanceID !== config.instance_id))) ||
          vaultChanged ||
          (identity?.value || null) !== boundDatasetIdentity,
        );
        if (changed) {
          expectedInstanceID ||= previous || null;
          return {changed: true, lostEncryption};
        }
        if (!sealed(config.mode)) await requestValue(stores.keys.delete(CLEAN_STORAGE));
        else if (!previous && !seen && !marker)
          await requestValue(stores.keys.put({id: CLEAN_STORAGE}));
        if (config.instance_id) {
          expectedInstanceID = config.instance_id;
          boundDatasetIdentity = config.instance_id;
          await requestValue(
            stores.keys.put({
              id: 'dataset-identity',
              value: expectedInstanceID,
              initial: identity ? identity.initial === true : true,
            }),
          );
        }
        return {changed: false};
      });
    }

    async function switchDataset(config) {
      if (!config.instance_id) throw new Error('The server did not identify its notes database.');
      const cleared = await withTransaction(
        openOfflineDB,
        ['notes', 'note_meta', 'queue', 'state', 'keys'],
        'readwrite',
        async (stores) => {
          const identity = await requestValue(stores.keys.get('dataset-identity'));
          // Another tab may already have switched and started editing. Never clear it again.
          if (identity?.value === config.instance_id && boundDatasetIdentity !== config.instance_id)
            return false;
          await assertDataset(stores.keys);
          for (const store of Object.values(stores)) await requestValue(store.clear());
          await requestValue(stores.keys.put({id: 'dataset-identity', value: config.instance_id}));
          await requestValue(stores.keys.put({id: 'bootstrap', value: config}));
          await requestValue(
            stores.state.put({key: 'serverInstanceID', value: config.instance_id}),
          );
          await requestValue(stores.state.put({key: 'serverReconciliationRequired', value: true}));
          await requestValue(stores.state.put({key: FILES_DISCARDED, value: true}));
          return true;
        },
      );
      if (cleared) await clearRememberedKey();
      lockVaultLocal();
      // Keep this page fenced until reload: its timers and in-flight callbacks
      // still belong to the previous dataset, even though clearing succeeded.
      return cleared;
    }

    // Every write to `notes` also writes its summary, in the same transaction, so the
    // two stores cannot disagree whichever code path changes a note.
    function withSummaries(stores) {
      const {notes, note_meta: summaries} = stores;
      const mirrored = new Proxy(notes, {
        get(target, property) {
          if (property === 'put')
            return (note) => {
              summaries.put(summarize(note));
              return target.put(note);
            };
          if (property === 'delete')
            return (id) => {
              summaries.delete(id);
              return target.delete(id);
            };
          if (property === 'clear')
            return () => {
              summaries.clear();
              return target.clear();
            };
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return {...stores, notes: mirrored};
    }

    async function withOfflineStore(requested, mode, work) {
      const names = requested.includes('notes') ? [...requested, 'note_meta'] : requested;
      try {
        // Include the format marker in the same transaction as every operation.
        // IndexedDB then serializes it with migration's marker write, so a tab
        // opened before cutover cannot write plaintext after conversion starts.
        return await withBoundTransaction(
          [...new Set([...names, 'state'])],
          mode,
          async (stores, transaction) => {
            const marker = await requestValue(stores.state.get('vault-local-format'));
            if (marker?.value === 2) throw new Error('local vault migration in progress');
            if (marker?.value === 1) {
              if (
                !localCryptor ||
                (marker.vaultID && marker.vaultID !== localVaultID) ||
                (marker.epoch && marker.epoch !== localVaultEpoch)
              ) {
                throw new Error('local vault is locked');
              }
            } else if (localCryptor) {
              throw new Error('local vault has changed');
            }
            const selected = Object.fromEntries(names.map((name) => [name, stores[name]]));
            const opened = localCryptor
              ? encryptedStores(selected, localCryptor, transaction)
              : selected;
            return work(names === requested ? opened : withSummaries(opened));
          },
        );
      } catch (error) {
        if (
          error?.name === 'QuotaExceededError' ||
          error?.name === 'InvalidStateError' ||
          error?.name === 'TransactionInactiveError'
        ) {
          reportOfflineStorageFailure(error);
        }
        throw error;
      }
    }

    async function vaultLocalFormat() {
      const db = await openOfflineDB();
      const marker = await requestValue(
        db.transaction('state', 'readonly').objectStore('state').get('vault-local-format'),
      );
      return marker?.value === 1 || marker?.value === 2;
    }

    async function checkServerIdentity(instanceID) {
      return withOfflineStore(['queue', 'state'], 'readwrite', async (stores) => {
        const previous = (await requestValue(stores.state.get('serverInstanceID')))?.value;
        const changed = previous !== instanceID;
        if (previous && changed) {
          const records = await requestValue(stores.state.getAll());
          const pending = await requestValue(stores.queue.openCursor());
          const guarded = records.some(({key}) => onlyOnThisDevice(key));
          if (pending || guarded) return {blocked: true};
        }
        if (changed) {
          await requestValue(stores.state.delete(TAG_RENAMES));
          // Persist reconciliation with the identity: a failed snapshot must be
          // retried on the next visit, even if another tab already saw this ID.
          await requestValue(stores.state.put({key: 'syncSequence', value: 0}));
          await requestValue(stores.state.put({key: 'serverInstanceID', value: instanceID}));
          await requestValue(stores.state.put({key: 'serverReconciliationRequired', value: true}));
        }
        return {
          changed,
          reconcile:
            changed ||
            Boolean((await requestValue(stores.state.get('serverReconciliationRequired')))?.value),
        };
      });
    }

    async function vaultLocalMetadata() {
      const db = await openOfflineDB();
      return requestValue(
        db.transaction('state', 'readonly').objectStore('state').get('vault-local-format'),
      );
    }

    // The record goes even when the browser refuses the cache, and opens nothing without it.
    const clearRememberedKey = () =>
      root.VylkRememberedKey.clear().catch((error) =>
        console.warn('could not delete the remembered key', error),
      );

    async function forgetRememberedVaultRoot() {
      // A key of another dataset stays.
      await rememberedRecord();
      await clearRememberedKey();
      await withBoundTransaction(['keys'], 'readwrite', (stores) =>
        requestValue(stores.keys.delete('root')),
      );
    }

    const rememberedRecord = () =>
      withBoundTransaction(['keys'], 'readonly', (stores) => requestValue(stores.keys.get('root')));

    const rememberedVaultRoot = async () => root.VylkRememberedKey.open(await rememberedRecord());

    async function cachedVaultBootstrap() {
      const db = await openOfflineDB();
      const saved = await requestValue(
        db.transaction('keys', 'readonly').objectStore('keys').get('bootstrap'),
      );
      return saved?.value || null;
    }

    async function cacheVaultBootstrap(value) {
      await withBoundTransaction(['keys'], 'readwrite', (stores) =>
        requestValue(stores.keys.put({id: 'bootstrap', value})),
      );
    }

    async function cachedVaultWrappers() {
      const db = await openOfflineDB();
      const saved = await requestValue(
        db.transaction('keys', 'readonly').objectStore('keys').get('wrappers'),
      );
      return saved?.value || null;
    }

    async function cacheVaultWrappers(value) {
      await withBoundTransaction(['keys'], 'readwrite', (stores) =>
        requestValue(stores.keys.put({id: 'wrappers', value})),
      );
    }

    async function migrateVaultLocal(cryptor, vaultID, epoch) {
      const matchesVault = (marker) => marker.vaultID === vaultID && marker.epoch === epoch;
      const needsMigration = await withBoundTransaction(['state'], 'readwrite', async (stores) => {
        const marker = await requestValue(stores.state.get('vault-local-format'));
        if (marker?.value === 1 && matchesVault(marker)) return false;
        if (marker?.value === 1 || (marker?.value === 2 && marker.vaultID && !matchesVault(marker)))
          throw new Error('local vault changed during migration');
        await requestValue(stores.state.put({key: 'vault-local-format', value: 2, vaultID, epoch}));
        // From here on no sync can write, nor give back its lease.
        await requestValue(stores.state.delete('syncLease'));
        return true;
      });
      if (!needsMigration) return;
      for (const name of ['notes', 'note_meta', 'queue', 'state']) {
        await withBoundTransaction([...new Set([name, 'state'])], 'readwrite', async (stores) => {
          const marker = await requestValue(stores.state.get('vault-local-format'));
          if (marker?.value === 1 && matchesVault(marker)) return;
          if (marker?.value !== 2 || !matchesVault(marker))
            throw new Error('local vault changed during migration');
          await new Promise((resolve, reject) => {
            const cursorRequest = stores[name].openCursor();
            cursorRequest.onerror = () => reject(cursorRequest.error);
            cursorRequest.onsuccess = () => {
              const cursor = cursorRequest.result;
              if (!cursor) {
                resolve();
                return;
              }
              try {
                if (
                  !cursor.value.vault_ciphertext &&
                  !(name === 'state' && cursor.value.key === 'vault-local-format')
                ) {
                  cursor.update(cryptor.encryptRecord(name, cursor.value));
                }
                cursor.continue();
              } catch (error) {
                reject(error);
              }
            };
          });
        });
      }
      await withBoundTransaction(['state'], 'readwrite', async (stores) => {
        const marker = await requestValue(stores.state.get('vault-local-format'));
        if (marker?.value === 1 && matchesVault(marker)) return;
        if (marker?.value !== 2 || !matchesVault(marker))
          throw new Error('local vault changed during migration');
        await requestValue(stores.state.put({key: 'vault-local-format', value: 1, vaultID, epoch}));
      });
    }

    // `remember` is the vault key's bytes on a device that stays signed in. `resuming` keeps the
    // remembered key only while it is still there: signing out in another tab deletes it.
    async function unlockVaultLocal(
      rootKey,
      vaultID,
      remember = null,
      epoch = 1,
      {resuming = false} = {},
    ) {
      let marker = await vaultLocalMetadata();
      let encrypted = marker?.value === 1;
      const previousEpochDiffers =
        marker?.epoch === undefined ? encrypted && epoch > 1 : marker.epoch !== epoch;
      if (
        (encrypted || marker?.value === 2) &&
        ((marker.vaultID && marker.vaultID !== vaultID) || previousEpochDiffers)
      ) {
        await discardVaultLocalData({vaultID, epoch});
        marker = null;
        encrypted = false;
      }
      const cryptor = await root.VylkVaultLocal.fromRoot(rootKey, vaultID, {
        allowPlaintext: !encrypted,
      });
      try {
        // Without it, this device asks for the password on the next visit.
        const record =
          remember &&
          (await root.VylkRememberedKey.seal(remember, vaultID, epoch).catch((error) => {
            console.warn('could not remember the vault key', error);
            return null;
          }));
        if (!encrypted) await migrateVaultLocal(cryptor, vaultID, epoch);
        cryptor.setAllowPlaintext(false);
        await withBoundTransaction(['keys', 'state'], 'readwrite', async (stores) => {
          const current = await requestValue(stores.state.get('vault-local-format'));
          if (
            current?.value !== 1 ||
            (current.vaultID && current.vaultID !== vaultID) ||
            (current.epoch && current.epoch !== epoch)
          ) {
            throw new Error('local vault changed during unlock');
          }
          if (resuming) {
            if (!(await requestValue(stores.keys.get('root'))))
              throw new Error('the remembered key was deleted');
          } else if (record) await requestValue(stores.keys.put(record));
          else await requestValue(stores.keys.delete('root'));
          await requestValue(
            stores.state.put({key: 'vault-local-format', value: 1, vaultID, epoch}),
          );
        });
        localCryptor?.close();
        localCryptor = cryptor;
        localVaultID = vaultID;
        localVaultEpoch = epoch;
      } catch (error) {
        cryptor.close();
        throw error;
      }
    }

    function lockVaultLocal() {
      summariesReady = null;
      localCryptor?.close();
      localCryptor = null;
      localVaultID = null;
      localVaultEpoch = null;
    }

    function getLocalNote(id) {
      return withOfflineStore(['notes'], 'readonly', (stores) =>
        requestValue(stores.notes.get(id)),
      );
    }

    function putLocalNote(note) {
      return withOfflineStore(['notes'], 'readwrite', (stores) =>
        requestValue(stores.notes.put(note)),
      );
    }

    function removeLocalNote(id) {
      return withOfflineStore(['notes'], 'readwrite', (stores) =>
        requestValue(stores.notes.delete(id)),
      );
    }

    // Builds summaries for notes stored before the summary store existed, or whose excerpts
    // an older version wrote, once per dataset; the flag lives in `state`, so clearing the stores clears it too.
    function ensureSummaries() {
      summariesReady ||= withOfflineStore(['notes', 'state'], 'readwrite', async (stores) => {
        if ((await requestValue(stores.state.get('noteSummaries')))?.value === SUMMARY_VERSION)
          return;
        await requestValue(stores.note_meta.clear());
        for (const note of await requestValue(stores.notes.getAll()))
          stores.note_meta.put(summarize(note));
        await requestValue(stores.state.put({key: 'noteSummaries', value: SUMMARY_VERSION}));
      }).catch((error) => {
        summariesReady = null;
        throw error;
      });
      return summariesReady;
    }

    function compareNotes(a, b) {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned && Number(a.pin_order || 0) !== Number(b.pin_order || 0))
        return Number(b.pin_order || 0) - Number(a.pin_order || 0);
      return (
        (b.updated_at || '').localeCompare(a.updated_at || '') ||
        String(a.id).localeCompare(String(b.id))
      );
    }

    // Every live note without its body, in list order; `deleted` keeps tombstones too.
    async function getNoteSummaries({deleted = false} = {}) {
      await ensureSummaries();
      // Read and decrypted in pages, between which the browser can draw and take input.
      const summaries = await withOfflineStore(['notes'], 'readonly', async (stores) => {
        const found = [];
        let page;
        do {
          const after = page && root.IDBKeyRange.lowerBound(page.at(-1).id, true);
          page = await requestValue(stores.note_meta.getAll(after, SUMMARY_PAGE));
          found.push(...page);
        } while (page.length === SUMMARY_PAGE);
        return found;
      });
      return (deleted ? summaries : summaries.filter((note) => !note.deleted)).sort(compareNotes);
    }

    // One live note without its body, or null.
    async function getNoteSummary(id) {
      await ensureSummaries();
      const summary = await withOfflineStore(['notes'], 'readonly', (stores) =>
        requestValue(stores.note_meta.get(id)),
      );
      return summary && !summary.deleted ? summary : null;
    }

    // Notes whose title, tags, or body contain every term, by id, each with its body's
    // first matching line ('' when only the title or tags match). Bodies are read a batch
    // at a time and dropped, so memory stays flat; `within` narrows the scan to earlier
    // matches, and an aborted `signal` stops it between batches, returning null.
    async function searchNotes(terms, {within = null, signal = null} = {}) {
      const ids = within
        ? [...within.keys()]
        : await withOfflineStore(['notes'], 'readonly', (stores) =>
            requestValue(stores.notes.getAllKeys()),
          );
      const found = new Map();
      for (let index = 0; index < ids.length; index += SEARCH_BATCH) {
        if (signal?.aborted) return null;
        const batch = ids.slice(index, index + SEARCH_BATCH);
        const notes = await withOfflineStore(['notes'], 'readonly', (stores) =>
          Promise.all(batch.map((id) => requestValue(stores.notes.get(id)))),
        );
        for (const note of notes)
          if (note && !note.deleted && matches(note, terms, note.content))
            found.set(note.id, excerpt(note.content, terms));
        // Yield so typing and rendering stay responsive between batches.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return signal?.aborted ? null : found;
    }

    async function nextLocalPinOrder() {
      return withOfflineStore(['state'], 'readwrite', async (stores) => {
        const current = Number((await requestValue(stores.state.get('pinOrder')))?.value || 0);
        const next = Math.max(Date.now(), current + 1);
        await requestValue(stores.state.put({key: 'pinOrder', value: next}));
        return next;
      });
    }

    function getOfflineState(key) {
      return withOfflineStore(['state'], 'readonly', async (stores) => {
        const value = await requestValue(stores.state.get(key));
        return value && value.value;
      });
    }

    // Whether this device knows every note, so that one it does not have is gone. Not before the
    // first download has finished, nor while a later one is stored in parts.
    function noteListComplete() {
      return withOfflineStore(['state'], 'readonly', async (stores) => {
        const [known, starting, coming] = await Promise.all(
          ['serverInstanceID', 'serverReconciliationRequired', NOTES_COMING].map((key) =>
            requestValue(stores.state.get(key)),
          ),
        );
        return Boolean(known?.value && !starting?.value && !coming?.value);
      });
    }

    // Tag renames and removals that notes still to be downloaded have to get.
    const getTagRenames = async () => (await getOfflineState(TAG_RENAMES)) || [];
    function changeTagRenames(change) {
      return withOfflineStore(['state'], 'readwrite', async (stores) => {
        const next = change((await requestValue(stores.state.get(TAG_RENAMES)))?.value || []);
        await requestValue(
          next.length
            ? stores.state.put({key: TAG_RENAMES, value: next})
            : stores.state.delete(TAG_RENAMES),
        );
      });
    }

    function setOfflineState(key, value) {
      return withOfflineStore(['state'], 'readwrite', (stores) =>
        requestValue(stores.state.put({key, value})),
      );
    }

    function saveTagSettings(value, {sent}) {
      return withOfflineStore(['state'], 'readwrite', async (stores) => {
        await requestValue(stores.state.put({key: 'tagSettings', value}));
        await requestValue(
          sent
            ? stores.state.put({key: TAG_SETTINGS_SENT, value: true})
            : stores.state.delete(TAG_SETTINGS_SENT),
        );
      });
    }

    function unresolvedConflictKey(noteID) {
      return `unresolvedConflict:${noteID}`;
    }

    function rejectedSyncKey(noteID) {
      return `rejectedSync:${noteID}`;
    }

    function getUnresolvedConflict(noteID) {
      return getOfflineState(unresolvedConflictKey(noteID));
    }

    function unresolvedConflicts() {
      return withOfflineStore(['state'], 'readonly', async (stores) =>
        (await requestValue(stores.state.getAll())).flatMap(({key, value}) =>
          key.startsWith(unresolvedConflictKey('')) && value ? [value] : [],
        ),
      );
    }

    function setUnresolvedConflict(conflict) {
      return setOfflineState(unresolvedConflictKey(conflict.note_id), conflict);
    }

    function mergeQueuedPreferencePayload(existing, operation) {
      const existingPatch = existing.prefs?._sync_patch;
      const nextPatch = operation.prefs?._sync_patch;
      if (!existingPatch || !nextPatch) {
        existing.base_revision = operation.base_revision;
        existing.prefs = operation.prefs;
        return;
      }
      const patch = {...existingPatch};
      const base = {...(existing.prefs?._sync_base || {})};
      const nextBase = operation.prefs?._sync_base || {};
      Object.entries(nextPatch).forEach(([key, value]) => {
        if (!(key in base)) base[key] = nextBase[key];
        patch[key] = value;
      });
      existing.prefs = {...operation.prefs, _sync_patch: patch, _sync_base: base};
    }

    async function queueOperationInStores(stores, operation) {
      if (
        operation.type === 'note.save' ||
        operation.type === 'note.delete' ||
        operation.type === 'note.pin' ||
        operation.type === 'prefs.save'
      ) {
        await requestValue(stores.state.delete(rejectedSyncKey(operation.note_id)));
      }
      if (
        operation.type === 'note.save' ||
        operation.type === 'note.pin' ||
        operation.type === 'prefs.save'
      ) {
        const queued = await requestValue(stores.queue.index('note_id').getAll(operation.note_id));
        if (operation.type === 'note.pin') {
          const initialSave = queued
            .filter(
              (item) =>
                !item.attempted_at &&
                !item.sealed &&
                item.type === 'note.save' &&
                Number(item.base_revision || 0) === 0,
            )
            .sort((left, right) => right.client_sequence - left.client_sequence)[0];
          if (initialSave?.note) {
            initialSave.note.pinned = Boolean(operation.pinned);
            initialSave.note.pin_order = operation.pin_order || 0;
            await requestValue(stores.queue.put(initialSave));
            return;
          }
        }
        const existing = queued
          // Once a request has been attempted, its op_id/client_sequence and
          // payload are immutable. A later edit must get a new queue identity so
          // an acknowledgement for the old payload cannot remove the new edit. A sealed one
          // was queued before manual sync was turned on, which a later edit must not join.
          .filter((item) => !item.attempted_at && !item.sealed && item.type === operation.type)
          .sort((left, right) => right.client_sequence - left.client_sequence)[0];
        if (existing) {
          if (operation.type === 'prefs.save') mergeQueuedPreferencePayload(existing, operation);
          else if (operation.type === 'note.pin') {
            existing.base_revision = operation.base_revision;
            existing.pinned = operation.pinned;
          } else {
            existing.base_revision = operation.base_revision;
            existing.note = operation.note;
            existing.prefs = operation.prefs;
          }
          await requestValue(stores.queue.put(existing));
          return;
        }
      }
      const state = await requestValue(stores.state.get('clientSequence'));
      const sequence = Number(state?.value || 0) + 1;
      operation.client_sequence = sequence;
      operation.op_id = createID();
      await requestValue(stores.queue.add(operation));
      await requestValue(stores.state.put({key: 'clientSequence', value: sequence}));
    }

    function queueOperation(operation) {
      return withOfflineStore(['queue', 'state'], 'readwrite', (stores) =>
        queueOperationInStores(stores, operation),
      ).then((result) => {
        onSyncRequested();
        return result;
      });
    }

    const sameNote = (left, right) =>
      ['title', 'tags', 'content', 'sensitive', 'pinned', 'pin_order'].every(
        (field) => (left[field] || '') === (right[field] || ''),
      );

    // `seen` is the stored note the change was made from, or null when there was none. When
    // another tab has changed it since, nothing is written and the result is null.
    async function saveLocalNoteAndQueue(note, operation, expectedNote = null, seen = undefined) {
      const saved = await withOfflineStore(
        ['notes', 'queue', 'state'],
        'readwrite',
        async (stores) => {
          const stored =
            expectedNote || seen !== undefined
              ? await requestValue(stores.notes.get(note.id))
              : null;
          if (stored && seen !== undefined && !(seen && sameNote(stored, seen))) return null;
          const current = expectedNote ? stored : null;
          // An acknowledgement can commit after the editor's read. Advance only
          // when the base text is unchanged, never across a real remote edit.
          if (
            current &&
            current.revision > operation.base_revision &&
            current.revision >= expectedNote.revision &&
            Boolean(current.sensitive) === Boolean(expectedNote.sensitive) &&
            ['title', 'tags', 'content'].every((field) => current[field] === expectedNote[field])
          ) {
            note = {
              ...note,
              revision: current.revision,
              base_revision: current.pending ? current.base_revision : current.revision,
              base_content: current.pending ? current.base_content : current.content,
              base_title: current.pending ? current.base_title : current.title,
              base_tags: current.pending ? current.base_tags : current.tags,
            };
            operation = {...operation, base_revision: note.base_revision, note};
          }
          await requestValue(stores.notes.put(note));
          await queueOperationInStores(stores, operation);
          return note;
        },
      );
      if (saved) onSyncRequested();
      return saved;
    }

    async function removeLocalNoteAndQueue(id, operation) {
      await withOfflineStore(['notes', 'queue', 'state'], 'readwrite', async (stores) => {
        await requestValue(stores.notes.delete(id));
        await queueOperationInStores(stores, operation);
      });
      onSyncRequested();
    }

    function removeLocalNoteAndSupersede(id, afterSequence) {
      return withOfflineStore(['notes', 'queue'], 'readwrite', async (stores) => {
        await requestValue(stores.notes.delete(id));
        await supersede(stores.queue, id, afterSequence);
      });
    }

    function hasPendingOperations() {
      return withOfflineStore(
        ['queue'],
        'readonly',
        async (stores) => (await requestValue(stores.queue.count())) > 0,
      );
    }

    // The IDs of the notes and files with changes to send, without reading any note.
    function pendingChanges() {
      return withOfflineStore(['queue'], 'readonly', async (stores) => {
        const byNote = stores.queue.index('note_id');
        const notes = await root.VylkIndexedDB.uniqueKeys(byNote);
        notes.delete('__prefs__');
        const ofFiles = notes.delete('__assets__')
          ? await requestValue(byNote.getAll('__assets__'))
          : [];
        const files = new Set(ofFiles.flatMap(({asset}) => (asset ? [asset.id] : [])));
        return {notes, files};
      });
    }

    function pendingOperations() {
      return withOfflineStore(['queue'], 'readonly', async (stores) => {
        const items = await requestValue(stores.queue.getAll());
        return items.sort((a, b) => a.client_sequence - b.client_sequence);
      });
    }

    // Parts what is queued now from every later edit, which gets an operation of its own.
    function sealQueue() {
      return withOfflineStore(['queue'], 'readwrite', async (stores) => {
        for (const operation of await requestValue(stores.queue.getAll()))
          if (!operation.sealed) await requestValue(stores.queue.put({...operation, sealed: true}));
      });
    }

    async function repairSyncSequenceGap(expectedSequence) {
      if (!Number.isSafeInteger(expectedSequence) || expectedSequence < 1) return false;
      return withOfflineStore(['queue', 'state'], 'readwrite', async (stores) => {
        const operations = (await requestValue(stores.queue.getAll())).sort(
          (left, right) => left.client_sequence - right.client_sequence || left.id - right.id,
        );
        const unsent = operations.filter(
          (operation) => operation.client_sequence >= expectedSequence,
        );
        if (!unsent.length) return false;
        let sequence = expectedSequence;
        for (const operation of unsent) {
          // The server returned 409 before applying this request, so these rows
          // are safe to re-arm and close the local sequence gap. A normal
          // acknowledgement never changes an attempted row.
          if (operation.client_sequence !== sequence || operation.attempted_at) {
            operation.client_sequence = sequence;
            delete operation.attempted_at;
            await requestValue(stores.queue.put(operation));
          }
          sequence++;
        }
        // These operations have not reached the server (it explicitly requested
        // expectedSequence), so it is safe to close the local numbering gap and
        // let future edits continue immediately after the repaired queue.
        await requestValue(stores.state.put({key: 'clientSequence', value: sequence - 1}));
        return true;
      });
    }

    async function hasPendingOperation(noteID) {
      return withOfflineStore(['queue', 'state'], 'readonly', async (stores) => {
        const item = await requestValue(stores.queue.index('note_id').get(noteID));
        if (item) return true;
        return Boolean(await requestValue(stores.state.get(rejectedSyncKey(noteID))));
      });
    }

    function pendingOperationsForNote(noteID) {
      return withOfflineStore(['queue'], 'readonly', (stores) =>
        requestValue(stores.queue.index('note_id').getAll(noteID)),
      );
    }

    function latestLaterOperation(operations, current, type) {
      return operations
        .filter(
          (operation) =>
            operation.client_sequence > current.client_sequence && operation.type === type,
        )
        .sort((left, right) => right.client_sequence - left.client_sequence)[0];
    }

    function queueOperationPayload(operation) {
      return JSON.stringify({
        type: operation.type,
        note_id: operation.note_id,
        base_revision: operation.base_revision,
        note: operation.note && {
          id: operation.note.id,
          title: operation.note.title,
          tags: operation.note.tags,
          sensitive: operation.note.sensitive,
          content: operation.note.content,
          base_revision: operation.note.base_revision,
          base_content: operation.note.base_content,
          base_title: operation.note.base_title,
          base_tags: operation.note.base_tags,
          pinned: operation.note.pinned,
          pin_order: operation.note.pin_order,
        },
        pinned: operation.pinned,
        prefs: operation.prefs || null,
        delete_assets: Boolean(operation.delete_assets),
        asset: operation.asset || null,
      });
    }

    function removePendingOperationIfIdentityMatches(id, expectedOperation) {
      return withOfflineStore(['queue'], 'readwrite', async (stores) => {
        const operation = await requestValue(stores.queue.get(id));
        if (
          !operation ||
          operation.op_id !== expectedOperation.op_id ||
          operation.client_sequence !== expectedOperation.client_sequence ||
          queueOperationPayload(operation) !== queueOperationPayload(expectedOperation)
        )
          return false;
        await requestValue(stores.queue.delete(id));
        return true;
      });
    }

    async function quarantineQueueOperation(operation, reason) {
      return withOfflineStore(['queue', 'state'], 'readwrite', async (stores) => {
        const queued = await requestValue(stores.queue.get(operation.id));
        if (
          !queued ||
          queued.op_id !== operation.op_id ||
          queued.client_sequence !== operation.client_sequence ||
          queueOperationPayload(queued) !== queueOperationPayload(operation)
        )
          return false;
        // A refused file is kept with its upload.
        if (operation.type !== 'asset.create')
          await requestValue(
            stores.state.put({
              key: rejectedSyncKey(operation.note_id),
              value: {
                op_id: operation.op_id,
                client_sequence: operation.client_sequence,
                note_id: operation.note_id,
                type: operation.type,
                reason: reason || 'server rejected the operation',
                rejected_at: new Date().toISOString(),
              },
            }),
          );
        queued.type = 'noop';
        delete queued.note;
        delete queued.prefs;
        delete queued.asset;
        delete queued.base_revision;
        queued.rejected = true;
        queued.rejected_reason = reason || 'server rejected the operation';
        await requestValue(stores.queue.put(queued));
        return true;
      });
    }

    async function syncDeviceID() {
      let deviceID = await getOfflineState('deviceID');
      if (!deviceID) {
        deviceID = `device_${createID()}`;
        await setOfflineState('deviceID', deviceID);
      }
      return deviceID;
    }

    async function rebaseQueuedNoteOperations(noteID, acknowledgedID, revision, baseNote) {
      return withOfflineStore(['queue'], 'readwrite', async (stores) => {
        const operations = await requestValue(stores.queue.index('note_id').getAll(noteID));
        return rebaseNoteOperations(stores.queue, operations, acknowledgedID, revision, baseNote);
      });
    }

    function rebaseNoteOperations(queue, operations, acknowledgedID, revision, baseNote) {
      let hasLater = false;
      operations.forEach((operation) => {
        if (
          operation.id === acknowledgedID ||
          operation.client_sequence < 1 ||
          operation.attempted_at
        )
          return;
        if (
          operation.type === 'note.save' ||
          operation.type === 'note.delete' ||
          operation.type === 'note.pin'
        ) {
          operation.base_revision = revision;
          if (operation.note) {
            operation.note.base_revision = revision;
            operation.note.base_content = baseNote.content;
            operation.note.base_title = baseNote.title;
            operation.note.base_tags = baseNote.tags;
          }
          queue.put(operation);
          hasLater = true;
        }
      });
      return hasLater;
    }

    function commitNoteAcknowledgement(operation, acknowledgement) {
      // Serialize the entire read/modify/write with saves in every tab. Separate
      // transactions can overwrite a newer edit with the acknowledgement's read.
      return withOfflineStore(['notes', 'queue'], 'readwrite', async (stores) => {
        const queued = await requestValue(stores.queue.get(operation.id));
        if (
          !queued ||
          queued.op_id !== operation.op_id ||
          queued.client_sequence !== operation.client_sequence ||
          queueOperationPayload(queued) !== queueOperationPayload(operation)
        )
          return null;
        const operations = await requestValue(
          stores.queue.index('note_id').getAll(operation.note_id),
        );
        const local = await requestValue(stores.notes.get(operation.note_id));
        const revision = acknowledgement.revision;
        const baseNote = operation.type === 'note.save' ? operation.note : local;
        if (baseNote)
          rebaseNoteOperations(stores.queue, operations, operation.id, revision, baseNote);
        const hasLater = operations.some(
          (item) =>
            item.client_sequence > operation.client_sequence &&
            ['note.save', 'note.pin', 'note.delete'].includes(item.type),
        );
        const laterPin = latestLaterOperation(operations, operation, 'note.pin');
        if (local) {
          const pinned =
            operation.type === 'note.pin' && !laterPin
              ? Boolean(operation.pinned)
              : Boolean(local.pinned);
          const pinOrder = laterPin
            ? local.pin_order
            : pinned
              ? acknowledgement.pin_order || local.pin_order || 0
              : 0;
          await requestValue(
            stores.notes.put({
              ...local,
              revision,
              pinned,
              pin_order: pinOrder,
              pending: hasLater,
              base_revision: hasLater ? revision : null,
              ...(operation.type === 'note.save'
                ? {
                    base_content: hasLater ? operation.note.content : null,
                    base_title: hasLater ? operation.note.title : null,
                    base_tags: hasLater ? operation.note.tags : null,
                    ...(hasLater || !acknowledgement.updated_at
                      ? {}
                      : {
                          updated_at: acknowledgement.updated_at,
                          tags: acknowledgement.tags ?? local.tags,
                        }),
                  }
                : {}),
            }),
          );
        }
        await requestValue(stores.queue.delete(operation.id));
        return {revision, baseRevision: hasLater ? revision : null};
      });
    }

    async function supersede(queue, id, afterSequence) {
      const operations = await requestValue(queue.index('note_id').getAll(id));
      operations.forEach((operation) => {
        if (operation.client_sequence > afterSequence && !operation.attempted_at) {
          operation.type = 'noop';
          queue.put(operation);
        }
      });
    }

    function supersedeQueuedNoteOperations(noteID, afterSequence) {
      return withOfflineStore(['queue'], 'readwrite', (stores) =>
        supersede(stores.queue, noteID, afterSequence),
      );
    }

    async function discardVaultLocalData(preserveMetadataFor = null) {
      beforeClear();
      lockVaultLocal();
      await clearRememberedKey();
      const db = await openOfflineDB();
      summariesReady = null;
      const names = ['notes', 'note_meta', 'queue', 'state', 'keys'].filter((name) =>
        db.objectStoreNames.contains(name),
      );
      await withBoundTransaction(names, 'readwrite', async (stores) => {
        // Sign-in may already have cached the incoming vault's bootstrap and
        // wrappers. Keep only those matching it, never the old root or note data.
        const retained = [];
        for (const id of ['dataset-identity', CLEAN_STORAGE]) {
          const record = await requestValue(stores.keys.get(id));
          if (record) retained.push(record);
        }
        if (preserveMetadataFor && stores.keys) {
          for (const id of ['bootstrap', 'wrappers']) {
            const record = await requestValue(stores.keys.get(id));
            if (
              record?.value?.vault_id === preserveMetadataFor.vaultID &&
              record.value.epoch === preserveMetadataFor.epoch
            )
              retained.push(record);
          }
        }
        for (const name of names) stores[name].clear();
        for (const record of retained) stores.keys.put(record);
        stores.state.put({key: 'vault-local-format', value: 2});
        stores.state.put({key: FILES_DISCARDED, value: true});
      });
    }

    // Takes a file's operations out of the queue. False when one may have reached the server.
    function withdrawAssetOperations(id) {
      return withOfflineStore(['queue'], 'readwrite', async (stores) => {
        const queued = await requestValue(stores.queue.index('note_id').getAll('__assets__'));
        const unsent = queued.filter(({asset, attempted_at}) => asset?.id === id && !attempted_at);
        if (!unsent.some(({type}) => type === 'asset.create')) return false;
        for (const operation of unsent) {
          operation.type = 'noop';
          delete operation.asset;
          await requestValue(stores.queue.put(operation));
        }
        return true;
      });
    }

    async function closeOfflineDatabaseConnection() {
      lockVaultLocal();
      const dbPromise = databasePromise;
      databasePromise = undefined;
      if (!dbPromise) return;
      try {
        (await dbPromise).close();
      } catch (_) {}
    }

    return Object.freeze({
      CLEAN_STORAGE,
      FILES_DISCARDED,
      NOTES_COMING,
      TAG_RENAMES,
      changeTagRenames,
      getTagRenames,
      noteListComplete,
      onlyOnThisDevice,
      TAG_SETTINGS_SENT,
      checkServerIdentity,
      inspectDataset,
      switchDataset,
      cachedVaultBootstrap,
      cachedVaultWrappers,
      cacheVaultBootstrap,
      cacheVaultWrappers,
      discardVaultLocalData,
      closeOfflineDatabaseConnection,
      commitNoteAcknowledgement,
      getLocalNote,
      getNoteSummaries,
      getNoteSummary,
      getOfflineState,
      getUnresolvedConflict,
      hasPendingOperation,
      latestLaterOperation,
      lockVaultLocal,
      nextLocalPinOrder,
      openOfflineDB,
      hasPendingOperations,
      pendingChanges,
      pendingOperations,
      pendingOperationsForNote,
      putLocalNote,
      quarantineQueueOperation,
      queueOperation,
      queueOperationInStores,
      queueOperationPayload,
      rebaseQueuedNoteOperations,
      removeLocalNote,
      removeLocalNoteAndQueue,
      removeLocalNoteAndSupersede,
      removePendingOperationIfIdentityMatches,
      repairSyncSequenceGap,
      sealQueue,
      sameNote,
      saveLocalNoteAndQueue,
      searchNotes,
      setOfflineState,
      saveTagSettings,
      setUnresolvedConflict,
      supersedeQueuedNoteOperations,
      syncDeviceID,
      unresolvedConflictKey,
      unresolvedConflicts,
      unlockVaultLocal,
      withdrawAssetOperations,
      forgetRememberedVaultRoot,
      rememberedVaultRoot,
      vaultLocalFormat,
      vaultLocalMetadata,
      withOfflineStore,
    });
  }

  root.VylkOfflineStore = Object.freeze({create});
})(globalThis);
