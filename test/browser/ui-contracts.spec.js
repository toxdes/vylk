import {expect, PASSWORD, test} from './server-fixture.js';
import {useEditorFixture} from './editor-fixture.js';

// Design-system contracts: rules every screen keeps, checked as behaviour rather than pixel layouts.

// Note, preview, and Zen document text follows Markdown, not the interface rules.
const DOCUMENT = '.preview, #note-content, .zen-source-editor, .zen-page';
// Controls that are not bare icon buttons by design: segmented toggles and in-field affixes.
const ICON_EXEMPT =
  '.note-layout button, .label-input__toggle, .label-input__action, .filters-toggle';
// Navigation and list rows: the row itself is the affordance.
const ROW_BUTTONS = '.btn-text, .meta-toggle, .note-item, .prefs-nav, .note-scope button';
const SECTIONS = [
  'appearance',
  'editor',
  'zen',
  'shortcuts',
  'ai',
  'account',
  'encryption',
  'about',
];

async function signIn(page) {
  await page.goto('/');
  await page.locator('#login-password').fill(PASSWORD);
  await page.locator('#login-form button[type="submit"]').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await useEditorFixture(page);
}

async function createNote(page) {
  await page.locator('#new-note-btn').click();
  await page.locator('#note-content').fill('# Contract note\n\nBody text.');
  await expect(page.locator('#preview')).toContainText('Contract note');
}

async function accent(page) {
  return page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = 'var(--accent)';
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
}

// Rule violations among visible interface elements on the current screen.
function audit(page, label, touch) {
  return page.evaluate(
    ({label, touch, DOCUMENT, ICON_EXEMPT, ROW_BUTTONS}) => {
      const failures = [];
      const shown = (element) => {
        if (element.closest('[hidden], .hidden, [inert]')) return false;
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
      };
      const name = (element) =>
        `${label}: ${element.id ? `#${element.id}` : element.getAttribute('aria-label') || element.textContent.trim().slice(0, 30)}`;
      const clear = (color) => /rgba\(.*,\s*0\)$|transparent/.test(color);
      const minimumHit = touch ? 44 : 32;
      for (const button of document.querySelectorAll('button')) {
        if (!shown(button) || button.closest(DOCUMENT)) continue;
        const style = getComputedStyle(button);
        if (!button.textContent.trim()) {
          // Icon-only: the bare glyph, no padding or fill, with an invisible hit area around it.
          const glyph = button.querySelector('svg');
          if (!glyph || button.matches(ICON_EXEMPT)) continue;
          const box = button.getBoundingClientRect();
          const icon = glyph.getBoundingClientRect();
          if (Math.abs(box.width - icon.width) > 1 || Math.abs(box.height - icon.height) > 1)
            failures.push(`${name(button)} is boxed (${box.width}x${box.height})`);
          if (!clear(style.backgroundColor)) failures.push(`${name(button)} has a fill`);
          if (parseFloat(getComputedStyle(button, '::after').width) < minimumHit)
            failures.push(`${name(button)} hit area under ${minimumHit}px`);
        } else if (!button.matches(ROW_BUTTONS) && !button.matches('.btn-link')) {
          // Text actions carry a frame (outline or fill); bare text reads as a label.
          const framed =
            (parseFloat(style.borderTopWidth) > 0 && !clear(style.borderTopColor)) ||
            !clear(style.backgroundColor);
          if (!framed) failures.push(`${name(button)} is a ghost text action`);
        }
      }
      for (const element of document.querySelectorAll('body *')) {
        if (!shown(element) || element.closest(DOCUMENT)) continue;
        const style = getComputedStyle(element);
        if (parseFloat(style.borderLeftWidth) > 0 && parseFloat(style.borderRightWidth) === 0)
          failures.push(`${name(element)} has a left-edge border`);
      }
      return failures;
    },
    {label, touch, DOCUMENT, ICON_EXEMPT, ROW_BUTTONS},
  );
}

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 390],
]) {
  test(`${device} screens keep the button and border rules`, async ({page}) => {
    await page.setViewportSize({width, height: 900});
    const touch = width < 640;
    await page.goto('/');
    const failures = await audit(page, 'login', touch);
    await signIn(page);
    failures.push(...(await audit(page, 'dashboard', touch)));
    await createNote(page);
    failures.push(...(await audit(page, 'editor', touch)));
    await page.locator('#editor-prefs-btn').click();
    for (const section of SECTIONS) {
      if (!(await page.locator(`#prefs-tab-${section}`).isVisible()))
        await page.locator('#prefs-back').click();
      await page.locator(`#prefs-tab-${section}`).click();
      failures.push(...(await audit(page, `preferences ${section}`, touch)));
    }
    // Home with a note, so its row controls are always audited, not only when an earlier test left a note behind.
    await page.goto('/');
    await expect(page.locator('.note-pin').first()).toBeAttached();
    failures.push(...(await audit(page, 'dashboard with notes', touch)));
    expect([...new Set(failures)]).toEqual([]);
  });
}

