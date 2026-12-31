(function (root) {
  'use strict';

  // How long the bucket may take to start answering. The body can take any time.
  const ANSWER_MS = 10_000;

  // Reads a stored file from the server. For a file in a bucket the server answers with where
  // the bytes are, and this reads them there once `reachable` says that works from here. When
  // it does not after all, the server sends the bytes itself.
  function create(fetch, reachable = async () => false) {
    let blocked = false;
    return async function fetchFile(path, options = {}) {
      if (blocked || !(await reachable())) return fetch(path, options);
      const response = await fetch(`${path}?direct`, options);
      if (!response.headers.has('Vylk-Direct')) return response;
      const {url, range, status, headers} = await response.json();
      try {
        const {body, status: got} = await fetchBucket(fetch, url, range, options.signal);
        if (got === status) return new Response(body, {status, headers});
      } catch (error) {
        if (options.signal?.aborted) throw error;
        blocked = true;
      }
      return fetch(path, options);
    };
  }

  // Nothing of this session goes to the bucket.
  async function fetchBucket(fetch, url, range, signal) {
    const controller = new AbortController();
    signal?.addEventListener('abort', () => controller.abort());
    const timer = root.setTimeout(() => controller.abort(), ANSWER_MS);
    try {
      return await fetch(url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: range ? {Range: range} : {},
        signal: controller.signal,
      });
    } finally {
      root.clearTimeout(timer);
    }
  }

  root.VylkAssetFetch = Object.freeze({create, fetchBucket});
})(globalThis);
