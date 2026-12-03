import {expect, PASSWORD, test} from './server-fixture.js';

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-password').fill(PASSWORD);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
}

test('search finds words in note bodies, and the split reader shows the body', async ({page}) => {
  // The server is shared with other tests, so these words are unique to this run.
  const word = `ferry${Date.now()}`;
  await signIn(page);
  for (const note of [
    {title: `Trip plan ${word}`, tags: '', content: `Book the ${word} to Hydra`},
    {title: `Groceries ${word}`, tags: '', content: 'Oat milk and coffee'},
  ]) {
    const created = await page.request.post('/api/notes', {data: {...note, base_revision: 0}});
    expect(created.ok()).toBe(true);
  }
  await page.reload();
  const titles = page.locator('#note-list .note-title');
  await expect(titles.filter({hasText: word})).toHaveCount(2);

  const search = page.locator('#note-search');
  // A phrase only in a body.
  await search.fill(`${word} hydra`);
  await expect(titles).toHaveText([`Trip plan ${word}`]);
  // Terms may span title and body; a longer query narrows the earlier matches.
  await search.fill(`${word} hydra trip`);
  await expect(titles).toHaveText([`Trip plan ${word}`]);
  await search.fill(`${word} nowhere`);
  await expect(page.locator('#note-list')).toHaveText(`No notes match "${word} nowhere"`);
  await search.press('Escape');
  await expect(titles.filter({hasText: word})).toHaveCount(2);

  await search.fill(`${word} oat`);
  await page.locator('.note-layout [data-layout="split"]').click();
  await expect(page.locator('.note-reader-title')).toHaveText(`Groceries ${word}`);
  await expect(page.locator('.note-reader-body')).toContainText('Oat milk and coffee');
});
