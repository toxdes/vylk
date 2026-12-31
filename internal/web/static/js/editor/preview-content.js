(function (root) {
  'use strict';

  const ALLOWED_ELEMENTS = new Set([
    'A',
    'BLOCKQUOTE',
    'BR',
    'CODE',
    'DEL',
    'DETAILS',
    'DIV',
    'EM',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HR',
    'IMG',
    'INPUT',
    'KBD',
    'LI',
    'MARK',
    'OL',
    'P',
    'PRE',
    'S',
    'SPAN',
    'STRONG',
    'SUB',
    'SUP',
    'SUMMARY',
    'TABLE',
    'TBODY',
    'TD',
    'TH',
    'THEAD',
    'TR',
    'U',
    'UL',
  ]);
  const ALLOWED_ATTRIBUTES = new Set([
    'align',
    'alt',
    'checked',
    'class',
    'colspan',
    'disabled',
    'href',
    'open',
    'rowspan',
    'src',
    'start',
    'title',
    'type',
  ]);
  const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
  const SVG_ATTRIBUTES = {
    svg: new Set(['class', 'viewbox', 'aria-hidden']),
    use: new Set(['href']),
  };
  // The callout and math renderers are the only sources of DIV, SPAN and SVG in
  // rendered output. Each is admitted only in the exact shape its renderer
  // emits, so raw note HTML cannot mimic app chrome.
  const CALLOUT_TITLE = 'preview-callout-title';
  const CALLOUT_ICON_VIEWBOX = '0 0 24 24';
  const TABLE_SCROLL_CLASS = 'preview-table-scroll';
  const MATH_DIV_CLASSES = new Set([
    'preview-math',
    'preview-math-empty',
    'preview-math-error',
    'preview-math-message',
    'preview-math-pending',
    'preview-math-source',
  ]);
  const MATH_SPAN_CLASS = /^tml-[a-z0-9-]+$/;
  const INLINE_MATH = /^preview-math-inline(?: preview-math-(?:pending|error))?$/;

  const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
  // Exactly the presentation MathML Temml 0.14.1 emits for a formula, with
  // `annotate: false` and `trust: false`.
  const ALLOWED_MATH_ELEMENTS = new Set([
    'math',
    'menclose',
    'mfrac',
    'mi',
    'mmultiscripts',
    'mn',
    'mo',
    'mover',
    'mpadded',
    'mphantom',
    'mprescripts',
    'mroot',
    'mrow',
    'mspace',
    'msqrt',
    'mstyle',
    'msub',
    'msubsup',
    'msup',
    'mtable',
    'mtd',
    'mtext',
    'mtr',
    'munder',
    'munderover',
    'none',
  ]);
  const LENGTH = String.raw`-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|em|ex|rem|ch|mu|cm|mm|in|%)`;
  const ABSOLUTE_LENGTH = new RegExp(`^(?:0|${LENGTH})$`);
  const LENGTH_OPTION = `(?:0|${LENGTH})`;
  const LENGTHS = new RegExp(`^${LENGTH_OPTION}(?:\\s+${LENGTH_OPTION}){0,3}$`);
  // MathML's mpadded family accepts pseudo-units relative to the element's box.
  const BOX_LENGTH = new RegExp(
    `^(?:0|-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px|pt|em|ex|rem|ch|mu|cm|mm|in|%|width|height|depth))$`,
  );
  const BOOLEAN = /^(?:true|false)$/;
  const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]+)$/i;
  const BORDER = new RegExp(
    `^(?:0|(?:thin|medium|thick|${LENGTH})\\s+(?:none|solid|dashed|dotted|double)(?:\\s+(?:#[0-9a-f]{3,8}|[a-z]+))?)$`,
    'i',
  );
  const MATH_STYLE = new Map([
    ['border', BORDER],
    ['border-bottom', BORDER],
    ['border-left', BORDER],
    ['border-right', BORDER],
    ['border-top', BORDER],
    ['bottom', ABSOLUTE_LENGTH],
    ['background-color', COLOR],
    ['color', COLOR],
    ['display', /^(?:block|inline|flex)(?: math)?$/],
    ['font-size', ABSOLUTE_LENGTH],
    ['font-weight', /^(?:normal|bold|[1-9]00)$/],
    ['height', ABSOLUTE_LENGTH],
    ['justify-content', /^(?:center|flex-start|flex-end|start|end|space-between|space-around)$/],
    ['left', ABSOLUTE_LENGTH],
    [
      'line-height',
      /^(?:normal|(?:0|-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|em|ex|rem|ch|cm|mm|in|%)?))$/,
    ],
    ['margin-left', ABSOLUTE_LENGTH],
    ['math-depth', /^\d+$/],
    ['padding', LENGTHS],
    ['padding-bottom', ABSOLUTE_LENGTH],
    ['padding-left', ABSOLUTE_LENGTH],
    ['padding-right', ABSOLUTE_LENGTH],
    ['padding-top', ABSOLUTE_LENGTH],
    ['position', /^(?:absolute|relative|static)$/],
    ['right', ABSOLUTE_LENGTH],
    ['text-align', /^(?:left|right|center|start|end)$/],
    ['top', ABSOLUTE_LENGTH],
    [
      'vertical-align',
      new RegExp(`^(?:baseline|middle|sub|super|text-top|text-bottom|${LENGTH})$`),
    ],
    ['width', ABSOLUTE_LENGTH],
  ]);
  const MATH_ATTRIBUTES = new Map([
    ['accent', BOOLEAN],
    ['accentunder', BOOLEAN],
    ['columnalign', /^(?:left|center|right)(?:\s+(?:left|center|right))*$/],
    ['depth', BOX_LENGTH],
    ['display', /^(?:block|inline)$/],
    ['displaystyle', BOOLEAN],
    ['fence', BOOLEAN],
    ['form', /^(?:prefix|infix|postfix)$/],
    ['height', BOX_LENGTH],
    ['largeop', BOOLEAN],
    ['linebreak', /^(?:auto|newline|nobreak|goodbreak|badbreak)$/],
    ['linethickness', new RegExp(`^(?:0|thin|medium|thick|${LENGTH})$`)],
    ['lspace', BOX_LENGTH],
    ['mathbackground', COLOR],
    ['mathcolor', COLOR],
    ['mathsize', new RegExp(`^(?:small|normal|big|${LENGTH})$`)],
    [
      'mathvariant',
      /^(?:normal|bold|italic|bold-italic|double-struck|bold-fraktur|script|bold-script|fraktur|sans-serif|bold-sans-serif|sans-serif-italic|sans-serif-bold-italic|monospace|initial|tailed|looped|stretched)$/,
    ],
    ['maxsize', new RegExp(`^(?:infinity|${LENGTH})$`)],
    ['minsize', new RegExp(`^(?:infinity|${LENGTH})$`)],
    ['movablelimits', BOOLEAN],
    ['notation', /^(?:[a-z]+)(?:\s+[a-z]+)*$/],
    ['rowspacing', LENGTHS],
    ['rspace', BOX_LENGTH],
    ['scriptlevel', /^[+-]?\d+$/],
    ['separator', BOOLEAN],
    ['stretchy', BOOLEAN],
    ['symmetric', BOOLEAN],
    ['voffset', BOX_LENGTH],
    ['width', BOX_LENGTH],
  ]);

  function mathClass(value) {
    const classes = String(value)
      .split(/\s+/)
      .filter((name) => /^[a-z][a-z0-9-]*$/i.test(name));
    return classes.length ? classes.join(' ') : null;
  }

  function classNames(element) {
    return String(element.getAttribute('class') || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  // `preview-math` plus one state suffix, and the source/message rows inside it,
  // or the scroll box around a rendered table.
  function isRenderedDiv(element) {
    const names = classNames(element);
    if (!names.length) return false;
    if (names.length === 1 && names[0] === TABLE_SCROLL_CLASS)
      return element.firstElementChild?.localName === 'table';
    return (
      names.every((name) => MATH_DIV_CLASSES.has(name)) && Boolean(element.closest('.preview-math'))
    );
  }

  // The box of a formula within text, or one of the spans Temml puts inside its MathML for
  // equation tags and references.
  function isRenderedMathSpan(element) {
    const names = classNames(element);
    if (INLINE_MATH.test(names.join(' '))) return true;
    return (
      names.length > 0 &&
      names.every((name) => MATH_SPAN_CLASS.test(name)) &&
      Boolean(element.closest('.preview-math, .preview-math-inline'))
    );
  }

  function isCalloutIconSvg(element) {
    const title = element.parentElement;
    const names = classNames(element);
    return (
      title?.localName === 'p' &&
      title.classList.contains(CALLOUT_TITLE) &&
      Boolean(title.closest('.preview-callout')) &&
      names.length === 1 &&
      names[0] === 'icon' &&
      element.getAttribute('aria-hidden') === 'true' &&
      element.getAttribute('viewBox') === CALLOUT_ICON_VIEWBOX
    );
  }

  function isCalloutIconUse(element) {
    return element.parentElement?.localName === 'svg' && isCalloutIconSvg(element.parentElement);
  }

  function mathStyle(value) {
    const kept = [];
    for (const declaration of String(value).split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const raw = declaration.slice(colon + 1).trim();
      if (MATH_STYLE.get(property)?.test(raw)) kept.push(`${property}:${raw}`);
    }
    return kept.length ? kept.join(';') : null;
  }

  function create({document, escapeHTML, getMarked, location}) {
    function linkifyWikiLinks(container) {
      const matcher = /\[\[([^\[\]\n]+)\]\]/g;
      const nodeFilter = document.defaultView?.NodeFilter || root.NodeFilter;
      const walker = document.createTreeWalker(container, nodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!matcher.test(node.nodeValue || '')) return nodeFilter.FILTER_REJECT;
          matcher.lastIndex = 0;
          return node.parentElement?.closest('a, code, pre, script, style')
            ? nodeFilter.FILTER_REJECT
            : nodeFilter.FILTER_ACCEPT;
        },
      });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const text = node.nodeValue || '';
        const fragment = document.createDocumentFragment();
        let cursor = 0;
        matcher.lastIndex = 0;
        for (let match; (match = matcher.exec(text));) {
          const title = match[1].trim().replace(/\s+/g, ' ');
          if (!title) continue;
          fragment.append(document.createTextNode(text.slice(cursor, match.index)));
          const link = document.createElement('a');
          link.className = 'wiki-link';
          link.href = '/';
          link.dataset.wikiTitle = title;
          link.textContent = title;
          fragment.append(link);
          cursor = match.index + match[0].length;
        }
        fragment.append(document.createTextNode(text.slice(cursor)));
        node.replaceWith(fragment);
      }
    }

    // DOMParser keeps inline styles out of the live document's CSP until they
    // are moved to the CSSOM by `sanitize`; template.innerHTML would drop them.
    // Most blocks carry no style attribute, so they keep the cheaper template.
    // The inert copy is sanitised before adoption: adopting an <img> would start
    // its fetch even though the later sanitise pass removes it.
    // A second pass would remove what the first one drew in place of an image.
    const sanitized = new WeakSet();

    function parseHTML(html) {
      const source = String(html ?? '');
      if (!/<[a-z][^>]*\sstyle=/i.test(source)) {
        const template = document.createElement('template');
        template.innerHTML = source;
        return template.content;
      }
      const parsed = new document.defaultView.DOMParser().parseFromString(source, 'text/html');
      sanitize(parsed.body);
      const fragment = document.createDocumentFragment();
      fragment.append(...parsed.body.childNodes);
      sanitized.add(fragment);
      return fragment;
    }

    function safeURL(value, allowMailto = false) {
      if (!value || /[\u0000-\u001f]/.test(value)) return false;
      try {
        const url = new URL(value, location.href);
        return (
          ['http:', 'https:'].includes(url.protocol) || (allowMailto && url.protocol === 'mailto:')
        );
      } catch (_) {
        return false;
      }
    }

    // Stored column widths are percentages of the available width; columns adding up to
    // less make a narrower table. Built after filtering, through the CSSOM.
    function sizeColumns(table, widths) {
      const values = widths.split(' ').map(Number);
      const total = values.reduce((sum, value) => sum + value, 0);
      if (!total) return;
      const group = document.createElement('colgroup');
      for (const value of values) {
        const col = group.appendChild(document.createElement('col'));
        col.style.width = `${(value / total) * 100}%`;
      }
      table.prepend(group);
      table.style.setProperty('--table-span', `${Math.min(100, total)}%`);
    }

    function sanitize(container) {
      if (sanitized.has(container)) return;
      [...container.querySelectorAll('*')].forEach((element) => {
        const namespace = element.namespaceURI;
        const svg = namespace === SVG_NAMESPACE;
        const mathml = namespace === MATHML_NAMESPACE;
        const name = svg || mathml ? element.localName : element.tagName;
        if (svg) {
          // Only the callout title's sprite icon, exactly as its renderer emits it.
          if (
            (name === 'svg' && !isCalloutIconSvg(element)) ||
            (name === 'use' && !isCalloutIconUse(element)) ||
            (name !== 'svg' && name !== 'use')
          ) {
            element.remove();
            return;
          }
        } else if (mathml ? !ALLOWED_MATH_ELEMENTS.has(name) : !ALLOWED_ELEMENTS.has(name)) {
          element.remove();
          return;
        }
        if (!mathml && !svg) {
          if (name === 'DIV' && !isRenderedDiv(element)) {
            element.remove();
            return;
          }
          if (name === 'SPAN' && !isRenderedMathSpan(element)) {
            element.remove();
            return;
          }
        }
        if (mathml) {
          for (const attribute of [...element.attributes]) {
            const attributeName = attribute.name.toLowerCase();
            if (attributeName === 'style') {
              // A CSP without 'unsafe-inline' blocks an inline style attribute,
              // but a CSSOM write is allowed. Filter the declarations, drop the
              // attribute, and re-apply them through `element.style`; a DOM
              // without a CSSOM on MathML (jsdom) keeps the filtered attribute.
              const clean = mathStyle(attribute.value);
              element.removeAttribute('style');
              if (clean === null) continue;
              if (!element.style) element.setAttribute('style', clean);
              else
                for (const declaration of clean.split(';')) {
                  const colon = declaration.indexOf(':');
                  element.style.setProperty(
                    declaration.slice(0, colon),
                    declaration.slice(colon + 1).trim(),
                  );
                }
              continue;
            }
            let clean;
            if (attributeName === 'class') clean = mathClass(attribute.value);
            else if (attributeName === 'href' && name === 'a') clean = attribute.value;
            else
              clean = MATH_ATTRIBUTES.get(attributeName)?.test(attribute.value)
                ? attribute.value
                : null;
            if (clean === null) element.removeAttribute(attribute.name);
            else if (clean !== attribute.value) element.setAttribute(attribute.name, clean);
          }
        } else if (!svg) {
          const emptyLines = element.getAttribute('data-empty-lines');
          const emptyFlush = emptyLines && element.hasAttribute('data-empty-flush');
          const widths = name === 'TABLE' && element.getAttribute('data-widths');
          const emptyClosed = emptyLines && element.hasAttribute('data-empty-closed');
          [...element.attributes].forEach((attribute) => {
            const attributeName = attribute.name.toLowerCase();
            if (!ALLOWED_ATTRIBUTES.has(attributeName) || attributeName.startsWith('on'))
              element.removeAttribute(attribute.name);
          });
          // Inline styles break a strict CSP; a CSSOM write does not.
          if (/^[1-9]\d{0,2}$/.test(emptyLines || '')) {
            element.classList.add('preview-empty-lines');
            if (emptyFlush) element.classList.add('is-flush');
            if (emptyClosed) element.classList.add('is-closed');
            element.style.setProperty('--empty-lines', emptyLines);
          }
          if (name === 'TABLE')
            element.style.setProperty('--table-columns', element.rows[0]?.cells.length || 1);
          if (widths && /^\d{1,3}(?: \d{1,3})*$/.test(widths)) sizeColumns(element, widths);
        }
        if (svg) {
          const allowed = SVG_ATTRIBUTES[name];
          [...element.attributes].forEach((attribute) => {
            if (!allowed.has(attribute.name.toLowerCase())) element.removeAttribute(attribute.name);
          });
          if (name === 'use') {
            const href = element.getAttribute('href');
            if (!href || !/^#icon-[a-z0-9-]+$/.test(href)) {
              element.remove();
              return;
            }
          }
          return;
        }
        const tag = mathml ? name.toUpperCase() : element.tagName;
        if (tag === 'OL') {
          const start = element.getAttribute('start');
          if (start !== null && !/^[+-]?\d+$/.test(start)) element.removeAttribute('start');
        } else if (tag !== 'A') {
          element.removeAttribute('start');
        }
        if (tag === 'A') {
          const href = element.getAttribute('href');
          if (href && !safeURL(href, true)) element.removeAttribute('href');
          else if (href) {
            root.VylkAssetView?.decorate(element);
            root.VylkNoteLinkView?.decorate(element);
          }
        }
        if (tag === 'IMG') {
          const src = element.getAttribute('src');
          if (!src || !safeURL(src)) {
            element.remove();
            return;
          }
          element.setAttribute('loading', 'lazy');
          element.setAttribute('decoding', 'async');
          root.VylkAssetView?.decorate(element);
          root.VylkAssetView?.caption(element);
          root.VylkRemoteImages?.decorate(element);
        }
        if (tag === 'INPUT' && element.getAttribute('type') !== 'checkbox') element.remove();
      });
    }

    const markdownRenderOptions = () =>
      root.VylkPreviewMarkdown.optionsFor(getMarked(), escapeHTML);

    return {linkifyWikiLinks, markdownRenderOptions, parseHTML, sanitize};
  }

  root.VylkPreviewContent = {create};
})(typeof window !== 'undefined' ? window : globalThis);
