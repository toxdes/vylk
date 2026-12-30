(function (root) {
  'use strict';

  // The vault key on a device that stays signed in. A browser can leave what a database held on
  // the disk after deleting it, so the database gets only a key that opens the vault key. The
  // encrypted vault key itself is a cache entry, whose file goes when the entry is deleted.
  const CACHE = 'vylk-remembered-key';
  const NONCE_BYTES = 12;
  const address = (file) => `/remembered-key/${file}`;
  const algorithm = (iv, vaultID, epoch) => ({
    name: 'AES-GCM',
    iv,
    additionalData: new TextEncoder().encode(
      JSON.stringify(['vylk-remembered-key', 1, vaultID, epoch]),
    ),
  });

  async function read(file) {
    const entry = await (await root.caches.open(CACHE)).match(address(file));
    return entry ? new Uint8Array(await entry.arrayBuffer()) : null;
  }

  async function write(file, bytes) {
    await (await root.caches.open(CACHE)).put(address(file), new root.Response(bytes));
  }

  // Deletes each entry: a deleted cache keeps its files until the browser closes.
  async function clear() {
    const cache = await root.caches.open(CACHE);
    for (const request of await cache.keys()) await cache.delete(request);
  }

  // The database record for a vault key.
  async function seal(vaultKey, vaultID, epoch) {
    const {subtle} = root.crypto;
    const key = await subtle.generateKey({name: 'AES-GCM', length: 256}, false, [
      'encrypt',
      'unwrapKey',
    ]);
    const iv = root.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const sealed = await subtle.encrypt(algorithm(iv, vaultID, epoch), key, vaultKey);
    const bytes = new Uint8Array(NONCE_BYTES + sealed.byteLength);
    bytes.set(iv);
    bytes.set(new Uint8Array(sealed), NONCE_BYTES);
    const file = Array.from(root.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    await write(file, bytes);
    return {id: 'root', vaultID, epoch, key, file};
  }

  // The vault key of a record, or undefined when it is gone. Older versions put the vault key
  // itself in the record.
  async function open(record) {
    if (!record?.file) return record;
    const {vaultID, epoch} = record;
    try {
      const bytes = await read(record.file);
      if (!bytes) return undefined;
      const key = await root.crypto.subtle.unwrapKey(
        'raw',
        bytes.subarray(NONCE_BYTES),
        record.key,
        algorithm(bytes.subarray(0, NONCE_BYTES), vaultID, epoch),
        'HKDF',
        false,
        ['deriveKey', 'deriveBits'],
      );
      return {vaultID, epoch, key};
    } catch (error) {
      console.warn('could not open the remembered key', error);
      return undefined;
    }
  }

  root.VylkRememberedKey = Object.freeze({clear, open, read, seal, write});
})(globalThis);
