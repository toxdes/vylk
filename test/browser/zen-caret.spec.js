import {readFileSync} from 'node:fs';
import {expect, test} from '@playwright/test';
import {zenScripts} from '../zen-scripts.js';

const asset = (path) => new URL(`../../internal/web/static/${path}`, import.meta.url).pathname;
const shell = readFileSync(asset('index.html'), 'utf8')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
  .replace(/<link\b[^>]*>/g, '');

async function fixture(page, value) {
  await page.setContent(shell);
  await page.addStyleTag({path: asset('style.css')});
  for (const path of ['vendor/marked.min.js', 'js/editor/markdown-links.js', ...zenScripts])
    await page.addScriptTag({path: asset(path)});
  await page.evaluate((source) => {
    document.querySelector('#app').classList.remove('booting');
    document.querySelector('#boot-screen').hidden = true;
    document.querySelector('#login-screen').classList.add('hidden');
    const screen = document.querySelector('#editor');
    screen.classList.remove('hidden');
    screen.classList.add('zen-mode', 'header-hidden');
    const editor = new window.VylkZenEditor(document.querySelector('#zen-source-editor'));
    window.__zen = editor;
    editor.setValue(source);
    editor.active = true;
    editor.focus();
  }, value);
}

// The caret's line, as its visible text and the caret's visible offset.
const caret = (page) =>
  page.evaluate(() => {
    const editor = window.__zen;
    const location = editor.visibleLocation(editor.selection().start);
    return {
      value: editor.value,
      visible: location.visible,
      text: window.VylkZenInline.visibleText(editor.lines[location.line].element),
    };
  });

// Each visible position on the caret's line is one arrow press from its
// neighbours. Arrows are native, so the sweep uses real key presses.
async function expectLineReachable(page, log) {
  const {start, line, length} = await page.evaluate(() => {
    const editor = window.__zen;
    const start = editor.selection().start;
    const {line} = editor.visibleLocation(start);
    const length = window.VylkZenInline.visibleLength(editor.lines[line].element);
    editor.setSelection(editor.sourceForVisible(line, 0));
    return {start, line, length};
  });
  const at = () =>
    page.evaluate(() => window.__zen.visibleLocation(window.__zen.selection().start));
  const offsets = [];
  for (let step = 0; step <= length; step++) {
    const location = await at();
    offsets.push(location.line === line ? location.visible : -1);
    if (step < length) await page.keyboard.press('ArrowRight');
  }
  for (let step = 0; step < length; step++) {
    await page.keyboard.press('ArrowLeft');
    const location = await at();
    offsets.push(location.line === line ? location.visible : -1);
  }
  await page.evaluate((offset) => window.__zen.setSelection(offset), start);
  expect(offsets, log()).toEqual([
    ...Array.from({length: length + 1}, (_, index) => index),
    ...Array.from({length}, (_, index) => length - 1 - index),
  ]);
}

// Whether the editor shows exactly what a fresh load of its Markdown shows.
const rendersLikeFreshLoad = (page) =>
  page.evaluate(() => {
    const canon = (node) =>
      node.nodeType !== 1
        ? JSON.stringify(node.data)
        : `<${node.localName} ${node
            .getAttributeNames()
            .sort()
            .map((name) => {
              const value = node.getAttribute(name);
              return `${name}=${name === 'class' ? value.replace(/ ?is-active/, '') : value}`;
            })
            .join(' ')}>${[...node.childNodes].map(canon).join('')}</${node.localName}>`;
    const html = (root) => [...root.childNodes].map(canon).join('');
    const fresh = document.createElement('div');
    new window.VylkZenEditor(fresh).setValue(window.__zen.value);
    return html(window.__zen.element) === html(fresh);
  });

test('a link completed inside its parentheses hides its destination', async ({page}) => {
  await fixture(page, '');
  await page.keyboard.type('[lol]()');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('s');
  await expect(page.locator('.zen-md-link')).toHaveText('lol');
  await page.keyboard.type(' after');
  expect((await caret(page)).value).toBe('[lol](s) after');
  await expect(page.locator('#zen-source-editor')).toHaveText('lol after', {useInnerText: true});
});

test('arrows step over visible characters and never reveal syntax', async ({page}) => {
  await fixture(page, 'a **b** c');
  await page.evaluate(() => window.__zen.setSelection(0));
  for (let press = 1; press <= 5; press++) {
    await page.keyboard.press('ArrowRight');
    expect((await caret(page)).visible).toBe(press);
    await expect(page.locator('#zen-source-editor')).toHaveText('a b c', {useInnerText: true});
  }
});

// Random key sequences over Markdown punctuation. Reproduce a failure with
// ZEN_CARET_SEED=<seed> from its message; add ZEN_CARET_RUNS to search onward.
const seed = Number(process.env.ZEN_CARET_SEED) || 0x5eed;
const runs = Number(process.env.ZEN_CARET_RUNS) || (process.env.ZEN_CARET_SEED ? 1 : 4);
const keys = [
  ...'[]()*~`ab /',
  'ArrowLeft',
  'ArrowLeft',
  'ArrowRight',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'Enter',
  'Backspace',
  'Delete',
];

function random(state) {
  // Mulberry32: small, seedable, and reproducible across runs.
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test('random editing renders like a fresh load and keeps every position reachable', async ({
  page,
}) => {
  test.setTimeout(120_000);
  for (let run = 0; run < runs; run++) {
    const runSeed = seed + run;
    const next = random(runSeed);
    const pressed = [];
    const log = () => `ZEN_CARET_SEED=${runSeed} keys: ${JSON.stringify(pressed)}`;
    if (run) await page.evaluate(() => window.__zen.setValue(''));
    else await fixture(page, '');
    for (let step = 0; step < 30; step++) {
      const key = keys[Math.floor(next() * keys.length)];
      pressed.push(key);
      await page.keyboard.press(key);
      expect(await rendersLikeFreshLoad(page), log()).toBe(true);
      if (step % 10 === 9) await expectLineReachable(page, log);
    }
    await expectLineReachable(page, log);
  }
});
