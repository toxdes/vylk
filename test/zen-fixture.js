import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {afterEach, vi} from 'vitest';
import {zenScripts} from './zen-scripts.js';

const staticRoot = new URL('../internal/web/static/', import.meta.url);
const files = [
  'vendor/marked.min.js',
  'js/core/motion.js',
  'js/ui/feedback.js',
  'js/editor/markdown-links.js',
  ...zenScripts,
];
const sources = files.map((file) => readFileSync(new URL(file, staticRoot), 'utf8'));
let dom = null;

afterEach(() => {
  dom?.window.close();
  dom = null;
});

// A Zen editor in a fresh document. Offsets are source offsets.
export function createZen(value = '', start = 0, end = start, {toolbar = false} = {}) {
  dom = new JSDOM('<!doctype html><div id="editor"></div>', {
    runScripts: 'outside-only',
    url: 'https://vylk.test/',
    pretendToBeVisual: true,
  });
  const {window} = dom;
  window.requestAnimationFrame = vi.fn(() => 1);
  window.cancelAnimationFrame = vi.fn();
  window.Range.prototype.getClientRects = () => [
    {top: 200, bottom: 220, left: 100, right: 160, width: 60, height: 20},
  ];
  for (const source of sources) window.eval(source);
  const element = window.document.querySelector('#editor');
  const editor = new window.VylkZenEditor(element);
  editor.setValue(value, start, end);
  editor.active = true;
  editor.focus();
  const bar = toolbar
    ? window.VylkZenToolbar.create({
        document: window.document,
        window,
        getEditor: () => editor,
        isLocked: () => false,
      })
    : null;

  const input = (inputType, data) => {
    const event = new window.Event('beforeinput', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'inputType', {value: inputType});
    Object.defineProperty(event, 'data', {value: data ?? null});
    element.dispatchEvent(event);
  };
  return {
    editor,
    element,
    window,
    toolbar: bar,
    type(text) {
      for (const character of text) input('insertText', character);
    },
    press(inputType) {
      input(inputType);
    },
    key(key, options = {}) {
      const event = new window.KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      element.dispatchEvent(event);
      return event;
    },
    paste(text) {
      const event = new window.Event('paste', {bubbles: true, cancelable: true});
      Object.defineProperty(event, 'clipboardData', {
        value: {types: ['text/plain'], getData: () => text},
      });
      element.dispatchEvent(event);
    },
    // The rendered document with attributes sorted, for comparing renders.
    html(root = element) {
      const canon = (node) =>
        node.nodeType !== 1
          ? JSON.stringify(node.data)
          : `<${node.localName} ${node
              .getAttributeNames()
              .sort()
              .map((name) => {
                const value = node.getAttribute(name);
                return `${name}=${JSON.stringify(name === 'class' ? value.replace(/ ?is-active/, '') : value)}`;
              })
              .join(' ')}${node.localName === 'input' ? ` checked=${node.checked}` : ''}>${[
              ...node.childNodes,
            ]
              .map(canon)
              .join('')}</${node.localName}>`;
      return [...root.childNodes].map(canon).join('');
    },
  };
}
