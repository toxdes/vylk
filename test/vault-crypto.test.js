import {readFileSync} from 'node:fs';
import sodium from 'libsodium-wrappers-sumo';
import {describe, expect, test} from 'vitest';
import {entropyToMnemonic, mnemonicToEntropy} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import {startKDFWorker} from './vault-platform.js';

globalThis.VylkBIP39 = {entropyToMnemonic, mnemonicToEntropy, wordlist};
await import('../internal/web/static/js/core/vault-crypto.js');

const vault = globalThis.VylkVaultCrypto;

// TestProofMatchesTheBrowser checks the server against the same file.
const proofs = JSON.parse(
  readFileSync(new URL('../internal/password/testdata/proofs.json', import.meta.url), 'utf8'),
);
test.each(proofs)('the proof of $password is the one the server makes', async (settings) => {
  await sodium.ready;
  globalThis.Worker = class {
    postMessage = startKDFWorker((event) => this.onmessage(event));
    terminate() {}
  };
  const {password, proof, id, salt, memoryKiB, iterations} = settings;
  const params = {algorithm: 'argon2id13', id, salt, memoryKiB, iterations};
  // Encrypting the notes later must not change what signs in.
  const {loginProof} = await vault.credential(password, salt, id, params);
  expect([await vault.passwordProof(password, params), loginProof]).toEqual([proof, proof]);
  await expect(vault.passwordProof(password, {...params, memoryKiB: 1024})).rejects.toThrow('weak');
});

describe('vault note encryption', () => {
  test('authenticates the note ID, field, epoch and ciphertext', async () => {
    const vaultID = vault.toBase64(vault.randomBytes(16));
    const key = await vault.importRoot(vault.randomBytes(32));
    const keys = await vault.noteKeys(key, vaultID);
    const note = {id: 'note-a', title: 'Private title', tags: 'private', content: '# Private body'};
    const envelopes = await vault.encryptNote(note, keys, vaultID, 1);
    const wire = {...note, ...envelopes};
    const {title, tags, content} = note;
    expect(await vault.decryptNote(wire, keys, vaultID, 1)).toEqual({title, tags, content});
    await expect(vault.decryptNote({...wire, id: 'note-b'}, keys, vaultID, 1)).rejects.toThrow(
      'authentication',
    );
    await expect(vault.decryptNote(wire, keys, vaultID, 2)).rejects.toThrow('authentication');
    await expect(
      vault.decrypt(keys.body, envelopes.summary, vault.noteContext(vaultID, note.id, 'body', 1)),
    ).rejects.toThrow('authentication');
    const ciphertext = vault.fromBase64(envelopes.body.ciphertext);
    ciphertext[0] ^= 1;
    await expect(
      vault.decryptNote(
        {...wire, body: {...envelopes.body, ciphertext: vault.toBase64(ciphertext)}},
        keys,
        vaultID,
        1,
      ),
    ).rejects.toThrow('authentication');
  });

  test('refuses the title of one version with the text of another', async () => {
    const vaultID = vault.toBase64(vault.randomBytes(16));
    const keys = await vault.noteKeys(await vault.importRoot(vault.randomBytes(32)), vaultID);
    const save = (note) => vault.encryptNote({id: 'note-a', tags: '', ...note}, keys, vaultID, 1);
    const open = (envelopes) => vault.decryptNote({id: 'note-a', ...envelopes}, keys, vaultID, 1);
    const first = await save({title: 'Before', content: 'First'});
    const second = await save({title: 'After', content: 'Second'});
    await expect(open({...second, summary: first.summary})).rejects.toThrow('different versions');
    expect(await open(second)).toEqual({title: 'After', tags: '', content: 'Second'});
    expect(await open({summary: first.summary})).toEqual({title: 'Before', tags: ''});
    // Older versions of vylk saved no hash.
    const summary = await vault.encrypt(
      keys.summary,
      new TextEncoder().encode('{"title":"Old","tags":""}'),
      vault.noteContext(vaultID, 'note-a', 'summary', 1),
    );
    expect(await open({...second, summary})).toMatchObject({title: 'Old', content: 'Second'});
  });

  test('keeps a byte order mark a note starts with', async () => {
    const vaultID = vault.toBase64(vault.randomBytes(16));
    const keys = await vault.noteKeys(await vault.importRoot(vault.randomBytes(32)), vaultID);
    const note = {id: 'note-a', title: '', tags: '', content: '\ufeff# From another editor'};
    const wire = {id: note.id, ...(await vault.encryptNote(note, keys, vaultID, 1))};
    expect((await vault.decryptNote(wire, keys, vaultID, 1)).content).toBe(note.content);
  });

  test('the prepared worker derives one key, and is let go when it is not needed', async () => {
    const workers = [];
    globalThis.Worker = class {
      constructor() {
        workers.push(this);
      }
      postMessage() {
        this.used = (this.used || 0) + 1;
        queueMicrotask(() => this.onmessage({data: {key: new Uint8Array(32).buffer}}));
      }
      terminate() {
        this.ended = true;
      }
    };
    const salt = vault.toBase64(vault.randomBytes(16));
    vault.prepareKDF();
    vault.prepareKDF();
    expect(workers).toHaveLength(1);
    await vault.credential('one', salt, salt);
    await vault.credential('two', salt, salt);
    vault.prepareKDF();
    workers.at(-1).onerror({});
    vault.prepareKDF();
    vault.releaseKDF();
    expect(workers.map(({used, ended}) => [used, ended])).toEqual([
      [1, true],
      [1, true],
      [undefined, undefined],
      [undefined, true],
    ]);
  });

  test('wraps the random vault key with an independent recovery secret', async () => {
    const vaultID = vault.toBase64(vault.randomBytes(16));
    const raw = vault.randomBytes(32);
    const recovery = vault.toBase64(vault.randomBytes(32));
    const credential = await vault.recoveryCredential(recovery, vaultID);
    const envelope = await vault.wrapVaultKey(raw, credential.wrappingKey, vaultID);
    const restored = await vault.unwrapVaultKey(envelope, credential.wrappingKey, vaultID);
    expect(await vault.deriveBytes(restored, vaultID, 'check')).toEqual(
      await vault.deriveBytes(await vault.importRoot(raw), vaultID, 'check'),
    );
    const wrong = await vault.recoveryCredential(vault.toBase64(vault.randomBytes(32)), vaultID);
    await expect(vault.unwrapVaultKey(envelope, wrong.wrappingKey, vaultID)).rejects.toThrow(
      'authentication',
    );
  });

  test('encodes 256 random bits as a standard 24-word recovery key', async () => {
    const entropy = Uint8Array.from({length: 32}, (_, index) => index);
    const recoveryKey = await vault.createRecoveryKey(entropy);
    expect(recoveryKey.split(' ')).toHaveLength(24);
    expect(mnemonicToEntropy(recoveryKey, wordlist)).toEqual(entropy);
    const legacy = vault.toBase64(entropy);
    expect(await vault.recoveryCredential(recoveryKey, 'vault-id')).toHaveProperty('wrappingKey');
    expect(await vault.recoveryCredential(legacy, 'vault-id')).toHaveProperty('wrappingKey');
  });
});
