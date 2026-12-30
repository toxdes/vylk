import {JSDOM} from 'jsdom';
import {expect, test} from 'vitest';
import '../internal/web/static/js/editor/source-highlight.js';

test('switching to Rich hides highlighted Markdown and switching back shows the latest edits', async () => {
  const {window} = new JSDOM('<div><textarea># Original</textarea></div>', {
    pretendToBeVisual: true,
  });
  try {
    const textarea = window.document.querySelector('textarea');
    const wrap = textarea.parentElement;
    let resize;
    window.ResizeObserver = class {
      constructor(callback) {
        resize = (width) => callback([{contentRect: {width}}]);
      }
      observe() {}
    };
    const nextFrame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
    globalThis.VylkSourceHighlight.create({window, textarea, wrap});
    const mirror = wrap.querySelector('.source-highlight');
    resize(360);
    await nextFrame();
    expect(mirror.textContent).toBe('# Original');
    // The stylesheet's unitless line height rounds as the text's own does; pixels drift.
    expect(mirror.style.lineHeight).toBe('');
    resize(0);
    expect.soft(window.getComputedStyle(mirror).display).toBe('none');
    textarea.value = '# Edited in Rich';
    await nextFrame();
    resize(360);
    expect(window.getComputedStyle(mirror).display).not.toBe('none');
    expect(mirror.textContent).toBe('# Edited in Rich');
  } finally {
    window.close();
  }
});

test('the coloured copy follows a scroll that a new last line caused', async () => {
  const {window} = new JSDOM('<div><textarea>one\ntwo</textarea></div>', {
    pretendToBeVisual: true,
  });
  try {
    const textarea = window.document.querySelector('textarea');
    const wrap = textarea.parentElement;
    let resize;
    window.ResizeObserver = class {
      constructor(callback) {
        resize = (width) => callback([{contentRect: {width}}]);
      }
      observe() {}
    };
    const nextFrame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
    globalThis.VylkSourceHighlight.create({window, textarea, wrap});
    const mirror = wrap.querySelector('.source-highlight');
    resize(360);
    await nextFrame();
    // As in a browser, it scrolls no further than its lines reach: 20px each, one in view.
    let top = 0;
    const lines = () => mirror.querySelectorAll(':scope > div > div > div').length;
    Object.defineProperty(mirror, 'scrollTop', {
      get: () => top,
      set(value) {
        top = Math.min(value, 20 * (lines() - 1));
      },
    });
    textarea.value = 'one\ntwo\n';
    textarea.scrollTop = 40;
    textarea.dispatchEvent(new window.Event('scroll'));
    expect(mirror.scrollTop).toBe(20);
    await nextFrame();
    expect(mirror.scrollTop).toBe(40);
  } finally {
    window.close();
  }
});

test('placing the coloured copy reads every style before it writes one', async () => {
  const {window} = new JSDOM('<div><textarea>one</textarea></div>', {pretendToBeVisual: true});
  try {
    const textarea = window.document.querySelector('textarea');
    let resize;
    window.ResizeObserver = class {
      constructor(callback) {
        resize = () => callback([{contentRect: {width: 360}}]);
      }
      observe() {}
    };
    globalThis.VylkSourceHighlight.create({window, textarea, wrap: textarea.parentElement});
    const mirror = window.document.querySelector('.source-highlight');
    const steps = [];
    const compute = window.getComputedStyle.bind(window);
    const watch = (style, kind) =>
      new Proxy(style, {
        get: (target, name) => (kind === 'read' && steps.push(kind), target[name]),
        set: (target, name, value) => (steps.push('write'), (target[name] = value), true),
      });
    window.getComputedStyle = (element) => watch(compute(element), 'read');
    Object.defineProperty(mirror, 'style', {value: watch(mirror.style, 'write')});
    resize();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    expect(steps).toContain('read');
    expect(steps.lastIndexOf('read')).toBeLessThan(steps.indexOf('write'));
  } finally {
    window.close();
  }
});
