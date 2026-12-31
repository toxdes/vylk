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
  const opener = /`+|<!--|<|!?\[|\$|\*\*?|__|~~|\|/g;
  // These end at the next marker of their own kind, so trying each one stays quick.
  const spans = {
    '<': /<\/?[A-Za-z][^<>]*>/y,
    $: /(?<![A-Za-z0-9$\\])\$(?!\s)(?:\\.|[^\\$])*(?:\\\S|[^\s\\$])\$(?![A-Za-z0-9$])/y,
    '*': /\*(?=[^\s*])[^*]*?[^\s*]\*/y,
  };

  const escape = (text) =>
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const span = (kind, text) => (text ? `<span class="sh-${kind}">${escape(text)}</span>` : '');

  // Finds closing marks in `text`. Each search is remembered until the text passes its result,
  // so a long line of marks that never close is read once, not once for every mark.
  function closers(text) {
    const found = new Map();
    return (pattern, from) => {
      const last = found.get(pattern);
      if (last && last.from <= from && (last.at < 0 || last.at >= from)) return last.at;
      const search = new RegExp(pattern, 'g');
      search.lastIndex = from;
      const at = search.exec(text)?.index ?? -1;
      found.set(pattern, {from, at});
      return at;
    };
  }

  // The coloured span that starts with `mark` at `start`, as [end, html], or null.
  function spanAt(text, start, mark, closer) {
    const inside = start + mark.length;
    if (mark === '|') return [inside, span('mark', mark)];
    if (mark[0] === '`') {
      const close = closer(`(?<!\`)${mark}(?!\`)`, inside);
      return close < 0
        ? null
        : [close + mark.length, span('code', text.slice(start, close + mark.length))];
    }
    if (mark === '<!--') {
      const close = closer('-->', inside);
      return close < 0 ? null : [close + 3, span('mark', text.slice(start, close + 3))];
    }
    if (mark.endsWith('[')) {
      const wiki = text.startsWith('[[', start);
      const close = closer(']', wiki ? inside + 1 : inside);
      if (wiki && close > inside + 1 && text[close + 1] === ']')
        return [close + 2, span('link', text.slice(start, close + 2))];
      const end = close >= 0 && text[close + 1] === '(' ? closer('\\)', close + 2) : -1;
      if (end < 0) return null;
      const label = span('mark', mark) + span('link', text.slice(inside, close));
      return [end + 1, label + span('mark', text.slice(close, end + 1))];
    }
    if (mark.length === 2) {
      const spaced = /\s/.test(text[inside] || ' ');
      const close = spaced ? -1 : closer(`\\S${mark.replaceAll('*', '\\*')}`, inside);
      return close < 0 ? null : [close + 3, marked(mark, text.slice(inside, close + 1))];
    }
    const pattern = spans[mark];
    pattern.lastIndex = start;
    const whole = pattern.exec(text)?.[0];
    if (!whole) return null;
    const html = {
      '<': () => span('mark', whole),
      $: () => span('math', whole),
      '*': () => marked(mark, whole.slice(1, -1)),
    }[mark]();
    return [start + whole.length, html];
  }

  const marked = (mark, text) => span('mark', mark) + inlineHTML(text) + span('mark', mark);

  function inlineHTML(text) {
    const closer = closers(text);
    const marks = new RegExp(opener);
    let html = '';
    let at = 0;
    for (let match; (match = marks.exec(text));) {
      const found = spanAt(text, match.index, match[0], closer);
      // A mark that opens nothing is text, except for a run of backticks, which is one mark.
      if (!found) {
        if (match[0][0] !== '`') marks.lastIndex = match.index + 1;
        continue;
      }
      html += escape(text.slice(at, match.index)) + found[1];
      at = marks.lastIndex = found[0];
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
    if (rest.includes('-') && rest.includes('|') && delimiterRow.test(rest))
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
      const {offsetTop, offsetLeft, offsetWidth, offsetHeight} = textarea;
      // Read before any write: a read after one computes the style of every coloured line again.
      const values = Object.fromEntries(copied.map((name) => [name, style[name]]));
      Object.assign(mirror.style, values, {
        top: `${offsetTop}px`,
        left: `${offsetLeft}px`,
        width: `${offsetWidth}px`,
        height: `${offsetHeight}px`,
      });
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

  root.VylkSourceHighlight = {create};
})(typeof window !== 'undefined' ? window : globalThis);
