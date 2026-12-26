import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {afterEach, expect} from 'vitest';
import {reflectContentEditable, zenScripts} from './zen-scripts.js';

const staticRoot = new URL('../internal/web/static/', import.meta.url);
const files = [
  'vendor/marked.min.js',
  'vendor/temml.min.js',
  'js/core/asset-links.js',
  'js/core/note-links.js',
  'js/core/motion.js',
  'js/ui/feedback.js',
  'js/editor/markdown-links.js',
  'js/editor/link-targets.js',
  'js/editor/math-render.js',
  'js/editor/preview-drag-layout.js',
  'js/editor/preview-drag-controller.js',
  'js/editor/interactive-preview.js',
  ...zenScripts,
];
const sources = files.map((file) => readFileSync(new URL(file, staticRoot), 'utf8'));
const windows = new Map();

afterEach(() => {
  for (const [window, editor] of windows) {
    editor.destroy();
    window.close();
  }
  windows.clear();
});

// A Zen editor in a fresh document. Offsets are source offsets.
export function createZen(
  value = '',
  start = 0,
  end = start,
  {toolbar = false, coarse = false, onLink} = {},
) {
  const dom = new JSDOM('<!doctype html><div id="editor"></div><div id="toast-region"></div>', {
    runScripts: 'outside-only',
    url: 'https://vylk.test/',
    pretendToBeVisual: true,
  });
  const {window} = dom;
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
  reflectContentEditable(window);
  window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  window.Range.prototype.getClientRects = () => [
    {top: 200, bottom: 220, left: 100, right: 160, width: 60, height: 20},
  ];
  window.matchMedia ||= () => ({matches: false});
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
  windows.set(window, editor);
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
        onLink,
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
  const clipboard = (type, clipboardData) => {
    const event = new window.Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'clipboardData', {value: clipboardData});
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
    paste(text, html) {
      const data = {'text/plain': text, ...(html && {'text/html': html})};
      clipboard('paste', {types: Object.keys(data), getData: (type) => data[type] ?? ''});
    },
    // What a copy or cut puts on the clipboard.
    copy(kind = 'copy') {
      const data = {};
      clipboard(kind, {setData: (type, value) => (data[type] = value)});
      return {text: data['text/plain'], html: data['text/html']};
    },
    // The rendered document with attributes sorted, for comparing renders. Edits may split
    // the pages that hold the blocks differently from a fresh render.
    html(root = element) {
      const canon = (node) =>
        node.nodeType !== 1
          ? JSON.stringify(node.data)
          : `<${node.localName} ${node
              .getAttributeNames()
              .filter((name) => name !== 'data-zen-caret-gap')
              .filter((name) => node.localName !== 'zen-formula' || name !== 'contenteditable')
              .sort()
              .map((name) => {
                const value = node.getAttribute(name);
                return `${name}=${JSON.stringify(
                  name === 'class'
                    ? value
                        .replace(/ ?is-caret-(active|cell)/, '')
                        .replace(/ ?is-(active|editing)/, '')
                    : value,
                )}`;
              })
              .join(' ')}${node.localName === 'input' ? ` checked=${node.checked}` : ''}>${[
              ...(node.shadowRoot?.childNodes || []),
              ...node.childNodes,
            ]
              .map(canon)
              .join('')}</${node.localName}>`;
      return [...root.children].flatMap((page) => [...page.childNodes].map(canon)).join('');
    },
  };
}

// What later lines and commands read from a line, beside what it renders. An `owner`
// is only read for its type.
const lineState = ({index, details, callout, table, math, block}) => {
  const plain = ({owner, inner, ...rest}) => ({
    ...rest,
    owner: owner?.type,
    inner: inner && plain(inner),
  });
  return {index, details, callout, table, math, block: plain(block)};
};

// Random edits, each checked against the same note opened afresh.
export function checkEdits(
  pieces,
  {seed, rounds, steps, span = 3, lines = false, length: least = lines ? 3 : 2},
) {
  const random = (limit) => {
    seed = (seed * 48271) % 0x7fffffff;
    return seed % limit;
  };
  const piece = () => pieces[random(pieces.length)];
  const live = createZen();
  const expected = live.window.document.createElement('div');
  const oracle = new live.window.VylkZenEditor(expected);
  try {
    for (let round = 0; round < rounds; round++) {
      live.editor.setValue(
        Array.from(
          {length: least + random(6)},
          () => piece() + (lines ? (random(2) ? '\n' : '') : piece()),
        ).join('\n'),
      );
      for (let step = 0; step < steps; step++) {
        const length = live.editor.length;
        const start = random(length + 1);
        live.editor.replaceRange(start, Math.min(length, start + random(span)), piece());
        oracle.setValue(live.editor.value);
        expect(live.html(), `round ${round}, edit ${step}`).toBe(live.html(expected));
        const pages = [...live.element.children].map((page) => page.childElementCount);
        expect(pages.every((count) => count > 0 && count <= 128)).toBe(true);
        expect(live.editor.lines.map(lineState), `round ${round}, edit ${step}`).toEqual(
          oracle.lines.map(lineState),
        );
      }
    }
  } finally {
    oracle.destroy();
  }
}
