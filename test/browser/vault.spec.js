import AxeBuilder from '@axe-core/playwright';
import {expect, test} from './server-fixture.js';

// The note's encrypted record in the offline store; it changes whenever the note is saved.
async function sealedNote(page, noteID) {
  return page.evaluate(async (id) => {
    const request = indexedDB.open('vylk-offline');
    const db = await new Promise((resolve) => {
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const record = db.transaction('notes', 'readonly').objectStore('notes').get(id);
      return await new Promise((resolve) => {
        record.onsuccess = () => resolve(record.result?.vault_ciphertext?.data || null);
      });
    } finally {
      db.close();
    }
  }, noteID);
}

// Encryption converts the whole server, so this file gets its own.
test.use({serverScope: 'vault'});
import {useEditorFixture, renameNote} from './editor-fixture.js';

async function expectCredentialModalToFit(page, modalID, fieldLabelID) {
  const modal = page.locator(`#${modalID} .modal-body`);
  const modalBounds = await modal.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
  }));
  expect(modalBounds).not.toBeNull();
  expect(modalBounds.x).toBeGreaterThanOrEqual(0);
  expect(modalBounds.x + modalBounds.width).toBeLessThanOrEqual(viewport.width);
  expect(modalBounds.y).toBeGreaterThanOrEqual(0);
  expect(modalBounds.y + modalBounds.height).toBeLessThanOrEqual(viewport.height);
  await expect(page.locator(`label[for="${fieldLabelID}"]`)).toHaveCSS('position', 'absolute');
  await expect(page.locator(`label[for="${fieldLabelID}"]`)).toHaveCSS('font-weight', '400');

  await modal.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(modal.locator('.vault-form-actions button:visible').last()).toBeInViewport();
  const accessibility = await new AxeBuilder({page}).include(`#${modalID}`).analyze();
  expect(
    accessibility.violations.filter((violation) =>
      ['critical', 'serious'].includes(violation.impact),
    ),
  ).toEqual([]);
  await modal.evaluate((element) => {
    element.scrollTop = 0;
  });
}

async function enterRecoveryKey(page, key) {
  await page.locator('#login-forgot-password').click();
  await page.locator('#login-have-recovery').click();
  await expect(page.locator('#login-recovery-word-label')).toHaveText('Enter word 1 (1/24)');
  await page.locator('#login-recovery-word').fill(key);
  await page.locator('#login-recovery-word').press('Enter');
  await expect(page.locator('#login-recovery-count')).toHaveText('24/24 words');
}

async function displayedRecoveryKey(page, selector) {
  return (await page.locator(`${selector} .vault-recovery-word`).allTextContents()).join(' ');
}

async function confirmRecoveryWords(page, inputSelector, key) {
  const input = page.locator(inputSelector);
  for (const word of key.split(' ')) {
    await input.fill(word);
    await input.press('Enter');
  }
}

