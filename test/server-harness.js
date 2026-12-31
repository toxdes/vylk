// A real Vylk server for jsdom tests: the app's requests reach the Go handlers, so client
// tests exercise the actual API contract instead of a hand-written fake.
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll} from 'vitest';

export const PASSWORD = 'test-password';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const binary = path.join(
  tmpdir(),
  'vylk-test-bin',
  createHash('sha256').update(root).digest('hex'),
  'vylk',
);

// Go's build cache makes repeat builds near-instant; parallel test files share one output.
let built = false;
function build() {
  if (built) return;
  execFileSync('go', ['build', '-o', binary, './cmd/vylk'], {cwd: root, stdio: 'inherit'});
  built = true;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const {port} = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// A server that a failed test left running would keep the whole run from ending.
const running = new Set();
let finished = false;
afterAll(() => {
  finished = true;
  running.forEach((child) => child.kill());
});

export async function startServer(env = {}) {
  build();
  const port = await freePort();
  if (finished) throw new Error('the tests ended before the server started');
  const url = `http://127.0.0.1:${port}`;
  const data = mkdtempSync(path.join(tmpdir(), 'vylk-test-'));
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      PORT: String(port),
      VYLK_NO_BROWSER: '1',
      VYLK_PASSWORD: PASSWORD,
      VYLK_DIR: path.join(data, 'notes'),
      VYLK_DB: path.join(data, 'vylk.db'),
      ...env,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  running.add(child);
  child.once('exit', () => running.delete(child));
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`vylk exited with ${child.exitCode}`);
    try {
      if ((await fetch(`${url}/api/vault/bootstrap`)).ok) break;
    } catch {
      if (Date.now() > deadline) throw new Error(`vylk did not start at ${url}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  return {
    url,
    notesDir: path.join(data, 'notes'),
    databasePath: path.join(data, 'vylk.db'),
    async stop() {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      if (child.exitCode === null) child.kill();
      await exited;
      rmSync(data, {recursive: true, force: true});
    },
  };
}

// One device: a fetch that keeps its own cookies, as a browser profile would.
export function device(server) {
  const cookies = new Map();
  const fetchDevice = async (input, options = {}) => {
    const target = new URL(String(input), server.url);
    const headers = new Headers(options.headers);
    if (cookies.size)
      headers.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    // Node's fetch rejects jsdom's AbortSignal, so relay it through a native one.
    const abort = new AbortController();
    const signal = options.signal;
    if (signal?.aborted) abort.abort(signal.reason);
    signal?.addEventListener('abort', () => abort.abort(signal.reason), {once: true});
    const response = await fetch(target, {
      ...options,
      headers,
      signal: abort.signal,
      redirect: 'manual',
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const expired = attributes.some((a) => /^\s*max-age=(0|-)/i.test(a));
      if (expired) cookies.delete(name);
      else cookies.set(name, pair.slice(index + 1).trim());
    }
    return response;
  };
  fetchDevice.cookies = cookies;
  return fetchDevice;
}
