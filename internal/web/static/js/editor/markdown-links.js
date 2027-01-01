(function (global) {
  'use strict';

  function safeHref(value) {
    const href = String(value ?? '').trim();
    if (!href || /[\u0000-\u0020<>\u007f]/.test(href)) return null;
    const scheme = href.match(/^([a-z][a-z\d+.-]*):/i);
    if (scheme && !/^(https?|mailto|tel)$/i.test(scheme[1])) return null;
    return href;
  }

  // Source Markdown may contain bare relative filenames. Popup input is more
  // deliberate: require an explicit scheme or relative-reference prefix so
  // arbitrary prose cannot silently become a hyperlink.
  // A bare domain or address is what people type; it gets its scheme here.
  const bareDomain = /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
  const bareEmail = /^[^@\s,/?#:]+@(?:[a-z\d-]+\.)+[a-z]{2,}$/i;

  function inputHref(value) {
    const trimmed = String(value).trim();
    if (bareEmail.test(trimmed)) value = `mailto:${trimmed}`;
    else if (bareDomain.test(trimmed)) value = `https://${trimmed}`;
    const href = safeHref(value);
    if (!href || /[\s\\]/u.test(href)) return null;
    try {
      if (/^https?:\/\/[^/?#]+(?:[/?#]|$)/i.test(href)) {
        const url = new URL(href);
        return url.hostname ? href : null;
      }
      if (/^mailto:/i.test(href)) {
        const address = decodeURIComponent(new URL(href).pathname);
        return address.split(',').every((part) => /^[^@\s,/?#]+@[^@\s,/?#]+$/.test(part))
          ? href
          : null;
      }
      if (/^tel:/i.test(href))
        return /^tel:(?=[^;]*\d)\+?[\d().-]+(?:;[a-z\d-]+=[a-z\d+().%-]+)*$/i.test(href)
          ? href
          : null;
      if (/^(?:\/|\.{1,2}\/|#|\?)/.test(href)) {
        if (href.startsWith('///')) return null;
        new URL(href, 'https://vylk.invalid/');
        return href;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  // Where a link's visible label sits in its source: inside `[...]` before
  // `](`, inside an autolink's `<...>`, or the whole of a bare URL. Null for
  // other forms, such as a reference link.
  function labelBounds(token) {
    const {raw} = token;
    if (raw.startsWith('[')) {
      let depth = 1;
      let end = 1;
      for (; end < raw.length; end++) {
        if (raw[end] === '\\') end++;
        else if (raw[end] === '[') depth++;
        else if (raw[end] === ']' && --depth === 0) break;
      }
      return raw.slice(end).startsWith('](') ? [1, end] : null;
    }
    const inset = raw.startsWith('<') ? 1 : 0;
    return token.text === raw.slice(inset, raw.length - inset) ? [inset, raw.length - inset] : null;
  }

  // Use the same Markdown grammar as Preview. Only changed lines that could
  // hold a link reach the lexer; code spans, escapes, images and nested labels
  // keep their established meaning rather than being matched with a link regex.
  function ranges(source, tokens) {
    if (!/\[|<|:\/\/|www\./.test(source) || typeof global.marked?.Lexer?.lexInline !== 'function')
      return [];
    const result = [];
    function visit(tokens, base) {
      let offset = base;
      for (const token of tokens) {
        const label = token.type === 'link' && labelBounds(token);
        if (label)
          result.push({
            start: offset,
            end: offset + token.raw.length,
            labelStart: offset + label[0],
            labelEnd: offset + label[1],
            href: token.href,
            title: token.title ?? null,
            safeHref: safeHref(token.href),
          });
        else if (['strong', 'em', 'del'].includes(token.type) && token.tokens?.length)
          visit(token.tokens, offset + token.raw.indexOf(token.tokens[0].raw));
        else if (token.type === 'pair') visit(token.tokens, offset + token.raw.indexOf('>') + 1);
        offset += token.raw.length;
      }
    }
    visit(tokens || global.marked.Lexer.lexInline(source), 0);
    return result;
  }

  function destination(href) {
    return href.replace(/\\/g, '%5C').replace(/[()]/g, '\\$&');
  }

  global.VylkMarkdownLinks = {destination, inputHref, ranges, safeHref};
})(typeof window !== 'undefined' ? window : globalThis);
