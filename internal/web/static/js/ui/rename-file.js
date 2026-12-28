(function (root) {
  'use strict';

  // The dialog that gives a file another name, which every note shows. The extension stays.
  function create({document, assets, showNotes, openModal, closeModal, showToast}) {
    const $ = (selector) => document.querySelector(selector);
    const modal = $('#rename-file-modal');
    const input = $('#rename-file-name');
    let file = null;

    // `listsNotes` is false over the dialog that already lists the notes.
    function open(id, {listsNotes = true} = {}) {
      const info = assets.info(id);
      if (!info?.meta?.name) return;
      const {stem, extension} = root.VylkAssetLinks.splitName(info.meta.name);
      file = {id, name: info.meta.name, extension};
      input.value = stem;
      $('#rename-file-extension').textContent = extension;
      input.parentElement.style.setProperty('--suffix-length', String(extension.length));
      const count = info.notes?.length || 0;
      $('#rename-file-copy').hidden = count < 2;
      const label = `${count} notes`;
      $('#rename-file-notes').textContent = label;
      $('#rename-file-notes').hidden = !listsNotes;
      $('#rename-file-count').textContent = listsNotes ? '' : label;
      update();
      openModal(modal);
      input.select();
    }

    // Typing the extension too does not repeat it.
    function typedName() {
      const {extension} = file;
      const typed = input.value.replace(/\p{Cc}+/gu, ' ').trim();
      const repeats = extension && typed.toLowerCase().endsWith(extension.toLowerCase());
      const stem = repeats ? typed.slice(0, -extension.length).trim() : typed;
      return stem && stem + extension;
    }

    // A name typed for a file without an extension must not give it one.
    function update() {
      const name = typedName();
      const adds = root.VylkAssetLinks.splitName(name).extension !== file.extension;
      const refused = Boolean(name) && adds;
      $('#rename-file-error').hidden = !refused;
      input.setAttribute('aria-invalid', String(refused));
      $('#rename-file-confirm').disabled = !name || refused;
    }

    async function save(event) {
      event.preventDefault();
      if ($('#rename-file-confirm').disabled) return;
      const name = typedName();
      const {id, name: before} = file;
      closeModal(modal);
      if (name === before) return;
      try {
        await assets.rename(id, name);
        showToast(`Renamed to ${name}.`, 'success');
      } catch (_) {
        showToast(`Could not rename ${before}.`, 'warning');
      }
    }

    input.addEventListener('input', update);
    $('#rename-file-form').addEventListener('submit', (event) => void save(event));
    $('#rename-file-notes').addEventListener('click', () => void showNotes(file.id));
    for (const id of ['#rename-file-cancel', '#rename-file-close'])
      $(id).addEventListener('click', () => closeModal(modal));

    return {open};
  }

  root.VylkRenameFile = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
