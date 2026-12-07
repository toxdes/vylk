import {readFileSync} from 'node:fs';

// The Zen editor scripts, relative to the static root, in the order
// index.html loads them. Fixtures load the same modules as the app.
export const zenScripts = [
  ...readFileSync(new URL('../internal/web/static/index.html', import.meta.url), 'utf8').matchAll(
    /<script src="\/(js\/editor\/zen-[a-z-]+\.js)"><\/script>/g,
  ),
]
  .map((match) => match[1])
  .filter((path) => path !== 'js/editor/zen-overlays.js');
