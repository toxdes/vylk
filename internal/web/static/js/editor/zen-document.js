(function (global) {
  'use strict';

  const heading = /^( {0,3})(#{1,6})[ \t]+/;
  const quote = /^ {0,3}>[ \t]+/;
  const bullet = /^([ \t]*)([-+*])[ \t]+/;
  const ordered = /^([ \t]*)(\d{1,9})[.)][ \t]+/;
  const todo = /^([ \t]*)(?:[-+*][ \t]+)?\[([ xX]?)\](?:[ \t]+|$)/;
  const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;

  // Created on first use: constructing a segmenter loads ICU data, which costs launch time.
  let graphemes;
  function changedRange(previous, next) {
    let start = 0;
    while (start < previous.length && start < next.length && previous[start] === next[start])
      start++;
    let end = previous.length;
    let nextEnd = next.length;
    while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
    return {start, end, inserted: next.slice(start, nextEnd)};
  }

  // Visible offsets are UTF-16 units. Grapheme clusters move as one character.
  function graphemeBoundary(text, offset, backward) {
    graphemes ??= global.Intl?.Segmenter
      ? new global.Intl.Segmenter(undefined, {granularity: 'grapheme'})
      : null;
    if (!graphemes) return backward ? Math.max(0, offset - 1) : offset + 1;
    const entries = [...graphemes.segment(text)];
    let result = backward ? 0 : text.length;
    for (const entry of entries) {
      const end = entry.index + entry.segment.length;
      if (backward ? end >= offset : end > offset) {
        result = backward ? entry.index : end;
        break;
      }
    }
    return result;
  }

  class FenwickTree {
    constructor(values) {
      this.values = new Array(values.length).fill(0);
      this.tree = new Array(values.length + 1).fill(0);
      values.forEach((value, index) => this.add(index, value));
    }

    add(index, delta) {
      this.values[index] = (this.values[index] || 0) + delta;
      for (let cursor = index + 1; cursor < this.tree.length; cursor += cursor & -cursor)
        this.tree[cursor] += delta;
    }

    set(index, value) {
      this.add(index, value - this.values[index]);
    }

    prefix(index) {
      let total = 0;
      for (let cursor = index; cursor > 0; cursor -= cursor & -cursor) total += this.tree[cursor];
      return total;
    }

    locate(offset) {
      let index = 0;
      let total = 0;
      let bit = 1;
      while (bit * 2 < this.tree.length) bit *= 2;
      for (; bit; bit >>= 1) {
        const next = index + bit;
        if (next < this.tree.length && total + this.tree[next] <= offset) {
          index = next;
          total += this.tree[next];
        }
      }
      const line = Math.min(index, this.values.length - 1);
      return {line, offset: offset - total};
    }
  }

  function quoteDepth(text) {
    return (text.match(/^(?: {0,3}>[ \t]?)+/)?.[0].match(/>/g) || []).length;
  }

  // Fences stay open across lines until a matching closer at the same quote
  // depth. `next` is the open-fence state handed to the following line.
  function fenceState(text, previous) {
    const depth = quoteDepth(text);
    const body = text.replace(/^(?: {0,3}>[ \t]?)+/, '');
    if (previous && previous.depth === depth) {
      const closing = body.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
      if (closing?.[0] === previous.marker[0] && closing.length >= previous.marker.length)
        return {kind: 'close', next: null, language: previous.language};
      return {kind: 'inside', next: previous, language: previous.language};
    }
    const match = body.match(fence);
    if (!match || (match[1][0] === '`' && match[2].includes('`')))
      return {kind: 'none', next: null};
    const language = match[2].trim() || 'Plaintext';
    return {kind: 'open', language, next: {marker: match[1], depth, language}};
  }

  // `context` is the previous line's block; it decides lazy continuations.
  function describe(source, fence, context = null) {
    if (fence.kind === 'open')
      return {
        type: 'code',
        tag: 'pre',
        prefix: source,
        body: '',
        language: fence.language,
        opener: true,
      };
    if (fence.kind === 'inside')
      return {type: 'code', tag: 'pre', prefix: '', body: source, language: fence.language};
    if (fence.kind === 'close')
      return {
        type: 'code',
        tag: 'pre',
        prefix: source,
        body: '',
        language: fence.language,
        closer: true,
      };
    if (rule.test(source)) return {type: 'divider', tag: 'div', prefix: source, body: ''};
    const hashes = source.match(heading);
    if (hashes)
      return {
        type: 'heading',
        tag: `h${hashes[2].length}`,
        level: hashes[2].length,
        prefix: hashes[0],
        body: source.slice(hashes[0].length),
      };
    const check = source.match(todo);
    if (check)
      return {
        type: 'todo',
        tag: 'li',
        checked: /[xX]/.test(check[2]),
        indent: Math.floor(check[1].replace(/\t/g, '  ').length / 2),
        prefix: check[0],
        body: source.slice(check[0].length),
      };
    const dash = source.match(bullet);
    if (dash)
      return {
        type: 'bullet',
        tag: 'li',
        indent: Math.floor(dash[1].replace(/\t/g, '  ').length / 2),
        prefix: dash[0],
        body: source.slice(dash[0].length),
      };
    const number = source.match(ordered);
    if (number)
      return {
        type: 'ordered',
        tag: 'li',
        indent: Math.floor(number[1].replace(/\t/g, '  ').length / 2),
        prefix: number[0],
        body: source.slice(number[0].length),
      };
    const bar = source.match(quote);
    if (bar) {
      const body = source.slice(bar[0].length);
      const nested = bullet.test(body) || ordered.test(body) || todo.test(body);
      return {
        type: 'quote',
        tag: 'blockquote',
        prefix: bar[0],
        body,
        inner: nested ? describe(body, {kind: 'none'}) : null,
      };
    }
    if (!source.trim()) return {type: 'blank', tag: 'p', prefix: '', body: source};
    // A plain line directly after a list item or quote is a lazy continuation,
    // as the preview renders it. Shift+Enter writes exactly this shape.
    if (continuable(context)) {
      const owner = context.type === 'continuation' ? context.owner : context;
      const indent = source.match(/^[ \t]*/)[0];
      return {
        type: 'continuation',
        tag: 'span',
        prefix: indent,
        body: source.slice(indent.length),
        owner,
      };
    }
    return {type: 'paragraph', tag: 'p', prefix: '', body: source};
  }

  function isList(type) {
    return type === 'bullet' || type === 'ordered' || type === 'todo';
  }

  // Whether a plain line after `block` continues it. A paragraph must be
  // separated from a list or quote by a blank line to stand on its own.
  function continuable(block) {
    const owner = block?.type === 'continuation' ? block.owner : block;
    return Boolean(owner && (isList(owner.type) || owner.type === 'quote') && block.body.trim());
  }

  // Enter continues a list, quote, or code block by inserting the same prefix
  // into the new source line. Headings, dividers, and plain lines end.
  function continuation(block) {
    if (block.type === 'continuation') return continuation(block.owner);
    if (block.type === 'code') return '';
    if (block.type === 'quote') return `> ${block.inner?.prefix || ''}`;
    if (block.type === 'todo') return `${'  '.repeat(block.indent)}- [ ] `;
    if (block.type === 'bullet') return `${'  '.repeat(block.indent)}${block.prefix.trim()} `;
    if (block.type === 'ordered') {
      const start = Number.parseInt(block.prefix, 10) || 1;
      return `${'  '.repeat(block.indent)}${start + 1}. `;
    }
    return '';
  }

  function indentSource(source, block, direction) {
    if (!isList(block.type) || (direction < 0 && block.indent === 0)) return null;
    const spaces = '  '.repeat(block.indent + direction);
    const rest = source.slice(block.prefix.length);
    if (block.type === 'todo') return `${spaces}- [${block.checked ? 'x' : ' '}] ${rest}`;
    if (block.type === 'ordered')
      return `${spaces}${Number.parseInt(block.prefix, 10) || 1}. ${rest}`;
    return `${spaces}${block.prefix.trim()} ${rest}`;
  }

  // Prefix transforms are handled by the renderer. Only rules, fences and
  // checklist canonicalization edit the source. `before` and `after` are the
  // line's text around the caret; a fenced line stays literal.
  function inputRule(before, inserted, after, fenced = false) {
    if (fenced) return null;
    const next = before + inserted;
    if (
      (inserted === '-' && /^ {0,3}-{3}[ \t]*$/.test(next)) ||
      (inserted === '`' && next === '```')
    ) {
      const block = blockSource(inserted === '-' ? 'divider' : 'code', after);
      return {source: block.source, caret: block.bodyStart};
    }
    if (inserted === ']') {
      const check = next.match(/^([ \t]*)(?:[-+*][ \t]+)?\[([ xX]?)\]$/);
      if (check) {
        const source = `${check[1]}- [${/[xX]/.test(check[2]) ? 'x' : ' '}] `;
        return {source: source + after.replace(/^[ \t]+/, ''), caret: source.length};
      }
    }
    return null;
  }

  // The Markdown for converting a line's body into a block, and where the body
  // starts in it. Code fences are always closed so following lines stay
  // outside the block, and a divider keeps the body on the line below it.
  function blockSource(kind, body) {
    if (kind === 'code') return {source: `\`\`\`\n${body}\n\`\`\``, bodyStart: 4};
    if (kind === 'divider') return {source: `---\n${body}`, bodyStart: 4};
    const prefix = blockPrefixes[kind];
    return prefix === undefined ? null : {source: prefix + body, bodyStart: prefix.length};
  }

  const blockPrefixes = {
    paragraph: '',
    'heading-1': '# ',
    'heading-2': '## ',
    'heading-3': '### ',
    'heading-4': '#### ',
    bullet: '- ',
    ordered: '1. ',
    todo: '- [ ] ',
    quote: '> ',
  };

  // Commands without a Zen DOM model stay visible but disabled; placeholder
  // Markdown would falsely present them as working insertions. `hidden` rows
  // appear only in search results.
  const slashItemList = [
    {
      label: 'Heading 1',
      shortcut: 'Ctrl Alt 1',
      group: 'headings',
      match: 'heading h1',
      icon: 'h1',
      block: 'heading-1',
    },
    {
      label: 'Heading 2',
      shortcut: 'Ctrl Alt 2',
      group: 'headings',
      match: 'heading h2',
      icon: 'h2',
      block: 'heading-2',
    },
    {
      label: 'Heading 3',
      shortcut: 'Ctrl Alt 3',
      group: 'headings',
      match: 'heading h3',
      icon: 'h3',
      block: 'heading-3',
    },
    {
      label: 'Heading 4',
      group: 'headings',
      match: 'heading h4',
      icon: 'h4',
      block: 'heading-4',
      hidden: true,
    },
    {
      label: 'Bulleted list',
      shortcut: 'Ctrl Shift 8',
      group: 'lists',
      match: 'bulleted list unordered',
      icon: 'list',
      block: 'bullet',
    },
    {
      label: 'Numbered list',
      shortcut: 'Ctrl Shift 9',
      group: 'lists',
      match: 'numbered list ordered',
      icon: 'list-ordered',
      block: 'ordered',
    },
    {
      label: 'Checklist',
      shortcut: 'Ctrl Shift 7',
      group: 'lists',
      match: 'todo check checklist task list',
      icon: 'check-square',
      block: 'todo',
    },
    {label: 'Insert media…', group: 'media', match: 'insert media image video', icon: 'image'},
    {label: 'Attach files…', group: 'media', match: 'attach files upload', icon: 'cloud-upload'},
    {
      label: 'Blockquote',
      shortcut: 'Alt Shift .',
      group: 'blocks',
      match: 'quote blockquote',
      icon: 'quote',
      block: 'quote',
    },
    {label: 'Callout', group: 'blocks', match: 'callout note', icon: 'info-circle'},
    {
      label: 'Collapsible section',
      group: 'blocks',
      match: 'collapsible section toggle collapse table',
      icon: 'chevron-right',
    },
    {
      label: 'Code block',
      shortcut: 'Ctrl Shift \\',
      group: 'blocks',
      match: 'code block pre',
      icon: 'code-block',
      block: 'code',
    },
    {label: 'Table', group: 'blocks', match: 'table grid', icon: 'table'},
    {
      label: 'Divider',
      shortcut: 'Ctrl Shift -',
      group: 'blocks',
      match: 'divider hr rule horizontal',
      icon: 'minus',
      block: 'divider',
    },
    {label: 'Date', group: 'inline', match: 'date time', icon: 'tag'},
    {label: 'Diagram', group: 'blocks', match: 'diagram media mermaid', icon: 'image'},
    {label: 'LaTeX math block', group: 'blocks', match: 'latex math block quote', icon: 'code'},
    {label: 'Page', group: 'blocks', match: 'page table', icon: 'layout-grid', hidden: true},
  ];

  global.VylkZenDocument = {
    changedRange,
    graphemeBoundary,
    FenwickTree,
    describe,
    fenceState,
    isList,
    continuable,
    continuation,
    indentSource,
    inputRule,
    blockSource,
    slashItems: () => slashItemList,
  };
})(typeof window !== 'undefined' ? window : globalThis);
