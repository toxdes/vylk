import {setFlagsFromString} from 'node:v8';
import {runInNewContext} from 'node:vm';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';
import {markOperationAttempted} from './offline-store-fixture.js';

await import('../internal/web/static/js/core/indexeddb.js');
await import('../internal/web/static/js/core/note-summary.js');
await import('../internal/web/static/js/core/offline-store.js');
await import('../internal/web/static/js/core/asset-links.js');
await import('../internal/web/static/js/core/sync-batch.js');
await import('../internal/web/static/js/sync/remote-notes.js');

describe('offline store', () => {
  let databaseName;
  let nextID;
  let syncRequests;
  let store;

  beforeEach(() => {
    databaseName = `vylk-offline-test-${crypto.randomUUID()}`;
    nextID = 0;
    syncRequests = 0;
    store = globalThis.VylkOfflineStore.create({
      databaseName,
      indexedDB,
      createID: () => `operation-${++nextID}`,
      onSyncRequested: () => syncRequests++,
    });
  });

  afterEach(async () => {
    await store.closeOfflineDatabaseConnection();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(databaseName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  });

  test('sorts visible notes by pin state, pin order, and update time', async () => {
    await store.putLocalNote({id: 'old', updated_at: '2026-01-01T00:00:00Z'});
    await store.putLocalNote({id: 'new', updated_at: '2026-02-01T00:00:00Z'});
    await store.putLocalNote({
      id: 'pinned',
      pinned: true,
      pin_order: 1,
      updated_at: '2025-01-01T00:00:00Z',
    });
    await store.putLocalNote({id: 'deleted', deleted: true, updated_at: '2027-01-01T00:00:00Z'});

    expect((await store.getNoteSummaries()).map((note) => note.id)).toEqual([
      'pinned',
      'new',
      'old',
    ]);
  });

  test('lists every note, however many there are', async () => {
    globalThis.IDBKeyRange = IDBKeyRange;
    const ids = Array.from({length: 401}, (_, index) => `note-${String(index).padStart(3, '0')}`);
    for (const id of ids) await store.putLocalNote({id, updated_at: '2026-01-01T00:00:00Z'});
    expect((await store.getNoteSummaries()).map((note) => note.id)).toEqual(ids);
  });

  test('lists notes as summaries without bodies, kept in step with every write', async () => {
    await store.putLocalNote({
      id: 'a',
      title: 'Groceries',
      tags: 'home',
      content: '# Groceries\n\n- [ ] **oat** milk',
      updated_at: '2026-01-01T00:00:00Z',
    });
    const [summary] = await store.getNoteSummaries();
    expect(summary).toMatchObject({id: 'a', title: 'Groceries', tags: 'home', snippet: 'oat milk'});
    expect(summary).not.toHaveProperty('content');

    await store.putLocalNote({id: 'a', title: 'Shopping', content: 'bread'});
    expect((await store.getNoteSummaries()).map((note) => note.title)).toEqual(['Shopping']);
    await store.removeLocalNote('a');
    expect(await store.getNoteSummaries()).toEqual([]);
  });

  test('builds summaries for notes stored before summaries existed', async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('notes', {keyPath: 'id'}).put({
          id: 'old',
          title: 'Kept',
          content: 'body',
        });
        db.createObjectStore('queue', {keyPath: 'id', autoIncrement: true});
        db.createObjectStore('state', {keyPath: 'key'});
        db.createObjectStore('keys', {keyPath: 'id'});
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    expect(await store.getNoteSummaries()).toEqual([
      expect.objectContaining({id: 'old', title: 'Kept', snippet: 'body'}),
    ]);
  });

  test('writes excerpts again when an older version stored them', async () => {
    await store.putLocalNote({id: 'a', title: 'Keys', content: 'press <kbd>K</kbd>'});
    await store.getNoteSummaries();
    await store.withOfflineStore(['note_meta', 'state'], 'readwrite', (stores) => {
      stores.note_meta.put({id: 'a', title: 'Keys', snippet: 'press <kbd>K</kbd>'});
      stores.state.put({key: 'noteSummaries', value: 1});
    });
    const reopened = globalThis.VylkOfflineStore.create({databaseName, indexedDB});
    expect((await reopened.getNoteSummaries()).map((note) => note.snippet)).toEqual(['press K']);
    await reopened.closeOfflineDatabaseConnection();
  });

  test('searches bodies a batch at a time, narrows to earlier matches, and stops on abort', async () => {
    for (let index = 0; index < 450; index++)
      await store.putLocalNote({id: `n${index}`, title: `Note ${index}`, content: `body ${index}`});
    await store.putLocalNote({id: 'gone', content: 'needle', deleted: true});
    await store.putLocalNote({id: 'hit', title: 'Plain', tags: 'work', content: 'a Needle here'});

    // Each match carries the body line that matched.
    const found = await store.searchNotes(['needle']);
    expect([...found]).toEqual([['hit', 'a Needle here']]);
    // Terms may split across title, tags, and body.
    expect([...(await store.searchNotes(['plain', 'work', 'needle'])).keys()]).toEqual(['hit']);
    expect([...(await store.searchNotes(['needle', 'here'], {within: found})).keys()]).toEqual([
      'hit',
    ]);
    expect(await store.searchNotes(['body'], {signal: AbortSignal.abort()})).toBeNull();
  });

  test('what a search found does not keep the notes it came from in memory', async () => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc');
    const {excerpt, snippet} = globalThis.VylkNoteSummary;
    const used = () => (collect(), process.memoryUsage().heapUsed);
    const before = used();
    const kept = Array.from({length: 32}, (_, index) => {
      const body = `${index} plain words that mention a needle ${Buffer.alloc(2 ** 20, 'x')}`;
      return [excerpt(body, ['needle']), snippet(body, '')];
    });
    expect(used() - before).toBeLessThan(8 * 2 ** 20);
    expect(kept[5][0]).toMatch(/^5 plain words that mention a needle x+$/);
  });

  test('a file the server refused leaves nothing of itself in the queue', async () => {
    await store.setOfflineState('serverInstanceID', 'original');
    await store.queueOperation({
      note_id: '__assets__',
      type: 'asset.create',
      asset: {id: 'a'.repeat(26), size: 4, meta: {name: 'plan.txt'}},
    });
    const queued = () =>
      store.withOfflineStore(['queue'], 'readonly', ({queue}) =>
        globalThis.VylkIndexedDB.requestValue(queue.getAll()),
      );
    const [operation] = await queued();
    expect(operation.asset.meta.name).toBe('plan.txt');
    expect(await store.quarantineQueueOperation(operation, 'too large')).toBe(true);
    const [refused] = await queued();
    expect(refused).toMatchObject({type: 'noop', rejected: true});
    expect(refused).not.toHaveProperty('asset');
    // The upload keeps the reason; only a rejected note edit needs attention.
    expect(await store.getOfflineState('rejectedSync:__assets__')).toBeUndefined();
  });

  test('keeps unresolved and rejected edits bound to the original database', async () => {
    await store.setOfflineState('serverInstanceID', 'original');
    for (const key of ['unresolvedConflict:note-a', 'rejectedSync:note-a']) {
      await store.setOfflineState(key, {note_id: 'note-a'});
      await expect(store.checkServerIdentity('replacement')).resolves.toEqual({blocked: true});
      await expect(store.getOfflineState('serverInstanceID')).resolves.toBe('original');
      await store.withOfflineStore(['state'], 'readwrite', async ({state}) => {
        await globalThis.VylkIndexedDB.requestValue(state.delete(key));
      });
    }
  });

  test('shares the incomplete snapshot marker across tabs without resetting the cursor again', async () => {
    await store.checkServerIdentity('replacement');
    await store.setOfflineState('syncSequence', 7);
    const tab = globalThis.VylkOfflineStore.create({databaseName, indexedDB, createID: () => 'op'});
    await expect(tab.checkServerIdentity('replacement')).resolves.toEqual({
      changed: false,
      reconcile: true,
    });
    await expect(tab.getOfflineState('syncSequence')).resolves.toBe(7);
    await tab.closeOfflineDatabaseConnection();
  });

  test('a later page must download its own revision before advancing the cursor', async () => {
    let revision = 0;
    let missingResponse = true;
    const remote = globalThis.VylkRemoteNotes.create({
      ...store,
      requestValue: globalThis.VylkIndexedDB.requestValue,
      getCurrentNoteID: () => null,
      handleServerIdentity: () => false,
      api: async (path) => {
        if (path.includes('?ids=')) {
          const notes =
            revision === 2 && missingResponse
              ? []
              : [{id: 'n', revision, content: String(revision)}];
          return {notes, missing: []};
        }
        revision = path.includes('since=0') ? 1 : 2;
        return {
          changes: [{note_id: 'n', revision}],
          nextSequence: revision,
          hasMore: revision === 1,
        };
      },
    });
    await expect(remote.pull()).rejects.toThrow('download changed notes');
    expect(await store.getOfflineState('syncSequence')).toBe(1);
    missingResponse = false;
    await remote.pull();
    expect(await store.getLocalNote('n')).toMatchObject({revision: 2, content: '2'});
    expect(await store.getOfflineState('syncSequence')).toBe(2);
  });

  test('a note deleted here stays deleted when a pull brings it back changed', async () => {
    await store.queueOperation({type: 'note.delete', note_id: 'gone', base_revision: 1});
    const remote = globalThis.VylkRemoteNotes.create({
      ...store,
      requestValue: globalThis.VylkIndexedDB.requestValue,
      getCurrentNoteID: () => null,
      isCurrentDirty: () => false,
      handleServerIdentity: () => false,
      api: async (path) =>
        path.includes('?ids=')
          ? {
              notes: ['gone', 'kept'].map((id) => ({id, revision: 2, content: 'from the server'})),
              missing: [],
            }
          : {
              changes: ['gone', 'kept'].map((note_id) => ({note_id, revision: 2})),
              nextSequence: 2,
              hasMore: false,
            },
    });
    await remote.pull();
    expect(await store.getLocalNote('kept')).toMatchObject({content: 'from the server'});
    expect(await store.getLocalNote('gone')).toBeFalsy();
  });

  test('claims exactly the UTF-8 wire budget and permits one oversized operation', async () => {
    const {claim} = globalThis.VylkSyncBatch.create(store);
    expect(await store.hasPendingOperations()).toBe(false);
    for (const id of ['one', 'two'])
      await store.queueOperation({
        type: 'note.save',
        note_id: id,
        base_revision: 0,
        note: {id, title: '"🌻"', content: 'café\n\\'},
      });
    expect(await store.hasPendingOperations()).toBe(true);
    const operations = (await store.pendingOperations()).map(globalThis.VylkSyncBatch.serialize);
    const bytes = new TextEncoder().encode(
      JSON.stringify({device_id: 'device', operations}),
    ).length;
    expect(await claim('device', 100, 0)).toHaveLength(1);
    expect(await claim('device', 100, bytes - 1)).toHaveLength(1);
    expect((await claim('device', 100, bytes)).map(globalThis.VylkSyncBatch.serialize)).toEqual(
      operations,
    );
  });

  test('coalesces untouched saves but preserves the identity of an attempted operation', async () => {
    const operation = (title) => ({
      type: 'note.save',
      note_id: 'note-1',
      base_revision: 0,
      note: {id: 'note-1', title},
    });

    await store.queueOperation(operation('first'));
    await store.queueOperation(operation('latest'));
    let queued = await store.pendingOperations();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({op_id: 'operation-1', client_sequence: 1});
    expect(queued[0].note.title).toBe('latest');

    await markOperationAttempted(store, queued[0].id);
    await store.queueOperation(operation('after-attempt'));
    queued = await store.pendingOperations();
    expect(queued).toHaveLength(2);
    expect(queued.map(({op_id, client_sequence}) => [op_id, client_sequence])).toEqual([
      ['operation-1', 1],
      ['operation-2', 2],
    ]);
    expect(syncRequests).toBe(3);
  });
});
