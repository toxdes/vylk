// The browser's cache storage, which jsdom and Bun lack.
const address = (request) =>
  typeof request === 'string' ? new URL(request, 'http://localhost:8080/').href : request.url;

export function createCacheStorage() {
  const entries = new Map();
  return {
    async open(name) {
      if (!entries.has(name)) {
        const values = new Map();
        entries.set(name, {
          async match(request) {
            const response = values.get(address(request));
            return response?.clone();
          },
          async put(request, response) {
            values.set(address(request), response.clone());
          },
          keys: async () => [...values.keys()].map((url) => new Request(url)),
          delete: async (request) => values.delete(address(request)),
          values,
        });
      }
      return entries.get(name);
    },
    async match(request) {
      for (const cache of entries.values()) {
        const response = await cache.match(request);
        if (response) return response;
      }
      return undefined;
    },
    async keys() {
      return [...entries.keys()];
    },
    async delete(name) {
      return entries.delete(name);
    },
    entries,
  };
}

// A browser profile keeps its caches and its databases together.
const profiles = new WeakMap();
export function profileCaches(indexedDB) {
  if (!profiles.has(indexedDB)) profiles.set(indexedDB, createCacheStorage());
  return profiles.get(indexedDB);
}
