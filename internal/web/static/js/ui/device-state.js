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
    // `dirty` marks local edits the server has not confirmed, so they upload later. `edits`
    // counts them in all tabs, so that an older answer of the server cannot replace one.
    let seen;
    let {state, dirty, edits = 0} = readCache();
    let timer = null;
    let saving = null;

    function readCache() {
      try {
        seen = storage.getItem(CACHE_KEY);
        const cached = JSON.parse(seen || 'null');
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
        seen = JSON.stringify({state, dirty, edits});
        storage.setItem(CACHE_KEY, seen);
      } catch {
        // Private windows may refuse storage; the server copy still applies.
      }
    }

    // Takes over what another tab of this device has set, such as manual sync.
    function follow() {
      try {
        const raw = storage.getItem(CACHE_KEY);
        if (raw === null || raw === seen) return false;
        ({state, dirty, edits = 0} = readCache());
        return true;
      } catch {
        return false;
      }
    }

    function get(key) {
      follow();
      return state[key];
    }

    function set(key, value) {
      follow();
      if (state[key] === value) return;
      state = {...state, [key]: value};
      dirty = true;
      edits++;
      writeCache();
      clearTimeout(timer);
      timer = setTimeout(() => void save(), saveDelay);
    }

    async function save() {
      clearTimeout(timer);
      timer = null;
      if (saving) await saving.catch(() => {});
      follow();
      if (!dirty) return;
      const sent = state;
      saving = api('/api/device-state', {method: 'PUT', body: JSON.stringify(sent)});
      try {
        await saving;
        // Another tab may have saved a set() during the request, and this one may have reached
        // the server last. So what is here now goes out again.
        follow();
        dirty = JSON.stringify(state) !== JSON.stringify(sent);
        writeCache();
        if (dirty) timer ??= setTimeout(() => void save(), saveDelay);
      } catch {
        // Offline or signed out: the edit stays dirty and uploads on the next load.
      } finally {
        saving = null;
      }
    }

    // Unsaved edits win over the server copy; otherwise the server copy replaces ours.
    async function load() {
      follow();
      if (dirty) return save();
      const asked = edits;
      let remote;
      try {
        remote = await api('/api/device-state');
      } catch {
        return;
      }
      follow();
      if (dirty || edits !== asked || !remote || typeof remote !== 'object') return;
      if (JSON.stringify(remote) === JSON.stringify(state)) return;
      state = remote;
      writeCache();
      onChange();
    }

    // Shows what another tab has set.
    function onStorage({key}) {
      if (key === CACHE_KEY && follow()) onChange();
    }

    return {get, load, onStorage, save, set};
  }

  root.VylkDeviceState = {create};
})(typeof window !== 'undefined' ? window : globalThis);
