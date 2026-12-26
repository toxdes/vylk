(function (root) {
  'use strict';

  // Colours Markdown source in the plain editor. The textarea keeps the caret,
  // selection and input; its text is transparent over a mirror of coloured
  // lines. Only colour changes, never width, so both wrap identically. A change
  // re-tokenises the edited lines and any later lines whose fence state moved.

  const LIMIT = 300_000;
  const CHUNK = 128;
  const RELEASE_DELAY = 30_000;
  const callouts = new Set(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']);
  const fenceOpen = /^( {0,3})(`{3,}|~{3,})(.*)$/;
  const heading = /^( {0,3}#{1,6})([ \t].*|)$/;
  const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const quote = /^(?: {0,3}>[ \t]?)+/;
  const callout = /^\[!([A-Za-z]+)\]/;
  const list = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+)(\[[ xX]\](?=[ \t]|$))?/;
  const delimiterRow = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
  const inline =
    /(`+)[^`]*?\1|<!--.*?-->|<\/?[A-Za-z][^<>]*>|\[\[[^\]]+\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|(?<![A-Za-z0-9$\\])\$(?!\s)(?:\\.|[^\\$\n])*(?:\\\S|[^\s\\$])\$(?![A-Za-z0-9$])|(\*\*|__|~~)(?=\S)(.*?\S)\2|\*(?=[^\s*])([^*]*?[^\s*])\*|\|/g;

  const escape = (text) =>
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const span = (kind, text) => (text ? `<span class="sh-${kind}">${escape(text)}</span>` : '');

  function inlineHTML(text) {
    let html = '';
    let at = 0;
    for (const match of text.matchAll(inline)) {
      const [whole, ticks, pair, , single] = match;
      html += escape(text.slice(at, match.index));
      at = match.index + whole.length;
      if (ticks) html += span('code', whole);
      else if (whole === '|' || whole[0] === '<') html += span('mark', whole);
      else if (whole[0] === '$') html += span('math', whole);
      else if (whole.startsWith('[[')) html += span('link', whole);
      else if (pair || single !== undefined) {
        const size = pair ? pair.length : 1;
        html +=
          span('mark', whole.slice(0, size)) +
          inlineHTML(whole.slice(size, -size)) +
          span('mark', whole.slice(-size));
      } else {
        const close = whole.indexOf('](');
        const open = whole[0] === '!' ? 2 : 1;
        html +=
          span('mark', whole.slice(0, open)) +
          span('link', whole.slice(open, close)) +
          span('mark', whole.slice(close));
      }
    }
    return html + escape(text.slice(at));
  }

  // One line's HTML and the fence state after it: null, or the open fence.
  function line(text, fence) {
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence.marker[0]}{${fence.marker.length},}[ \\t]*$`);
      if (close.test(text)) return {html: span('mark', text), fence: null};
      return {html: span(fence.math ? 'math' : 'code', text), fence};
    }
    const open = fenceOpen.exec(text);
    if (open && !(open[2][0] === '`' && open[3].includes('`'))) {
      const info = open[3];
      return {
        html: span('mark', open[1] + open[2]) + span('info', info),
        fence: {marker: open[2], math: info.trim().toLowerCase() === 'math'},
      };
    }
    if (rule.test(text)) return {html: span('mark', text), fence: null};
    return {html: blockHTML(text), fence: null};
  }

  function blockHTML(text) {
    let html = '';
    let rest = text;
    const prefix = quote.exec(rest);
    if (prefix) {
      html += span('mark', prefix[0]);
      rest = rest.slice(prefix[0].length);
      const kind = callout.exec(rest);
      if (kind && callouts.has(kind[1].toUpperCase())) {
        html += span(`callout sh-${kind[1].toLowerCase()}`, kind[0]);
        rest = rest.slice(kind[0].length);
      }
    }
    const title = heading.exec(rest);
    if (title)
      return (
        html + span('mark', title[1]) + `<span class="sh-heading">${inlineHTML(title[2])}</span>`
      );
    if (delimiterRow.test(rest) && rest.includes('-') && rest.includes('|'))
      return html + span('mark', rest);
    const item = list.exec(rest);
    if (item) {
      html +=
        escape(item[1]) + span('mark', item[2]) + escape(item[3]) + span('task', item[4] || '');
      rest = rest.slice(item[0].length);
    }
    return html + inlineHTML(rest);
  }

  const sameFence = (left, right) =>
    left === right || (left && right && left.marker === right.marker && left.math === right.math);
  const lineHTML = (html) => `<div>${html || '<br>'}</div>`;

  // The line height comes from the stylesheet: its computed pixels round differently from the
  // textarea's own, which moves the text a line away from the caret in a long note.
  const copied = [
    'boxSizing',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'borderTopWidth',
    'borderRightWidth',
    'borderBottomWidth',
    'borderLeftWidth',
    'fontFamily',
    'fontSize',
    'fontStyle',
    'fontWeight',
    'fontStretch',
    'fontKerning',
    'fontFeatureSettings',
    'fontVariantLigatures',
    'letterSpacing',
    'wordSpacing',
    'tabSize',
    'textIndent',
    'textRendering',
    'whiteSpace',
    'overflowWrap',
    'wordBreak',
    'direction',
    'scrollbarGutter',
    'scrollbarWidth',
  ];

  function create({textarea, wrap, window}) {
    const document = textarea.ownerDocument;
    const mirror = document.createElement('div');
    mirror.className = 'source-highlight';
    mirror.setAttribute('aria-hidden', 'true');
    const body = document.createElement('div');
    mirror.append(body);
    textarea.before(mirror);

    let lines = [];
    let fences = [];
    // Line elements, grouped in chunks so an edit lays out one chunk, not every line.
    let nodes = [];
    let rendered = null;
    let frame = null;
    let enabled = true;

    function place() {
      const style = window.getComputedStyle(textarea);
      for (const name of copied) mirror.style[name] = style[name];
      mirror.style.top = `${textarea.offsetTop}px`;
      mirror.style.left = `${textarea.offsetLeft}px`;
      mirror.style.width = `${textarea.offsetWidth}px`;
      mirror.style.height = `${textarea.offsetHeight}px`;
      scroll();
    }

    function scroll() {
      mirror.scrollTop = textarea.scrollTop;
      mirror.scrollLeft = textarea.scrollLeft;
    }

    function off() {
      wrap.classList.remove('has-source-highlight');
      body.textContent = '';
      lines = [];
      fences = [];
      nodes = [];
    }

    function update() {
      frame = null;
      // A hidden textarea (Rich view) costs nothing; it renders when it shows.
      if (!enabled || !visible) return;
      const value = textarea.value;
      if (value === rendered) return;
      rendered = value;
      if (value.length > LIMIT) return off();
      const next = value.split('\n');
      if (!wrap.classList.contains('has-source-highlight')) {
        let fence = null;
        const html = [];
        fences = next.map((text) => {
          const result = line(text, fence);
          html.push(lineHTML(result.html));
          return (fence = result.fence);
        });
        let chunks = '';
        for (let index = 0; index < html.length; index += CHUNK)
          chunks += `<div>${html.slice(index, index + CHUNK).join('')}</div>`;
        body.innerHTML = chunks;
        nodes = [...body.querySelectorAll(':scope > div > div')];
        lines = next;
        wrap.classList.add('has-source-highlight');
        place();
        return;
      }
      let top = 0;
      const shortest = Math.min(lines.length, next.length);
      while (top < shortest && lines[top] === next[top]) top++;
      let tail = 0;
      while (
        tail < shortest - top &&
        lines[lines.length - 1 - tail] === next[next.length - 1 - tail]
      )
        tail++;
      const shift = next.length - lines.length;
      let fence = top ? fences[top - 1] : null;
      const html = [];
      const states = [];
      let stop = top;
      for (; stop < next.length; stop++) {
        // Past the edit, an unchanged line in the same fence state ends the work.
        if (stop >= next.length - tail && sameFence(fence, fences[stop - shift - 1] ?? null)) break;
        const result = line(next[stop], fence);
        html.push(lineHTML(result.html));
        states.push((fence = result.fence));
      }
      const oldStop = stop - shift;
      // A large paste or cut renders afresh, which also keeps the chunks even.
      if (html.length > 4 * CHUNK || oldStop - top > 4 * CHUNK) {
        wrap.classList.remove('has-source-highlight');
        rendered = null;
        return update();
      }
      const after = nodes[oldStop] || null;
      for (let index = oldStop - 1; index >= top; index--) {
        const chunk = nodes[index].parentNode;
        nodes[index].remove();
        if (!chunk.firstChild && chunk !== after?.parentNode) chunk.remove();
      }
      const holder = document.createElement('template');
      holder.innerHTML = html.join('');
      const added = [...holder.content.children];
      let parent = after?.parentNode || body.lastElementChild;
      if (!parent) parent = body.appendChild(document.createElement('div'));
      parent.insertBefore(holder.content, after);
      nodes.splice(top, oldStop - top, ...added);
      fences.splice(top, oldStop - top, ...states);
      lines = next;
      // The text scrolled for a new last line before the copy had that line to scroll to.
      scroll();
    }

    // The caret's box in the textarea's content, read from the rendered line, which
    // saves the caret cue copying the whole note into a mirror of its own. Null when
    // the lines are not current.
    const caretRange = document.createRange();
    function caretBox(position) {
      if (!visible) return null;
      // Typing schedules both this and the cue for the next frame; catch up rather than miss.
      if (frame !== null && rendered !== textarea.value) {
        window.cancelAnimationFrame(frame);
        update();
      }
      if (!wrap.classList.contains('has-source-highlight') || rendered !== textarea.value)
        return null;
      let index = 0;
      let start = 0;
      for (let at = rendered.indexOf('\n'); at !== -1 && at < position;) {
        index++;
        start = at + 1;
        at = rendered.indexOf('\n', start);
      }
      const node = nodes[index];
      if (!node) return null;
      let column = position - start;
      const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      // At a span boundary the caret belongs to the next text, where a wrapped line starts.
      for (
        let next = walker.nextNode();
        next && column >= text.data.length;
        next = walker.nextNode()
      ) {
        column -= text.data.length;
        text = next;
      }
      let rect;
      if (!text) {
        // An empty line holds a <br>; its box is the text's height, as a caret is.
        caretRange.selectNode(node.firstChild || node);
        rect = caretRange.getBoundingClientRect();
      } else {
        column = Math.min(column, text.data.length);
        caretRange.setStart(text, column);
        caretRange.collapse(true);
        rect = caretRange.getBoundingClientRect();
        if (column < text.data.length) {
          // A collapsed range at a wrap reports the previous row; the next character does not.
          caretRange.setEnd(text, column + 1);
          const character = caretRange.getBoundingClientRect();
          if (character.height && Math.abs(character.top - rect.top) > 0.5) rect = character;
        }
      }
      if (!rect.height) return null;
      return {
        top: rect.top - mirror.getBoundingClientRect().top + mirror.scrollTop,
        height: rect.height,
      };
    }

    // Chromium leaves the caret where it was when a phone keyboard shrinks the
    // textarea, so measure it in a throwaway copy and scroll it back into view.
    function revealCaret() {
      if (document.activeElement !== textarea) return;
      const style = window.getComputedStyle(textarea);
      const probe = document.createElement('div');
      probe.className = 'editor-caret-measure';
      for (const name of copied) probe.style[name] = style[name];
      probe.style.width = `${textarea.offsetWidth}px`;
      probe.style.overflowY = textarea.scrollHeight > textarea.clientHeight ? 'scroll' : 'hidden';
      probe.textContent = textarea.value.slice(0, textarea.selectionEnd);
      const mark = probe.appendChild(document.createElement('span'));
      mark.textContent = '\u200b';
      wrap.append(probe);
      const top = mark.offsetTop - parseFloat(style.paddingTop);
      const bottom = mark.offsetTop + mark.offsetHeight + parseFloat(style.paddingBottom);
      probe.remove();
      if (bottom > textarea.scrollTop + textarea.clientHeight)
        textarea.scrollTop = bottom - textarea.clientHeight;
      else if (top < textarea.scrollTop) textarea.scrollTop = top;
    }

    function schedule() {
      if (frame === null) frame = window.requestAnimationFrame(update);
    }

    // Programmatic writes skip `input`, so this textarea's value setter schedules too.
    const valueProperty = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    );
    Object.defineProperty(textarea, 'value', {
      configurable: true,
      get() {
        return valueProperty.get.call(this);
      },
      set(value) {
        valueProperty.set.call(this, value);
        schedule();
      },
    });

    textarea.addEventListener('input', schedule);
    textarea.addEventListener('scroll', scroll, {passive: true});
    let visible = false;
    // A view left hidden (Rich, Preview) drops its copy of the note; a quick switch
    // back keeps it, since rendering a large note again takes hundreds of ms.
    let release = null;
    const observer = new window.ResizeObserver(([entry]) => {
      visible = entry.contentRect.width > 0;
      const returning = visible && mirror.hidden;
      mirror.hidden = !visible;
      window.clearTimeout(release);
      if (!visible) {
        release = window.setTimeout(() => {
          rendered = null;
          off();
        }, RELEASE_DELAY);
        return;
      }
      revealCaret();
      if (returning && rendered !== null) {
        if (frame !== null) window.cancelAnimationFrame(frame);
        update();
      }
      if (wrap.classList.contains('has-source-highlight')) place();
      else schedule();
    });
    observer.observe(textarea);
    // Font, size and Zen padding change through attributes on the root and the editor.
    let placing = null;
    const replace = () => {
      if (placing !== null || !wrap.classList.contains('has-source-highlight')) return;
      placing = window.requestAnimationFrame(() => {
        placing = null;
        if (visible) place();
      });
    };
    const attributes = new window.MutationObserver(replace);
    for (const element of [document.documentElement, wrap.closest('#editor')].filter(Boolean))
      attributes.observe(element, {attributes: true, attributeFilter: ['class', 'style']});
    document.fonts?.addEventListener?.('loadingdone', replace);
    schedule();

    function setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      rendered = null;
      if (on) schedule();
      else off();
    }

    return {caretBox, refresh: place, setEnabled};
  }

  root.VylkSourceHighlight = {create, line};
})(typeof window !== 'undefined' ? window : globalThis);
