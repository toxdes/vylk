(function (global) {
  'use strict';

  // Backslashes and code spans that keep typed text as it was typed.

  // What starts a block, at the end of the text typed so far.
  const blockMark = /(^|[\s>])(-{3}|[-+*>]|#{1,6}|\d{1,9}[.)]|\[[ xX]?\])[ \t]*$/;

  const wholeMark = /(?:\*{3}|_{3}|`{3})$/;

  // The offsets where backslashes keep the mark that ends `text` as typed, or null.
  function blockEscapes(text) {
    const whole = wholeMark.exec(text);
    if (whole) return [0, 1, 2].map((offset) => whole.index + offset);
    const match = blockMark.exec(text);
    if (!match) return null;
    const [, lead, mark] = match;
    const start = match.index + lead.length;
    return [/^\d/.test(mark) ? start + mark.length - 1 : start];
  }

  // The same for the inline marks around what the character at `typed` completed.
  function inlineEscapes(spans, typed) {
    const escapes = new Set();
    let outer = null;
    for (const {kind, file, start, contentStart, contentEnd, end} of spans) {
      const inMark =
        (typed >= start && typed < contentStart) || (typed >= contentEnd && typed < end);
      // The marks of `***both***` are one run.
      const inRun = outer?.contentStart === start && outer.contentEnd === end;
      if (!inMark && !inRun) continue;
      if (['strong', 'em', 'del', 'codespan', 'math'].includes(kind)) {
        for (let offset = start; offset < contentStart; offset++) escapes.add(offset);
        for (let offset = contentEnd; offset < end; offset++) escapes.add(offset);
        outer = {contentStart, contentEnd};
      } else if (global.VylkZenInline.pairKinds.includes(kind)) escapes.add(start).add(contentEnd);
      else escapes.add(kind === 'image' && !file ? start + 1 : start);
    }
    return escapes.size ? [...escapes].sort((left, right) => left - right) : null;
  }

  // Literal characters typed inside a mark must not close or open syntax. A table
  // cell's own `\|` and `<br>` stay.
  function escapeMarkdown(text) {
    return text.replace(/\\(?!\|)|<(?!br>)|[`*_~[\]]/g, '\\$&');
  }

  // `text` as a code span: its opening, the text and its closing.
  function codeSpan(text) {
    if (!text) return ['', '', ''];
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const padding = /^`|`$/.test(text) || /^ .*\S.* $/.test(text) ? ' ' : '';
    return [fence + padding, text, padding + fence];
  }

  global.VylkZenEscapes = {blockEscapes, codeSpan, escapeMarkdown, inlineEscapes, wholeMark};
})(typeof window !== 'undefined' ? window : globalThis);
