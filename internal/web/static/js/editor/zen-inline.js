(function (global) {
  'use strict';

  const lines = new WeakMap();
  const classes = {
    strong: 'zen-md-strong',
    em: 'zen-md-em',
    del: 'zen-md-strike',
    codespan: 'zen-md-code',
    link: 'zen-md-link',
  };
  const tags = {
    strong: 'strong',
    em: 'em',
    del: 's',
    codespan: 'code',
    link: 'a',
  };
  const inlineSyntax = /[*_~`[\\<$]|:\/\/|www\./;
  const {SHOW_TEXT = 4, FILTER_ACCEPT = 1, FILTER_SKIP = 3} = global.NodeFilter || {};
  const listTypes = ['bullet', 'ordered', 'todo'];
  // Stands for a picture in a line's visible text, so that the caret, selections and
  // edits treat it as one character.
  const PICTURE = '\ufffc';

  // The same grammar as Preview's for what the editor renders within a line.
  function lexInline(source) {
    const {marked, VylkMath: math} = global;
    if (!source.includes('$')) return marked.Lexer.lexInline(source);
    const extensions = {inline: [math.tokenizeInline], startInline: [math.startInline]};
    return marked.Lexer.lexInline(source, {...marked.defaults, extensions});
  }

  function tokenSpan(token, offset, state) {
    const link = token.type === 'link' ? state.linkStarts.get(offset) : null;
    const className = classes[token.type];
    if (!className || (token.type === 'link' && !link?.safeHref)) return null;
    const delimiter =
      token.type === 'codespan'
        ? token.raw.match(/^`+/)[0].length
        : token.type === 'strong'
          ? 2
          : token.type === 'del'
            ? token.raw.match(/^~+/)[0].length
            : 1;
    const end = offset + token.raw.length;
    const contentStart = link?.labelStart ?? offset + delimiter;
    const contentEnd = link?.labelEnd ?? end - delimiter;
    return {start: offset, end, contentStart, contentEnd, kind: token.type, link, className};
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
    let underline = null;
    for (const token of tokens) {
      if (token.type === 'html' && /^<\/?u>$/i.test(token.raw)) {
        const end = offset + token.raw.length;
        if (!token.raw.startsWith('</')) {
          const element = document.createElement('u');
          element.className = 'zen-md-underline';
          parent.append(element);
          underline = {element, start: offset, contentStart: end, at: state.spans.length};
        } else if (underline) {
          const {start, contentStart, at} = underline;
          // Spans are listed outermost first.
          state.spans.splice(at, 0, {
            start,
            end,
            contentStart,
            contentEnd: offset,
            kind: 'underline',
            shown: false,
          });
          underline = null;
        }
        skip(state, offset, end);
        offset = end;
        continue;
      }
      const target = underline?.element || parent;
      // `<br>` is the only raw HTML the editor renders: a cell needs a visible
      // line break and GFM has no other spelling for one. It is one character, so the
      // caret has a place on each side.
      if (token.type === 'html' && /^<br\s*\/?>$/i.test(token.raw)) {
        character(state, target, '\n', offset, token.raw.length);
        offset += token.raw.length;
        continue;
      }
      // A backslash escape shows only its character, e.g. a demoted `\- `.
      if (token.type === 'escape') {
        // The backslash belongs to it: no caret between them, and deleting the
        // character takes both.
        character(state, target, token.raw.slice(1), offset, token.raw.length);
        offset += token.raw.length;
        continue;
      }
      if (token.type === 'image' && image(state, target, token, offset)) {
        offset += token.raw.length;
        continue;
      }
      if (token.type === 'math') {
        formula(state, target, token, offset);
        offset += token.raw.length;
        continue;
      }
      const span = tokenSpan(token, offset, {linkStarts});
      if (!span) {
        text(state, target, token.raw, offset);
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
      state.spans.push(entry);
      skip(state, offset, contentStart);
      const content = document.createElement(tags[kind] || 'span');
      content.className = className;
      if (link) {
        content.href = link.safeHref;
        content.target = '_blank';
        content.rel = 'noopener noreferrer';
        global.VylkAssetView?.decorate(content);
        global.VylkNoteLinkView?.decorate(content);
        if (content.matches('.asset-file')) content.setAttribute('spellcheck', 'false');
      }
      if (token.tokens) emitTokens(state, content, token.tokens, contentStart, source, linkStarts);
      else text(state, content, source.slice(contentStart, contentEnd), contentStart);
      target.append(content);
      skip(state, contentEnd, end);
      offset = end;
    }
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
    const frame = document.createElement('span');
    frame.className = 'asset-frame zen-image';
    frame.contentEditable = 'false';
    // Where `![alt](src)` sits in the line, so the image can be selected and removed.
    frame.dataset.zenStart = String(offset);
    frame.dataset.zenEnd = String(end);
    // Where text after the picture goes on: in its caption, or past the image.
    frame.dataset.zenBody = String(caption ? offset + label.start : end);
    const img = document.createElement('img');
    img.alt = token.text || '';
    img.setAttribute('src', url);
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    frame.append(img);
    global.VylkAssetView?.decorate(img);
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
      if (remaining === data.length && (data === PICTURE || data === '\n'))
        place = {node, offset: remaining};
      else if (remaining <= data.length) return {node, offset: remaining};
      remaining -= data.length;
    }
    return place;
  }

  // A non-editable icon button inside a line.
  function iconButton(className, label, icon, data = {}, attributes = {}) {
    const button = document.createElement('button');
    Object.assign(button, {type: 'button', className, contentEditable: 'false', title: label});
    Object.assign(button.dataset, data);
    for (const [name, value] of Object.entries({'aria-label': label, ...attributes}))
      button.setAttribute(name, value);
    button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${icon}"></use></svg>`;
    return button;
  }

  // Rebuilds a line's visible content. The element is created by `build` with
  // the semantic tag for the block, so the DOM holds real block nodes.
  function render(element, source, {block}) {
    element.className = `zen-editor-line zen-block-${block.type}`;
    element.setAttribute('data-zen-line', '');
    // A list item inside a quote is an <li>; `groupLines` puts it in a list.
    const item = block.inner || block;
    const {level} = item;
    if (level) element.classList.add('zen-block-heading', `zen-md-h${level}`);
    // In a list item these are set in to its text. Its own lines are in its box.
    if (['paragraph', 'heading', 'divider', 'details-summary'].includes(item.type))
      setDepth(element, depthOf(block));
    if (block.type === 'code') {
      element.classList.add('zen-code-line');
      if (block.opener) {
        element.classList.add('zen-code-first');
        element.dataset.language = block.language;
      }
      if (block.closer) element.classList.add('zen-code-last');
    }
    if (block.details) {
      const {depth, hidden, firstBody} = block.details;
      // Ordinary notes have no section state; leave their lines byte-identical
      // to a render without the collapsible block.
      if (depth) {
        element.dataset.detailsDepth = String(depth);
        element.style.setProperty('--zen-details-depth', String(depth));
      }
      if (hidden) element.classList.add('zen-details-hidden');
      if (firstBody) element.dataset.detailsBodyStart = '';
    }
    if (item.type === 'todo') {
      element.dataset.type = 'todo_item';
      element.dataset.done = String(item.checked);
    }
    if (listTypes.includes(item.type)) element.dataset.indent = item.indent || 0;
    element.replaceChildren();
    if (block.type === 'table') {
      const state = global.VylkZenTable.renderRow(element, source, block);
      lines.set(element, state);
      return state;
    }
    const state = createState(source, block);
    lines.set(element, state);
    // The opener row holds the rendered formula; the source lines follow it.
    // It is structural: the caret maps to the first source line.
    if (block.type === 'math-open') {
      const preview = document.createElement('div');
      preview.className = 'zen-math-preview';
      preview.contentEditable = 'false';
      preview.setAttribute('data-zen-math-preview', '');
      preview.setAttribute('aria-busy', 'true');
      element.append(preview);
      skip(state, 0, source.length);
      return state;
    }
    if (block.type === 'math-close') {
      element.setAttribute('aria-hidden', 'true');
      skip(state, 0, source.length);
      return state;
    }
    if (block.type === 'math') element.dataset.mathEmpty = String(!block.body);
    if (item.type === 'todo') {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'zen-todo-checkbox';
      checkbox.checked = item.checked;
      checkbox.tabIndex = -1;
      checkbox.contentEditable = 'false';
      checkbox.setAttribute('aria-label', 'Toggle task');
      // The label carries the touch hit area; a tap anywhere in it toggles.
      const hit = document.createElement('label');
      hit.className = 'zen-todo-hit';
      hit.contentEditable = 'false';
      hit.append(checkbox);
      element.append(hit);
    }
    if (block.type === 'divider') {
      const hr = document.createElement('hr');
      hr.contentEditable = 'false';
      element.append(hr, document.createElement('br'));
      skip(state, 0, source.length);
      return state;
    }
    // Structural tags own no visible row and no caret stop.
    if (block.type === 'details-open' || block.type === 'details-close') {
      skip(state, 0, source.length);
      return state;
    }
    if (block.type === 'callout') {
      const type = global.VylkZenDocument.calloutType(block.callout?.kind) || {
        label: 'Note',
        icon: 'info-circle',
      };
      const picker = iconButton(
        'zen-callout-picker',
        `Callout type: ${type.label}`,
        type.icon,
        {zenCalloutPicker: ''},
        {'aria-haspopup': 'menu', 'aria-expanded': 'false'},
      );
      picker.title = 'Change callout type';
      picker.insertAdjacentHTML('beforeend', `<span>${type.label}</span>`);
      element.append(picker);
      skip(state, 0, source.length);
      return state;
    }
    if (block.type === 'details-summary') {
      const label = block.open ? 'Collapse section' : 'Expand section';
      element.append(
        iconButton(
          'zen-details-toggle',
          label,
          'chevron-right',
          {zenDetailsToggle: ''},
          {
            'aria-expanded': String(block.open),
          },
        ),
      );
      element.dataset.empty = String(!block.body);
      element.dataset.open = String(block.open);
    }
    const suffix = block.suffix?.length || 0;
    const end = source.length - suffix;
    const start = block.prefix.length + (block.inner?.prefix.length || 0);
    state.bodyStart = start;
    state.end = Math.max(start, end);
    if (start) skip(state, 0, start);
    if (!renderBody(element, source, state, start, state.end)) appendCaretAnchor(element);
    for (const link of element.querySelectorAll('a.asset-file')) global.VylkAssetView.layOut(link);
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
        : listTypes.includes(block.inner?.type)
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
    const kept = listTypes.includes((block.inner || block).type) ? generated : '[data-zen-line]';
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

  const generated = '[data-zen-line], .zen-list-nested';

  // Makes the children of `parent` from index `from` equal `desired`. Nodes
  // already in place stay: inserting a node makes the browser restyle the
  // document, which is slow in long notes.
  function reconcile(parent, desired, from = 0) {
    const keep = new Set(desired);
    for (const child of [...parent.childNodes].slice(from)) if (!keep.has(child)) child.remove();
    desired.forEach((node, index) => {
      const current = parent.childNodes[from + index];
      if (current !== node) parent.insertBefore(node, current || null);
    });
  }

  // Reuses the container the run's first line is already in, if it fits. After
  // an outdent that container still holds the item the list now nests in, and a
  // node cannot go inside itself. Attributes are written only when they change:
  // a write restyles the node.
  function container(tag, className, first, used, owner = null) {
    const current = first.parentNode;
    const fits =
      current?.localName === tag &&
      current.className === className &&
      !used.has(current) &&
      !(owner && current.contains(owner));
    const element = fits ? current : document.createElement(tag);
    if (!fits) element.className = className;
    used.add(element);
    return element;
  }

  function setData(element, name, value) {
    if (element.dataset[name] !== value) element.dataset[name] = value;
  }

  // Sets a box in as deep as the list item it belongs to.
  function setDepth(box, depth) {
    if (depth) box.style.setProperty('--zen-list-depth', depth);
    else if (box.hasAttribute('style')) {
      box.style.removeProperty('--zen-list-depth');
      if (!box.style.cssText) box.removeAttribute('style');
    }
  }

  // How many items of its innermost quote, or of the quote `quotes` deep, a line is in.
  const depthOf = ({levels}, quotes = levels.length - 1) => levels[quotes].length;

  const listStart = (prefix) => Number.parseInt(prefix, 10) || 1;

  function listContainer(type, block, nested, first, used, owner = null) {
    const list = container(
      type === 'ordered' ? 'ol' : 'ul',
      `zen-list zen-list-${type}${nested ? ' zen-list-nested' : ''}`,
      first,
      used,
      owner,
    );
    setData(list, 'indent', String(block.indent || 0));
    // After a blank line a nested item starts a box of its own, set in as deep.
    setDepth(list, nested ? 0 : block.indent);
    if (type === 'ordered') {
      const start = listStart(block.prefix);
      if (start === 1) list.removeAttribute('start');
      else if (list.start !== start) list.start = start;
    }
    if (type === 'todo') setData(list, 'type', 'todo_list');
    return list;
  }

  // Groups line elements into list, quote and code containers and returns
  // the top-level boxes. A continuation joins the element of the line it
  // continues; a deeper list item nests in the item before it. Existing
  // containers are reused and only misplaced nodes move.
  function groupLines(allLines) {
    const sameQuote = (a, b, level) =>
      a.callout?.anchor === b.callout?.anchor && global.VylkZenDocument.sameItems(a, b, level);
    const boxes = [];
    const boxLines = [];
    const pushBox = (node, line) => {
      boxes.push(node);
      boxLines.push(line);
    };
    const used = new Set();
    const children = new Map();
    const tails = new Map();
    const tail = (owner) => {
      if (!tails.has(owner)) tails.set(owner, []);
      return tails.get(owner);
    };
    const continues = (line) =>
      line.block.type === 'continuation' || line.block.inner?.type === 'continuation';
    const attach = (owner, cursor) => {
      tail(owner);
      while (cursor < allLines.length && continues(allLines[cursor])) {
        tails.get(owner).push(allLines[cursor].element);
        cursor++;
      }
      return cursor;
    };
    // The list block of a line: its own block, or a quoted item's inner one.
    const itemOf = (line, quoted) =>
      quoted
        ? listTypes.includes(line.block.inner?.type) && line.block.inner
        : listTypes.includes(line.block.type) && line.block;
    // As in Markdown, bullets and to-dos share a list and numbered items start
    // their own; a deeper item of either family nests in the item before it.
    const family = (type) => (type === 'ordered' ? 'ordered' : 'unordered');
    // Groups the run of items from `index` into one list.
    const list = (index, quoted) => {
      const first = allLines[index];
      const {type, indent = 0} = itemOf(first, quoted);
      const root = listContainer(type, itemOf(first, quoted), false, first.element, used);
      children.set(root, []);
      const stack = [{indent, list: root, family: family(type), owner: null}];
      const nest = (block, element, owner) => {
        const nested = listContainer(block.type, block, true, element, used, owner);
        clearDetails(nested);
        children.set(nested, []);
        tail(owner).push(nested);
        stack.push({indent: block.indent || 0, list: nested, family: family(block.type), owner});
      };
      let previousItem = null;
      let cursor = index;
      while (cursor < allLines.length) {
        const item = allLines[cursor];
        const block = itemOf(item, quoted);
        if (!block || item.block.quotes !== first.block.quotes) break;
        if (quoted && !sameQuote(item.block, first.block, first.block.quotes)) break;
        const depth = block.indent || 0;
        // An item further out than the first starts a list of its own.
        if (depth < indent) break;
        while (stack.length > 1 && stack.at(-1).indent > depth) stack.pop();
        const top = stack.at(-1);
        if (depth > top.indent && previousItem) nest(block, item.element, previousItem);
        else if (top.family !== family(block.type)) {
          if (!top.owner) break;
          stack.pop();
          nest(block, item.element, top.owner);
        }
        children.get(stack.at(-1).list).push(item.element);
        previousItem = item.element;
        cursor = attach(item.element, cursor + 1);
      }
      return {root, cursor};
    };
    // A code fence keeps one pre; a fence inside a callout stays in that callout.
    const codeGroup = (index) => {
      const first = allLines[index];
      const anchor = first.block.callout?.anchor ?? null;
      const root = container('pre', 'zen-code-group', first.element, used);
      setDepth(root, depthOf(first.block));
      const members = [];
      children.set(root, members);
      let cursor = index;
      while (cursor < allLines.length) {
        const block = allLines[cursor].block;
        if (block.type !== 'code' || (block.callout?.anchor ?? null) !== anchor) break;
        if (block.opener && cursor > index) break;
        members.push(allLines[cursor].element);
        cursor++;
      }
      return {root, cursor};
    };
    const mathGroup = (index) => {
      const first = allLines[index];
      const anchor = first.block.math.anchor;
      const root = container('div', 'zen-math', first.element, used);
      setDepth(root, depthOf(first.block));
      const members = [];
      children.set(root, members);
      let cursor = index;
      while (cursor < allLines.length && allLines[cursor].block.math?.anchor === anchor) {
        members.push(allLines[cursor].element);
        cursor++;
      }
      return {root, cursor};
    };
    const tableGroup = (index) => {
      const run = global.VylkZenTable.group(allLines, index, used);
      children.set(run.body, run.members);
      return run;
    };
    // A quote or callout with its lists, code, formulas and the quotes in it.
    const quoteGroup = (index, level = 1) => {
      const first = allLines[index];
      const callout = level === 1 && first.block.type === 'callout' ? first.block.callout : null;
      const kind = level > 1 ? ' zen-quote-nested' : callout ? ' zen-callout' : '';
      const className = `zen-quote-group${kind}`;
      // The group may hold its first line in a list or a quote of its own.
      let held = first.element;
      while (held.parentNode && held.parentNode.className !== className) held = held.parentNode;
      const anchor = held.parentNode ? held : first.element;
      const root = container('blockquote', className, anchor, used);
      setDepth(root, depthOf(first.block, level - 1));
      const members = [];
      children.set(root, members);
      const member = ({block}) =>
        (block.quotes || 0) >= level && sameQuote(block, first.block, level);
      let cursor = index;
      while (cursor < allLines.length && (cursor === index || member(allLines[cursor]))) {
        const {block, element} = allLines[cursor];
        let run = null;
        if (block.quotes > level) run = quoteGroup(cursor, level + 1);
        else if (block.type === 'code') run = codeGroup(cursor);
        else if (block.type === 'math-open') run = mathGroup(cursor);
        else if (block.type === 'table') run = tableGroup(cursor);
        else if (itemOf(allLines[cursor], true)) run = list(cursor, true);
        if (run) clearDetails(run.root);
        members.push(run ? run.root : element);
        cursor = run ? run.cursor : attach(element, cursor + 1);
      }
      return {root, cursor};
    };
    let index = 0;
    while (index < allLines.length) {
      const line = allLines[index];
      const type = line.block.type;
      if (continues(line)) {
        pushBox(line.element, line);
        index++;
        continue;
      }
      if (listTypes.includes(type)) {
        const {root, cursor} = list(index, false);
        pushBox(root, line);
        index = cursor;
        continue;
      }
      if (type === 'table' && !line.block.quotes) {
        const run = tableGroup(index);
        pushBox(run.root, line);
        index = run.cursor;
        continue;
      }
      if (line.block.quotes || type === 'callout') {
        const {root, cursor} = quoteGroup(index);
        pushBox(root, line);
        index = cursor;
        continue;
      }
      if (type === 'math-open') {
        const {root, cursor} = mathGroup(index);
        pushBox(root, line);
        index = cursor;
        continue;
      }
      if (type === 'code') {
        const {root, cursor} = codeGroup(index);
        pushBox(root, line);
        index = cursor;
        continue;
      }
      pushBox(line.element, line);
      index = attach(line.element, index + 1);
    }
    for (const [owner, desired] of tails) {
      const own = [...owner.childNodes].findIndex((child) => child.matches?.(generated));
      reconcile(owner, desired, own < 0 ? owner.childNodes.length : own);
    }
    for (const [group, desired] of children) reconcile(group, desired);
    boxes.forEach((box, position) => applyDetails(box, boxLines[position]));
    return boxes;
  }

  // Regroups lines `from` to `to` of `root` with the boxes they can merge
  // with. Grouping before `from` is unchanged, so it starts at the box of line
  // `from - 1`. It ends before the first later line that started a box and
  // still does: from there on the lines and their grouping are unchanged.
  function regroup(root, allLines, from, to) {
    const box = (line) => {
      let node = line?.element || null;
      while (node && node.parentNode?.parentNode !== root) node = node.parentNode;
      return node;
    };
    // `node`, or the first box of a later page when `page` has no more.
    const orLater = (page, node) => {
      while (!node && page.nextSibling) {
        page = page.nextSibling;
        node = page.firstChild;
      }
      return node;
    };
    const following = (node) => orLater(node.parentNode, node.nextSibling);
    // Mirrors `groupLines`: a continuation joins its owner, and a list, quote,
    // code or callout line joins the run before it when the containers match.
    const startsBox = (index) => {
      const block = allLines[index].block;
      const type = block.type;
      if (type === 'continuation') return false;
      let owner = index - 1;
      while (owner >= 0 && allLines[owner].block.type === 'continuation') owner--;
      const previous = allLines[owner]?.block;
      const quote = (entry) => entry?.callout?.anchor ?? (entry?.quotes ? 'quote' : null);
      if (quote(block) !== null)
        return (
          quote(previous) !== quote(block) || !global.VylkZenDocument.sameItems(block, previous, 1)
        );
      if (type === 'table') {
        if (previous?.type !== 'table') return true;
        return previous.table.anchor !== block.table.anchor;
      }
      if (type === 'math-open') return true;
      if (type === 'math' || type === 'math-close')
        return allLines[index - 1]?.block.math?.anchor !== block.math.anchor;
      if (type === 'code' && !block.opener)
        return !(previous?.type === 'code' && previous.callout?.anchor === block.callout?.anchor);
      // A nested list of another kind may come between two items of one list, so
      // only a line after something else surely starts a list.
      return !(listTypes.includes(type) && listTypes.includes(previous?.type));
    };
    // A box the line still starts: nothing, not even a container emptied by
    // the edit, comes before the line in it. A line nested in one the edit took
    // out has no box.
    const startedBox = (index) => {
      const node = box(allLines[index]);
      if (!node) return null;
      let leading = node;
      while (leading && !leading.matches('[data-zen-line]')) leading = leading.firstElementChild;
      const {type, prefix} = allLines[index].block;
      if (type === 'ordered' && node.start !== listStart(prefix)) return null;
      return leading === allLines[index].element ? node : null;
    };
    const first = box(allLines[from - 1]);
    let start = first ? from - 1 : 0;
    while (first && start > 0 && box(allLines[start - 1]) === first) start--;
    let end = to + 1;
    let after = null;
    while (end < allLines.length && !(startsBox(end) && (after = startedBox(end)))) end++;
    const before = first?.previousSibling || first?.parentNode.previousSibling?.lastChild;
    // Grouping moves lines into containers, so the window is read after it.
    const boxes = groupLines(allLines.slice(start, end));
    let current = before ? following(before) : root.firstChild.firstChild;
    for (const node of boxes) {
      if (current === node) current = following(current);
      else if (current) current.before(node);
      else root.lastChild.append(node);
    }
    while (current && current !== after) {
      const next = following(current);
      current.remove();
      current = next;
    }
    for (const entry of [...root.children]) {
      if (!entry.firstChild && root.children.length > 1) entry.remove();
      else if (entry.childElementCount > pageSize * 2)
        entry.after(...paginate([...entry.children].slice(pageSize)));
    }
  }

  // Boxes sit in pages, so the browser skips, lays out and observes a page at a
  // time instead of every block and blank line of a long note. The editor always
  // has a page, and only a lone one may be empty.
  const pageSize = 64;

  function newPage() {
    const page = document.createElement('div');
    page.className = 'zen-page';
    return page;
  }

  function paginate(boxes) {
    const pages = [];
    for (let index = 0; index < boxes.length; index += pageSize) {
      const page = newPage();
      page.append(...boxes.slice(index, index + pageSize));
      pages.push(page);
    }
    return pages.length ? pages : [newPage()];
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

  const formatBits = {strong: 1, em: 2, del: 4, underline: 8};
  const formatMarkers = [
    ['**', '**'],
    ['*', '*'],
    ['~~', '~~'],
    ['<u>', '</u>'],
  ];
  const allMarks = 15;

  function formatStates(selections) {
    const kinds = [...Object.keys(formatBits), 'codespan'];
    const states = {};
    for (const selection of selections) {
      for (const run of formatRuns(selection).runs) {
        if (!run.selected || !/\S/.test(run.raw)) continue;
        for (const kind of kinds) {
          const active =
            kind === 'codespan' ? Boolean(run.code) : Boolean(run.mask & formatBits[kind]);
          if (states[kind] === undefined) states[kind] = active;
          else if (states[kind] !== active) states[kind] = 'mixed';
        }
      }
    }
    return states;
  }

  // Work from complete parsed spans, not a re-lexed selection: its missing
  // delimiters cannot tell us which styles are inherited from surrounding text.
  // This allocation and serialization happens only on a formatting command.
  function formatRuns({element, source, start, end, whole = false}) {
    const state = lines.get(element);
    const {spans, bodyStart} = state;
    const visibleEnd = state.end ?? source.length;
    start = Math.max(start, bodyStart);
    end = Math.min(end, visibleEnd);
    if (start >= end) return {source, runs: [], from: start, to: start};
    let from = start;
    let to = end;
    while (from > bodyStart && /\s/.test(source[from - 1])) from--;
    while (to < visibleEnd && /\s/.test(source[to])) to++;
    const include = (span) => {
      if (span.start <= to && span.end >= from) {
        from = Math.min(from, span.start);
        to = Math.max(to, span.end);
      }
    };
    // Include touching neighbors too: reapplying a style beside an existing
    // one must merge their delimiters rather than create a literal **** run.
    for (let index = spans.length - 1; index >= 0; index--) include(spans[index]);
    for (const span of spans) include(span);
    if (whole) {
      from = bodyStart;
      to = visibleEnd;
    }
    const root = {contentStart: from, contentEnd: to, children: []};
    const stack = [root];
    for (const span of spans) {
      if (span.start < from || span.end > to) continue;
      while (stack.length > 1 && span.start >= stack.at(-1).contentEnd) stack.pop();
      const node = {...span, children: []};
      stack.at(-1).children.push(node);
      stack.push(node);
    }
    const runs = [];
    function text(left, right, mask, link) {
      const cuts = [
        left,
        Math.max(left, Math.min(right, start)),
        Math.max(left, Math.min(right, end)),
        right,
      ];
      for (let index = 0; index < cuts.length - 1; index++) {
        const a = cuts[index];
        const b = cuts[index + 1];
        if (b <= a) continue;
        for (const raw of source.slice(a, b).match(/\s+|\S+/g) || [])
          runs.push({raw, mask, link, selected: a >= start && b <= end});
      }
    }
    function visit(node, mask = 0, link = null) {
      mask |= formatBits[node.kind] || 0;
      if (node.kind === 'link') link = node;
      if (node.kind === 'image') return text(node.start, node.end, mask, link);
      if (node.kind === 'codespan') {
        // Code is an opaque atom: preserve its content, exact delimiter and
        // inherited styles, even when the visual selection clips its label.
        runs.push({
          raw: source.slice(node.start, node.end),
          mask,
          link,
          code: true,
          selected: start < node.contentEnd && end > node.contentStart,
          selectedStart: Math.max(node.contentStart, start) - node.start,
          selectedEnd: Math.min(node.contentEnd, end) - node.start,
        });
        return;
      }
      let cursor = node.contentStart;
      for (const child of node.children) {
        text(cursor, child.start, mask, link);
        visit(child, mask, link);
        cursor = child.end;
      }
      text(cursor, node.contentEnd, mask, link);
    }
    visit(root);
    return {source, runs, from, to};
  }

  function sameFormatting(expected, source, bodyStart, end = source.length) {
    const text = source.slice(bodyStart, end);
    const tokens = lexInline(text);
    const links = global.VylkMarkdownLinks.ranges(text, tokens);
    const state = {linkStarts: new Map(links.map((link) => [link.start, link]))};
    const actual = [];
    function visit(tokens, base = 0, mask = 0, link = '') {
      let offset = base;
      for (const token of tokens) {
        const underline = token.type === 'html' && /^<(\/?)u>$/i.exec(token.raw);
        if (underline) {
          mask = underline[1] ? mask & ~formatBits.underline : mask | formatBits.underline;
          offset += token.raw.length;
          continue;
        }
        const span = tokenSpan(token, offset, state);
        if (!span || token.type === 'codespan')
          actual.push({raw: token.raw, mask, link, code: token.type === 'codespan'});
        else
          visit(
            token.tokens,
            span.contentStart,
            mask | (formatBits[token.type] || 0),
            span.link ? text.slice(span.contentEnd, span.end) : link,
          );
        offset += token.raw.length;
      }
    }
    visit(tokens);
    // Compare rendered content and styles, not delimiter spelling. Ordinary
    // whitespace can move out of wrappers; code and link destinations cannot.
    function signature(runs, original) {
      const result = [];
      for (const run of runs) {
        const link = original
          ? run.link
            ? original.slice(run.link.contentEnd, run.link.end)
            : ''
          : run.link;
        for (const raw of run.code ? [run.raw] : run.raw.match(/\s+|\S+/g) || []) {
          const mask = run.code || /\S/.test(raw) ? run.mask : 0;
          const previous = result.at(-1);
          if (
            previous &&
            !run.code &&
            !previous.code &&
            previous.mask === mask &&
            previous.link === link
          )
            previous.raw += raw;
          else result.push({raw, mask, link, code: !!run.code});
        }
      }
      return result;
    }
    const left = signature(expected.runs, expected.source);
    const right = signature(actual);
    return (
      left.length === right.length &&
      left.every((run, index) => {
        const other = right[index];
        return (
          run.raw === other.raw &&
          run.mask === other.mask &&
          run.link === other.link &&
          run.code === other.code
        );
      })
    );
  }

  // `_` is used for a mark only where `*` would be read differently.
  function formatSelection(selections, kind) {
    const change = writeFormat(selections, kind, false);
    return change?.unsupported ? writeFormat(selections, kind, true) : change;
  }

  function writeFormat(selections, kind, underscores) {
    const bit = formatBits[kind];
    const parts = selections.map(formatRuns);
    let seen = false;
    let removing = true;
    for (const {runs} of parts)
      for (const run of runs)
        if (run.selected && /\S/.test(run.raw)) {
          seen = true;
          removing &&= !!(run.mask & bit);
        }
    if (!seen) return null;
    let value = '';
    let selectionStart = null;
    let selectionEnd = null;
    function append(raw, selected = false, start = 0, end = raw.length) {
      if (selected) {
        selectionStart ??= value.length + start;
        selectionEnd = value.length + end;
      }
      value += raw;
    }
    function serialize(runs, allowed = allMarks, following = '') {
      for (let start = 0; start < runs.length;) {
        let flag = 0;
        let end = start;
        let depth = 0;
        // Put the longest shared style outside. A fixed bold/italic order can
        // emit ambiguous adjacent *** runs when one style continues through a
        // partial removal of the other.
        for (let kind = 0; kind < formatMarkers.length; kind++) {
          const bit = 1 << kind;
          if (!(runs[start].mask & allowed & bit) || !/\S/.test(runs[start].raw)) continue;
          let next = start + 1;
          while (next < runs.length && runs[next].mask & bit) next++;
          // Split crossing wrappers before the style that continues farther.
          if (next < runs.length)
            for (let i = start + 1; i < next; i++)
              if (runs[i].mask & runs[next].mask & allowed & ~runs[start].mask) {
                next = i;
                break;
              }
          while (next > start && !/\S/.test(runs[next - 1].raw)) next--;
          if (next > end) {
            flag = bit;
            end = next;
            depth = kind;
          }
        }
        if (!flag) {
          const run = runs[start];
          append(run.raw, run.selected, run.selectedStart, run.selectedEnd);
          start++;
          continue;
        }
        const group = runs.slice(start, end);
        let [marker, closer] = formatMarkers[depth];
        const next = runs[end];
        const nextMarked = next && /\S/.test(next.raw) && next.mask & allowed;
        const after = next ? (nextMarked ? '*' : next.raw[0]) : following;
        if (
          underscores &&
          depth < 2 &&
          (value.endsWith('*') ||
            nextMarked ||
            group.some((run) => run.mask & allowed & (3 ^ flag))) &&
          !/[\p{L}\p{N}]/u.test(value.at(-1) || '') &&
          !/[\p{L}\p{N}]/u.test(after?.[0] || '') &&
          !/[\p{L}\p{N}]\*+$/u.test(value.slice(-8)) &&
          !(end === runs.length && /^\*+[\p{L}\p{N}]/u.test(following))
        )
          marker = closer = '_'.repeat(depth === 0 ? 2 : 1);
        append(marker);
        serialize(group, allowed & ~flag, closer + after);
        append(closer);
        start = end;
      }
    }
    for (const [index, part] of parts.entries()) {
      if (index) append('\n');
      const lineStart = value.length;
      append(part.source.slice(0, part.from));
      for (const run of part.runs)
        if (run.selected) run.mask = removing ? run.mask & ~bit : run.mask | bit;
      // A link remains one link. Put formatting inside its label so that a
      // partial change never duplicates anchors or touches their destinations.
      for (let start = 0; start < part.runs.length;) {
        const link = part.runs[start].link;
        let end = start + 1;
        while (end < part.runs.length && part.runs[end].link === link) end++;
        const group = part.runs.slice(start, end);
        for (let i = 0; i < group.length;) {
          if (/\S/.test(group[i].raw)) {
            i++;
            continue;
          }
          let next = i + 1;
          while (next < group.length && !/\S/.test(group[next].raw)) next++;
          const shared = (group[i - 1]?.mask || 0) & (group[next]?.mask || 0);
          for (; i < next; i++) group[i].mask = shared;
        }
        if (link) append(part.source.slice(link.start, link.contentStart));
        serialize(group, allMarks, link ? ']' : part.source[part.to] || '');
        if (link) append(part.source.slice(link.contentEnd, link.end));
        start = end;
      }
      append(part.source.slice(part.to));
      const next = value.slice(lineStart);
      if (next !== part.source) {
        const expected = formatRuns({...selections[index], whole: true});
        for (const run of expected.runs)
          if (run.selected) run.mask = removing ? run.mask & ~bit : run.mask | bit;
        const entry = lines.get(selections[index].element);
        const suffix = part.source.length - entry.end;
        if (!sameFormatting(expected, next, entry.bodyStart, next.length - suffix))
          return {unsupported: true};
      }
    }
    return {value, start: selectionStart, end: selectionEnd};
  }

  // A clipped styled fragment keeps its original wrappers, including any
  // nested styles. This is used only when an edit crosses hidden boundaries.
  function fragment(read, entries, start, end) {
    if (end <= start) return '';
    let result = '';
    let cursor = start;
    for (const span of entries) {
      if (span.end <= cursor || span.start >= end) continue;
      if (span.start > cursor) result += read(cursor, Math.min(end, span.start));
      if (start <= span.start && end >= span.end) result += read(span.start, span.end);
      else {
        const inner = fragment(
          read,
          entries.filter((child) => child.start > span.start && child.end < span.end),
          Math.max(start, span.contentStart),
          Math.min(end, span.contentEnd),
        );
        if (inner) {
          if (span.bare) result += inner;
          else if (['strong', 'em', 'del'].includes(span.kind)) {
            // A split must not leave emphasis delimiters next to whitespace.
            const leading = inner.length - inner.trimStart().length;
            const trailing = inner.length - inner.trimEnd().length;
            const text = inner.trim();
            const marker = read(span.start, span.contentStart).replaceAll('_', '*');
            result += text
              ? inner.slice(0, leading) +
                marker +
                text +
                marker +
                (trailing ? inner.slice(-trailing) : '')
              : inner;
          } else
            result += read(span.start, span.contentStart) + inner + read(span.contentEnd, span.end);
        } else if (span.kind === 'image' && start <= span.start && end >= span.contentStart)
          // Without its caption a picture stays; only taking the picture removes it.
          result += read(span.start, span.contentStart) + read(span.contentEnd, span.end);
      }
      cursor = Math.max(cursor, span.end);
    }
    return result + read(Math.min(cursor, end), end);
  }

  // Where two pieces of text meet when one ends and the other starts with the same
  // mark: `**one**` and `**two**` join as `**onetwo**`. Null when no mark meets.
  function mergedSeam(read, leftSpans, cut, rightSpans, resume) {
    let merged = null;
    for (;;) {
      const closing = leftSpans.find(
        (span) => span.end === cut && !['image', 'link'].includes(span.kind),
      );
      const opening = rightSpans.find(
        (span) =>
          span.start === resume &&
          span.kind === closing?.kind &&
          read(closing.start, closing.contentStart) === read(span.start, span.contentStart),
      );
      if (!opening) return merged;
      cut = closing.contentEnd;
      resume = opening.contentStart;
      merged = {cut, resume};
    }
  }

  // Emphasis cannot begin or end with a space: `**bold **` shows its asterisks. A space
  // that a deletion leaves at an edge moves outside, and typing goes on in the marks.
  function looseEdge(read, start, end, entries) {
    const around = entries.filter((span) => span.contentStart <= start && end <= span.contentEnd);
    const inner = Math.max(0, ...around.map((span) => span.contentStart));
    const outer = Math.min(...around.map((span) => span.contentEnd));
    const emphasis = around.filter(({kind}) => ['strong', 'em', 'del'].includes(kind)).reverse();
    const active = new Set(around.map((span) => span.kind));
    let edge = start;
    for (const span of emphasis) if (span.contentStart === edge) edge = span.start;
    const after = edge < start && /^\s*/.exec(read(end, outer))[0];
    if (after)
      return {
        start: edge,
        end: end + after.length,
        inserted: after + read(edge, start),
        caret: edge,
        active,
      };
    edge = end;
    for (const span of emphasis) if (span.contentEnd === edge) edge = span.end;
    const before = edge > end && /\s*$/.exec(read(inner, start))[0];
    if (!before) return null;
    const inserted = read(end, edge) + before;
    return {
      start: start - before.length,
      end: edge,
      inserted,
      caret: start - before.length + inserted.length,
      active,
    };
  }

  function visibleEdit(read, start, end, inserted, entries) {
    let from = start;
    let to = end;
    if (!inserted) {
      // Removing the last visible character removes every now-empty wrapper.
      for (const span of [...entries].reverse()) {
        if (from <= span.contentStart && to >= span.contentEnd && from < to) {
          from = Math.min(from, span.start);
          to = Math.max(to, span.end);
        }
      }
      const seam = mergedSeam(read, entries, from, entries, to);
      if (seam) return {start: seam.cut, end: seam.resume, inserted: '', caret: seam.cut};
    }
    const multiline = inserted.includes('\n');
    for (const span of entries) {
      if (span.start < from && from <= span.contentEnd && (to > span.contentEnd || multiline))
        from = span.start;
      if (span.contentStart <= to && to < span.end && (from < span.contentStart || multiline))
        to = span.end;
    }
    const loose = !inserted && from === start && to === end && looseEdge(read, start, end, entries);
    if (loose) return loose;
    const prefix = fragment(read, entries, from, start);
    const suffix = fragment(read, entries, end, to);
    return {
      start: from,
      end: to,
      inserted: prefix + inserted + suffix,
      caret: from + prefix.length + inserted.length,
    };
  }

  // The element matching `selector` at or around a DOM node, text nodes included.
  function closest(node, selector) {
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(selector) ?? null;
  }

  // Nested containers inherit their parent box's section, so a node reused
  // from a top-level box must drop that box's layout state.
  function clearDetails(box) {
    applyDetails(box, null);
  }

  // Each box is laid out at its section's nesting depth and hidden with the
  // section. A line inside a group never changes section without changing group.
  function applyDetails(box, line) {
    const details = line?.block?.details;
    const callout = line?.block?.callout;
    // A line element that left its section is morphed to the new block, so only
    // shared containers can keep stale layout state. Skipping fresh plain line
    // boxes keeps the ordinary-note path cheap.
    if (!details && !callout && box.hasAttribute('data-zen-line')) return;
    const depth = String(details?.depth || 0);
    // A new box has no style attribute. Reading the CSSOM for every box in an
    // ordinary note is a measurable cost, so only touched boxes are inspected.
    if (depth !== '0') {
      if (box.style.getPropertyValue('--zen-details-depth') !== depth)
        box.style.setProperty('--zen-details-depth', depth);
    } else if (
      box.hasAttribute('style') &&
      box.style.getPropertyValue('--zen-details-depth') !== ''
    ) {
      box.style.removeProperty('--zen-details-depth');
      if (!box.style.cssText) box.removeAttribute('style');
    }
    const hidden = Boolean(details?.hidden);
    if (box.classList.contains('zen-details-hidden') !== hidden)
      box.classList.toggle('zen-details-hidden', hidden);
    const kind = callout ? callout.kind.toLowerCase() : '';
    if (kind) {
      if (box.dataset.callout !== kind) box.dataset.callout = kind;
    } else if (box.dataset.callout !== undefined) {
      delete box.dataset.callout;
    }
  }

  global.VylkZenInline = {
    PICTURE,
    build,
    render,
    groupLines,
    paginate,
    regroup,
    state,
    spans,
    links,
    visibleFromSource,
    sourceFromVisible,
    charRange,
    visibleLength,
    visibleText,
    createState,
    renderBody,
    appendCaretAnchor,
    textPoint,
    setDepth,
    depthOf,
    iconButton,
    skip,
    boundary,
    charAt,
    charsOf,
    fragment,
    visibleEdit,
    mergedSeam,
    formatStates,
    formatSelection,
    closest,
  };
})(typeof window !== 'undefined' ? window : globalThis);
