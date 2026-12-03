import {expect, test} from './server-fixture.js';
import {useEditorFixture, renameNote} from './editor-fixture.js';

const password = 'browser-test-password';

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-form input[name="password"]').fill(password);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await useEditorFixture(page);
}

test('direct view shortcuts follow the editor button order', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  for (const [key, panel] of [
    ['2', 'preview'],
    ['3', 'both'],
    ['4', 'zen'],
    ['1', 'editor'],
  ]) {
    await page.keyboard.press(`Control+${key}`);
    await expect(page.locator(`.view-control[data-panel="${panel}"]`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const target =
      panel === 'preview' ? '#preview' : panel === 'zen' ? '#zen-source-editor' : '#note-content';
    await expect(page.locator(target)).toBeFocused();
  }
  await expect(page.locator('#editor')).not.toHaveClass(/zen-mode/);
  await expect(page.locator('#editor-panel')).toBeVisible();
  await expect(page.locator('#preview-panel')).toBeHidden();
});

for (const width of [1440, 390]) {
  test(`view changes focus the visible writing pane at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 900});
    await signIn(page);
    await page.locator('#new-note-btn').click();
    const source = page.locator('#note-content');
    const preview = page.locator('#preview');
    const zen = page.locator('#zen-source-editor');
    await source.fill(Array.from({length: 100}, (_, i) => `Paragraph ${i + 1}.`).join('\n\n'));
    await source.press('Control+Home');

    for (const [key, panel, target] of [
      ['2', 'preview', preview],
      ['3', 'both', source],
      ['4', 'zen', zen],
      ['1', 'editor', source],
    ]) {
      // Phones hide the Split button; its shortcut still applies.
      if (panel !== 'both' || width > 640) {
        await page.locator(`.view-control[data-panel="${panel}"]`).click();
        await expect(target).toBeFocused();
      }
      await page.keyboard.press(`Control+${key}`);
      await expect(target).toBeFocused();
      await expect(target).toHaveCSS('outline-style', 'none');
      const bounds = await target.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      const scrollTop = await target.evaluate((element) => element.scrollTop);
      await page.mouse.wheel(0, scrollTop > 0 ? -150 : 150);
      const scrolled = expect.poll(() => target.evaluate((element) => element.scrollTop));
      if (scrollTop > 0) await scrolled.toBeLessThan(scrollTop);
      else await scrolled.toBeGreaterThan(scrollTop);
      if (panel === 'zen') await page.locator('[data-zen-action="exit"]').click();
    }

    await page.keyboard.press('Control+4');
    await page.locator('[data-zen-action="preview"]').click();
    await expect(preview).toBeFocused();
    await page.keyboard.press('Control+4');
    await expect(preview).toBeFocused();
    await page.locator('[data-zen-action="editor"]').click();
    await expect(zen).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(source).toBeFocused();
  });
}

test('note deletion uses the shared confirmation dialog', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Note to delete');
  await page.locator('#note-content').fill('Delete only after confirmation');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteID = new URL(page.url()).pathname.slice(1);
  const noteStatus = async () => (await page.request.get(`/api/notes/${noteID}`)).status();
  await expect.poll(noteStatus).toBe(200);

  await page.locator('#delete-btn').click();
  await expect(page.locator('#delete-note-modal')).toBeVisible();
  await page.locator('#delete-note-cancel').click();
  await expect(page.locator('#delete-note-modal')).toBeHidden();
  await expect(page.locator('#note-title')).toHaveValue('Note to delete');

  await page.locator('#delete-btn').click();
  await page.locator('#delete-note-confirm').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await expect(page.locator(`.note-item[data-note-id="${noteID}"]`)).toHaveCount(0);
  await expect.poll(noteStatus).toBe(404);
});

test('in-app Back does not leave a stale note in browser history', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'History test note');
  await page.locator('#note-content').fill('History test content');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteID = new URL(page.url()).pathname.slice(1);
  await page.locator('#back-btn').click();
  await expect(page.locator('#dashboard')).toBeVisible();

  await page.locator(`.note-item[data-id="${noteID}"]`).click();
  await expect(page.locator('#editor')).toBeVisible();
  const noteURL = page.url();
  await page.locator('#back-btn').evaluate((button) => {
    button.click();
    button.click();
  });
  await expect(page.locator('#dashboard')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect
    .poll(() => page.evaluate(() => history.state))
    .toMatchObject({app: 'vylk', screen: 'dashboard'});

  await page.goBack();
  expect(page.url()).not.toBe(noteURL);
});

test('browser Back saves the current note before returning to the dashboard', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Browser Back save test');
  await page.locator('#note-content').fill('Saved before browser navigation');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteURL = page.url();

  await page.locator('#note-content').fill('Saved before browser navigation and Back');
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#dashboard')).toBeVisible();

  await page
    .locator(`.note-item[data-id="${noteURL.slice(noteURL.lastIndexOf('/') + 1)}"]`)
    .click();
  await expect(page).toHaveURL(noteURL);
  await expect(page.locator('#note-content')).toHaveValue(
    'Saved before browser navigation and Back',
  );
});

test('direct note URLs get one dashboard history parent', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Deep link history test');
  await page.locator('#note-content').fill('Deep link content');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteURL = page.url();
  await page.locator('#back-btn').click();
  await expect(page.locator('#dashboard')).toBeVisible();

  await page.goto(noteURL);
  await expect(page.locator('#editor')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#dashboard')).toBeVisible();
});

test('editor preferences are available after syncing', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Editor preferences test');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);

  const editorActions = page.locator('#editor header .header-right button:visible');
  // Encryption status and Preferences; with automatic sync (the default) there is no Sync button.
  await expect(editorActions).toHaveCount(2);
  await expect(page.locator('#editor header .e2e-status')).toBeVisible();
  await expect(page.locator('#save-btn')).toBeHidden();
  await expect(page.locator('#editor-prefs-btn')).toBeVisible();
  await page.locator('#editor-prefs-btn').click();
  await expect(page.locator('#prefs-modal')).toBeVisible();
});

test('browser Back closes Preferences and restores the note', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Preferences history test');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
  const noteURL = page.url();

  await page.locator('#editor-prefs-btn').click();
  await expect(page.locator('#prefs-modal')).toBeVisible();
  await expect(page).toHaveURL(/\/preferences$/);

  await page.goBack();
  await expect(page).toHaveURL(noteURL);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#prefs-modal')).toBeHidden();

  await page.goForward();
  await expect(page).toHaveURL(/\/preferences$/);
  await expect(page.locator('#prefs-modal')).toBeVisible();
});

test('closing note Preferences leaves one Back step to the dashboard', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'Preferences close history test');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);

  await page.locator('#editor-prefs-btn').click();
  await expect(page).toHaveURL(/\/preferences$/);
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await expect(page).not.toHaveURL(/\/preferences$/);

  await page.locator('#back-btn').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#dashboard')).toBeVisible();
});

test('closing Preferences from an unsaved note returns to that note', async ({page}) => {
  await signIn(page);
  await page.locator('#new-note-btn').click();
  await page.locator('#note-content').fill('A note in progress');
  await page.locator('#editor-prefs-btn').click();
  await expect(page).toHaveURL(/\/preferences$/);
  await page.locator('#prefs-tab-editor').click();
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await expect(page.locator('#prefs-modal')).toBeHidden();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#note-content')).toHaveValue('A note in progress');
  await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
});

test('direct Preferences section URL opens the selected section', async ({page}) => {
  await signIn(page);
  await page.goto('/preferences/encryption');
  await expect(page).toHaveURL(/\/preferences\/encryption$/);
  await expect(page.locator('#dashboard')).toBeVisible();
  await expect(page.locator('#prefs-modal')).toBeVisible();
  await expect(page.locator('#prefs-title')).toHaveText('Encryption');
  await expect(page.locator('#prefs-tab-encryption')).toHaveAttribute('aria-selected', 'true');
});

test('browser history moves between Preferences and its encryption dialog', async ({page}) => {
  await signIn(page);
  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-encryption').click();
  await page.locator('#vault-open-setup').click();
  await expect(page).toHaveURL(/\/preferences\/encryption\/setup$/);
  await expect(page.locator('#vault-setup-modal')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/preferences\/encryption$/);
  await expect(page.locator('#vault-setup-modal')).toBeHidden();
  await expect(page.locator('#prefs-modal')).toBeVisible();

  await page.goForward();
  await expect(page.locator('#vault-setup-modal')).toBeVisible();
  await page.locator('#vault-setup-cancel').click();
  await expect(page).toHaveURL(/\/preferences\/encryption$/);
  await expect(page.locator('#prefs-modal')).toBeVisible();
});

test('direct encryption dialog URL returns to Preferences on close', async ({page}) => {
  await signIn(page);
  await page.goto('/preferences/encryption/setup');
  await expect(page.locator('#prefs-modal')).toBeVisible();
  await expect(page.locator('#vault-setup-modal')).toBeVisible();
  await page.locator('#vault-setup-cancel').click();
  await expect(page.locator('#vault-setup-modal')).toBeHidden();
  await expect(page).toHaveURL(/\/preferences\/encryption$/);
  await expect(page.locator('#prefs-modal')).toBeVisible();
});

test('a note opened from the cached dashboard survives the startup server check', async ({
  page,
}) => {
  await signIn(page);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/api/check', async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await expect(page.locator('#dashboard')).toBeVisible();
  await page.locator('#new-note-btn').click();
  await expect(page.locator('#rename-btn')).toBeVisible();
  const events = page.waitForRequest((request) => request.url().endsWith('/api/events'));
  release();
  await events;
  await expect(page.locator('#rename-btn')).toBeVisible();
  await renameNote(page, 'Kept');
  await expect(page.locator('#note-title')).toHaveValue('Kept');
});
