import {describe, expect, test} from 'vitest';

await import('../internal/web/static/js/core/vault-crypto.js');

const vault = globalThis.VylkVaultCrypto;
const MiB = 1 << 20;
const SEALED_CHUNK = MiB + 28;

async function setup() {
  const vaultID = vault.toBase64(vault.randomBytes(16));
  const keys = await vault.assetKeys(await vault.importRoot(vault.randomBytes(32)), vaultID);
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
