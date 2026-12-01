import {expect, PASSWORD, test} from './server-fixture.js';

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-password').fill(PASSWORD);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
}

async function serverContent(page, noteID) {
  const response = await page.request.get(`/api/notes/${noteID}`);
  return response.ok() ? (await response.json()).content || '' : '';
}

test('manual sync keeps edits on the device through a hard refresh until Sync', async ({page}) => {
  await signIn(page);
  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-editor').click();
  // Switching to manual asks first; keeping sync leaves it automatic.
  const mode = page.locator('#pref-sync-mode');
  await mode.selectOption('manual');
  const warning = page.getByRole('dialog', {name: 'Turn off automatic sync?'});
  await expect(warning).toBeVisible();
  await warning.getByRole('button', {name: 'Keep syncing'}).click();
  await expect(mode).toHaveValue('automatic');
  await mode.selectOption('manual');
  await warning.getByRole('button', {name: 'Turn off sync'}).click();
  await expect(mode).toHaveValue('manual');
  await page.keyboard.press('Escape');

  await page.locator('#new-note-btn').click();
  const editor = page.locator('#note-content');
  await editor.click();
  await page.keyboard.type('Draft kept only on this device');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteID = new URL(page.url()).pathname.slice(1);
  await expect.poll(() => serverContent(page, noteID)).toBe('Draft kept only on this device');

  await page.keyboard.type(' plus an unsynced edit');
  // Local saves land within a moment of typing; then bypass every cache like Ctrl+Shift+R.
  await page.waitForTimeout(600);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.reload', {ignoreCache: true});
  await expect(editor).toHaveValue('Draft kept only on this device plus an unsynced edit');
  expect(await serverContent(page, noteID)).toBe('Draft kept only on this device');

  // Background syncs (opening the dashboard, coming back online) download but never upload.
  await page.locator('#back-btn').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(2500);
  expect(await serverContent(page, noteID)).toBe('Draft kept only on this device');

  // The header keeps a reminder that lists the waiting notes and can sync them.
  const reminder = page.locator('#dashboard .unsynced-btn');
  await expect(reminder).toHaveText('1 pending');
  await expect(page.locator('#sync-status')).toBeHidden();
  await reminder.click();
  const list = page.getByRole('dialog', {name: 'Pending changes'});
  await expect(list.locator('.unsynced-note')).toHaveCount(1);
  await list.getByRole('button', {name: 'Sync now'}).click();
  await expect(list).toBeHidden();
  await expect
    .poll(() => serverContent(page, noteID))
    .toBe('Draft kept only on this device plus an unsynced edit');
  await expect(reminder).toBeHidden();

  // Back to automatic: whatever was held syncs at once.
  await page.locator('.note-item', {hasText: 'Draft kept'}).first().click();
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and more');
  await page.waitForTimeout(600);
  expect(await serverContent(page, noteID)).toBe(
    'Draft kept only on this device plus an unsynced edit',
  );
  await page.locator('#editor-prefs-btn').click();
  await page.locator('#prefs-tab-editor').click();
  await mode.selectOption('automatic');
  await expect
    .poll(() => serverContent(page, noteID))
    .toBe('Draft kept only on this device plus an unsynced edit and more');
});
