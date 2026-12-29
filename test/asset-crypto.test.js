import {describe, expect, test} from 'vitest';

await import('../internal/web/static/js/core/vault-crypto.js');

const vault = globalThis.VylkVaultCrypto;
const MiB = 1 << 20;
const SEALED_CHUNK = MiB + 28;

async function setup() {
  const vaultID = vault.toBase64(vault.randomBytes(16));
  const root = await vault.importRoot(vault.randomBytes(32));
  const keys = await vault.assetKeys(root, vaultID);
  keys.nonce = await vault.assetNonceKey(root, vaultID);
  return {keys, scope: {vaultID, id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', epoch: 1}};
}

function bytes(length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + 7) % 251;
  return out;
}

// Feeds the sealed bytes in uneven pieces, as a network body arrives.
async function open(sealed, key, scope, size, pieceSize = 65_537) {
  const source = new ReadableStream({
    start(controller) {
      for (let at = 0; at < sealed.length; at += pieceSize)
        controller.enqueue(sealed.slice(at, at + pieceSize));
      controller.close();
    },
  });
  const plain = await new Response(
    source.pipeThrough(vault.openAssetStream(key, scope, size)),
  ).arrayBuffer();
  return new Uint8Array(plain);
}

async function seal(plain, key, scope) {
  return new Uint8Array(await (await vault.sealAsset(new Blob([plain]), key, scope)).arrayBuffer());
}

describe('file encryption', () => {
  test('round-trips every chunk boundary at the size the server allows for', async () => {
    const {keys, scope} = await setup();
    for (const size of [0, 1, MiB - 1, MiB, MiB + 1, 2 * MiB + 5]) {
      const plain = bytes(size);
      const sealed = await seal(plain, keys.content, scope);
      expect(sealed.length).toBe(vault.sealedAssetSize(size));
      expect(new TextDecoder().decode(sealed.subarray(0, 8))).toBe('VYLKAST1');
      expect(await open(sealed, keys.content, scope, size)).toEqual(plain);
    }
  });

  test('opens any part of a file from the chunks that hold it, and only in their place', async () => {
    const {keys, scope} = await setup();
    const size = 3 * MiB + 5;
    const plain = bytes(size);
    const sealed = await seal(plain, keys.content, scope);
    const part = async (range, stored = sealed) => {
      const {sealed: span, stream} = vault.openAssetRange(keys.content, scope, size, range);
      const source = new Blob([stored.slice(span.start, span.end + 1)]).stream();
      const opened = await new Response(source.pipeThrough(stream)).arrayBuffer();
      return {span, opened: new Uint8Array(opened)};
    };
    for (const [start, end, chunks] of [
      [0, 0, [0, 1]],
      [10, MiB - 1, [0, 1]],
      [MiB - 1, MiB, [0, 2]],
      [MiB + 7, 3 * MiB + 1, [1, 4]],
      [size - 1, size - 1, [3, 4]],
      [0, size - 1, [0, 4]],
    ]) {
      const {span, opened} = await part({start, end});
      expect(opened).toEqual(plain.subarray(start, end + 1));
      const at = (chunk) => Math.min(8 + chunk * SEALED_CHUNK, sealed.length);
      expect(span).toEqual({start: at(chunks[0]), end: at(chunks[1]) - 1});
    }
    const second = sealed.slice(8 + SEALED_CHUNK, 8 + 2 * SEALED_CHUNK);
    const swapped = sealed.slice();
    swapped.set(second, 8);
    await expect(part({start: 0, end: 9}, swapped)).rejects.toThrow('authentication');
    await expect(part({start: 0, end: 9}, sealed.slice(0, 900))).rejects.toThrow('incomplete');
  });

  test('refuses reordered, dropped, appended or altered chunks', async () => {
    const {keys, scope} = await setup();
    const size = 2 * MiB + 5;
    const sealed = await seal(bytes(size), keys.content, scope);
    const first = sealed.subarray(8, 8 + SEALED_CHUNK);
    const second = sealed.subarray(8 + SEALED_CHUNK, 8 + 2 * SEALED_CHUNK);
    const last = sealed.subarray(8 + 2 * SEALED_CHUNK);
    const join = (...parts) => new Uint8Array(parts.flatMap((part) => [...part]));
    const marker = sealed.subarray(0, 8);
    const failures = {
      swapped: join(marker, second, first, last),
      truncated: join(marker, first, second),
      appended: join(sealed, last),
      flipped: Uint8Array.from(sealed, (byte, i) =>
        i === 8 + SEALED_CHUNK + 40 ? byte ^ 1 : byte,
      ),
    };
    for (const [name, tampered] of Object.entries(failures))
      await expect(open(tampered, keys.content, scope, size), name).rejects.toThrow();
    // Cut at a chunk boundary, the last chunk left was not sealed as the end.
    await expect(open(failures.truncated, keys.content, scope, 2 * MiB)).rejects.toThrow(
      'authentication',
    );
    const otherFormat = Uint8Array.from(sealed, (byte, i) => (i === 7 ? 50 : byte));
    await expect(open(otherFormat, keys.content, scope, size)).rejects.toThrow('unsupported');
  });

  test('binds the file to its ID, vault, epoch and stated length', async () => {
    const {keys, scope} = await setup();
    const sealed = await seal(bytes(10), keys.content, scope);
    for (const other of [{id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb'}, {epoch: 2}, {vaultID: 'other'}])
      await expect(open(sealed, keys.content, {...scope, ...other}, 10)).rejects.toThrow(
        'authentication',
      );
    await expect(open(sealed, keys.meta, scope, 10)).rejects.toThrow('authentication');
    await expect(open(sealed, keys.content, scope, 11)).rejects.toThrow('shorter');
    await expect(open(sealed, keys.content, scope, 9)).rejects.toThrow('longer');
    await expect(open(sealed.subarray(0, 30), keys.content, scope, 10)).rejects.toThrow();
    await expect(open(sealed.subarray(0, 6), keys.content, scope, 10)).rejects.toThrow(
      'incomplete',
    );
  });

  test('sealed in parts of any length, a file is whole and always the same', async () => {
    const {keys, scope} = await setup();
    for (const size of [0, 5, MiB, 3 * MiB + 5]) {
      const plain = bytes(size);
      const reads = [];
      const read = async ({start, end}) => {
        reads.push(end - start);
        return plain.slice(start, end);
      };
      const total = vault.sealedAssetSize(size);
      const inParts = async (length) => {
        const parts = [];
        for (let start = 0; start < total; start += length) {
          const span = {start, end: Math.min(total, start + length)};
          const part = vault.sealAssetRange(read, keys.content, keys.nonce, scope, size, span);
          parts.push(await part);
          expect(parts.at(-1).size).toBe(span.end - span.start);
        }
        return new Uint8Array(await new Blob(parts).arrayBuffer());
      };
      const whole = await inParts(total);
      expect(await open(whole, keys.content, scope, size)).toEqual(plain);
      // Read only what a part needs.
      reads.length = 0;
      expect(await inParts(700_001)).toEqual(whole);
      expect(Math.max(...reads)).toBeLessThanOrEqual(2 * MiB);
    }
  });

  test('sealed in parts, other content or another place takes another nonce', async () => {
    const {keys, scope} = await setup();
    const nonces = async (plain, other = {}) => {
      const size = plain.length;
      const span = {start: 0, end: vault.sealedAssetSize(size)};
      const read = async ({start, end}) => plain.subarray(start, end);
      const sealed = await (
        await vault.sealAssetRange(read, keys.content, keys.nonce, {...scope, ...other}, size, span)
      ).arrayBuffer();
      return [8, 8 + SEALED_CHUNK].map((at) => vault.toBase64(new Uint8Array(sealed, at, 12)));
    };
    const plain = new Uint8Array(2 * MiB);
    const changed = plain.slice();
    changed[MiB - 1] = 1;
    const [first, second] = await nonces(plain);
    const [altered, same] = await nonces(changed);
    const elsewhere = await nonces(plain, {id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb'});
    expect(same).toBe(second);
    expect(new Set([first, second, altered, ...elsewhere]).size).toBe(5);
  });

  test('checks a stored file part by part', async () => {
    const {keys, scope} = await setup();
    const size = 17 * MiB + 3;
    const sealed = await seal(bytes(size), keys.content, scope);
    const parts = [];
    for (let start = 0; start < sealed.length;) {
      const part = vault.sealedAssetPart(size, start);
      parts.push(part);
      start = part.end;
    }
    const edge = 8 + 16 * SEALED_CHUNK;
    expect(parts).toEqual([
      {start: 0, end: edge},
      {start: edge, end: sealed.length},
    ]);
    const check = ({start, end}, stored = sealed) =>
      vault.checkAssetPart(keys.content, scope, size, start, stored.subarray(start, end));
    for (const part of parts) await check(part);
    for (const [at, part] of [
      [0, 0],
      [edge - 1, 0],
      [edge + 20, 1],
      [sealed.length - 1, 1],
    ]) {
      const damaged = sealed.slice();
      damaged[at] ^= 1;
      await expect(check(parts[part], damaged)).rejects.toThrow();
      await check(parts[1 - part], damaged);
    }
  });

  test('seals metadata to the file it describes', async () => {
    const {keys, scope} = await setup();
    const meta = {name: 'cat.png', mime: 'image/png', size: 3, w: 2, h: 1};
    const envelope = await vault.sealAssetMeta(meta, keys.meta, scope);
    expect(JSON.stringify(envelope)).not.toContain('cat.png');
    expect(await vault.openAssetMeta(envelope, keys.meta, scope)).toEqual(meta);
    await expect(
      vault.openAssetMeta(envelope, keys.meta, {...scope, id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb'}),
    ).rejects.toThrow('authentication');
    const invalid = await vault.sealAssetMeta({name: 'x', mime: 'text/plain'}, keys.meta, scope);
    await expect(vault.openAssetMeta(invalid, keys.meta, scope)).rejects.toThrow('invalid');
  });
});
