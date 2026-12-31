(function (root) {
  'use strict';

  // A browser can leave what a database held on the disk after it is overwritten or deleted:
  // here, notes from before encryption, and the vault key as older versions stored it.
  // Only clearing all of the site's storage removes that. It happens once, when no change waits
  // on this device and no other tab is open, and the notes then download again.
  const DATABASES = ['vylk-offline', 'vylk-assets'];
  const STORES = ['keys', 'state', 'queue'];
  const TAB_COUNT_MS = 1_000;
  const DELETE_MS = 10_000;
  const RETRY_MS = 24 * 60 * 60 * 1_000;
  const PERSIST_ASKED = 'vylk-persist-asked';

  // What must outlive the clearing, or null when there is no need for it or it must wait.
  function survivors(offlineStore) {
    const {requestValue, withTransaction} = root.VylkIndexedDB;
    return withTransaction(offlineStore.openOfflineDB, STORES, 'readonly', async (stores) => {
      const records = await requestValue(stores.keys.getAll());
      const remembered = records.find(({id}) => id === 'root');
      const fromBefore = Boolean(remembered && !remembered.file);
      // Clean, or the browser kept a database and the next try is not due.
      const clean = records.find(({id}) => id === offlineStore.CLEAN_STORAGE);
      if (clean && (clean.retryAt ? Date.now() < clean.retryAt : !fromBefore)) return null;
      if (await requestValue(stores.queue.count())) return null;
      const held = await requestValue(stores.state.getAllKeys());
      if (held.some(offlineStore.onlyOnThisDevice)) return null;
      // Turning on encryption empties the server's tag settings; this device sends them again.
      if (held.includes('tagSettings') && !held.includes(offlineStore.TAG_SETTINGS_SENT))
        return null;
      if (held.includes(offlineStore.TAG_RENAMES)) return null;
      const marker = await requestValue(stores.state.get('vault-local-format'));
      return {
        records: records.filter(
          (record) => record !== clean && (record !== remembered || !fromBefore),
        ),
        marker: marker?.value === 1 && remembered && !fromBefore ? marker : null,
        forgotten: fromBefore,
      };
    });
  }

  // Opening without a version would create the database; aborting the upgrade leaves it absent.
  function filesWaiting(indexedDB) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('vylk-assets');
      request.onupgradeneeded = () => request.transaction.abort();
      request.onerror = () =>
        request.error?.name === 'AbortError' ? resolve(0) : reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const count = database.transaction('uploads').objectStore('uploads').count();
        count.onsuccess = () => {
          database.close();
          resolve(count.result);
        };
        count.onerror = () => reject(count.error);
      };
    });
  }

  // The service worker sees every tab, also one that still runs an older version.
  function openTabs(serviceWorker) {
    const worker = serviceWorker?.controller;
    if (!worker) return Promise.resolve(null);
    return new Promise((resolve) => {
      const {port1, port2} = new root.MessageChannel();
      port1.onmessage = ({data}) => resolve(data);
      root.setTimeout(resolve, TAB_COUNT_MS, null);
      worker.postMessage({type: 'vylk-count-tabs'}, [port2]);
    });
  }

  // Whether the database is gone. A blocked deletion goes on once its connections close.
  function deleteDatabase(indexedDB, name) {
    return new Promise((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(true);
      request.onerror = () => resolve(false);
      request.onblocked = () => root.setTimeout(resolve, DELETE_MS, false);
    });
  }

  const due = async (offlineStore) => Boolean(await survivors(offlineStore));

  // Resolves to null when nothing was cleared, or to whether the person must sign in again.
  // The page must then reload: its connections and its service worker are gone.
  async function run({offlineStore, indexedDB, localStorage, serviceWorker, storage, request}) {
    const {requestValue, withTransaction} = root.VylkIndexedDB;
    const kept = await survivors(offlineStore);
    if (!kept || (await filesWaiting(indexedDB))) return null;
    if ((await openTabs(serviceWorker)) !== 1) return null;
    const remembered = kept.records.find(({id}) => id === 'root');
    const sealed = remembered && (await root.VylkRememberedKey.read(remembered.file));
    const settings = Object.entries(localStorage);
    const persisted = await storage?.persisted?.();
    await offlineStore.closeOfflineDatabaseConnection();
    try {
      await request('/api/vault/clear-browser', {
        method: 'POST',
        headers: {'X-Vylk-Vault-Protocol': '1'},
      });
    } catch (error) {
      console.warn('could not clear old data on this device', error);
      return null;
    }
    // A browser that ignores the server's answer still has them.
    let deleted = true;
    for (const name of DATABASES) deleted = (await deleteDatabase(indexedDB, name)) && deleted;
    if (!deleted) console.warn('the browser kept old data on this device');
    for (const [key, value] of settings)
      if (key !== PERSIST_ASKED || !persisted) localStorage.setItem(key, value);
    if (sealed) await root.VylkRememberedKey.write(remembered.file, sealed);
    await withTransaction(offlineStore.openOfflineDB, ['keys', 'state'], 'readwrite', (stores) =>
      Promise.all([
        // Not at once again, as the page reloads after this.
        requestValue(
          stores.keys.put({
            id: offlineStore.CLEAN_STORAGE,
            ...(!deleted && {retryAt: Date.now() + RETRY_MS}),
          }),
        ),
        ...kept.records.map((record) => requestValue(stores.keys.put(record))),
        kept.marker && requestValue(stores.state.put(kept.marker)),
      ]),
    );
    return {signIn: kept.forgotten};
  }

  root.VylkFreshStorage = Object.freeze({due, run});
})(globalThis);
