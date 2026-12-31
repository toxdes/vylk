// The browser platform and setup flow an encrypted vault needs, for tests on the real server.
import {readFileSync} from 'node:fs';
import {entropyToMnemonic, mnemonicToEntropy} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import sodium from 'libsodium-wrappers-sumo';
import {expect} from 'vitest';
import {PASSWORD, syncSettled} from './app-session.js';
import {click, disabled, fill, press, until, visible} from './user.js';

// What encryptVault() chooses in place of PASSWORD, which the server knows.
export const VAULT_PASSWORD = 'purple otter lamp';

const kdfWorker = readFileSync(
  new URL('../internal/web/static/js/core/vault-kdf-worker.js', import.meta.url),
  'utf8',
).replace(/^import .*$/m, '');

// Runs the real worker's code in this process.
export function startKDFWorker(onMessage) {
  const self = {
    VylkSodium: sodium,
    postMessage: (data) => queueMicrotask(() => onMessage({data})),
  };
  new Function('self', kdfWorker)(self);
  return (data) => self.onmessage({data});
}

// Every browser that can encrypt has Web Locks. The tabs of one device share an IndexedDB, and
// closing a page gives up its locks.
const deviceLocks = new WeakMap();
function installLocks(window) {
  const held = new Set();
  const ofDevice = () => {
    const device = window.indexedDB;
    if (!deviceLocks.has(device)) deviceLocks.set(device, new Set());
    return deviceLocks.get(device);
  };
  const release = (name) => {
    if (held.delete(name)) ofDevice().delete(name);
  };
  const close = window.close.bind(window);
  window.close = () => {
    held.forEach(release);
    close();
  };
  Object.defineProperty(window.navigator, 'locks', {
    configurable: true,
    value: {
      // The app only asks for locks it can do without.
      async request(name, {ifAvailable}, work) {
        if (!ifAvailable) throw new Error('only ifAvailable locks are supported here');
        if (ofDevice().has(name)) return work(null);
        ofDevice().add(name);
        held.add(name);
        try {
          return await work({name});
        } finally {
          release(name);
        }
      },
    },
  });
}

// jsdom lacks Web Crypto, Web Locks, workers and the vendor scripts the browser loads by URL.
// Without `locks` it stays the browser that has none, or that refuses them.
export async function installVaultPlatform(window, {locks = true} = {}) {
  Object.defineProperty(window.crypto, 'subtle', {
    configurable: true,
    value: globalThis.crypto.subtle,
  });
  if (locks) installLocks(window);
  // Sodium accepts only its own realm's typed arrays; the app builds them in jsdom's.
  window.Uint8Array = Uint8Array;
  await sodium.ready;
  window.VylkSodium = sodium;
  // jsdom cannot fetch the vendor scripts the app adds; serve them on insertion.
  const vendor = {
    '/vendor/bip39.min.js': () => {
      window.VylkBIP39 ??= {entropyToMnemonic, mnemonicToEntropy, wordlist};
    },
  };
  new window.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const serve = Object.entries(vendor).find(([path]) => node.src?.endsWith(path))?.[1];
        if (!serve) continue;
        serve();
        queueMicrotask(() => node.dispatchEvent(new window.Event('load')));
      }
    }
  }).observe(window.document.head, {childList: true});
  window.Worker = class {
    static started = 0;
    constructor() {
      window.Worker.started++;
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
    }
    postMessage(data) {
      const send = startKDFWorker((event) => {
        if (!this.terminated) this.onmessage?.(event);
      });
      void send(data);
    }
    terminate() {
      this.terminated = true;
    }
  };
}

export const words = (document, selector) =>
  [...document.querySelectorAll(`${selector} .vault-recovery-word`)].map(
    (word) => word.textContent,
  );

export async function enterWords(document, inputSelector, key) {
  for (const word of key.split(' ')) {
    const input = () => document.querySelector(inputSelector);
    fill(input(), word);
    press(input(), 'Enter');
  }
}

export async function openEncryptionPreferences(document, button = '#prefs-btn') {
  await click(document.querySelector(button));
  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-setup'));
  await until(() =>
    expect(
      ['#password-modal', '#vault-setup-modal'].some((dialog) =>
        visible(document.querySelector(dialog)),
      ),
    ).toBe(true),
  );
}

export async function changePassword(document, current, next) {
  fill(document.querySelector('#password-current'), current);
  fill(document.querySelector('#password-new'), next);
  fill(document.querySelector('#password-repeat'), next);
  await click(document.querySelector('#password-save'));
}

// The first step of setup: choosing a password, or typing the one chosen before.
export async function enterSetupPassword(document) {
  if (visible(document.querySelector('#password-modal'))) {
    await changePassword(document, PASSWORD, VAULT_PASSWORD);
    return;
  }
  fill(document.querySelector('#vault-old-password'), VAULT_PASSWORD);
  await click(document.querySelector('#vault-setup-continue'));
}

export async function bootstrap(session) {
  return (await session.fetchImpl('/api/vault/bootstrap')).json();
}

// Drives the real setup dialog to the point where the recovery key is displayed.
export async function confirmSetup(document) {
  await until(() => expect(words(document, '#vault-recovery-key')).toHaveLength(24));
  const recovery = words(document, '#vault-recovery-key').join(' ');
  await click(document.querySelector('#vault-recovery-begin'));
  await until(() => expect(visible(document.querySelector('#vault-recovery-confirm'))).toBe(true));
  await enterWords(document, '#vault-recovery-confirm', recovery);
  await until(() => expect(disabled(document.querySelector('#vault-start'))).toBe(false));
  await click(document.querySelector('#vault-start'));
  return recovery;
}

export async function encryptVault(session) {
  const {document} = session;
  // What was written before is on the server, as it is by the time a person gets here.
  await syncSettled(session.app);
  await openEncryptionPreferences(document);
  await enterSetupPassword(document);
  const recovery = await confirmSetup(document);
  await until(async () => expect((await bootstrap(session)).mode).toBe('encrypted'));
  // The setup dialog returns the page to a normal route before its reload.
  await until(() =>
    expect(session.app.window.location.pathname.startsWith('/preferences')).toBe(false),
  );
  return recovery;
}
