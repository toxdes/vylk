(function (root) {
  'use strict';

  // The title and picture of web pages, read by the server and kept until the app closes.
  const LIMIT = 50;

  // `request` is the API client's request.
  function create({request}) {
    const pages = new Map();

    async function ask(address) {
      try {
        return await request('/api/link-preview', {
          method: 'POST',
          body: JSON.stringify({url: address}),
        });
      } catch (_) {
        pages.delete(address);
        return null;
      }
    }

    return {
      // Resolves to {title, image}, both possibly empty, or null if the server
      // cannot be asked.
      read(address) {
        if (!pages.has(address)) {
          if (pages.size >= LIMIT) pages.delete(pages.keys().next().value);
          pages.set(address, ask(address));
        }
        return pages.get(address);
      },
    };
  }

  root.VylkWebPreviews = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
