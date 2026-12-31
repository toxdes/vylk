importScripts(
  '/js/core/asset-response-policy.js',
  '/js/core/vault-crypto.js',
  '/js/core/remembered-key.js',
  '/js/core/asset-fetch.js',
  '/js/core/asset-reader.js',
);

const CACHE_PREFIX = 'vylk-shell-';
const LEGACY_CACHE = 'vylk-shell';
const revisionFromURL = new URL(self.location.href).searchParams.get('revision') || 'legacy';
const safeRevision = /^[A-Za-z0-9._-]{1,128}$/.test(revisionFromURL) ? revisionFromURL : 'legacy';
const CACHE = `${CACHE_PREFIX}${safeRevision}`;
// The release build fills this list. Development reads the scripts from the verified shell.
const SHELL_SCRIPTS = [];
const ASSETS = [
  ...SHELL_SCRIPTS,
  '/index.html',
  '/style.css',
  '/js/core/vault-kdf-worker.js',
  '/js/core/asset-fetch.js',
  '/js/core/asset-reader.js',
  '/js/workers/preview-worker.js',
  '/vendor/temml.min.js',
  '/vendor/libsodium-sumo.min.js',
  '/manifest.json',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
];
const OPTIONAL_ASSETS = new Set(['/vendor/bip39.min.js']);
const SHELL_ASSETS = new Set([...ASSETS, '/']);

function isAsset(path) {
  return (
    SHELL_ASSETS.has(path) ||
    OPTIONAL_ASSETS.has(path) ||
    (!SHELL_SCRIPTS.length && /^\/(js|vendor)\/[\w./-]+\.js$/.test(path))
  );
}
const FONT_CACHE = 'vylk-fonts';
const FONT_ORIGINS = new Set(['https://fonts.googleapis.com', 'https://fonts.gstatic.com']);

function normalizeShellResponse(response) {
  if (!response) return undefined;
  const headers = new Headers(response.headers);
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isShellCache(name) {
  return name === LEGACY_CACHE || name.startsWith(CACHE_PREFIX);
}

async function cachedShellResponse(request) {
  const cache = await caches.open(CACHE);
  if (request.mode === 'navigate' || new URL(request.url).pathname === '/')
    return normalizeShellResponse(await cache.match('/index.html'));
  return normalizeShellResponse(await cache.match(request));
}

async function fetchShellAsset(request) {
  const response = await fetch(request, {cache: 'no-cache', headers: {'X-Vylk-Shell': '1'}});
  if (response.ok) {
    const url = new URL(request.url);
    if (!url.search && isAsset(url.pathname)) {
      const cache = await caches.open(CACHE);
      await cache.put(url.pathname === '/' ? '/index.html' : url.pathname, response.clone());
    }
  }
  return response;
}

const ASSET_PATH = /^\/assets\/([a-z2-7]{26})$/;
const assetReader = VylkAssetReader.create({
  indexedDB,
  fetch: (...args) => fetch(...args),
  clients: self.clients,
  origin: self.location.origin,
  setTimeout: (...args) => setTimeout(...args),
});
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'vylk-count-tabs') return assetReader.receive(e.data, e.source);
  e.waitUntil(
    self.clients
      .matchAll({type: 'window', includeUncontrolled: true})
      .then((tabs) => e.ports[0].postMessage(tabs.length)),
  );
});

// Never the app shell for a file, unless the vault must be unlocked to open it.
async function assetResponse(request, id) {
  const response = await assetReader.respond(request, id);
  if (response) return response;
  if (request.mode === 'navigate') {
    const shell = await cachedShellResponse(request);
    if (shell) return shell;
    try {
      return await fetchShellAsset(request);
    } catch (_) {}
  }
  return new Response('Unlock Vylk to see this file.', {
    status: 503,
    headers: {'Content-Type': 'text/plain; charset=utf-8'},
  });
}

self.addEventListener('install', (e) => {
  // Chromium keeps the body of every request this worker sees until the worker stops, so
  // uploads and saves go past it where the browser can do that.
  e.addRoutes?.({condition: {not: {requestMethod: 'GET'}}, source: 'network'}).catch(() => {});
  e.waitUntil(
    (async () => {
      // This cache is revision-specific, so a failed install cannot modify the
      // cache used by the active worker.
      const cache = await caches.open(CACHE);
      async function cacheAsset(asset) {
        const response = await fetch(asset, {cache: 'no-cache', headers: {'X-Vylk-Shell': '1'}});
        if (!response.ok) throw new Error(`could not cache ${asset}`);
        if (asset === '/index.html') {
          const html = await response.clone().text();
          const shellRevision = html.match(
            /<meta\s+name="vylk-revision"\s+content="([^"]+)"/i,
          )?.[1];
          if (shellRevision && safeRevision !== 'legacy' && shellRevision !== safeRevision) {
            throw new Error('the app shell does not match this update');
          }
          if (!SHELL_SCRIPTS.length) {
            const scripts = Array.from(
              html.matchAll(/<script src="(\/[^"]+\.js)"/g),
              (match) => match[1],
            );
            await Promise.all(scripts.map(cacheAsset));
          }
        }
        await cache.put(asset, response);
      }
      await Promise.all(ASSETS.map(cacheAsset));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => isShellCache(key) && key !== CACHE).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const {request} = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (FONT_ORIGINS.has(url.origin)) {
    e.respondWith(
      (async () => {
        let cache;
        try {
          cache = await caches.open(FONT_CACHE);
          const cached = await cache.match(request);
          if (cached) return cached;
        } catch (_) {
          // Cache storage is an optimization; it must not block the network.
          cache = undefined;
        }
        try {
          const response = await fetch(request);
          // gstatic can be returned as an opaque response in some browser modes.
          // It is still a valid cache entry for the browser's font loader.
          if (cache && (response.ok || response.type === 'opaque')) {
            await cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (_) {
          try {
            const cached = await caches.match(request);
            if (cached) return cached;
          } catch (_) {}
          return new Response('', {status: 503, statusText: 'Offline'});
        }
      })(),
    );
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // The server's own page, not a view of the app.
  if (url.pathname === '/licenses') return;
  const assetID = url.pathname.match(ASSET_PATH)?.[1];
  if (assetID) {
    e.respondWith(assetResponse(request, assetID));
    return;
  }

  if (request.mode === 'navigate') {
    e.respondWith(
      (async () => {
        const cached = await cachedShellResponse(request);
        if (cached) return cached;
        try {
          return await fetchShellAsset(request);
        } catch (_) {
          return new Response('The app is unavailable offline.', {
            status: 503,
            headers: {'Content-Type': 'text/plain; charset=utf-8'},
          });
        }
      })(),
    );
    return;
  }

  if (!isAsset(url.pathname) || url.search) return;
  e.respondWith(
    (async () => {
      const cached = await cachedShellResponse(request);
      if (cached) return cached;
      try {
        return await fetchShellAsset(request);
      } catch (_) {
        return new Response('', {status: 503, statusText: 'Offline'});
      }
    })(),
  );
});