test('setup is disposable at every step and verification never starts encryption', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('#login-password').fill('browser-test-password');
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await useEditorFixture(page);
  const before = await (await page.request.get('/api/notes')).json();
  const writes = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/api\/vault\/(migration|reset|credentials)/.test(request.url())
    )
      writes.push(request.url());
  });
  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-encryption').click();
  for (const exit of ['password', 'recovery', 'confirmation']) {
    await page.locator('#vault-open-setup').click();
    await expect(page.locator('#vault-old-password')).toHaveValue('');
    await expect(page.locator('#vault-master')).toBeHidden();
    await expect(page.locator('#vault-setup-recovery')).toBeHidden();
    await expect(page.locator('#vault-start')).toBeHidden();
    if (exit !== 'password') {
      await page.locator('#vault-old-password').fill('incorrect');
      await page.locator('#vault-setup-continue').click();
      await expect(
        page.locator('.label-input:has(#vault-old-password) + .field-error'),
      ).toContainText('Wrong password');
      await expect(page.locator('#vault-setup-recovery')).toBeHidden();
      expect((await page.request.get('/api/check')).status()).toBe(200);
      await page.locator('#vault-old-password').fill('browser-test-password');
      await page.locator('#vault-setup-continue').click();
      await expect(page.locator('#vault-recovery-key .vault-recovery-word')).toHaveCount(24);
      await expect(page.locator('#vault-old-password')).toBeHidden();
    }
    if (exit === 'confirmation') {
      for (const width of [390, 1440]) {
        for (const size of [1, 1.5]) {
          await page.setViewportSize({width, height: 900});
          await page.evaluate(
            (size) => document.documentElement.style.setProperty('--font-size', `${size}rem`),
            size,
          );
        }
      }
      await page.evaluate(() => document.documentElement.style.removeProperty('--font-size'));
      await page.setViewportSize({width: 1280, height: 720});
      const words = await displayedRecoveryKey(page, '#vault-recovery-key');
      const warning = page.locator('#vault-setup-recovery .vault-recovery-warning');
      await expect(warning).toBeVisible();
      await page.locator('#vault-recovery-begin').click();
      await expect(warning).toBeHidden();
      await expect(page.locator('#vault-recovery-entry-step .vault-recovery-hint')).toHaveText(
        'Enter your 24 recovery words in order.',
      );
      await expect(page.locator('#vault-start')).toBeDisabled();
      const originalWords = words.split(' ');
      const wrongWords = [...originalWords];
      wrongWords[23] = wrongWords[23] === 'apple' ? 'banana' : 'apple';
      await confirmRecoveryWords(page, '#vault-recovery-confirm', wrongWords.join(' '));
      await page.locator('#vault-start').click();
      // All 24 words are in, so the input is hidden and the error follows the word list.
      await expect(page.locator('#vault-recovery-entered + .field-error')).toHaveText(
        'The words you entered don’t match the recovery key.',
      );
      await page.locator('#vault-recovery-entered .login-recovery-chip-remove').last().click();
      await confirmRecoveryWords(page, '#vault-recovery-confirm', originalWords[23]);
      await expect(page.locator('#vault-start')).toBeEnabled();
      const chips = await page.evaluate(() => {
        const entered = getComputedStyle(document.querySelector('.login-recovery-chip'));
        const saved = getComputedStyle(document.querySelector('.vault-recovery-words li'));
        return [
          'paddingTop',
          'paddingBottom',
          'paddingLeft',
          'paddingRight',
          'gap',
          'borderRadius',
          'fontSize',
          'minHeight',
        ].every((property) => entered[property] === saved[property]);
      });
      expect(chips).toBe(true);
      for (const width of [390, 1440]) {
        for (const size of [1, 1.5]) {
          await page.setViewportSize({width, height: 900});
          await page.evaluate(
            (size) => document.documentElement.style.setProperty('--font-size', `${size}rem`),
            size,
          );
        }
      }
      await page.evaluate(() => document.documentElement.style.removeProperty('--font-size'));
      await page.setViewportSize({width: 1280, height: 720});
    }
    await page.locator('#vault-setup-close').click();
    await expect(page.locator('#vault-setup-modal')).toBeHidden();
    expect((await (await page.request.get('/api/vault/bootstrap')).json()).mode).toBe('legacy');
    expect(await (await page.request.get('/api/notes')).json()).toEqual(before);
    await expect(page.locator('#vault-recovery-key .vault-recovery-word')).toHaveCount(0);
    expect(writes).toEqual([]);
  }
  // A verification response arriving after dismissal cannot reopen recovery UI.
  let arrived;
  let release;
  const responseReady = new Promise((resolve) => {
    arrived = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/api/vault/setup/verify-password', async (route) => {
    const response = await route.fetch();
    arrived();
    await released;
    await route.fulfill({response});
  });
  await page.locator('#vault-open-setup').click();
  await page.locator('#vault-old-password').fill('browser-test-password');
  await page.locator('#vault-setup-continue').click();
  await responseReady;
  await page.locator('#vault-setup-close').click();
  await page.locator('#vault-open-setup').click();
  await expect(page.locator('#vault-setup-continue')).toBeEnabled();
  release();
  await expect(page.locator('#vault-recovery-key .vault-recovery-word')).toHaveCount(0);
  await expect(page.locator('#vault-old-password')).toHaveValue('');
  await expect(page.locator('#vault-setup-recovery')).toBeHidden();
  await page.locator('#vault-setup-cancel').click();
});

