(function (global) {
  'use strict';

  // The Markdown the editor writes: new blocks, the next line of one, and what typed marks and
  // pasted text become.

  const tableModel = global.VylkZenTableModel;
  const {fenceMarker} = global.VylkZenDocument;
  const {frame, isList} = global.VylkZenPlaces;

  const leading = (prefix) => prefix.match(/^[ \t]*/)[0];

  // The syntax of an item like `block` with nothing in it: same place, same
  // marker, and an open box.
  function emptyItem(block) {
    if (block.type === 'todo')
      return `${leading(block.prefix)}${block.prefix.trim()[0] === '[' ? '-' : block.prefix.trim()[0]} [ ] `;
    return `${leading(block.prefix)}${block.prefix.trim()} `;
  }

  // Enter continues a list, quote, or code block by inserting the same prefix
  // into the new source line. Headings, dividers, and plain lines end.
  function continuation(block) {
    if (block.type === 'continuation') return continuation(block.owner);
    if (block.type === 'code') return '';
    if (block.type === 'quote') {
      const inner = block.inner?.type === 'continuation' ? block.inner.owner : block.inner;
      if (!isList(inner?.type)) return frame(block, block.quotes, Boolean(inner));
      return frame(block, block.quotes, false) + continuation(inner);
    }
    if (!isList(block.type)) return '';
    const prefix = emptyItem(block);
    return block.type === 'ordered'
      ? prefix.replace(/\d+/, (number) => Number.parseInt(number, 10) + 1)
      : prefix;
  }

  // The source of a line break inside a block: the next line starts with what
  // keeps it in the same item or quote.
  function lineBreak(block) {
    if (block.type === 'paragraph') return `\n${block.prefix}`;
    if (block.type === 'blank') return '\n';
    const {quotes, inner} = block.owner || block;
    return `\n${frame(block, block.levels.length - 1, !quotes || Boolean(block.inner || inner))}`;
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
      if (inserted === '-') return {source: `---\n\n${after}`, caret: 5, divider: true};
      const block = blockSource('code', after);
      return {source: block.source, caret: block.bodyStart, fence: true};
    }
    if (inserted === '-' && /^ {0,3}\|--$/.test(next)) {
      const table = tableInsertion('', after);
      return {source: table.source, caret: table.caret, table: true};
    }
    if (inserted === '$' && !after.trim()) {
      const formatted = /^ {0,3}\$\$(.+)\$\$[ \t]*$/.exec(next);
      if (formatted) {
        const block = blockSource('math', formatted[1].trim());
        return {source: block.source, caret: block.bodyStart};
      }
    }
    return null;
  }

  // The kind of block a marker typed at the start of one asks for, with the key that ends
  // it: `]` for a box and a space for the rest.
  function typedKind(typed, key) {
    if (key === ']') return /^\[[ xX]?\]$/.test(typed) ? 'todo' : null;
    if (key !== ' ') return null;
    if (/^#{1,6}$/.test(typed)) return 'heading';
    if (/^\d{1,9}[.)]$/.test(typed)) return 'ordered';
    return {'-': 'bullet', '*': 'bullet', '+': 'bullet', '>': 'quote'}[typed] || null;
  }

  // A table is a block, so text around the insertion becomes a paragraph on
  // each side. The table always keeps one blank line after it; a leading blank
  // line is the caller's business because it depends on the previous line.
  function tableInsertion(before, after) {
    const body = before.trimEnd();
    const rest = after.trimStart();
    const table = blockSource('table', '').source;
    const prefix = body ? `${body}\n\n` : '';
    const suffix = `\n${rest ? `\n${rest}` : ''}`;
    return {source: prefix + table + suffix, caret: prefix.length + 2};
  }

  // Names that set a code block's language when typed after its backticks.
  const languages = new Set(
    (
      'bash c c# c++ clojure cmake cpp cs csharp css csv dart diff dockerfile elixir elm erlang ' +
      'fish go golang graphql groovy haskell hcl html ini java javascript js json jsonc jsx julia ' +
      'kotlin kt latex less lua makefile markdown md nginx nix objc ocaml perl php plaintext ' +
      'powershell proto ps1 py python r rb rs ruby rust sass scala scss sh shell sql svelte swift ' +
      'tex toml ts tsx txt typescript vim vue xml yaml yml zig zsh'
    ).split(' '),
  );
  const isLanguage = (name) => languages.has(name);

  // The Markdown for converting a line's body into a block, and where the body
  // starts in it. Code fences are always closed so following lines stay
  // outside the block, and a divider keeps the body on the line below it.
  function blockSource(kind, body) {
    if (kind === 'code') return {source: `\`\`\`\n${body}\n\`\`\``, bodyStart: 4};
    if (kind === 'divider') return {source: `---\n${body}`, bodyStart: 4};
    if (kind === 'collapsible') {
      const prefix = '<details open>\n<summary>';
      return {
        source: `${prefix}${body}</summary>\n\n</details>`,
        bodyStart: prefix.length,
      };
    }
    if (kind === 'callout') {
      const prefix = '> [!NOTE]\n> ';
      return {source: prefix + body, bodyStart: prefix.length};
    }
    if (kind === 'table') {
      const source = tableModel.canonicalTable([
        [body, ''],
        ['', ''],
        ['', ''],
      ]);
      return {source, bodyStart: 2};
    }
    if (kind === 'math') {
      const prefix = '```math\n';
      return {source: `${prefix}${body}\n\`\`\``, bodyStart: prefix.length};
    }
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

  // Some editors copy a section as `+++ Title` … `+++`. Converting before insertion
  // keeps the pasted body editable. Fences inside the pasted text stay literal.
  function expandCollapsibleFences(text) {
    if (!text.includes('+++')) return text;
    const output = [];
    let fence = null;
    let depth = 0;
    for (const line of text.split('\n')) {
      const marker = fenceMarker(line);
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
        output.push(line);
        continue;
      }
      if (marker) {
        fence = marker;
        output.push(line);
        continue;
      }
      const opener = line.match(/^ {0,3}\+\+\+[ \t]+(.*?)[ \t]*$/);
      if (opener) {
        output.push('<details open>', `<summary>${opener[1]}</summary>`);
        depth++;
        continue;
      }
      if (depth && /^ {0,3}\+\+\+[ \t]*$/.test(line)) {
        output.push('</details>');
        depth--;
        continue;
      }
      output.push(line);
    }
    while (depth--) output.push('</details>');
    return output.join('\n');
  }

  global.VylkZenMarkdown = {
    blockSource,
    continuation,
    emptyItem,
    expandCollapsibleFences,
    inputRule,
    isLanguage,
    lineBreak,
    typedKind,
  };
})(typeof window !== 'undefined' ? window : globalThis);
