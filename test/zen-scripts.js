import {readFileSync} from 'node:fs';

export const shell = readFileSync(
  new URL('../internal/web/static/index.html', import.meta.url),
  'utf8',
);
export const shellScripts = Array.from(
  shell.matchAll(/<script src="\/([^"]+\.js)"><\/script>/g),
  (match) => match[1],
);
export const zenScripts = shellScripts.filter((path) => path.startsWith('js/editor/zen-'));

// jsdom needs the reflected attribute for focus in editable elements.
export function reflectContentEditable(window) {
  const prototype = window.HTMLElement.prototype;
  if (Object.getOwnPropertyDescriptor(prototype, 'contentEditable')) return;
  Object.defineProperty(prototype, 'contentEditable', {
    configurable: true,
    get() {
      return this.getAttribute('contenteditable') ?? 'inherit';
    },
    set(value) {
      this.setAttribute('contenteditable', String(value));
    },
  });
}
