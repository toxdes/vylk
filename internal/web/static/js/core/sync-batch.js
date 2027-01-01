(function (root) {
  'use strict';

  function serialize(operation) {
    const outgoing = {
      client_sequence: operation.client_sequence,
      op_id: operation.op_id,
      type: operation.type,
      note_id: operation.note_id,
      base_revision: operation.base_revision,
    };
    if (operation.type === 'note.save') {
      outgoing.title = operation.note.title;
      outgoing.tags = operation.note.tags;
      if (operation.note.sensitive !== undefined) outgoing.sensitive = operation.note.sensitive;
      outgoing.content = operation.note.content;
      outgoing.pinned = Boolean(operation.note.pinned);
      // Derived from the text each time, so references can never drift from the content.
      outgoing.asset_ids = root.VylkAssetLinks.assetIDsIn(operation.note.content);
    } else if (operation.type === 'note.delete') {
      if (operation.delete_assets) outgoing.delete_assets = true;
    } else if (operation.type === 'note.pin') {
      outgoing.pinned = Boolean(operation.pinned);
    } else if (operation.type === 'prefs.save') {
      outgoing.prefs = operation.prefs;
    } else if (['asset.create', 'asset.rename'].includes(operation.type)) {
      outgoing.asset = operation.asset;
    }
    return outgoing;
  }

  function encodedByteLength(value) {
    const encoded = JSON.stringify(value);
    return typeof TextEncoder === 'function'
      ? new TextEncoder().encode(encoded).byteLength
      : encoded.length;
  }

  function create({withOfflineStore}) {
    // `sealed` takes only what offline-store's sealQueue() marked, which is the queue's start.
    function claim(deviceID, maxOperations, maxBytes, {sealed = false} = {}) {
      return withOfflineStore(
        ['queue'],
        'readwrite',
        (stores) =>
          new Promise((resolve, reject) => {
            const batch = [];
            let bytes = encodedByteLength({device_id: deviceID, operations: []});
            const revisionNoteIDs = new Set();
            const request = stores.queue.index('client_sequence').openCursor();
            let finished = false;
            const finish = () => {
              if (finished) return;
              finished = true;
              resolve(batch);
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const cursor = request.result;
              if (!cursor || batch.length >= maxOperations) {
                finish();
                return;
              }
              const operation = cursor.value;
              if (sealed && !operation.sealed) {
                finish();
                return;
              }
              const isRevisionOperation =
                ['note.save', 'note.delete', 'note.pin'].includes(operation.type) &&
                operation.note_id;
              if (isRevisionOperation && revisionNoteIDs.has(operation.note_id)) {
                finish();
                return;
              }
              bytes += encodedByteLength(serialize(operation)) + (batch.length ? 1 : 0);
              if (batch.length && bytes > maxBytes) {
                finish();
                return;
              }
              if (!operation.attempted_at) {
                operation.attempted_at = new Date().toISOString();
                cursor.update(operation);
              }
              batch.push(operation);
              if (isRevisionOperation) revisionNoteIDs.add(operation.note_id);
              if (batch.length >= maxOperations) finish();
              else cursor.continue();
            };
          }),
      );
    }

    return {claim};
  }

  root.VylkSyncBatch = {create, serialize};
})(typeof window !== 'undefined' ? window : globalThis);
