(function (root) {
  'use strict';

  // Reads a stored file from the server. For a large file in a bucket the server answers with
  // where the bytes are, and this reads them there. When the bucket cannot be reached, or its
  // CORS rule is missing, the server sends the bytes itself.
  function create(fetch) {
    let blocked = false;
    return async function fetchFile(path, options = {}) {
      if (blocked) return fetch(path, options);
      const response = await fetch(`${path}?direct`, options);
      if (!response.headers.has('Vylk-Direct')) return response;
      const {url, range, status, headers} = await response.json();
      try {
        const {body, status: got} = await fetch(url, {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          headers: range ? {Range: range} : {},
        });
        if (got === status) return new Response(body, {status, headers});
      } catch (_) {
        blocked = true;
      }
      return fetch(path, options);
    };
  }

  root.VylkAssetFetch = Object.freeze({create});
})(globalThis);
