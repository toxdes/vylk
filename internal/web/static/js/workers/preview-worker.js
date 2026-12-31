'use strict';

importScripts(
  '/vendor/marked.min.js',
  '/js/editor/zen-callout-types.js',
  '/js/editor/math-render.js',
  '/js/editor/preview-markdown.js',
  '/js/editor/interactive-preview.js',
);

function escapeHTML(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

self.addEventListener('message', (event) => {
  const id = event.data?.id;
  const source = typeof event.data?.source === 'string' ? event.data.source : '';
  try {
    const markdown = globalThis.VylkPreviewMarkdown;
    const options = markdown.optionsFor(marked, escapeHTML);
    const tokens = markdown.annotate(marked.lexer(source, options));
    const htmlChunks = [];
    let safe = true;
    const blocks = markdown.describe(
      source,
      marked,
      options,
      tokens,
      globalThis.VylkInteractive.listItemRanges,
      (token, tag) => {
        const list = [token];
        list.links = tokens.links;
        const html = marked.parser(list, options);
        if (html) htmlChunks.push(html);
        if (!tag && token.type !== 'space' && html.trim()) safe = false;
        return html;
      },
    );
    if (!blocks) {
      const html = marked.parse(source, options);
      self.postMessage({id, blocks: [], incrementalSafe: false, html});
      return;
    }
    if (safe) {
      self.postMessage({id, blocks, incrementalSafe: true});
      return;
    }
    // The chunks hold the same HTML.
    for (const block of blocks) delete block.html;
    self.postMessage({id, blocks, incrementalSafe: false, htmlChunks});
  } catch (error) {
    self.postMessage({id, error: error?.message || 'preview rendering failed'});
  }
});