test('icon buttons only recolour on hover, and an accent glyph darkens', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  await createNote(page);
  const color = await accent(page);
  for (const selector of ['#editor-prefs-btn', '.fmt-bar button >> nth=0']) {
    const button = page.locator(selector);
    await button.hover();
    await expect(button).toHaveCSS('color', color);
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  const pressed = page.locator('.view-control[aria-pressed="true"]');
  await expect(pressed).toHaveCSS('color', color);
  await pressed.hover();
  await expect(pressed).not.toHaveCSS('color', color);
});

test('a focused field turns its floating label to the accent', async ({page}) => {
  await page.goto('/');
  const field = page.locator('#login-password');
  const label = page.locator('label[for="login-password"]');
  // The field takes focus once the startup session check settles; blurring
  // earlier loses the race and the late focus turns the label back to accent.
  await expect(field).toBeFocused();
  await field.blur();
  await expect(label).not.toHaveCSS('color', await accent(page));
  await field.focus();
  await expect(label).toHaveCSS('color', await accent(page));
});

test('field errors sit under their field; other failures open an alert', async ({page}) => {
  await page.goto('/');
  await page.locator('#login-password').fill('not the password');
  await page.locator('#login-form button[type="submit"]').click();
  const fieldError = page.locator('.label-input:has(#login-password) + .field-error');
  await expect(fieldError).toHaveText('Wrong password');
  await expect(page.locator('#alert-modal')).toBeHidden();

  await signIn(page);
  await page.route('**/api/devices/**', (route) =>
    route.fulfill({status: 500, contentType: 'application/json', body: '{"error":"Server down"}'}),
  );
  await page.locator('#prefs-btn').click();
  await page.locator('#prefs-tab-account').click();
  await page.locator('#devices-list .btn-secondary.danger').last().click();
  await page.locator('#device-signout-confirm').click();
  await expect(page.locator('#alert-modal')).toBeVisible();
  await expect(page.locator('#alert-message')).not.toHaveText('');
  await expect(page.locator('#alert-ok')).toBeFocused();
  await page.locator('#alert-ok').click();
  await expect(page.locator('#alert-modal')).toBeHidden();
});

test('neighbouring controls share one height', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await page.goto('/');
  const height = async (selector) => (await page.locator(selector).boundingBox()).height;
  expect(await height('#login-form .btn-primary')).toBeCloseTo(await height('#login-password'), 0);
  await signIn(page);
  expect(await height('#new-note-btn')).toBeCloseTo(await height('#note-search'), 0);
});

test('toolbar glyphs sit on the panel edges', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  await createNote(page);
  const panels = await page.locator('.editor-panels').boundingBox();
  const first = await page.locator('.fmt-bar button svg').first().boundingBox();
  const last = await page
    .locator('.editor-toolbar-actions button:visible svg')
    .last()
    .boundingBox();
  expect(first.x).toBeCloseTo(panels.x, 0);
  expect(last.x + last.width).toBeCloseTo(panels.x + panels.width, 0);
});
