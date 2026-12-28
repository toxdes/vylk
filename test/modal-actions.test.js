import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';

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