test('encrypts an existing note and syncs ciphertext between independent devices', async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const bip39Requests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/vendor/bip39.min.js')
      bip39Requests.push(request.url());
  });
  await page.goto('/');
  await page.locator('#login-password').fill('browser-test-password');
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await useEditorFixture(page);
  expect(bip39Requests).toEqual([]);
  // A coloured tag made before encryption must be resealed by the converting client.
  await page.locator('.tag-more').click();
  await page.locator('.tag-menu-manage').click();
  await page.locator('#tags-new-name').fill('secret-project');
  await page.locator('#tags-new-form button[type="submit"]').click();
  await page.locator('.tag-row[data-tag="secret-project"] .tag-row-color').click();
  await page.locator('.tag-swatch[data-swatch="teal"]').click();
  await expect
    .poll(async () => (await (await page.request.get('/api/tag-settings')).json()).tags.length)
    .toBe(1);
  await page.locator('#tags-done').click();

  const insecureLegacyContext = await browser.newContext();
  await insecureLegacyContext.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', {configurable: true, value: false});
  });
  const insecureLegacyPage = await insecureLegacyContext.newPage();
  await insecureLegacyPage.goto('/');
  await insecureLegacyPage.locator('#login-password').fill('browser-test-password');
  await insecureLegacyPage.locator('#login-form button[type="submit"]').click();
  await expect(insecureLegacyPage.locator('#dashboard')).toBeVisible();
  await insecureLegacyPage.locator('#prefs-btn').click();
  await insecureLegacyPage.locator('#prefs-tab-encryption').click();
  await expect(insecureLegacyPage.locator('#vault-open-setup')).toBeDisabled();

  // A tab already on the sign-in form before encryption must switch to the HTTPS notice.
  const insecureSignedOutContext = await browser.newContext();
  await insecureSignedOutContext.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', {configurable: true, value: false});
  });
  const insecureSignedOutPage = await insecureSignedOutContext.newPage();
  await insecureSignedOutPage.goto('/');
  await expect(insecureSignedOutPage.locator('#login-credentials')).toBeVisible();
  await expect(insecureLegacyPage.locator('.vault-secure-context-note')).toBeVisible();
  await expect(insecureLegacyPage.locator('.vault-secure-context-note')).toContainText(
    'Open Vylk over HTTPS to set up end-to-end encryption.',
  );
  await expect(insecureLegacyPage.locator('.vault-secure-context-note a')).toHaveText('Learn More');
  await expect(insecureLegacyPage.locator('.vault-secure-context-note a')).toHaveAttribute(
    'href',
    'https://vylk.app/docs/encryption.html',
  );

  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Private browser title');
  await page.locator('#note-content').fill('Private browser body');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteID = new URL(page.url()).pathname.slice(1);
  await page.locator('#back-btn').click();
  await expect(page.locator(`.note-item[data-id="${noteID}"]`)).toBeVisible();

  const second = await browser.newContext();
  const phone = await second.newPage();
  await phone.goto('/');
  await phone.locator('#login-password').fill('browser-test-password');
  await phone.locator('#login-form button[type="submit"]').click();
  await expect(phone.locator(`.note-item[data-id="${noteID}"]`)).toBeVisible();

  await page.locator('#prefs-btn').click();
  const desktopAccountLayout = await page
    .locator('#prefs-modal .prefs-page-body')
    .evaluate((element) => ({
      width: element.offsetWidth,
      height: element.offsetHeight,
    }));
  await page.locator('#prefs-tab-encryption').click();
  const desktopEncryptionLayout = await page
    .locator('#prefs-modal .prefs-page-body')
    .evaluate((element) => ({
      width: element.offsetWidth,
      height: element.offsetHeight,
    }));
  expect(desktopEncryptionLayout.width).toBe(desktopAccountLayout.width);
  expect(desktopEncryptionLayout.height).toBe(desktopAccountLayout.height);
  await expect(page.locator('.vault-info')).not.toHaveAttribute('open');
  await page.locator('.vault-info summary').click();
  await expect(page.locator('.vault-info-copy')).toBeVisible();
  await expect(page.locator('.vault-secure-context-note')).toBeHidden();
  await expect(page.locator('.vault-info-copy')).not.toContainText('Close other Vylk tabs');
  await page.locator('.vault-info summary').click();
  await page.locator('#vault-open-setup').click();
  await expect(page.locator('#vault-setup-modal')).toBeVisible();
  await expect(page.locator('#vault-setup-form')).toBeVisible();
  await expect(page.locator('#vault-master')).toHaveValue('');
  await expectCredentialModalToFit(page, 'vault-setup-modal', 'vault-old-password');
  await expect(page.locator('#vault-master')).toBeHidden();
  await expect(page.locator('#vault-setup-recovery')).toBeHidden();
  expect(bip39Requests).toEqual([]);
  const accessibility = await new AxeBuilder({page})
    .include('#prefs-modal')
    .include('#vault-setup-modal')
    .analyze();
  expect(
    accessibility.violations.filter((violation) =>
      ['critical', 'serious'].includes(violation.impact),
    ),
  ).toEqual([]);
  await page.locator('#vault-setup-cancel').click();
  await page.setViewportSize({width: 390, height: 844});
  await expect(page.locator('#prefs-panel-encryption')).toBeVisible();
  await page.locator('#vault-open-setup').click();
  await expectCredentialModalToFit(page, 'vault-setup-modal', 'vault-old-password');
  await page.locator('#vault-old-password').fill('browser-test-password');
  await page.locator('#vault-setup-continue').click();
  await expect(page.locator('#vault-recovery-key .vault-recovery-word')).toHaveCount(24);
  await page.locator('#vault-recovery-begin').click();
  await expectCredentialModalToFit(page, 'vault-setup-modal', 'vault-recovery-confirm');
  await page.locator('#vault-setup-cancel').click();
  const mobileLayout = await page.locator('#prefs-modal .prefs-page-body').evaluate((element) => ({
    width: element.offsetWidth,
    height: element.offsetHeight,
  }));
  expect(mobileLayout.width).toBeLessThanOrEqual(390);
  await page.locator('#prefs-back').click();
  await page.locator('#prefs-tab-account').click();
  const mobileAccountLayout = await page
    .locator('#prefs-modal .prefs-page-body')
    .evaluate((element) => ({
      width: element.offsetWidth,
      height: element.offsetHeight,
    }));
  expect(mobileLayout).toEqual(mobileAccountLayout);
  await page.locator('#prefs-back').click();
  await page.locator('#prefs-tab-encryption').click();
  await page.setViewportSize({width: 1280, height: 720});
  await page.locator('#vault-open-setup').click();
  await expect(page.locator('#vault-master')).toBeHidden();
  await page.locator('#vault-setup-cancel').click();
  await page.locator('#prefs-panel-encryption').evaluate((panel) => {
    panel.scrollTop = 200;
  });
  await page.locator('#prefs-tab-account').click();
  await page.locator('#prefs-tab-encryption').click();
  await expect
    .poll(() => page.locator('#prefs-panel-encryption').evaluate((panel) => panel.scrollTop))
    .toBe(0);
  await page.locator('#vault-open-setup').click();
  await expect(page.locator('#vault-master')).toBeHidden();
  await page.locator('#vault-old-password').fill('browser-test-password');
  await page.locator('#vault-setup-continue').click();
  await expect(page.locator('#vault-recovery-key .vault-recovery-word')).toHaveCount(24);
  const master = 'browser-test-password';
  const recovery = await displayedRecoveryKey(page, '#vault-recovery-key');
  expect(recovery.trim().split(/\s+/)).toHaveLength(24);
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#vault-download-recovery').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^vylk-recovery-key-\d{12}\.txt$/);
  await page.locator('#vault-recovery-begin').click();
  await expect(page.locator('#vault-recovery-key')).toBeHidden();
  await expect(page.locator('#vault-recovery-confirm-label')).toHaveText('Enter word 1 (1/24)');
  const recoveryListHeight = await page
    .locator('#vault-recovery-entered')
    .evaluate((list) => list.clientHeight);
  await confirmRecoveryWords(page, '#vault-recovery-confirm', recovery);
  await expect(page.locator('#vault-recovery-count')).toHaveText('24/24 words');
  await expect(page.locator('#vault-recovery-entry-step .login-recovery-word-row')).toBeHidden();
  expect(
    await page.locator('#vault-recovery-entered').evaluate((list) => ({
      height: list.clientHeight,
      scrolled: list.scrollTop > 0,
    })),
  ).toEqual({height: recoveryListHeight, scrolled: true});
  const recoveryWords = recovery.split(' ');
  if (recoveryWords[22] !== recoveryWords[23]) {
    const chips = page.locator('#vault-recovery-entered .login-recovery-chip');
    await chips.nth(22).dragTo(chips.nth(23));
    await expect(chips.nth(22)).toContainText(`23. ${recoveryWords[23]}`);
    await chips.nth(23).dragTo(chips.nth(22));
    await expect(chips.nth(22)).toContainText(`23. ${recoveryWords[22]}`);
  }
  await page.locator('#vault-recovery-entered .login-recovery-chip-remove').last().click();
  await expect(page.locator('#vault-recovery-entry-step .login-recovery-word-row')).toBeVisible();
  await page.locator('#vault-recovery-confirm').fill(recoveryWords[23]);
  await page.locator('#vault-recovery-confirm').press('Enter');
  await expect(page.locator('#vault-recovery-entry-step .login-recovery-word-row')).toBeHidden();
  expect(
    await page.evaluate(async () => (await (await fetch('/api/vault/bootstrap')).json()).mode),
  ).toBe('legacy');
  await page.locator('#vault-start').click();
  await expect(page.locator('#login-screen')).toBeVisible({timeout: 10000});
  await page.locator('#login-password').fill(master);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();

  const legacyNotice = insecureLegacyPage.locator('#login-secure-context-notice');
  if (!(await legacyNotice.isVisible())) {
    await Promise.all([
      insecureLegacyPage.waitForResponse(
        async (response) =>
          new URL(response.url()).pathname === '/api/vault/bootstrap' &&
          response.ok() &&
          ['cleaning', 'encrypted'].includes((await response.json()).mode),
      ),
      (async () => {
        await insecureLegacyPage.bringToFront();
        await insecureLegacyPage.evaluate(() => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
      })(),
    ]);
  }
  await expect(legacyNotice).toBeVisible({timeout: 20_000});
  await expect(insecureLegacyPage.locator('#login-credentials')).toBeHidden();
  await insecureLegacyContext.close();

  await insecureSignedOutPage.bringToFront();
  await insecureSignedOutPage.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(insecureSignedOutPage.locator('#login-secure-context-notice')).toBeVisible();
  await expect(insecureSignedOutPage.locator('#login-credentials')).toBeHidden();
  await insecureSignedOutContext.close();

  const insecureContext = await browser.newContext();
  await insecureContext.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', {configurable: true, value: false});
  });
  const insecurePage = await insecureContext.newPage();
  await insecurePage.goto('/');
  await expect(insecurePage.locator('#login-secure-context-notice')).toBeVisible();
  await expect(insecurePage.locator('#login-credentials')).toBeHidden();
  await expect(insecurePage.locator('#login-secure-context-notice a')).toHaveText('Learn More');
  await expect(insecurePage.locator('#login-secure-context-notice a')).toHaveAttribute(
    'href',
    'https://vylk.app/docs/encryption.html',
  );
  await insecureContext.close();

  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-encryption').click();
  await expect(page.locator('#vault-status-icon')).toBeVisible();
  await expect(page.locator('#vault-status-copy')).toHaveText('End-to-end encryption is on');
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();

  const oldClientResponse = await page.request.get('/api/notes');
  expect(oldClientResponse.status()).toBe(426);
  const bootstrap = await page.request.get('/api/vault/bootstrap');
  const originalVaultConfig = await bootstrap.json();
  expect(originalVaultConfig.mode).toBe('encrypted');
  expect(originalVaultConfig.require_strong_passwords).toBe(false);
  const wire = await page.request.get(`/api/notes/${noteID}`, {
    headers: {'X-Vylk-Vault-Protocol': '1'},
  });
  expect(wire.status()).toBe(200);
  expect(await wire.text()).not.toContain('Private browser');
  // Tag settings are back on the server, sealed: no tag name or colour in plain sight.
  await expect
    .poll(
      async () => {
        const response = await page.request.get('/api/tag-settings', {
          headers: {'X-Vylk-Vault-Protocol': '1'},
        });
        const {tags} = await response.json();
        return (
          tags.length === 1 && Boolean(tags[0].envelope) && !JSON.stringify(tags).includes('secret')
        );
      },
      {timeout: 15000},
    )
    .toBe(true);

  try {
    await phone.reload();
    await expect(phone.locator('#login-forgot-password')).toBeVisible();
    await expect(phone.locator('#login-ask-each-time')).toHaveCount(0);
    await expect(phone.locator('label[for="login-password"]')).toHaveText('Password');
    await phone.locator('#login-password').fill(master);
    await phone.locator('#login-form button[type="submit"]').click();
    await expect(phone.locator('#dashboard')).toBeVisible({timeout: 30000});
    await expect(phone.locator(`.note-item[data-id="${noteID}"]`)).toContainText(
      'Private browser title',
    );
    // Another device decrypts the sealed tag settings.
    await phone.locator('.tag-more').click();
    await phone.locator('.tag-menu-manage').click();
    await expect(phone.locator('.tag-row[data-tag="secret-project"]')).toHaveAttribute(
      'data-color',
      'teal',
    );
    await phone.locator('#tags-done').click();
    await phone.locator(`.note-item[data-id="${noteID}"]`).click();
    await expect(phone.locator('#note-content')).toHaveValue('Private browser body');
    await phone.locator('#note-content').fill('Updated on the second device');
    await phone.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/notes/${noteID}`, {
            headers: {'X-Vylk-Vault-Protocol': '1'},
          });
          return (await response.json()).revision;
        },
        {timeout: 15000},
      )
      .toBe(2);
    await page.locator(`.note-item[data-id="${noteID}"]`).click();
    await expect(page.locator('#note-content')).toHaveValue('Updated on the second device', {
      timeout: 15000,
    });

    await phone.evaluate(() => navigator.serviceWorker.ready);
    await phone.reload();
    await expect(phone.locator('#editor')).toBeVisible();
    await expect(phone.locator('#note-content')).toHaveValue('Updated on the second device');
    const sibling = await second.newPage();
    try {
      await sibling.goto(phone.url());
      await expect(sibling.locator('#editor')).toBeVisible();
      await expect(sibling.locator('#note-content')).toHaveValue('Updated on the second device');
    } finally {
      await sibling.close();
    }
    await second.setOffline(true);
    await phone.reload();
    await expect(phone.locator('#editor')).toBeVisible();
    await expect(phone.locator('#note-content')).toHaveValue('Updated on the second device');
    const sealedBefore = await sealedNote(phone, noteID);
    await phone.locator('#note-content').fill('Saved offline under encryption');
    await phone.keyboard.press('ControlOrMeta+s');
    await expect(phone.locator('#note-content')).toHaveValue('Saved offline under encryption');
    // The local save is asynchronous; reload only once the sealed record has changed.
    await expect.poll(() => sealedNote(phone, noteID)).not.toBe(sealedBefore);
    await phone.reload();
    await expect(phone.locator('#editor')).toBeVisible();
    await expect(phone.locator('#note-content')).toHaveValue('Saved offline under encryption');
    const phoneDevice = (await second.cookies()).find((cookie) => cookie.name === 'vylk-device');
    expect(phoneDevice).toBeDefined();
    const signedOut = await page.request.delete(`/api/devices/${phoneDevice.value}`);
    expect(signedOut.status()).toBe(204);
    await second.setOffline(false);
    // Transport emulation can reconnect without emitting the browser online event.
    await phone.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(phone.locator('#login-screen')).toBeVisible({timeout: 30000});
    await phone.locator('#login-password').fill(master);
    await phone.locator('#login-form button[type="submit"]').click();
    await expect(phone.locator('#editor')).toBeVisible({timeout: 30000});
    await expect(phone.locator('#note-content')).toHaveValue('Saved offline under encryption');
    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/notes/${noteID}`, {
            headers: {'X-Vylk-Vault-Protocol': '1'},
          });
          return (await response.json()).revision;
        },
        {timeout: 15000},
      )
      .toBe(3);
    await expect(page.locator('#note-content')).toHaveValue('Saved offline under encryption', {
      timeout: 15000,
    });
  } finally {
    await second.close();
  }

  const recoveryDevice = await browser.newContext();
  try {
    const recoveryPage = await recoveryDevice.newPage();
    await recoveryPage.goto('/');
    await enterRecoveryKey(recoveryPage, recovery);
    await recoveryPage.locator('#login-recovery-submit').click();
    await expect(recoveryPage.locator(`.note-item[data-id="${noteID}"]`)).toBeVisible();
    await expect(recoveryPage.locator('#recovery-signin-notice')).toBeVisible();
    await recoveryPage.locator('#recovery-change-passphrase').click();
    await expect(recoveryPage.locator('#vault-master-modal')).toBeVisible();
  } finally {
    await recoveryDevice.close();
  }

  await page.setViewportSize({width: 390, height: 844});
  await page.locator('#editor-prefs-btn').click();
  await page.locator('#prefs-tab-encryption').click();
  await page.locator('#vault-open-passphrase').click();
  await expect(page.locator('#vault-master-form')).toBeVisible();
  await expect(page.locator('#vault-master-fields')).toBeHidden();
  await page.locator('[data-vault-master-method="password"]').click();
  await expect(page.locator('#vault-master-fields')).toBeVisible();
  await expect(page.locator('#vault-master-current-label')).toHaveText('Password');
  await expect(page.locator('#vault-master-new-fields')).toBeHidden();
  await expect(page.locator('#vault-master-submit')).toBeHidden();
  await expect(page.locator('#vault-master-verify')).toHaveText('Continue');
  await page.locator('#vault-master-change-method').click();
  await expect(page.locator('#vault-master-fields')).toBeHidden();
  await page.locator('[data-vault-master-method="recovery"]').click();
  await expect(page.locator('#vault-master-current-recovery')).toBeVisible();
  await expect(page.locator('#vault-master-current-field')).toBeHidden();
  await expectCredentialModalToFit(page, 'vault-master-modal', 'vault-master-recovery-word');
  await page.setViewportSize({width: 1280, height: 720});
  await expectCredentialModalToFit(page, 'vault-master-modal', 'vault-master-recovery-word');
  await page.setViewportSize({width: 390, height: 844});
  await page.locator('#vault-master-change-method').click();
  await page.locator('[data-vault-master-method="password"]').click();
  await page.locator('#vault-master-current-secret').fill('incorrect passphrase');
  await page.locator('#vault-master-verify').click();
  await expect(
    page.locator('.label-input:has(#vault-master-current-secret) + .field-error'),
  ).toBeVisible();
  await expect(page.locator('#vault-master-new-fields')).toBeHidden();
  await page.locator('#vault-master-current-secret').fill(master);
  await page.locator('#vault-master-verify').click();
  await expect(page.locator('#vault-master-new-fields')).toBeVisible();
  await expect(page.locator('#vault-master-current-field')).toBeHidden();
  await expect(page.locator('#vault-master-submit')).toBeVisible();
  await page.locator('#vault-master-cancel').click();
  await page.locator('#vault-open-passphrase').click();
  await page.locator('[data-vault-master-method="recovery"]').click();
  await page.locator('#vault-master-recovery-word').fill(recovery);
  await page.locator('#vault-master-recovery-word').press('Enter');
  await expect(page.locator('#vault-master-recovery-count')).toHaveText('24/24 words');
  await expect(page.locator('#vault-master-new-fields')).toBeHidden();
  await page.locator('#vault-master-verify').click();
  await expect(page.locator('#vault-master-new-fields')).toBeVisible();
  await expect(page.locator('#vault-master-current-recovery')).toBeHidden();
  await expect(page.locator('#vault-master-submit')).toBeVisible();
  await expectCredentialModalToFit(page, 'vault-master-modal', 'vault-new-master');
  await page.locator('#vault-new-master').fill('password');
  await expect(page.locator('#vault-new-weak-confirm-row')).toBeVisible();
  await page.locator('#vault-new-master').fill('another strong encryption password phrase');
  await expect(page.locator('#vault-new-weak-confirm-row')).toBeHidden();
  await expect(page.locator('#vault-new-master-strength')).toHaveText('Strong password');
  const newMaster = await page.locator('#vault-new-master').inputValue();
  await page.locator('#vault-new-master-confirm').fill(newMaster);
  const staleDevice = await browser.newContext();
  try {
    const stalePage = await staleDevice.newPage();
    await stalePage.goto('/');
    await stalePage.locator('#login-password').fill(master);
    await stalePage.locator('#login-form button[type="submit"]').click();
    await expect(stalePage.locator('#dashboard')).toBeVisible();
    await page.locator('#vault-master-submit').click();
    await expect(page.locator('#vault-master-modal')).toBeHidden({timeout: 15000});
    await expect(page.locator('#login-screen')).toBeHidden();
    // Verify server revocation separately from eventual browser notification.
    expect((await stalePage.request.get('/api/check')).status()).toBe(401);
    // A revoked device must derive with the new salt without needing a reload.
    // Detection can wait for the 25-second SSE heartbeat. Allow CI scheduling
    // headroom rather than requiring it to fit in one near-exact interval.
    await expect(stalePage.locator('#login-screen')).toBeVisible({timeout: 60000});
    await stalePage.locator('#login-password').fill(newMaster);
    await stalePage.locator('#login-form button[type="submit"]').click();
    await expect(stalePage.locator('#dashboard')).toBeVisible();
  } finally {
    await staleDevice.close();
  }
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await expect(page.locator('#editor')).toBeVisible();

  await page.locator('#editor-prefs-btn').click();
  await page.locator('#prefs-tab-encryption').click();
  await page.locator('#vault-open-recovery').click();
  await expect(page.locator('#vault-recovery-methods')).toBeVisible();
  await expect(page.locator('#vault-recovery-fields')).toBeHidden();
  await page.locator('[data-vault-recovery-method="recovery"]').click();
  await expect(page.locator('#vault-recovery-current-recovery')).toBeVisible();
  await expect(page.locator('#vault-recovery-current-field')).toBeHidden();
  await page.locator('#vault-recovery-verify').click();
  await expect(
    page.locator('.label-input:has(#vault-recovery-current-word) + .field-error'),
  ).toHaveText('Enter all 24 recovery words to continue.');
  await page.locator('#vault-recovery-current-word').fill(recovery);
  await page.locator('#vault-recovery-current-add').click();
  await expect(page.locator('#vault-recovery-current-count')).toHaveText('24/24 words');
  await expect(
    page.locator('#vault-recovery-current-recovery .login-recovery-word-row'),
  ).toBeHidden();
  await page.locator('#vault-recovery-verify').click();
  await expect(page.locator('#vault-new-recovery-step')).toBeVisible();
  await expect(page.locator('#vault-recovery-current-recovery')).toBeHidden();
  await page.locator('#vault-recovery-close').click();
  await page.locator('#vault-open-recovery').click();
  await page.locator('[data-vault-recovery-method="recovery"]').click();
  await page.locator('#vault-recovery-change-method').click();
  await expect(page.locator('#vault-recovery-current-secret')).toHaveValue('');
  await page.locator('[data-vault-recovery-method="password"]').click();
  await expectCredentialModalToFit(page, 'vault-recovery-modal', 'vault-recovery-current-secret');
  await page.setViewportSize({width: 1280, height: 720});
  await expectCredentialModalToFit(page, 'vault-recovery-modal', 'vault-recovery-current-secret');
  await page.setViewportSize({width: 390, height: 844});
  await expect(page.locator('#vault-new-recovery-step')).toBeHidden();
  await expect(page.locator('#vault-recovery-submit')).toBeHidden();
  await expect(page.locator('#vault-recovery-current-label')).toHaveText('Password');
  await expect(page.locator('#vault-recovery-current-secret')).toHaveAttribute(
    'autocomplete',
    'current-password',
  );
  await page.locator('#vault-recovery-current-secret').fill('incorrect passphrase');
  await page.locator('#vault-recovery-verify').click();
  await expect(
    page.locator('.label-input:has(#vault-recovery-current-secret) + .field-error'),
  ).toHaveText('That password or recovery key is incorrect.');
  await expect(page.locator('#vault-new-recovery-step')).toBeHidden();
  await page.locator('#vault-recovery-current-secret').fill(newMaster);
  await page.locator('#vault-recovery-verify').click();
  await expect(page.locator('#vault-new-recovery-step')).toBeVisible();
  await expect(page.locator('#vault-new-recovery-key .vault-recovery-word')).toHaveCount(24);
  await expect(page.locator('#vault-recovery-current-field')).toBeHidden();
  await expect(page.locator('#vault-recovery-method-summary')).toBeHidden();
  await expect(page.locator('#vault-recovery-form-actions')).toBeHidden();
  await page.locator('#vault-recovery-current-secret').evaluate((input) => {
    input.value = 'changed after verification';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  await expect(page.locator('#vault-new-recovery-step')).toBeHidden();
  await expect(page.locator('#vault-recovery-submit')).toBeHidden();
  await expect(page.locator('#vault-recovery-current-field')).toBeVisible();
  await page.locator('#vault-recovery-current-secret').fill(newMaster);
  await page.locator('#vault-recovery-verify').click();
  await expect(page.locator('#vault-new-recovery-step')).toBeVisible();
  const newRecovery = await displayedRecoveryKey(page, '#vault-new-recovery-key');
  await page.locator('#vault-new-recovery-begin').click();
  await expect(page.locator('#vault-new-recovery-key')).toBeHidden();
  const confirmInput = page.locator('#vault-new-recovery-confirm');
  for (const word of newRecovery.split(' ').slice(0, 23)) {
    await confirmInput.fill(word);
    await confirmInput.press('Enter');
  }
  await expect(page.locator('#vault-recovery-form-actions')).toBeHidden();
  await expect(page.locator('#vault-recovery-cancel')).toBeHidden();
  await expect(page.locator('#vault-recovery-submit')).toBeHidden();
  const enteredWords = page.locator('#vault-new-recovery-entered');
  expect(
    await enteredWords.evaluate((element) => element.scrollHeight > element.clientHeight),
  ).toBe(true);
  await confirmInput.press('Backspace');
  await expect(page.locator('#vault-new-recovery-count')).toHaveText('23/24 words');
  await confirmInput.fill(newRecovery.split(' ')[23]);
  await confirmInput.press('Enter');
  await expect(page.locator('#vault-recovery-form-actions')).toBeVisible();
  await expect(page.locator('#vault-recovery-submit')).toBeVisible();
  await page.locator('#vault-recovery-submit').click();
  await expect(page.locator('#vault-recovery-modal')).toBeHidden({timeout: 15000});
  await expect(page.locator('#login-screen')).toBeHidden();

  const rotatedRecoveryDevice = await browser.newContext();
  try {
    const recoveryPage = await rotatedRecoveryDevice.newPage();
    await recoveryPage.goto('/');
    await recoveryPage.locator('#login-password').fill(master);
    await recoveryPage.locator('#login-form button[type="submit"]').click();
    await expect(recoveryPage.locator('#login-error')).toHaveText('Wrong password');
    await enterRecoveryKey(recoveryPage, recovery);
    await recoveryPage.locator('#login-recovery-submit').click();
    await expect(recoveryPage.locator('#login-recovery-words + .field-error')).toHaveText(
      'That recovery key did not unlock your notes. Check the words and their order.',
    );
    await recoveryPage.locator('#login-recovery-back').click();
    await recoveryPage.locator('#login-have-recovery').click();
    await recoveryPage.locator('#login-recovery-word').fill(newRecovery);
    await recoveryPage.locator('#login-recovery-word').press('Enter');
    await recoveryPage.locator('#login-recovery-submit').click();
    await expect(recoveryPage.locator(`.note-item[data-id="${noteID}"]`)).toBeVisible();
    await recoveryPage.locator('#recovery-dismiss-notice').click();
    await expect(recoveryPage.locator('#recovery-signin-notice')).toBeHidden();
  } finally {
    await rotatedRecoveryDevice.close();
  }

  const signedOutPage = await browser.newPage();
  try {
    // Simulate an actually outdated shell, not merely a stale value left by
    // another tab. The loaded shell revision is now authoritative.
    await signedOutPage.route(
      '**/',
      async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /name="vylk-revision" content="[^"]+"/,
          'name="vylk-revision" content="stale-browser-revision"',
        );
        await route.fulfill({response, body});
      },
      {times: 1},
    );
    await signedOutPage.goto('/');
    await expect(signedOutPage.locator('.toast.update')).toContainText('New version available.');
    await expect(signedOutPage.locator('.toast.update .toast-action')).toHaveText('Reload');
    await signedOutPage.locator('.toast.update .toast-action').click();
    await expect(signedOutPage.locator('.toast.update')).toBeHidden({timeout: 30000});
    await expect(signedOutPage.locator('#login-forgot-password')).toBeVisible();
    await expect(signedOutPage.locator('#login-ask-each-time')).toHaveCount(0);
    await expect(signedOutPage.getByText('Start a new empty vault')).toHaveCount(0);
    await expect(signedOutPage.locator('#login-password')).toHaveAttribute('placeholder', ' ');
    await expect(signedOutPage.locator('#login-form .label-input__toggle')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await signedOutPage.locator('#login-forgot-password').click();
    await expect(signedOutPage.locator('#login-recovery-form')).toBeHidden();
    await expect(signedOutPage.locator('.toast.update')).toBeHidden();
    await signedOutPage.locator('#login-no-recovery').click();
    await expect(signedOutPage.locator('#login-recovery-lost-modal')).toBeVisible();
    await expect(signedOutPage.locator('#login-recovery-entry-modal')).toBeHidden();
    await expect(signedOutPage.locator('#login-recovery-lost')).toContainText(
      'Restarting the server alone will not reset it.',
    );
    await signedOutPage.locator('#login-recovery-lost-back').click();
    await signedOutPage.locator('#login-have-recovery').click();
    await expect(signedOutPage.locator('#login-recovery-entry-modal')).toBeVisible();
    await expect(signedOutPage.locator('#login-recovery-lost-modal')).toBeHidden();
    await signedOutPage.locator('#login-recovery-word').fill('abandon');
    await signedOutPage.locator('#login-recovery-word').press('Enter');
    await expect(signedOutPage.locator('#login-recovery-count')).toHaveText('1/24 words');
    await signedOutPage.locator('.login-recovery-chip-remove').click();
    await expect(signedOutPage.locator('#login-recovery-count')).toHaveText('0/24 words');
    await signedOutPage.locator('#login-recovery-word').evaluate((input, key) => {
      const data = new DataTransfer();
      data.setData('text', key);
      input.dispatchEvent(
        new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: data}),
      );
    }, newRecovery);
    await expect(signedOutPage.locator('#login-recovery-count')).toHaveText('24/24 words');
  } finally {
    await signedOutPage.close();
  }
});
