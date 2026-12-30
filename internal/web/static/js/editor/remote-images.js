(function (root) {
  'use strict';

  // An image on another site tells that site when a note is opened, and from where. Each site's
  // images therefore wait behind a button until they are asked for once on this device.
  const KEY = 'vylk-image-sites';

  function allowedSites() {
    try {
      return JSON.parse(root.localStorage.getItem(KEY)) || [];
    } catch (_) {
      return [];
    }
  }

  // The server's Content-Security-Policy refuses images over plain HTTP.
  function siteOf(source) {
    const url = new URL(source, root.location.href);
    return url.protocol === 'https:' && url.origin !== root.location.origin ? url.host : '';
  }

  // Renderers call this on each <img> before it joins the page, where it would start loading.
  function decorate(img) {
    const source = img.getAttribute('src');
    const site = source && siteOf(source);
    if (!site || allowedSites().includes(site)) return;
    img.removeAttribute('src');
    img.dataset.remote = source;
    let frame = img.closest('.zen-image');
    if (!frame) {
      frame = img.ownerDocument.createElement('span');
      frame.className = 'asset-frame';
      img.replaceWith(frame);
      frame.append(img);
    }
    frame.classList.add('is-remote');
    const button = img.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'remote-load';
    button.innerHTML = root.VylkIcon.html('image');
    // The Rich editor maps every text node in a line to editable text, so CSS writes this.
    button.dataset.text = `Load from ${site}`;
    button.title = `Load all images from ${site} on this device`;
    button.setAttribute('aria-label', `Load images from ${site}`);
    frame.append(button);
  }

  function load(document, site) {
    for (const img of document.querySelectorAll('img[data-remote]')) {
      const source = img.dataset.remote;
      if (siteOf(source) !== site) continue;
      const frame = img.closest('.is-remote');
      frame.querySelector('.remote-load').remove();
      frame.classList.remove('is-remote');
      delete img.dataset.remote;
      if (!frame.matches('.zen-image')) frame.replaceWith(img);
      img.setAttribute('src', source);
    }
  }

  // Before the editors and links see it: they would select the image or follow the link.
  function onPress(event) {
    const button = event.target.closest?.('.remote-load');
    if (!button) return;
    event.stopPropagation();
    if (event.type !== 'click') return;
    event.preventDefault();
    const site = siteOf(button.parentElement.querySelector('img').dataset.remote);
    root.localStorage.setItem(KEY, JSON.stringify([...new Set([...allowedSites(), site])]));
    load(button.ownerDocument, site);
  }

  function connect(document = root.document) {
    for (const type of ['pointerdown', 'mousedown', 'click'])
      document.addEventListener(type, onPress, true);
  }

  root.VylkRemoteImages = Object.freeze({connect, decorate});
})(typeof window !== 'undefined' ? window : globalThis);
