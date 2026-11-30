import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {BROWSER_BINARY} from './server-fixture.js';

const GOOS = {linux: 'linux', darwin: 'darwin', win32: 'windows'};
const GOARCH = {x64: 'amd64', arm64: 'arm64'};

// Build once through the release pipeline (minified, precompressed assets), so the suite
// tests what ships; every worker starts its own server from this binary.
export default function globalSetup() {
  execFileSync(
    'python3',
    [
      'build.py',
      '--target-os',
      GOOS[process.platform],
      '--target-arch',
      GOARCH[process.arch],
      '--output',
      BROWSER_BINARY,
      '--upx',
      'never',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        GOCACHE: process.env.GOCACHE || path.join(tmpdir(), 'vylk-browser-go-cache'),
      },
    },
  );
}
