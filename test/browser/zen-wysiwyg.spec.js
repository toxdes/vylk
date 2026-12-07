import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {zenScripts} from '../zen-scripts.js';

const root = new URL('../../', import.meta.url);
const asset = (path) => `${root.pathname}internal/web/static/${path}`;
const shell = readFileSync(asset('index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');

async function fixture(page) {
  await page.setContent(shell);
  await page.addStyleTag({path: asset('style.css')});
  for (const path of [
    'vendor/marked.min.js',
    'js/core/motion.js',
    'js/editor/markdown-links.js',
    ...zenScripts,
  ])
    await page.addScriptTag({path: asset(path)});
  await page.evaluate(() => {
    document.querySelector('#app').classList.remove('booting');
    document.querySelector('#boot-screen').hidden = true;
    document.querySelector('#login-screen').classList.add('hidden');
    const screen = document.querySelector('#editor');
    screen.classList.remove('hidden');
    screen.classList.add('zen-mode', 'header-hidden');
    const editor = document.querySelector('#zen-source-editor');
    window.__zen = new window.VylkZenEditor(editor);
    window.__zen.setValue('');
    window.__zen.active = true;
    editor.focus();
  });
}

test('typed markdown renders as real blocks with visible-only caret', async ({page}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fixture(page);
  await page.keyboard.type('# Title');
  await expect(page.locator('#zen-source-editor h1')).toHaveText('Title');
  await expect(page.locator('#zen-source-editor')).not.toContainText('#');

  await page.keyboard.press('Enter');
  await page.keyboard.type('**bold** and [link](https://example.com)');
  await expect(page.locator('#zen-source-editor .zen-md-strong')).toHaveText('bold');
  await expect(page.locator('#zen-source-editor a')).toHaveText('link');
  await expect(page.locator('#zen-source-editor')).toHaveText('Titlebold and link');

  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  const value = await page.evaluate(() => window.__zen.value);
  expect(value).toContain('**bold**');
  expect(value).toContain('[lik](https://example.com)');
  expect(errors).toEqual([]);
});

test('slash menu inserts a heading in place', async ({page}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fixture(page);
  await page.keyboard.type('/head');
  await expect(page.locator('.zen-slash-menu')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#zen-source-editor h1')).toHaveCount(1);
  expect(await page.evaluate(() => window.__zen.value)).toBe('# ');
  expect(errors).toEqual([]);
});
