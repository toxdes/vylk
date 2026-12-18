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
    const incrementalSafe = Boolean(blocks && safe);
    const result = {id, blocks: blocks || [], incrementalSafe};
    if (!incrementalSafe || source.length <= 250_000) {
      // List renderers can mutate task tokens. Re-lex containers and extension blocks.
      const reusable =
        incrementalSafe &&
        tokens.every(({type}) => ['space', 'paragraph', 'heading', 'hr'].includes(type));
      const html = reusable ? marked.parser(tokens, options) : marked.parse(source, options);
      if (htmlChunks.join('') !== html) {
        result.incrementalSafe = false;
        result.html = html;
      } else if (!incrementalSafe) result.htmlChunks = htmlChunks;
    }
    self.postMessage(result);
  } catch (error) {
    self.postMessage({id, error: error?.message || 'preview rendering failed'});
  }
});
