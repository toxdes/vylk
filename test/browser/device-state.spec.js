import {expect, PASSWORD, test} from './server-fixture.js';

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-password').fill(PASSWORD);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
}

test('note layout is kept per device on the server', async ({page, browser}) => {
  await signIn(page);
  await page.locator('.note-layout [data-layout="grid"]').click();
  await page.locator('#note-sort').selectOption('title');
  await expect
    .poll(async () => (await page.request.get('/api/device-state')).json())
    .toEqual({noteLayout: 'grid', noteSort: 'title'});

  // Cleared browser data on the same device: the server copy restores the layout.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#note-browser')).toHaveAttribute('data-layout', 'grid');
  await expect(page.locator('#note-sort')).toHaveValue('title');

  // Another device keeps its own defaults.
  const context = await browser.newContext({baseURL: new URL(page.url()).origin});
  try {
    const other = await context.newPage();
    await signIn(other);
    await expect(other.locator('#note-browser')).toHaveAttribute('data-layout', 'list');
    await expect(other.locator('#note-sort')).toHaveValue('updated');
  } finally {
    await context.close();
  }
});
