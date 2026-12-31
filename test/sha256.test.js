// Hashes a page makes itself on plain HTTP, against the ones Node makes.
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect, test, vi} from 'vitest';

const source = readFileSync(
  new URL('../internal/web/static/js/core/sha256.js', import.meta.url),
  'utf8',
);

function load(crypto) {
  const window = {crypto, setTimeout: vi.fn((run) => setTimeout(run))};
  new Function('window', source)(window);
  return {hex: window.VylkSHA256.hex, window};
}

// Around where the padding takes another block, and past the first pause.
const sizes = [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 2 ** 20, 2 ** 20 + 1];

test.each([
  ['without crypto.subtle', {}],
  ['with crypto.subtle', globalThis.crypto],
])('hashes the same %s', async (_, crypto) => {
  const {hex} = load(crypto);
  for (const size of sizes) {
    // A view into a longer buffer, as a part of a file may be.
    const bytes = new Uint8Array(randomBytes(size + 5)).subarray(3, size + 3);
    expect(await hex(bytes), `${size} bytes`).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
  }
});

test('gives the page a turn while it hashes a large piece', async () => {
  const {hex, window} = load({});
  await hex(new Uint8Array(3 * 2 ** 20));
  expect(window.setTimeout).toHaveBeenCalledTimes(2);
});
