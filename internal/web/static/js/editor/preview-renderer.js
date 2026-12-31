(function (global) {
  'use strict';

  function create({
    cacheBlocks,
    contentPolicy,
    disconnectDecorations,
    document,
    dom,
    getGeneration,
    getPreviewBlocks,
    getSource,
    isVisible,
    resetPreviewModel,
    scheduleHighlight,
    setHighlightPending,
    window,
  }) {
    const preview = document.querySelector('#preview');
    let domHandle = null;
    let renderedSource = null;
    let drawnSource = null;
    let renderedMetadata = null;

    function cancelDOMRender() {
      if (domHandle !== null) {
        window.clearTimeout(domHandle);
        domHandle = null;
      }
      preview?.removeAttribute('aria-busy');
    }

    function renderProgressively(source, metadata, chunks = false) {
      const generation = getGeneration();
      const elements = chunks ? null : [];
      const items = chunks ? metadata.htmlChunks : metadata.blocks;
      let index = 0;
      disconnectDecorations();
      preview.replaceChildren();
      preview.setAttribute('aria-busy', 'true');
      resetPreviewModel();

      const process = () => {
        domHandle = null;
        if (generation !== getGeneration() || getSource() !== source || !isVisible()) {
          preview.removeAttribute('aria-busy');
          return;
        }
        const fragment = document.createDocumentFragment();
        const started = window.performance.now();
        let batchSize = 0;
        while (
          index < items.length &&
          batchSize < 48 &&
          (batchSize === 0 || window.performance.now() - started < 5)
        ) {
          batchSize++;
          const item = items[index++];
          if (chunks) {
            const chunk = contentPolicy.parseHTML(item);
            contentPolicy.sanitize(chunk);
            contentPolicy.linkifyWikiLinks(chunk);
            fragment.append(chunk);
            continue;
          }
          const element = dom.elementFromBlock(item);
          if (!element) {
            preview.removeAttribute('aria-busy');
            render(source, metadata.blocks.map((block) => block.html || '').join(''), {
              ...metadata,
              incrementalSafe: false,
            });
            return;
          }
          elements.push(element);
          fragment.append(element);
        }
        preview.append(fragment);
        if (index < items.length) {
          domHandle = window.setTimeout(process, 0);
          return;
        }
        preview.removeAttribute('aria-busy');
        renderedSource = drawnSource = source;
        renderedMetadata = chunks ? {...metadata, htmlChunks: null} : metadata;
        setHighlightPending(false);
        cacheBlocks(renderedMetadata, elements, {defer: true});
      };
      process();
    }

    function patchBlocks(metadata) {
      const previous = renderedMetadata;
      if (
        !previous?.incrementalSafe ||
        !metadata?.incrementalSafe ||
        previous.source !== renderedSource
      )
        return null;
      if (
        !previous.blocks?.every((block) => typeof block.html === 'string') ||
        !metadata.blocks?.every((block) => typeof block.html === 'string')
      )
        return null;

      const current = getPreviewBlocks().filter((element) => element?.isConnected);
      if (current.length !== previous.blocks.length) return null;
      let prefix = 0;
      while (
        prefix < current.length &&
        prefix < metadata.blocks.length &&
        previous.blocks[prefix].tagName === metadata.blocks[prefix].tagName &&
        previous.blocks[prefix].html === metadata.blocks[prefix].html
      )
        prefix++;
      let suffix = 0;
      while (
        suffix < current.length - prefix &&
        suffix < metadata.blocks.length - prefix &&
        previous.blocks[previous.blocks.length - suffix - 1].tagName ===
          metadata.blocks[metadata.blocks.length - suffix - 1].tagName &&
        previous.blocks[previous.blocks.length - suffix - 1].html ===
          metadata.blocks[metadata.blocks.length - suffix - 1].html
      )
        suffix++;

      const replacements = metadata.blocks
        .slice(prefix, metadata.blocks.length - suffix)
        .map(dom.elementFromBlock);
      if (replacements.some((element) => !element)) return null;
      const currentMiddle = current.slice(prefix, current.length - suffix);
      if (
        currentMiddle.length === replacements.length &&
        currentMiddle.every((element, index) => dom.canUpdateInPlace(element, replacements[index]))
      ) {
        currentMiddle.forEach((element, index) => {
          const replacement = replacements[index];
          if (['UL', 'OL'].includes(element.tagName)) dom.updateList(element, replacement);
          else dom.updateElement(element, replacement);
        });
        return current;
      }
      const anchor = suffix ? dom.topLevelElement(current[current.length - suffix]) : null;
      currentMiddle.forEach((element) => dom.topLevelElement(element).remove());
      const fragment = document.createDocumentFragment();
      replacements.forEach((element) => fragment.append(element));
      preview.insertBefore(fragment, anchor);
      return [
        ...current.slice(0, prefix),
        ...replacements,
        ...(suffix ? current.slice(current.length - suffix) : []),
      ];
    }

    function render(source, html, metadata = null) {
      if (!isVisible() || getSource() !== source) return;
      const patchedBlocks = patchBlocks(metadata);
      if (patchedBlocks === null && metadata?.htmlChunks?.length) {
        renderProgressively(source, metadata, true);
        return;
      }
      if (patchedBlocks === null && metadata?.incrementalSafe && metadata.blocks.length > 80) {
        renderProgressively(source, metadata);
        return;
      }
      cancelDOMRender();
      if (patchedBlocks === null) {
        disconnectDecorations();
        const fragment = contentPolicy.parseHTML(
          typeof html === 'string'
            ? html
            : metadata?.blocks?.map((block) => block.html || '').join('') || '',
        );
        contentPolicy.sanitize(fragment);
        contentPolicy.linkifyWikiLinks(fragment);
        preview.replaceChildren(fragment);
      }
      renderedSource = drawnSource = source;
      cacheBlocks(metadata, patchedBlocks, {defer: Boolean(metadata)});
      renderedMetadata = metadata?.source === source ? metadata : null;
      setHighlightPending(false);
      scheduleHighlight();
    }

    function invalidate({metadata = false} = {}) {
      renderedSource = null;
      if (metadata) renderedMetadata = null;
    }

    return {
      cancelDOMRender,
      invalidate,
      metadata: () => renderedMetadata,
      render,
      setMetadata: (metadata) => {
        renderedMetadata = metadata;
      },
      setState: (source, metadata) => {
        renderedSource = drawnSource = source;
        renderedMetadata = metadata;
      },
      source: () => renderedSource,
      // The text that what is on screen shows, also once the note has changed since.
      drawnSource: () => drawnSource,
    };
  }

  global.VylkPreviewRenderer = {create};
})(typeof window !== 'undefined' ? window : globalThis);
