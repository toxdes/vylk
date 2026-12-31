// The browser platform and setup flow an encrypted vault needs, for tests on the real server.
import {entropyToMnemonic, mnemonicToEntropy} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import sodium from 'libsodium-wrappers-sumo';
import {expect} from 'vitest';
import {PASSWORD, syncSettled} from './app-session.js';
import {click, disabled, fill, press, until, visible} from './user.js';

// jsdom lacks Web Crypto, workers and the vendor scripts the browser loads by URL.
export async function installVaultPlatform(window) {
  Object.defineProperty(window.crypto, 'subtle', {
    configurable: true,
    value: globalThis.crypto.subtle,
  });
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
  // Argon2id stays in the worker in production; here the derivation runs in-process.
  window.Worker = class {
    static started = 0;
    constructor() {
      window.Worker.started++;
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
    }
    postMessage({id, passphrase, salt, memoryKiB, iterations}) {
      let message;
      try {
        message = {
          id,
          key: sodium.crypto_pwhash(
            32,
            passphrase,
            new Uint8Array(salt),
            iterations,
            memoryKiB * 1024,
            sodium.crypto_pwhash_ALG_ARGON2ID13,
          ),
        };
      } catch (error) {
        message = {id, error: error.message};
      }
      queueMicrotask(() => {
        if (!this.terminated) this.onmessage?.({data: message});
      });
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

export async function openEncryptionPreferences(document) {
  await click(document.querySelector('#prefs-btn'));
  await click(document.querySelector('#prefs-tab-encryption'));
  await click(document.querySelector('#vault-open-setup'));
  await until(() => expect(visible(document.querySelector('#vault-old-password'))).toBe(true));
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
  // A sync caught by the migration keeps jsdom's IndexedDB sync lease (no Web Locks) for a minute.
  await syncSettled(session.app);
  await openEncryptionPreferences(document);
  expect(document.querySelector('script[src="/vendor/bip39.min.js"]')).toBeNull();
  fill(document.querySelector('#vault-old-password'), PASSWORD);
  await click(document.querySelector('#vault-setup-continue'));
  const recovery = await confirmSetup(document);
  await until(async () => expect((await bootstrap(session)).mode).toBe('encrypted'));
  // The setup dialog returns the page to a normal route before its reload.
  await until(() =>
    expect(session.app.window.location.pathname.startsWith('/preferences')).toBe(false),
  );
  return recovery;
}
