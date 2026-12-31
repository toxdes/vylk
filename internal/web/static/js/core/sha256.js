(function (root) {
  'use strict';

  const BLOCK = 64;
  // How much is hashed before the page gets a turn.
  const TURN_BYTES = 1024 * 1024;

  // The constants of FIPS 180-4: the first 32 bits of the fractional parts of the square and
  // cube roots of the first primes.
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((prime) => n % prime)) primes.push(n);
  const fraction = (value) => ((value - Math.floor(value)) * 2 ** 32) | 0;
  const START = Int32Array.from(primes.slice(0, 8), (prime) => fraction(Math.sqrt(prime)));
  const ROUNDS = Int32Array.from(primes, (prime) => fraction(Math.cbrt(prime)));

  // Written out, and with no arrays made on the way, as this runs for every 64 bytes of a file.
  function addBlock(state, words, view, at) {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15];
      const y = words[i - 2];
      const low = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const high = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      words[i] = (words[i - 16] + low + words[i - 7] + high) | 0;
    }
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];
    for (let i = 0; i < 64; i++) {
      const high = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const first = (h + high + ((e & f) ^ (~e & g)) + ROUNDS[i] + words[i]) | 0;
      const low = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const second = (low + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) | 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) | 0;
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
  }

  async function digest(bytes) {
    const state = START.slice();
    const words = new Int32Array(64);
    const whole = bytes.length - (bytes.length % BLOCK);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let at = 0; at < whole; at += BLOCK) {
      if (at && at % TURN_BYTES === 0) await new Promise((resolve) => root.setTimeout(resolve));
      addBlock(state, words, view, at);
    }
    // The rest, a 1 bit, zeros, and the length in bits.
    const rest = bytes.subarray(whole);
    const last = new DataView(new ArrayBuffer(rest.length + 9 > BLOCK ? 2 * BLOCK : BLOCK));
    new Uint8Array(last.buffer).set([...rest, 0x80]);
    last.setBigUint64(last.byteLength - 8, BigInt(bytes.length) * 8n);
    for (let at = 0; at < last.byteLength; at += BLOCK) addBlock(state, words, last, at);
    const result = new DataView(new ArrayBuffer(32));
    state.forEach((word, i) => result.setInt32(i * 4, word));
    return result.buffer;
  }

  // The SHA-256 of a Uint8Array, in hex. Browsers have it built in, but only on HTTPS and on
  // localhost.
  async function hex(bytes) {
    const subtle = root.crypto?.subtle;
    const hash = await (subtle ? subtle.digest('SHA-256', bytes) : digest(bytes));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  root.VylkSHA256 = Object.freeze({hex});
})(typeof window !== 'undefined' ? window : globalThis);
