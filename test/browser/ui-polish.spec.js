import {expect, test} from './server-fixture.js';
import {useEditorFixture} from './editor-fixture.js';

const password = 'browser-test-password';

async function signIn(page) {
  // Exercise ordinary motion explicitly; most geometry suites reduce motion.
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.goto('/');
  await page.locator('#login-form input[name="password"]').fill(password);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await useEditorFixture(page);
}

test('Preferences preserves each section scroll position with a shared sticky heading', async ({
  page,
}) => {
  await page.setViewportSize({width: 390, height: 650});
  await signIn(page);
  await page.locator('#prefs-btn').click();
  await expect(page.locator('#prefs-tab-editor')).toBeVisible();
  await page.locator('#prefs-tab-editor').click();
  const content = page.locator('.prefs-content');
  const header = page.locator('.prefs-content-header');
  const initialTop = (await header.boundingBox()).y;
  await content.evaluate((element) => {
    element.scrollTop = 150;
  });
  const saved = await content.evaluate((element) => element.scrollTop);
  expect(saved).toBeGreaterThan(0);
  expect(Math.abs((await header.boundingBox()).y - initialTop)).toBeLessThanOrEqual(2);
  await page.locator('#prefs-back').click();
  await page.locator('#prefs-tab-appearance').click();
  expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
  await page.locator('#prefs-back').click();
  await page.locator('#prefs-tab-editor').click();
  expect(await content.evaluate((element) => element.scrollTop)).toBe(saved);
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await expect(page.locator('#prefs-modal')).toBeHidden();
});

test('sign out confirms and returns to the login screen', async ({page}) => {
  await signIn(page);
  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-account').click();
  const currentDevice = page.locator('#devices-list .device-row').filter({hasText: 'This device'});
  await expect(currentDevice).toHaveCount(1);
  const signOut = currentDevice.getByRole('button', {name: /Sign out/});
  await expect(page.locator('#logout-btn')).toHaveCount(0);
  await expect(
    page.locator('#prefs-panel-account').getByRole('button', {name: /Sign out/}),
  ).toHaveCount(await page.locator('#devices-list .device-row').count());
  await expect(signOut).toHaveClass('btn-secondary danger');
  await expect(signOut).toHaveCSS('border-top-style', 'solid');
  if (process.env.VYLK_CAPTURE_ACCOUNT) {
    const viewport = page.viewportSize();
    await page.setViewportSize({width: 390, height: 844});
    await page.setViewportSize(viewport);
  }
  await signOut.click();

  await expect(page.locator('#device-signout-modal')).toBeVisible();
  await expect(page.locator('#device-signout-cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#device-signout-modal')).toBeHidden();
  await expect(page.locator('#prefs-modal')).toBeVisible();

  await signOut.click();
  await page.locator('#device-signout-confirm').click();
  await expect(page.locator('#login-screen')).toBeVisible();
  await expect(page.locator('#dashboard')).toBeHidden();
  await expect(page.locator('#prefs-modal')).toBeHidden();
});

test('mobile Preferences opens on the section list and drills into one section', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  await page.locator('#prefs-btn').click();

  const content = page.locator('.prefs-content');
  await expect(page.locator('#prefs-tab-editor')).toBeVisible();
  await expect(content).toBeHidden();

  await page.locator('#prefs-tab-editor').click();
  await expect(page.locator('#prefs-panel-editor')).toBeVisible();
  await expect(page.locator('#prefs-tab-editor')).toBeHidden();
  await expect(page.locator('#prefs-title')).toHaveText('Editor');

  const metrics = await page.evaluate(() => {
    const section = document.querySelector('.prefs-content');
    return {
      bodyGutter: getComputedStyle(document.documentElement).scrollbarGutter,
      sectionGutter: getComputedStyle(section).scrollbarGutter,
    };
  });
  expect(metrics.bodyGutter).toBe('stable both-edges');
  expect(metrics.sectionGutter).toBe('stable both-edges');

  await page.locator('#prefs-back').click();
  await expect(content).toBeHidden();
  await expect(page.locator('#prefs-tab-editor')).toBeFocused();
  await page.getByRole('button', {name: 'Close preferences', exact: true}).click();
  await expect(page.locator('#prefs-modal')).toBeHidden();
});

test('motion choices control CSS and JavaScript effects and survive reload', async ({page}) => {
  await signIn(page);
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.locator('#prefs-btn').click();
  const choice = page.locator('#pref-reduce-motion');
  await expect(choice).toHaveValue('system');
  const policy = () => page.evaluate(() => window.VylkMotion.reduced(document, window));
  await expect.poll(policy).toBe(true);
  await choice.selectOption('never');
  await expect.poll(policy).toBe(false);
  await page.locator('#prefs-tab-editor').click();
  await expect(page.locator('#prefs-panel-editor')).toHaveCSS('animation-name', 'none');
  await page.locator('#prefs-tab-appearance').click();
  await expect(page.locator('#prefs-panel-appearance')).toHaveCSS('animation-name', 'none');
  await choice.selectOption('always');
  await expect.poll(policy).toBe(true);
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.locator('#prefs-tab-editor').click();
  await expect(page.locator('#prefs-panel-editor')).toHaveCSS('animation-name', 'none');
  await page.reload();
  await expect.poll(policy).toBe(true);
  await page.locator('#prefs-tab-appearance').click();
  await expect(choice).toHaveValue('always');
  await choice.selectOption('system');
  await expect.poll(policy).toBe(false);
});

test('navigation respects reduced motion and releases the outgoing screen', async ({page}) => {
  await signIn(page);
  await page.emulateMedia({reducedMotion: 'reduce'});
  for (const browserBack of [false, true]) {
    await page.locator('#new-note-btn').click();
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('#editor .editor-body')).toHaveCSS('animation-name', 'none');
    await page.locator('#note-content').fill('Navigation cleanup');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page).toHaveURL(/\/[A-Za-z0-9_-]+$/);
    if (browserBack) await page.goBack();
    else await page.locator('#back-btn').click();
    await expect(page.locator('#dashboard')).toBeVisible();
    await expect(page.locator('#dashboard .dashboard-body')).toHaveCSS('animation-name', 'none');
    await expect(page.locator('.screen-leaving')).toHaveCount(0);
    await expect(page.locator('#editor')).not.toHaveAttribute('inert', '');
  }
});
