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
