import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';

const root = fileURLToPath(new URL('../frontend/styles/', import.meta.url));
const files = (directory) =>
  readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
    const name = `${directory}/${entry.name}`;
    return entry.isDirectory() ? files(name) : name.endsWith('.scss') ? [name] : [];
  });

function* rules() {
  for (const file of files(root)) {
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, body] of source.matchAll(/([^{};]+)\{([^{}]*)\}/g))
      yield [file.slice(root.length), selector.trim(), body];
  }
}

// A modal opened from another must sit above it and dim it, whatever kind of modal it is.
test('every modal stacks in opening order and dims what it covers', () => {
  const failures = [];
  for (const [file, selector, body] of rules()) {
    if (!/(?:\.|#|-)modal\b|\.modal-/.test(selector) || /^(?:from|to|\d+%)$/.test(selector))
      continue;
    const zIndex = body.match(/\bz-index\s*:\s*([^;]+)/)?.[1];
    if (zIndex && /^\.modal\b|-modal\b/.test(selector) && !zIndex.includes('--modal-depth'))
      failures.push(`${file}: ${selector} sets z-index outside the modal order`);
    if (
      /\.modal-backdrop\b/.test(selector) &&
      /\b(?:background\s*:\s*(?:none|transparent)|display\s*:\s*none|opacity\s*:\s*0\b)/.test(body)
    )
      failures.push(`${file}: ${selector} hides a modal backdrop`);
  }
  expect(failures).toEqual([]);
});

// Actions end the dialog on the right, so the primary one is always in the same corner.
test("a modal's primary action comes last", () => {
  const page = readFileSync(
    fileURLToPath(new URL('../internal/web/static/index.html', import.meta.url)),
    'utf8',
  );
  const {document} = new JSDOM(page).window;
  const rows = [...document.querySelectorAll('.modal-actions')];
  expect(rows.length).toBeGreaterThan(10);
  // A dialog with steps holds each step's primary action, and shows one at a time.
  const misplaced = rows.filter((row) => row.querySelector('.btn-primary ~ :not(.btn-primary)'));
  expect(misplaced.map((row) => row.textContent.replace(/\s+/g, ' ').trim())).toEqual([]);
});
