import {afterEach, describe, expect, test, vi} from 'vitest';

await import('../internal/web/static/js/core/vault-session.js');

afterEach(() => vi.unstubAllGlobals());

describe('vault secure-context policy', () => {
  test.each(['preparing', 'encrypted', 'cleaning'])(
    'requires a secure context in %s mode',
    async (mode) => {
      vi.stubGlobal('isSecureContext', false);
      const session = globalThis.VylkVaultSession.create({
        apiClient: {request: async () => ({mode, vault_id: 'vault', epoch: 1})},
        offlineStore: {cacheVaultBootstrap: async () => {}},
      });
      await session.bootstrap();
      expect(session.requiresSecureContext()).toBe(true);
      vi.stubGlobal('isSecureContext', true);
      expect(session.requiresSecureContext()).toBe(false);
    },
  );

  test('allows legacy sign-in without a secure context', async () => {
    vi.stubGlobal('isSecureContext', false);
    const session = globalThis.VylkVaultSession.create({
      apiClient: {request: async () => ({mode: 'legacy'})},
      offlineStore: {cacheVaultBootstrap: async () => {}},
    });
    await session.bootstrap();
    expect(session.requiresSecureContext()).toBe(false);
  });
});

describe('remembered vault unlock', () => {
  function setup({
    saved = {vaultID: 'vault', epoch: 2, key: {}},
    marker = {value: 1, vaultID: 'vault', epoch: 2},
    failure,
    mode = 'encrypted',
  } = {}) {
    const offlineStore = {
      cacheVaultBootstrap: vi.fn(),
      rememberedVaultRoot: vi.fn(async () => saved),
      vaultLocalMetadata: vi.fn(async () => marker),
      forgetRememberedVaultRoot: vi.fn(),
      unlockVaultLocal: vi.fn(),
    };
    const apiClient = {
      request: vi.fn(async (path) => {
        if (path === '/api/vault/bootstrap') return {mode, vault_id: 'vault', epoch: 2};
        if (failure) throw failure;
        return {ok: true, vault_mode: mode, vault_epoch: 2};
      }),
    };
    vi.stubGlobal('VylkVaultCrypto', {
      noteKeys: vi.fn(async () => ({})),
      assetKeys: vi.fn(async () => ({})),
      releaseKDF() {},
    });
    const session = globalThis.VylkVaultSession.create({apiClient, offlineStore});
    return {session, offlineStore, apiClient};
  }

  test.each([undefined, {kind: 'network'}, {kind: 'timeout'}])(
    'restores a matching key with online or offline credentials (%j)',
    async (failure) => {
      const {session, offlineStore} = setup({failure});
      await session.bootstrap();
      const result = await session.resumeRemembered();
      expect(result).toMatchObject(failure ? {offline: true} : {ok: true});
      expect(session.unlocked()).toBe(true);
      expect(offlineStore.unlockVaultLocal).toHaveBeenCalledWith(
        expect.anything(),
        'vault',
        null,
        2,
        {resuming: true},
      );
    },
  );

  test.each([
    {},
    {mode: 'unknown', vault_id: 'vault', epoch: 2},
    {mode: 'encrypted', epoch: 2},
    {mode: 'encrypted', vault_id: 'vault'},
  ])('an incomplete answer never replaces the saved settings (%j)', async (answer) => {
    const {session, offlineStore, apiClient} = setup();
    await session.bootstrap();
    offlineStore.cacheVaultBootstrap.mockClear();
    apiClient.request.mockResolvedValue(answer);
    await expect(session.bootstrap()).rejects.toThrow('incomplete');
    expect(session.encrypted()).toBe(true);
    expect(offlineStore.cacheVaultBootstrap).not.toHaveBeenCalled();
  });

  test.each([
    {saved: {vaultID: 'other', epoch: 2}},
    {saved: {vaultID: 'vault', epoch: 1}},
    {marker: {value: 2, vaultID: 'vault', epoch: 2}},
    {failure: {status: 401}},
  ])('does not restore mismatched, migrating, or revoked state (%j)', async (options) => {
    const {session, offlineStore} = setup(options);
    await session.bootstrap();
    expect(await session.resumeRemembered()).toBeNull();
    expect(session.unlocked()).toBe(false);
    expect(offlineStore.unlockVaultLocal).not.toHaveBeenCalled();
    expect(offlineStore.forgetRememberedVaultRoot).toHaveBeenCalled();
  });

  test('a sign-out while the remembered key is checked keeps the vault locked', async () => {
    const {session, offlineStore, apiClient} = setup();
    offlineStore.lockVaultLocal = vi.fn();
    await session.bootstrap();
    let answer;
    apiClient.request.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const resumed = session.resumeRemembered();
    await vi.waitFor(() => expect(answer).toBeDefined());
    session.lock();
    answer({ok: true, vault_mode: 'encrypted', vault_epoch: 2});
    expect(await resumed).toBeNull();
    expect(session.unlocked()).toBe(false);
    expect(offlineStore.unlockVaultLocal).not.toHaveBeenCalled();

    // The same while the notes on this device are being unlocked.
    apiClient.request.mockResolvedValue({ok: true, vault_mode: 'encrypted', vault_epoch: 2});
    offlineStore.unlockVaultLocal.mockImplementation(async () => session.lock());
    offlineStore.lockVaultLocal.mockClear();
    expect(await session.resumeRemembered()).toBeNull();
    expect(session.unlocked()).toBe(false);
    expect(offlineStore.lockVaultLocal).toHaveBeenCalledTimes(2);
  });

  test('uses the key derived early only if the vault settings did not change', async () => {
    for (const changed of [false, true]) {
      const {session, offlineStore, apiClient} = setup();
      offlineStore.cacheVaultWrappers = vi.fn();
      const kdf = {salt: 'old'};
      const keys = {vault_id: 'vault', epoch: 2, wrapped_key: 'wrapped'};
      const sent = [];
      const derive = vi.fn(async (_, salt) => ({loginProof: `proof ${salt}`}));
      apiClient.request.mockImplementation(async (path, options) => {
        sent.push([path, options?.body]);
        if (path === '/api/vault/bootstrap')
          return {mode: 'encrypted', vault_id: 'vault', epoch: 2, kdf: {...kdf}};
        return {ok: true, vault_keys: keys};
      });
      Object.assign(globalThis.VylkVaultCrypto, {
        credential: derive,
        weakerKDF: () => false,
        unwrapRawVaultKey: async () => new Uint8Array(32),
        importRoot: async () => ({}),
      });
      await session.bootstrap();
      const early = session.deriveEarly('password');
      if (changed) kdf.salt = 'new';
      await session.bootstrap();
      await session.unlock('password', {early});
      expect(session.unlocked()).toBe(true);
      expect(derive).toHaveBeenCalledTimes(changed ? 2 : 1);
      // The wrapped keys came with the answer.
      expect(sent.filter(([path]) => path !== '/api/vault/bootstrap')).toEqual([
        ['/api/login', JSON.stringify({proof: `proof ${kdf.salt}`})],
      ]);
    }
  });

  test('unlocks offline with the password of the last sign-in, though another device changed it', async () => {
    const {session, offlineStore, apiClient} = setup();
    const lastSignIn = {salt: 'last', memoryKiB: 65536, iterations: 3};
    offlineStore.cachedVaultWrappers = async () => ({
      vault_id: 'vault',
      epoch: 2,
      wrapped_key: 'wrapped',
      kdf: lastSignIn,
    });
    apiClient.request.mockImplementation(async (path) => {
      if (path !== '/api/vault/bootstrap') throw Object.assign(new Error(), {kind: 'network'});
      return {mode: 'encrypted', vault_id: 'vault', epoch: 2, kdf: {salt: 'changed'}};
    });
    Object.assign(globalThis.VylkVaultCrypto, {
      credential: async (_, salt) => ({loginProof: 'proof', wrappingKey: `key ${salt}`}),
      weakerKDF: () => false,
      unwrapRawVaultKey: async (_, key) => {
        if (key !== 'key last') throw new Error('wrong key');
        return new Uint8Array(32);
      },
      importRoot: async () => ({}),
    });
    await session.bootstrap();
    expect(await session.unlock('password')).toMatchObject({offline: true});
    expect(session.unlocked()).toBe(true);
  });

  test('opens the notes of this device without asking the server', async () => {
    const {session, offlineStore, apiClient} = setup();
    offlineStore.cachedVaultBootstrap = async () => ({
      mode: 'encrypted',
      vault_id: 'vault',
      epoch: 2,
    });
    await session.restoreCached();
    expect(await session.openRemembered()).toBe(true);
    expect(session.unlocked()).toBe(true);
    expect(apiClient.request).not.toHaveBeenCalled();
    expect(session.accepts({vault_mode: 'encrypted', vault_epoch: 2})).toBe(true);
    expect(session.accepts({vault_mode: 'encrypted', vault_epoch: 3})).toBe(false);
    expect(session.accepts({vault_mode: 'legacy', vault_epoch: 2})).toBe(false);
  });

  test('an answer that arrives while the notes are opened does not mix two vaults', async () => {
    const {session, offlineStore, apiClient} = setup();
    offlineStore.cachedVaultBootstrap = async () => ({
      mode: 'encrypted',
      vault_id: 'vault',
      epoch: 2,
    });
    await session.restoreCached();
    apiClient.request.mockResolvedValue({mode: 'encrypted', vault_id: 'other', epoch: 9});
    globalThis.VylkVaultCrypto.noteKeys.mockImplementation(async () => {
      await session.bootstrap();
      return {};
    });
    expect(await session.openRemembered()).toBe(true);
    expect(offlineStore.unlockVaultLocal.mock.calls[0].slice(1, 4)).toEqual(['vault', null, 2]);
  });

  test.each([{}, {saved: {vaultID: 'vault', epoch: 1, key: {}}}, {marker: null}])(
    'leaves a key that does not fit to the server check (%j)',
    async (options) => {
      const {session, offlineStore} = setup({saved: null, ...options});
      await session.bootstrap();
      expect(await session.openRemembered()).toBe(false);
      expect(session.unlocked()).toBe(false);
      expect(offlineStore.forgetRememberedVaultRoot).not.toHaveBeenCalled();
    },
  );

  test('never restores a remembered key in an insecure context', async () => {
    vi.stubGlobal('isSecureContext', false);
    const {session, offlineStore} = setup();
    await session.bootstrap();
    expect(await session.resumeRemembered()).toBeNull();
    expect(await session.openRemembered()).toBe(false);
    expect(offlineStore.rememberedVaultRoot).not.toHaveBeenCalled();
  });
});
