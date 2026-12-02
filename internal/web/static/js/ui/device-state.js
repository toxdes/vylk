(function (root) {
  'use strict';

  // Layout that belongs to this device, not the account: note layout, sort, and panel
  // sizes. The server keeps one copy per device (/api/device-state) so it survives
  // cleared browser data; a local copy makes reads synchronous and works offline.
  const CACHE_KEY = 'vylk-device-state';
  // Browser-only keys from before the server copy; adopted once, then removed.
  const LEGACY = {
    noteLayout: 'vylk-note-view',
    panelRatio: 'vylk-panel-ratio',
    aiPanelWidth: 'vylk-ai-panel-width',
  };
  const SAVE_DELAY = 500;

  /**
   * api(path, options): the app's JSON fetch helper.
   * storage: {getItem, setItem, removeItem}; may throw in private windows.
   * onChange: called after the server copy changes what is shown.
   */
  function create({api, storage, onChange = () => {}, saveDelay = SAVE_DELAY}) {
    // `dirty` marks local edits the server has not confirmed, so they upload later.
    let {state, dirty} = readCache();
    let timer = null;
    let saving = null;

    function readCache() {
      try {
        const cached = JSON.parse(storage.getItem(CACHE_KEY) || 'null');
        if (cached && typeof cached.state === 'object') {
          // Cached before noteView was renamed to noteLayout.
          if ('noteView' in cached.state) {
            cached.state.noteLayout ??= cached.state.noteView;
            delete cached.state.noteView;
          }
          return cached;
        }
      } catch {
        // Unreadable copy: rebuild it from the legacy keys or the server.
      }
      const adopted = {};
      for (const [key, legacy] of Object.entries(LEGACY)) {
        try {
          const raw = storage.getItem(legacy);
          if (raw === null) continue;
          adopted[key] = key === 'noteLayout' ? raw : Number(raw);
          storage.removeItem(legacy);
        } catch {
          // Storage refused; nothing to adopt.
        }
      }
      return {state: adopted, dirty: Object.keys(adopted).length > 0};
    }

    function writeCache() {
      try {
        storage.setItem(CACHE_KEY, JSON.stringify({state, dirty}));
      } catch {
        // Private windows may refuse storage; the server copy still applies.
      }
    }

    function get(key) {
      return state[key];
    }

    function set(key, value) {
      if (state[key] === value) return;
      state = {...state, [key]: value};
      dirty = true;
      writeCache();
      clearTimeout(timer);
      timer = setTimeout(() => void save(), saveDelay);
    }

    async function save() {
      clearTimeout(timer);
      timer = null;
      if (saving) await saving.catch(() => {});
      if (!dirty) return;
      const sent = state;
      saving = api('/api/device-state', {method: 'PUT', body: JSON.stringify(sent)});
      try {
        await saving;
        // A set() during the request stays dirty for the next save.
        if (state === sent) {
          dirty = false;
          writeCache();
        }
      } catch {
        // Offline or signed out: the edit stays dirty and uploads on the next load.
      } finally {
        saving = null;
      }
    }

    // Unsaved edits win over the server copy; otherwise the server copy replaces ours.
    async function load() {
      if (dirty) return save();
      let remote;
      try {
        remote = await api('/api/device-state');
      } catch {
        return;
      }
      if (dirty || !remote || typeof remote !== 'object') return;
      if (JSON.stringify(remote) === JSON.stringify(state)) return;
      state = remote;
      writeCache();
      onChange();
    }

    return {get, load, save, set};
  }

  root.VylkDeviceState = {create};
})(typeof window !== 'undefined' ? window : globalThis);
