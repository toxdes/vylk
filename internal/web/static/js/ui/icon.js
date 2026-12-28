(function (root) {
  'use strict';

  // An icon from the sheet in index.html, which its label or the text beside it describes.
  const html = (name) =>
    `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  function element(document, name) {
    const holder = document.createElement('template');
    holder.innerHTML = html(name);
    return document.importNode(holder.content.firstChild, true);
  }

  root.VylkIcon = Object.freeze({element, html});
})(typeof window !== 'undefined' ? window : globalThis);
