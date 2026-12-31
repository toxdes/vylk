(function (root) {
  'use strict';

  // The dialog that says which other sites' images load by themselves. Each change applies at
  // once, on this device.
  function create({document, openModal, closeModal}) {
    const $ = (selector) => document.querySelector(selector);
    const images = root.VylkRemoteImages;
    const modal = $('#image-sites-modal');
    const input = $('#image-sites-name');
    const error = $('#image-sites-error');

    const named = (entry) =>
      entry.startsWith('*.') ? `${entry.slice(2)} and its subdomains` : entry;

    function row(entry) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'scroll-list-name';
      name.textContent = name.title = named(entry);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn';
      remove.title = 'Remove';
      remove.setAttribute('aria-label', `Remove ${named(entry)}`);
      remove.append(root.VylkIcon.element(document, 'x'));
      remove.addEventListener('click', () => {
        images.save(images.sites().filter((one) => one !== entry));
        input.focus();
      });
      item.append(name, remove);
      return item;
    }

    function render() {
      const every = images.everySite();
      const sites = images.sites();
      const count = sites.length === 1 ? '1 site' : `${sites.length} sites`;
      $('#pref-image-sites-summary').textContent = every
        ? 'Always load.'
        : `Hidden until you load them.${sites.length ? ` ${count} always allowed.` : ''}`;
      for (const radio of modal.querySelectorAll('input[name="image-sites-policy"]'))
        radio.checked = radio.value === (every ? 'always' : 'ask');
      $('#image-sites-allowed').hidden = every;
      $('#image-sites-list').replaceChildren(...sites.map(row));
      $('#image-sites-list').hidden = !sites.length;
    }

    function setError(refused) {
      error.hidden = !refused;
      input.setAttribute('aria-invalid', String(refused));
    }

    function open() {
      input.value = '';
      setError(false);
      render();
      openModal(modal);
    }

    for (const radio of modal.querySelectorAll('input[name="image-sites-policy"]'))
      radio.addEventListener('change', () => images.save(images.sites(), radio.value === 'always'));
    input.addEventListener('input', () => setError(false));
    $('#image-sites-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const site = images.parseSite(input.value);
      setError(!site);
      if (!site) return;
      input.value = '';
      images.save([...images.sites(), site]);
    });
    $('#pref-image-sites').addEventListener('click', open);
    for (const id of ['#image-sites-close', '#image-sites-done'])
      $(id).addEventListener('click', () => closeModal(modal));

    return {open, render};
  }

  root.VylkImageSites = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
