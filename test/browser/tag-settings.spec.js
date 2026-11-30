import {expect, PASSWORD, test} from './server-fixture.js';

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-password').fill(PASSWORD);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
}

async function openTagManager(page) {
  await page.locator('.tag-more').click();
  await page.locator('.tag-menu-manage').click();
  await expect(page.locator('#tags-modal')).toBeVisible();
}

test('tag colours and unused tags are stored on the server and reach other devices', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await openTagManager(page);
  // A tag no note uses yet, then a chosen colour: both previously lived only in the browser.
  await page.locator('#tags-new-name').fill('roadmap');
  await page.locator('#tags-new-form button[type="submit"]').click();
  const row = page.locator('.tag-row[data-tag="roadmap"]');
  await expect(row).toBeVisible();
  await row.locator('.tag-row-color').click();
  await page.locator('.tag-swatch[data-swatch="teal"]').click();
  await expect(row).toHaveAttribute('data-color', 'teal');
  await expect
    .poll(async () => (await (await page.request.get('/api/tag-settings')).json()).tags)
    .toEqual([expect.objectContaining({name: 'roadmap', color: 'teal'})]);

  // A second device signs in fresh, with no browser storage of its own.
  const context = await browser.newContext({baseURL: new URL(page.url()).origin});
  try {
    const other = await context.newPage();
    await signIn(other);
    await openTagManager(other);
    await expect(other.locator('.tag-row[data-tag="roadmap"]')).toHaveAttribute(
      'data-color',
      'teal',
    );
  } finally {
    await context.close();
  }
});
