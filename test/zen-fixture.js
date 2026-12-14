import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {afterEach} from 'vitest';
import {zenScripts} from './zen-scripts.js';

const staticRoot = new URL('../internal/web/static/', import.meta.url);
const files = [
  'vendor/marked.min.js',
  'vendor/temml.min.js',
  'js/core/motion.js',
  'js/ui/feedback.js',
  'js/editor/markdown-links.js',
  'js/editor/math-render.js',
  'js/editor/preview-drag-layout.js',
  'js/editor/preview-drag-controller.js',
  'js/editor/interactive-preview.js',
  ...zenScripts,
];
const sources = files.map((file) => readFileSync(new URL(file, staticRoot), 'utf8'));
const windows = new Set();

afterEach(() => {
  for (const window of windows) window.close();
  windows.clear();
});

// A Zen editor in a fresh document. Offsets are source offsets.
export function createZen(
  value = '',
  start = 0,
  end = start,
  {toolbar = false, coarse = false} = {},
) {
  const dom = new JSDOM('<!doctype html><div id="editor"></div><div id="toast-region"></div>', {
    runScripts: 'outside-only',
    url: 'https://vylk.test/',
    pretendToBeVisual: true,
  });
  const {window} = dom;
  windows.add(window);
  // A phone has no hover; tests ask for that pointer instead of faking a drag.
  if (coarse)
    window.matchMedia = (query) => ({
      media: query,
      matches: /hover: none|pointer: coarse/.test(query),
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    });
  // jsdom does not reflect contentEditable to the attribute that makes an element
  // focusable; browsers do.
  Object.defineProperty(window.HTMLElement.prototype, 'contentEditable', {
    configurable: true,
    get() {
      return this.getAttribute('contenteditable') ?? 'inherit';
    },
    set(value) {
      this.setAttribute('contenteditable', String(value));
    },
  });
  window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  window.Range.prototype.getClientRects = () => [
    {top: 200, bottom: 220, left: 100, right: 160, width: 60, height: 20},
  ];
  for (const source of sources) window.eval(source);
  const element = window.document.querySelector('#editor');
  // jsdom has no layout; the toolbar anchors its selection affordance to a rect.
  element.getBoundingClientRect = () => ({
    top: 0,
    bottom: 600,
    left: 0,
    right: 800,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
  });
  const editor = new window.VylkZenEditor(element);
  editor.active = true;
  // Focus first: focusing a contenteditable moves the caret to the start.
  editor.focus();
  editor.setValue(value, start, end);
  const bar = toolbar
    ? window.VylkZenToolbar.create({
        document: window.document,
        window,
        getEditor: () => editor,
        isLocked: () => false,
        onUnsupported: (message) =>
          window.VylkFeedback.create({
            document: window.document,
            window,
            localStorage: {getItem: () => null},
            requestFrame: (callback) => window.requestAnimationFrame(callback),
          }).showToast(message, 'warning'),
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
                return `${name}=${JSON.stringify(
                  name === 'class'
                    ? value.replace(/ ?is-caret-active/, '').replace(/ ?is-active/, '')
                    : value,
                )}`;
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
