(function (root) {
  'use strict';

  function create({
    document,
    errors,
    offlineStore,
    fetchBootstrap,
    endSession,
    prepareSwitch = async () => {},
    openModal,
    closeModal,
    pause,
    resume,
    broadcast,
    switched,
  }) {
    const modal = document.querySelector('#dataset-switch-modal');
    const keep = document.querySelector('#dataset-switch-keep');
    const confirm = document.querySelector('#dataset-switch-confirm');
    const plain = document.querySelector('#dataset-switch-plain');
    let target = null;
    let busy = false;
    const label = confirm.textContent;

    function setBusy(value) {
      busy = value;
      keep.disabled = value;
      confirm.disabled = value;
      confirm.textContent = value ? 'Switching…' : label;
    }

    function mismatchError() {
      return new root.VylkHTTP.APIError('The notes database changed. Sync is paused.', {
        status: 409,
        code: 'server_instance_changed',
        retryable: false,
      });
    }

    async function inspect(config, {notify = true} = {}) {
      const result = await offlineStore.inspectDataset(config);
      if (!result.changed) {
        if (target) {
          target = null;
          closeModal(modal);
          resume();
        }
        return;
      }
      const newlyDetected = target?.instance_id !== config.instance_id;
      target = config;
      pause();
      plain.hidden = !result.lostEncryption;
      if (newlyDetected) {
        openModal(modal);
        if (notify) broadcast({type: 'dataset-changed', config});
      }
      throw mismatchError();
    }

    function keepChanges() {
      if (!busy) closeModal(modal);
    }

    async function switchDataset() {
      if (busy || !target) return;
      setBusy(true);
      try {
        const config = await fetchBootstrap();
        if (config.instance_id !== target.instance_id) {
          await inspect(config);
          throw new Error('The server changed again. Review it before switching.');
        }
        // Install the current app before discarding anything. A plain reload
        // can otherwise load the old worker's cached shell after a server change.
        await prepareSwitch(config);
        // Atomic clearing plus the identity fence stops writes from stale tabs.
        await endSession();
        const verified = await fetchBootstrap();
        if (verified.instance_id !== config.instance_id) {
          await inspect(verified);
          throw new Error('The server changed again. Review it before switching.');
        }
        if (verified.revision && verified.revision !== config.revision)
          throw new Error('The app was updated. Select Switch again.');
        const cleared = await offlineStore.switchDataset(verified);
        broadcast({type: 'dataset-switched', instanceID: config.instance_id});
        await switched(config, cleared);
      } catch (cause) {
        errors.alert(
          cause.code === 'server_instance_changed'
            ? 'The server changed again. Review it before switching.'
            : cause.message || 'Could not switch databases. Try again.',
          'Could not switch databases',
        );
      } finally {
        setBusy(false);
      }
    }

    keep.addEventListener('click', keepChanges);
    confirm.addEventListener('click', () => void switchDataset());
    modal.querySelector('.modal-backdrop').addEventListener('click', keepChanges);

    return {inspect, keepChanges};
  }

  root.VylkDatasetSwitch = {create};
})(typeof window !== 'undefined' ? window : globalThis);
