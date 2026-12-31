import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./caret-controller.js');

const lineHeight = 20;

// jsdom has no text layout, so the mirror and Range rects are explicit. The
// caret rect is separate from a character rect to model a soft-wrapped row.
function setup({
  value,
  position,
  caretTop = 200,
  characterTop = null,
  markerTop = 60,
  highlight = null,
}) {
  const dom = new JSDOM(
    '<!doctype html><div class="editor-source-wrap"><textarea id="note-content"></textarea><div class="editor-current-line"></div></div>',
  );
  const {window} = dom;
  const document = window.document;
  const textarea = document.querySelector('#note-content');
  const wrap = document.querySelector('.editor-source-wrap');
  const line = document.querySelector('.editor-current-line');
  textarea.value = value;
  textarea.style.cssText = 'font:16px monospace;line-height:20px;padding:0;border:0';
  textarea.setSelectionRange(position, position);
  textarea.focus();
  const textareaRect = {
    top: 10,
    bottom: 310,
    left: 0,
    right: 500,
    width: 500,
    height: 300,
    x: 0,
    y: 10,
  };
  Object.defineProperty(textarea, 'clientHeight', {value: 300, configurable: true});
  Object.defineProperty(textarea, 'scrollHeight', {value: 2000, configurable: true});
  Object.defineProperty(textarea, 'clientWidth', {value: 500, configurable: true});
  const empty = {top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0};
  const mirrorRect = {
    top: 0,
    bottom: 300,
    left: 0,
    right: 500,
    width: 500,
    height: 300,
    x: 0,
    y: 0,
  };
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.tagName === 'SPAN')
      return {
        top: markerTop,
        bottom: markerTop + lineHeight,
        left: 0,
        right: 0,
        width: 0,
        height: lineHeight,
        x: 0,
        y: markerTop,
      };
    if (this === textarea) return textareaRect;
    if (this.classList?.contains('editor-caret-measure')) return mirrorRect;
    return empty;
  };
  window.Range.prototype.getBoundingClientRect = function () {
    const top = this.collapsed ? caretTop : (characterTop ?? caretTop);
    return {
      top,
      bottom: top + lineHeight,
      left: 0,
      right: 0,
      width: 0,
      height: lineHeight,
      x: 0,
      y: top,
    };
  };
  window.Range.prototype.getClientRects = function () {
    return [{...this.getBoundingClientRect(), right: 10, width: 10}];
  };
  let frame = null;
  window.requestAnimationFrame = (callback) => {
    frame = callback;
    return 1;
  };
  window.cancelAnimationFrame = () => {
    frame = null;
  };
  const controller = globalThis.VylkCaretController.create({
    document,
    getDocumentLength: () => value.length,
    highlight,
    isZen: () => false,
    line,
    textarea,
    window,
    wrap,
  });
  return {
    controller,
    line,
    textarea,
    wrap,
    flush() {
      const callback = frame;
      frame = null;
      callback?.();
    },
  };
}

const cueTop = ({line}) => line.style.top;

test('source caret cue stays on the first character of a soft-wrapped row', () => {
  const context = setup({
    value: 'abcdefghij',
    position: 5,
    caretTop: 0,
    characterTop: lineHeight,
  });
  context.controller.schedule();
  context.flush();
  expect(context.wrap.classList.contains('is-caret-visible')).toBe(true);
  expect(cueTop(context)).toBe('20px');
  // A style on the wrapper would restyle every coloured line at each key.
  expect(context.wrap.hasAttribute('style')).toBe(false);
  // The stylesheet's unitless line height rounds as the text's own does; pixels drift.
  expect(context.wrap.querySelector('.editor-caret-measure').style.lineHeight).toBe('');
});

test('source caret cue at the start of a line lands on that line', () => {
  const value = 'line one\nline two\n---\n';
  const context = setup({
    value,
    position: value.length - 4,
    caretTop: 0,
    characterTop: 0,
    markerTop: 60,
  });
  context.controller.schedule();
  context.flush();
  expect(cueTop(context)).toBe('60px');
});

test('a selection is measured after the highlighter placed the caret at the same spot', () => {
  const {controller, textarea} = setup({
    value: 'first line',
    position: 5,
    highlight: {caretBox: () => ({top: 0, height: lineHeight})},
  });
  expect(controller.measure()).not.toBeNull();
  textarea.setSelectionRange(0, 5);
  expect(controller.measureSelection()).toMatchObject({left: 0, width: 10});
});

test('centring the caret keeps it away from the viewport edge', () => {
  const context = setup({
    value: 'first line\nsecond line',
    position: 'first line\nsecond'.length,
    caretTop: 1000,
  });
  context.controller.center(0.38, {defer: false});
  expect(context.textarea.scrollTop).toBe(896);
  const caretViewportTop = 1000 - context.textarea.scrollTop;
  expect(caretViewportTop).toBe(104);
  expect(caretViewportTop).toBeGreaterThan(lineHeight);
  expect(caretViewportTop).toBeLessThan(context.textarea.clientHeight - lineHeight);
});
