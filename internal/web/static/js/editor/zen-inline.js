(function (global) {
  'use strict';

  // A line on screen: its Markdown rendered, and where each visible character is in the source.

  const {isList, itemsOf} = global.VylkZenPlaces;
  const {controls, decorate, depthOf, generated, setDepth, structural} = global.VylkZenLine;

  const lines = new WeakMap();
  const classes = {
    strong: 'zen-md-strong',
    em: 'zen-md-em',
    del: 'zen-md-strike',
    codespan: 'zen-md-code',
    link: 'zen-md-link',
    underline: 'zen-md-underline',
    kbd: 'zen-md-kbd',
    mark: 'zen-md-mark',
    sub: 'zen-md-sub',
    sup: 'zen-md-sup',
  };
  const tags = {
    strong: 'strong',
    em: 'em',
    del: 's',
    codespan: 'code',
    link: 'a',
    underline: 'u',
    kbd: 'kbd',
    mark: 'mark',
    sub: 'sub',
    sup: 'sup',
  };
  // Marks that are written as a pair of tags, by the tag.
  const pairs = {u: 'underline', kbd: 'kbd', mark: 'mark', sub: 'sub', sup: 'sup'};
  const pairKinds = Object.values(pairs);
  // How each mark is written.
  const wrappers = {
    strong: ['**', '**'],
    em: ['*', '*'],
    del: ['~~', '~~'],
    codespan: ['`', '`'],
    ...Object.fromEntries(
      Object.entries(pairs).map(([tag, kind]) => [kind, [`<${tag}>`, `</${tag}>`]]),
    ),
  };
  const inlineSyntax = /[*_~`[\\<$]|:\/\/|www\./;
  const {SHOW_TEXT = 4, FILTER_ACCEPT = 1, FILTER_SKIP = 3} = global.NodeFilter || {};
  // Stands for a picture in a line's visible text, so that the caret, selections and
  // edits treat it as one character.
  const PICTURE = '\ufffc';
  // Stands for a file within text. The caret shows beside it, so it takes no room.
  const CHIP = '\u2060';

  // The same grammar as Preview's for what the editor renders within a line.
  function lexInline(source) {
    const {marked, VylkMath: math, VylkPreviewMarkdown: preview} = global;
    const tagged = source.includes('</');
    const formulas = source.includes('$');
    if (!tagged && !formulas) return marked.Lexer.lexInline(source);
    const extensions = {
      inline: [
        ...(tagged ? [preview.pairTokenizer] : []),
        ...(formulas ? [math.tokenizeInline] : []),
      ],
      startInline: formulas ? [math.startInline] : [],
    };
    return marked.Lexer.lexInline(source, {...marked.defaults, extensions});
  }

  // How much of a mark's source is its opening and its closing.
  function delimiters({type, raw, tag}) {
    if (type === 'pair') return [tag.length + 2, tag.length + 3];
    if (type === 'strong') return [2, 2];
    const size = ['codespan', 'del'].includes(type) ? raw.match(/^(`+|~+)/)[0].length : 1;
    return [size, size];
  }

  function tokenSpan(token, offset, state) {
    const link = token.type === 'link' ? state.linkStarts.get(offset) : null;
    const kind = token.type === 'pair' ? pairs[token.tag] : token.type;
    const className = classes[kind];
    if (!className || (kind === 'link' && !link?.safeHref)) return null;
    // Nothing would show of an empty pair.
    if (token.type === 'pair' && !token.tokens.length) return null;
    const [opening, closing] = delimiters(token);
    const end = offset + token.raw.length;
    const contentStart = link?.labelStart ?? offset + opening;
    const contentEnd = link?.labelEnd ?? end - closing;
    return {start: offset, end, contentStart, contentEnd, kind, link, className};
  }

  // Syntax lives only in the source. The DOM holds visible characters in real
  // block elements. `runs` maps visible text to its source, and
  // `syntax` maps skipped source ranges to the boundary that owns them.
  function createState(source, block) {
    return {
      source,
      block,
      spans: [],
      links: [],
      formulas: [],
      bodyStart: block.prefix.length,
      end: source.length,
      runs: [],
      after: block.prefix.length,
      syntax: [],
      visible: 0,
      text: '',
    };
  }

  // `runs` holds visible text as {visible, start, length, size}; `size` is the
  // source length of one character, above 1 only for an escape. `after` is the
  // source offset of the caret boundary behind the last run.
  function skip(state, from, to) {
    if (to <= from) return;
    state.after = to;
    state.syntax.push({from, to, visible: state.visible});
  }

  function runAt(state, visible) {
    const {runs} = state;
    let low = 0;
    let high = runs.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const run = runs[middle];
      if (visible < run.visible) high = middle - 1;
      else if (visible >= run.visible + run.length) low = middle + 1;
      else return run;
    }
    return null;
  }

  // The source offset of a visible caret boundary, or undefined past the end. In
  // a table row, the joint of two cells belongs to the earlier one.
  function boundary(state, visible) {
    if (state.cells?.length) {
      const cell = state.cells.find((entry) => visible <= entry.visibleEnd);
      return cell && boundary(cell.state, visible - cell.visibleStart);
    }
    if (visible === state.visible) return state.after;
    const run = runAt(state, visible);
    return run ? run.start + visible - run.visible : undefined;
  }

  // The source range of a visible character.
  function charAt(state, visible) {
    if (state.cells?.length) {
      const cell = state.cells.find((entry) => visible < entry.visibleEnd);
      return cell && charAt(cell.state, visible - cell.visibleStart);
    }
    const run = runAt(state, visible);
    if (!run) return undefined;
    const start = run.start + visible - run.visible;
    return {start, end: start + run.size};
  }

  const charsOf = (state) =>
    Array.from({length: state.visible}, (_, index) => charAt(state, index));

  // The visible boundary at a source offset. Hidden syntax has the one that owns it.
  function visibleAt(state, offset) {
    const hidden = state.syntax.find((run) => offset >= run.from && offset < run.to);
    if (hidden) return hidden.visible;
    if (state.cells?.length) {
      const cell = state.cells.findLast((entry) => entry.start <= offset);
      return cell ? cell.visibleStart + visibleAt(cell.state, offset) : 0;
    }
    if (offset >= state.after) return state.visible;
    let low = 0;
    let high = state.runs.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (state.runs[middle].start > offset) high = middle - 1;
      else low = middle + 1;
    }
    const run = state.runs[high];
    return run ? run.visible + Math.min(offset - run.start, run.length - 1) : 0;
  }

  // Hidden syntax after the visible text maps to the end of that text without
  // moving the caret past it, so edits stay inside the wrapper.
  function skipSyntax(state, from, to) {
    if (to > from) state.syntax.push({from, to, visible: state.visible});
  }

  function text(state, parent, raw, start) {
    if (!raw) return;
    if (parent) parent.append(document.createTextNode(raw));
    state.runs.push({visible: state.visible, start, length: raw.length, size: 1});
    state.after = start + raw.length;
    state.visible += raw.length;
    state.text += raw;
  }

  // One visible character that stands for `size` characters of source.
  function character(state, parent, value, start, size) {
    parent.append(document.createTextNode(value));
    state.runs.push({visible: state.visible, start, length: 1, size});
    state.visible++;
    state.text += value;
    state.after = start + size;
  }

  // A stray delimiter run immediately before a mark is a half-typed closer,
  // wherever it sits in the line: `**bold*` and `abc **bold*` both lex as
  // text + em. Keep them literal so no italic flash appears mid-paragraph.
  function partialCloser(tokens) {
    for (let index = 0; index < tokens.length - 1; index++)
      if (
        tokens[index].type === 'text' &&
        /[*_~]+$/.test(tokens[index].raw) &&
        ['em', 'strong', 'del'].includes(tokens[index + 1].type)
      )
        return true;
    return false;
  }

  function emitTokens(state, parent, tokens, offset, source, linkStarts) {
    for (const token of tokens) {
      // A cell needs a visible line break, and GFM has no other spelling for one. It is
      // one character, so the caret has a place on each side.
      if (token.type === 'html' && /^<br\s*\/?>$/i.test(token.raw)) {
        character(state, parent, '\n', offset, token.raw.length);
        offset += token.raw.length;
        continue;
      }
      // Preview leaves a comment out. Here it shows, so that an edit can't take it unseen.
      if (token.type === 'html' && /^<!--[^]*-->$/.test(token.raw)) {
        const comment = document.createElement('span');
        comment.className = 'zen-md-comment';
        text(state, comment, token.raw, offset);
        parent.append(comment);
        offset += token.raw.length;
        continue;
      }
      // A backslash escape shows only its character, e.g. a demoted `\- `.
      if (token.type === 'escape') {
        // The backslash belongs to it: no caret between them, and deleting the
        // character takes both.
        character(state, parent, token.raw.slice(1), offset, token.raw.length);
        offset += token.raw.length;
        continue;
      }
      if (token.type === 'image' && image(state, parent, token, offset)) {
        offset += token.raw.length;
        continue;
      }
      if (token.type === 'math') {
        formula(state, parent, token, offset);
        offset += token.raw.length;
        continue;
      }
      const span = tokenSpan(token, offset, {linkStarts});
      if (!span) {
        text(state, parent, token.raw, offset);
        offset += token.raw.length;
        continue;
      }
      const {contentStart, contentEnd, end, kind, link, className} = span;
      const entry = {
        start: offset,
        end,
        contentStart,
        contentEnd,
        kind,
        shown: false,
        link,
        className,
      };
      if (link && file(state, parent, token, entry)) {
        offset = end;
        continue;
      }
      state.spans.push(entry);
      skip(state, offset, contentStart);
      const content = document.createElement(tags[kind] || 'span');
      content.className = className;
      if (link) {
        content.href = link.safeHref;
        content.target = '_blank';
        content.rel = 'noopener noreferrer';
        global.VylkAssetView?.decorate(content, plainText(token));
        global.VylkNoteLinkView?.decorate(content);
      }
      if (token.tokens) emitTokens(state, content, token.tokens, contentStart, source, linkStarts);
      else text(state, content, source.slice(contentStart, contentEnd), contentStart);
      parent.append(content);
      skip(state, contentEnd, end);
      offset = end;
    }
  }

  // The frame that shows a picture or a file, with where its Markdown sits in the line. Text
  // typed after it goes on at `body`.
  function objectFrame(className, start, end, body) {
    const frame = document.createElement('span');
    frame.className = className;
    frame.contentEditable = 'false';
    Object.assign(frame.dataset, {zenStart: start, zenEnd: end, zenBody: body});
    return frame;
  }

  const plainText = ({tokens, text: own}) =>
    tokens?.length ? tokens.map(plainText).join('') : (own ?? '');

  // A link shown by its file's name is one object, as a picture is: the name belongs to the
  // file, so the caret can't enter it. Other words that link to a file are ordinary text.
  function file(state, target, token, {start, end, contentStart, link}) {
    const view = global.VylkAssetView;
    const label = plainText(token);
    const alone = state.alone === token;
    if (!view?.showsName(link.safeHref, label, alone) || /!\[/.test(token.raw)) return false;
    const frame = objectFrame(`zen-image zen-file${alone ? '' : ' is-chip'}`, start, end, end);
    const content = document.createElement('a');
    content.className = 'zen-md-link';
    content.href = link.safeHref;
    content.draggable = false;
    const name = document.createElement('span');
    name.className = 'asset-file-name';
    content.append(name);
    content.classList.toggle('is-row', alone);
    view.decorate(content, label);
    frame.append(content);
    const place = document.createElement('span');
    place.className = alone ? 'zen-image-place' : 'zen-file-place';
    place.setAttribute('aria-hidden', 'true');
    if (!alone) target.append(caretAnchor());
    character(state, place, alone ? PICTURE : CHIP, start, end - start);
    target.append(frame, place);
    link.object = true;
    state.spans.push({
      start,
      end,
      contentStart,
      contentEnd: contentStart,
      kind: 'image',
      file: true,
      shown: false,
      link: null,
      className: '',
    });
    return true;
  }

  // A formula's source is ordinary text of the line. The rendered formula covers it until
  // the caret touches it. Its shadow root keeps its own text out of the line's.
  function formula(state, target, token, offset) {
    const element = document.createElement('span');
    element.className = 'zen-md-math';
    const view = document.createElement('zen-formula');
    view.contentEditable = 'false';
    view.dataset.tex = token.text;
    const source = document.createElement('span');
    source.className = 'zen-math-inline-source';
    source.setAttribute('spellcheck', 'false');
    text(state, source, token.raw, offset);
    element.append(view, source);
    target.append(element);
    const end = offset + token.raw.length;
    state.formulas.push({
      kind: 'math',
      start: offset,
      contentStart: offset + 1,
      contentEnd: end - 1,
      end,
    });
  }

  // The alt text of `![alt](src)`, as offsets into the token's raw source.
  function imageLabel(raw) {
    if (!raw.startsWith('![')) return null;
    for (let index = 2; index < raw.length - 1; index++) {
      if (raw[index] === '\\') index++;
      else if (raw[index] === ']') return raw[index + 1] === '(' ? {start: 2, end: index} : null;
    }
    return null;
  }

  // An image shows in a non-editable frame, which holds no text of its own; one hidden
  // character beside it is its place in the text. Its caption, if any, follows and is
  // edited in place.
  function image(state, target, token, offset) {
    const label = imageLabel(token.raw);
    const url = global.VylkMarkdownLinks?.safeHref?.(token.href) ?? null;
    if (!label || !url || /^(mailto|tel):/i.test(url)) return false;
    const caption = global.VylkAssetLinks.captionOf(token.raw.slice(label.start, label.end));
    const end = offset + token.raw.length;
    // Text after the picture goes on in its caption, or past the image.
    const body = caption ? offset + label.start : end;
    const frame = objectFrame('asset-frame zen-image', offset, end, body);
    const img = document.createElement('img');
    img.alt = token.text || '';
    // These come first: a picture Chromium has shown before loads as soon as it has an address.
    img.loading = 'lazy';
    img.decoding = 'async';
    img.setAttribute('src', url);
    img.draggable = false;
    frame.append(img);
    global.VylkAssetView?.decorate(img);
    global.VylkRemoteImages?.decorate(img);
    // The browser draws this text for a picture that does not load, which else has no size.
    if (!global.VylkAssetLinks.assetIDFromURL(url)) img.alt ||= 'Image';
    const place = document.createElement('span');
    place.className = 'zen-image-place';
    place.setAttribute('aria-hidden', 'true');
    character(state, place, PICTURE, offset, token.raw.length);
    target.append(frame, place);
    state.spans.push({
      start: offset,
      end,
      contentStart: offset + label.start,
      contentEnd: offset + (caption ? label.end : label.start),
      kind: 'image',
      shown: false,
      link: null,
      className: '',
    });
    if (!caption) return true;
    const alt = document.createElement('span');
    alt.className = 'zen-md-image-alt';
    for (const part of token.raw
      .slice(label.start, label.end)
      .matchAll(/\\[\\[\]]|(?:[^\\]|\\(?![\\[\]]))+/g)) {
      const start = offset + label.start + part.index;
      if (/^\\[\\[\]]$/.test(part[0])) character(state, alt, part[0][1], start, 2);
      else text(state, alt, part[0], start);
    }
    target.append(alt);
    skip(state, offset + label.end, end);
    return true;
  }

  // An empty line holds a zero-width character so the native caret lives in a
  // text node and takes the text line's box. At an element offset before the
  // `<br>`, Chrome puts the caret on the next line box instead.
  function caretAnchor() {
    const anchor = document.createElement('span');
    anchor.dataset.zenCaret = '';
    anchor.setAttribute('aria-hidden', 'true');
    anchor.textContent = '\u200b';
    return anchor;
  }

  function appendCaretAnchor(element) {
    element.append(caretAnchor(), document.createElement('br'));
  }

  // The DOM place of a visible position in the text nodes that `own` accepts, or null.
  // No caret shows right after a picture or a line break, so the text that follows one
  // takes it.
  function textPoint(element, visible, own) {
    let remaining = visible;
    let place = null;
    const walker = document.createTreeWalker(element, SHOW_TEXT, {
      acceptNode: (node) => (own(node) ? FILTER_ACCEPT : FILTER_SKIP),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const {data} = node;
      // The caret's place before a file is no text.
      if (data === '\u200b' && remaining) continue;
      if (remaining === data.length && (data === PICTURE || data === '\n'))
        place = {node, offset: remaining};
      else if (remaining <= data.length) return {node, offset: remaining};
      remaining -= data.length;
    }
    return place;
  }

  // Rebuilds a line's visible content. The element is created by `build` with
  // the semantic tag for the block, so the DOM holds real block nodes.
  function render(element, source, {block}) {
    decorate(element, block);
    element.replaceChildren();
    if (block.type === 'table') {
      const state = global.VylkZenTable.renderRow(element, source, block);
      lines.set(element, state);
      return state;
    }
    const state = createState(source, block);
    lines.set(element, state);
    element.append(...controls(block));
    if (structural.has(block.type)) {
      skip(state, 0, source.length);
      return state;
    }
    const suffix = block.suffix?.length || 0;
    const start = block.prefix.length + (block.inner?.prefix.length || 0);
    state.bodyStart = start;
    state.end = Math.max(start, source.length - suffix);
    if (start) skip(state, 0, start);
    // In a list a file stays a chip beside its marker.
    state.rows = element.matches('p, span[data-zen-line]') && !itemsOf(block).length;
    if (!renderBody(element, source, state, start, state.end)) appendCaretAnchor(element);
    if (suffix) skipSyntax(state, state.end, source.length);
    return state;
  }

  // Fills an element with the inline Markdown in `source[start, end]`. Returns
  // false when the range is empty, so the caller can add a caret placeholder.
  function renderBody(element, source, state, start, end) {
    const body = source.slice(start, Math.max(start, end));
    if (!body) return false;
    if (state.block.type === 'code' || state.block.type === 'math') {
      text(state, element, body, start);
      return true;
    }
    const tokens = inlineSyntax.test(body) ? lexInline(body) : null;
    if (!tokens || partialCloser(tokens)) {
      text(state, element, body, start);
      return true;
    }
    const shown = tokens.filter((token) => token.type !== 'text' || token.raw.trim());
    if (state.rows && shown.length === 1) [state.alone] = shown;
    const ranges = global.VylkMarkdownLinks.ranges(body, tokens);
    state.links = ranges
      .filter((link) => body.slice(link.labelStart, link.labelEnd).trim())
      .map((link) => ({
        ...link,
        start: start + link.start,
        end: start + link.end,
        labelStart: start + link.labelStart,
        labelEnd: start + link.labelEnd,
      }));
    emitTokens(
      state,
      element,
      tokens,
      start,
      source,
      new Map(state.links.map((link) => [link.start, link])),
    );
    // A break at the end draws no line of its own for the caret.
    if (state.text.endsWith('\n')) element.append(caretAnchor());
    return true;
  }

  // `build` creates only the line's own editable element. Containers that
  // group consecutive lines are assembled by `groupLines`. A continuation is a
  // line break inside its owner, and a list item inside a quote is an <li>.
  // With `previous`, the line is rendered off-screen and `previous` is
  // patched to match, keeping what grouping attached to it. Inserting nodes
  // makes the browser restyle the document, so unchanged nodes are kept.
  function build(source, block, previous = null) {
    const previousState = previous && lines.get(previous);
    const prior = previousState?.block;
    if (prior?.type === 'table' && block.type === 'table') {
      const state = global.VylkZenTable.patchRow(previous, source, block, previousState);
      if (state) {
        lines.set(previous, state);
        return {element: previous, state};
      }
    }
    if (
      prior?.type === 'paragraph' &&
      block.type === 'paragraph' &&
      !prior.details &&
      !block.details &&
      !prior.callout &&
      !block.callout &&
      !prior.prefix &&
      !block.prefix &&
      previous.childNodes.length === 1 &&
      previous.firstChild.nodeType === 3 &&
      source &&
      !inlineSyntax.test(source)
    ) {
      const state = createState(source, block);
      text(state, null, source, 0);
      previous.firstChild.data = source;
      setDepth(previous, depthOf(block));
      lines.set(previous, state);
      return {element: previous, state};
    }
    const continues = block.type === 'continuation' || block.inner?.type === 'continuation';
    const tag = continues
      ? 'span'
      : block.type === 'code'
        ? 'div'
        : isList(block.inner?.type)
          ? 'li'
          : block.type === 'quote'
            ? block.inner?.tag || 'p'
            : block.tag;
    const element = document.createElement(tag);
    const state = render(element, source, {block});
    if (continues) element.prepend(document.createElement('br'));
    if (block.type === 'table') return {element, state};
    if (!previous) return {element, state};
    // Only a list item holds a nested list.
    const kept = isList((block.inner || block).type) ? generated : '[data-zen-line]';
    const attached = [...previous.children].filter((child) => child.matches(kept));
    if (previous.localName !== tag) {
      element.append(...attached);
      return {element, state};
    }
    if (previous.classList.contains('is-active')) element.classList.add('is-active');
    morph(previous, element, attached);
    lines.set(previous, state);
    return {element: previous, state};
  }

  function morph(node, next, kept = []) {
    if (node.nodeType !== 1) {
      if (node.data !== next.data) node.data = next.data;
      return;
    }
    // A player holds state its markup does not show, so it is kept or swapped whole.
    if ([node, next].some((element) => element.classList.contains('media-player'))) {
      global.VylkMediaPlayer.settle(node, next);
      return;
    }
    for (const name of node.getAttributeNames())
      if (!next.hasAttribute(name)) node.removeAttribute(name);
    for (const name of next.getAttributeNames())
      if (node.getAttribute(name) === next.getAttribute(name)) continue;
      // The style policy blocks a style attribute set as markup, not through the CSSOM.
      else if (name === 'style') node.style.cssText = next.style.cssText;
      else node.setAttribute(name, next.getAttribute(name));
    if (node.localName === 'input') node.checked = next.checked;
    const own = [...node.childNodes].filter((child) => !kept.includes(child));
    const fresh = [...next.childNodes];
    if (
      own.length === fresh.length &&
      own.every((child, i) => child.nodeName === fresh[i].nodeName)
    ) {
      own.forEach((child, i) => morph(child, fresh[i]));
      return;
    }
    for (const child of own) child.remove();
    const fragment = document.createDocumentFragment();
    fragment.append(...fresh);
    node.insertBefore(fragment, kept[0] || null);
  }
  function state(element) {
    return lines.get(element) || null;
  }

  function spans(element) {
    return lines.get(element)?.spans || [];
  }

  function links(element) {
    return lines.get(element)?.links || [];
  }

  function visibleFromSource(element, offset) {
    const entry = state(element);
    if (!entry) return 0;
    return Math.min(visibleAt(entry, offset), entry.visible);
  }

  function sourceFromVisible(element, visible) {
    const entry = state(element);
    if (!entry) return 0;
    return boundary(entry, Math.max(0, Math.min(entry.visible, visible))) ?? entry.source.length;
  }

  function charRange(element, visible) {
    const entry = state(element);
    return (entry && charAt(entry, visible)) || null;
  }

  function visibleLength(element) {
    return state(element)?.visible || 0;
  }

  // The line's own visible text, without nested lines or lists.
  function visibleText(element) {
    return state(element)?.text || '';
  }

  // The element matching `selector` at or around a DOM node, text nodes included.
  function closest(node, selector) {
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(selector) ?? null;
  }

  // Both ends of the place after a file within text show after the file.
  function besideFile(node, offset) {
    const place = closest(node, '.zen-file-place');
    return place ? [place, 1] : [node, offset];
  }

  global.VylkZenInline = {
    CHIP,
    appendCaretAnchor,
    besideFile,
    boundary,
    build,
    charAt,
    charRange,
    charsOf,
    closest,
    createState,
    lexInline,
    links,
    pairKinds,
    render,
    renderBody,
    skip,
    sourceFromVisible,
    spans,
    state,
    textPoint,
    tokenSpan,
    visibleFromSource,
    visibleLength,
    visibleText,
    wrappers,
  };
})(typeof window !== 'undefined' ? window : globalThis);
