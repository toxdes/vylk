(function (global) {
  'use strict';

  function create({
    APIError,
    apiErrorFromPayload,
    applyAcknowledgement,
    byteLimit,
    claimBatch,
    getDeviceID,
    getInstanceID = async () => null,
    initialBatchLimit,
    quarantine,
    repairSequenceGap,
    requireAuthentication,
    serialize,
    showToast,
    syncFetch,
  }) {
    // Resolves to false when there was nothing to send. Otherwise `from` and `to` are the last
    // change before and after; `complete` says this device already has every one between them.
    // `uploads` says what may go, 'all', 'sealed' or nothing. It is asked before each batch:
    // manual sync can be turned on meanwhile.
    return async function flush(uploads = () => 'all') {
      let pushed = false;
      let maxOperations = initialBatchLimit;
      let previousBatch = null;
      let repeatedBatch = false;
      for (;;) {
        const deviceID = await getDeviceID();
        const allowed = uploads();
        if (!allowed) return pushed;
        const operations = await claimBatch(deviceID, maxOperations, byteLimit, {
          sealed: allowed === 'sealed',
        });
        if (!operations.length) return pushed;
        const batch = JSON.stringify([
          deviceID,
          operations.map(({op_id, client_sequence, type, base_revision}) => [
            op_id,
            client_sequence,
            type,
            base_revision,
          ]),
        ]);
        // One identical retry can recover a transient sequence-gap response.
        // Repeated acknowledgements/repairs without queue progress must stop.
        if (batch === previousBatch && repeatedBatch)
          throw new APIError(
            'Sync is paused: the same changes keep repeating. Your changes are saved on this device. Reload or select Retry.',
            {code: 'sync_no_progress', retryable: false},
          );
        repeatedBatch = batch === previousBatch;
        previousBatch = batch;
        const instanceID = await getInstanceID();
        const result = await syncFetch('/api/sync/push', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(instanceID ? {'X-Vylk-Instance-ID': instanceID} : {}),
          },
          body: {device_id: deviceID, operations: operations.map(serialize)},
        });
        pushed ||= {complete: true};
        if (result.response.status === 401) {
          requireAuthentication();
          throw apiErrorFromPayload(result.data, 401, 'Unauthorized');
        }
        if (result.response.status === 409) {
          if (result.data?.code === 'server_instance_changed')
            throw apiErrorFromPayload(result.data, 409, 'The server database changed');
          const expected = Number(result.data?.expected_sequence);
          if (await repairSequenceGap(expected)) {
            showToast('Recovered a local sync gap. Retrying your changes.', 'warning');
            continue;
          }
          throw new APIError(
            expected ? `sync sequence gap; expected ${expected}` : 'sync sequence conflict',
            {status: 409, code: 'sync_sequence_conflict', retryable: false},
          );
        }
        if (!result.response.ok) {
          const permanent =
            result.response.status === 400 ||
            result.response.status === 413 ||
            result.data?.permanent === true;
          if (permanent) {
            if (operations.length > 1) {
              maxOperations =
                result.response.status === 413 ? Math.max(1, Math.floor(maxOperations / 2)) : 1;
              continue;
            }
            const {error = result.data, code} = result.data || {};
            if (await quarantine(operations[0], error, code)) continue;
          }
          throw apiErrorFromPayload(
            result.data,
            result.response.status,
            result.response.statusText,
          );
        }
        for (const operation of operations) {
          const acknowledgement = result.data?.acknowledged?.find(
            (item) => item.op_id === operation.op_id,
          );
          if (!acknowledgement) throw new Error('sync acknowledgement missing');
          await applyAcknowledgement(operation, acknowledgement);
        }
        const {sync_from: from, sync_to: to} = result.data;
        pushed.from ??= from;
        pushed.complete &&= Number.isSafeInteger(to) && (pushed.to ?? from) === from;
        pushed.to = to;
      }
    };
  }

  global.VylkSyncPusher = {create};
})(typeof window !== 'undefined' ? window : globalThis);
