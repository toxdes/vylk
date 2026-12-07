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

async function openZenMode(page) {
  await page.locator('#new-note-btn').click();
  await renameNote(page, 'A calm page');
  await page
    .locator('#note-content')
    .fill(
      Array.from(
        {length: 120},
        (_, index) =>
          `A deliberately long paragraph ${index} keeps the writing surface scrollable without changing its shape.`,
      ).join('\n\n'),
    );
  await page.locator('#editor-prefs-btn').click();
  await page.locator('#prefs-tab-zen').click();
  await page.locator('#pref-zen-page-width').selectOption('standard');
  await page.locator('#pref-zen-word-count').check();
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await page.locator('[data-panel="zen"]').click();
  await expect(page.locator('#editor')).toHaveClass(/zen-mode/);
  await page.locator('#zen-source-editor').press('Control+End');
  await page.keyboard.type('!');
  await expect(page.locator('#zen-source-editor')).toContainText('!');
}

test('Zen mode keeps actionable connection feedback visible without showing routine toasts', async ({
  page,
}) => {
  await signIn(page);
  await openZenMode(page);
  // A sync that finishes later hides the notice, so wait for the note to save.
  await expect(page.locator('#editor-status')).toHaveAttribute('data-state', 'online');

  await page.evaluate(() => {
    document.querySelector('#editor > .offline-notice').classList.remove('hidden');
    const routine = document.createElement('div');
    routine.className = 'toast visible';
    routine.dataset.testToast = 'routine';
    routine.textContent = 'Routine status';
    const warning = document.createElement('div');
    warning.className = 'toast warning visible';
    warning.dataset.testToast = 'warning';
    warning.textContent = 'Sync needs attention';
    document.querySelector('#toast-region').append(routine, warning);
  });

  await expect(page.locator('#editor > .offline-notice')).toBeVisible();
  await expect(page.locator('[data-test-toast="warning"]')).toBeVisible();
  await expect(page.locator('[data-test-toast="routine"]')).toBeHidden();
});
