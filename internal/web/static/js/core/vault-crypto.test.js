import {afterEach, describe, expect, test} from 'bun:test';

await import('./vault-crypto.js');

const vault = globalThis.VylkVaultCrypto;

describe('base64url values', () => {
  const native = Uint8Array.fromBase64;
  afterEach(() => {
    Uint8Array.fromBase64 = native;
  });

  test.each([true, false])('are read exactly or refused (built-in decoder: %p)', (builtIn) => {
    expect(typeof native).toBe('function');
    if (!builtIn) Uint8Array.fromBase64 = undefined;
    for (let length = 0; length < 9; length++) {
      const bytes = Uint8Array.from({length}, (_, index) => 250 + index);
      expect(vault.fromBase64(vault.toBase64(bytes))).toEqual(bytes);
    }
    for (const value of ['+/+/', 'AA==', 'AAA=', 'AAAA ', 'AAAA  ', 'AA\nAA', ' ', 'A', null])
      expect(() => vault.fromBase64(value)).toThrow();
  });
});
