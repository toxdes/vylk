import '/vendor/libsodium-sumo.min.js';

(function (root) {
  'use strict';

  // HKDF-SHA-256, for pages on plain HTTP, which have no WebCrypto.
  function deriveProof(key, passwordID) {
    const {crypto_kdf_hkdf_sha256_extract: extract, crypto_kdf_hkdf_sha256_expand: expand} =
      root.VylkSodium;
    return expand(32, 'vylk/v1/login', extract(passwordID, key));
  }

  // Answers with the key, or only with the proof of a password when it gets the password's ID.
  root.onmessage = async ({data}) => {
    try {
      await root.VylkSodium.ready;
      const {id, passphrase, salt, memoryKiB, iterations, passwordID} = data;
      if (typeof passphrase !== 'string' || passphrase.length > 1024)
        throw new Error('invalid password');
      const key = root.VylkSodium.crypto_pwhash(
        32,
        passphrase,
        new Uint8Array(salt),
        iterations,
        memoryKiB * 1024,
        root.VylkSodium.crypto_pwhash_ALG_ARGON2ID13,
      );
      const answer = passwordID ? deriveProof(key, passwordID) : key;
      root.postMessage({id, key: answer}, [answer.buffer]);
    } catch (error) {
      root.postMessage({id: data.id, error: error?.message || 'key derivation failed'});
    }
  };
})(self);
