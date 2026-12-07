(function (global) {
  'use strict';

  let helpers = null;

  // Chords that convert the caret's lines, matched on the physical key so
  // Shift does not change the digit. These are the shortcuts the slash menu lists.
  const blockKeys = [
    {
      mod: true,
      alt: true,
      shift: false,
      codes: {Digit1: 'heading-1', Digit2: 'heading-2', Digit3: 'heading-3'},
    },
    {
      mod: true,
      alt: false,
      shift: true,
      codes: {
        Digit7: 'todo',
        Digit8: 'bullet',
        Digit9: 'ordered',
        Backslash: 'code',
        Minus: 'divider',
      },
    },
    {mod: false, alt: true, shift: true, codes: {Period: 'quote'}},
  ];

  function blockShortcut(event) {
    // AltGr layouts report Ctrl+Alt for ordinary characters.
    if (event.getModifierState?.('AltGraph')) return null;
    const mod = event.ctrlKey || event.metaKey;
    const keys = blockKeys.find(
      (entry) => entry.mod === mod && entry.alt === event.altKey && entry.shift === event.shiftKey,
    );
    return keys?.codes[event.code] || null;
  }

  function isBlock(block, kind) {
    if (kind.startsWith('heading-'))
      return block.type === 'heading' && kind === `heading-${block.level}`;
    return block.type === kind;
  }

  // Source length of the syntax before a line's inline body.
  function bodyStart(block) {
    return block.prefix.length + (block.inner?.prefix.length || 0);
  }

  // Block-level editing: Enter, deletion at block edges, indentation, block
  // conversion and checkboxes. `attach` copies these onto the editor prototype.
  class BlockMethods {
    // Opener and closer of the code block holding line `index`. `close` is -1
    // while a fence is still open at the end of the note.
    codeBlock(index) {
      let open = index;
      while (open > 0 && this.lines[open].fence.kind !== 'open') open--;
      let close = index;
      while (close < this.lines.length && this.lines[close].fence.kind !== 'close') close++;
      return {open, close: close < this.lines.length ? close : -1};
    }

    // Removes both fences of a code block. Its lines become paragraphs.
    unwrapCode(index, inputType) {
      const {open, close} = this.codeBlock(index);
      const last = close < 0 ? this.lines.length - 1 : close;
      const body = this.lines.slice(open + 1, close < 0 ? last + 1 : close);
      const start = this.offsets.prefix(open);
      const end = this.offsets.prefix(last) + this.lines[last].text.length;
      this.replaceRange(start, end, body.map((line) => line.text).join('\n'), {inputType});
      this.setSelection(start);
    }

    // Replaces line `index` with a paragraph. After a list item or quote, a
    // blank line keeps it from becoming that block's lazy continuation.
    replaceParagraph(index, text, caret, inputType) {
      const base = this.offsets.prefix(index);
      const gap = helpers.doc.continuable(this.lines[index - 1]?.block) ? '\n' : '';
      this.replaceRange(base, base + this.lines[index].text.length, gap + text, {inputType});
      this.setSelection(base + gap.length + caret);
    }

    // Deletes the visible text before the caret. At a block start it demotes
    // the block, preserving its text, and never deletes hidden syntax.
    deleteBackward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordBackward' : 'deleteContentBackward';
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const base = this.offsets.prefix(index);
      if (location.visible > 0) {
        const text = helpers.inline.visibleText(line.element);
        const word = text.slice(0, location.visible).match(/\S+\s*$/);
        const from = byWord
          ? location.visible - (word?.[0].length ?? location.visible)
          : helpers.graphemeBoundary(text, location.visible, true);
        this.replaceVisibleRange(
          this.sourceForVisible(index, Math.max(0, from)),
          this.sourceForVisible(index, location.visible),
          '',
          {inputType},
        );
        return;
      }
      const {block, fence} = line;
      const previous = this.lines[index - 1];
      if (fence.kind === 'close') return;
      if (fence.kind === 'open' || (fence.kind === 'inside' && previous?.fence.kind === 'open'))
        return this.unwrapCode(index, inputType);
      // An empty list item becomes a paragraph that shows its marker. The
      // escape keeps the marker literal in the saved Markdown.
      if (helpers.doc.isList(block.type) && !block.body.trim()) {
        const literal =
          block.type === 'ordered'
            ? line.text.replace(/^(\s*\d+)([.)])/, '$1\\$2')
            : line.text.replace(/^(\s*)/, '$1\\');
        this.replaceParagraph(index, literal, 0, inputType);
        return;
      }
      if (block.inner) {
        this.replaceRange(base + block.prefix.length, base + bodyStart(block), '', {inputType});
        this.setSelection(base + block.prefix.length);
        return;
      }
      if (fence.kind === 'none' && block.type !== 'continuation' && bodyStart(block)) {
        this.replaceParagraph(index, line.text.slice(bodyStart(block)), 0, inputType);
        return;
      }
      if (!previous) return;
      // Text after a code block cannot join its closing fence. An empty line
      // is removed; otherwise the caret moves into the code.
      if (previous.fence.kind === 'close') {
        const code = this.lines[index - 2];
        const end = this.offsets.prefix(index - 2) + code.text.length;
        if (!line.text) this.replaceRange(base - 1, base, '', {inputType});
        this.setSelection(end);
        return;
      }
      if (previous.block.type === 'divider') {
        const start = this.offsets.prefix(index - 1);
        this.replaceRange(start, base, '', {inputType});
        this.setSelection(start);
        return;
      }
      this.joinLines(index, inputType);
    }

    deleteForward(selection, byWord = false) {
      const inputType = byWord ? 'deleteWordForward' : 'deleteContentForward';
      if (selection.start !== selection.end)
        return this.replaceVisibleRange(selection.start, selection.end, '', {inputType});
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const total = helpers.inline.visibleLength(line.element);
      if (location.visible < total) {
        const text = helpers.inline.visibleText(line.element);
        const to = byWord
          ? location.visible + (text.slice(location.visible).match(/^\s*\S+/)?.[0].length || 1)
          : helpers.graphemeBoundary(text, location.visible, false);
        this.replaceVisibleRange(
          this.sourceForVisible(index, location.visible),
          this.sourceForVisible(index, Math.min(total, to)),
          '',
          {inputType},
        );
        return;
      }
      const next = this.lines[index + 1];
      // Fences never join a neighbouring line.
      if (!next || ['open', 'close'].includes(line.fence.kind) || next.fence.kind === 'close')
        return;
      const nextBase = this.offsets.prefix(index + 1);
      // An empty line before a code block or divider is removed. A divider
      // after text is removed instead; code after text stays as it is.
      if (next.fence.kind === 'open' || next.block.type === 'divider') {
        if (!line.text) this.replaceRange(nextBase - 1, nextBase, '', {inputType});
        else if (next.block.type === 'divider')
          this.replaceRange(nextBase - 1, nextBase + next.text.length, '', {inputType});
        return;
      }
      this.joinLines(index + 1, inputType);
    }

    // Joins line `index` onto the previous line, dropping its block syntax.
    // Matching wrappers merge, so `**a**` + `**b**` becomes `**ab**` rather
    // than showing a closing and an opening delimiter mid-line.
    joinLines(index, inputType) {
      const left = this.lines[index - 1];
      const right = this.lines[index];
      const leftSpans = helpers.inline.spans(left.element);
      const rightSpans = helpers.inline.spans(right.element);
      let cut = left.text.length;
      let resume = bodyStart(right.block);
      for (;;) {
        const closing = leftSpans.find(
          (span) => span.end === cut && span.kind !== 'link' && span.kind !== 'codespan',
        );
        const opening = rightSpans.find(
          (span) => span.start === resume && span.kind === closing?.kind,
        );
        if (
          !closing ||
          !opening ||
          left.text.slice(closing.contentEnd, closing.end) !==
            right.text.slice(opening.start, opening.contentStart)
        )
          break;
        cut = closing.contentEnd;
        resume = opening.contentStart;
      }
      const start = this.offsets.prefix(index - 1);
      const end = this.offsets.prefix(index) + right.text.length;
      this.replaceRange(start, end, left.text.slice(0, cut) + right.text.slice(resume), {
        inputType,
      });
      this.setSelection(start + cut);
    }

    enter(selection, soft) {
      if (selection.start !== selection.end) {
        this.replaceVisibleRange(selection.start, selection.end, '', {
          inputType: 'deleteContentBackward',
        });
        selection = this.selection();
      }
      const inputType = soft ? 'insertLineBreak' : 'insertParagraph';
      const location = this.visibleLocation(selection.start);
      const index = location.line;
      const line = this.lines[index];
      const {block, fence} = line;
      const base = this.offsets.prefix(index);
      // A line break is a plain newline; the next line continues the block.
      if (soft) {
        this.replaceVisibleRange(selection.start, selection.start, '\n', {inputType});
        return;
      }
      const empty = !block.body.trim();
      const atEnd = location.visible === helpers.inline.visibleLength(line.element);
      if (empty && atEnd && (helpers.doc.isList(block.type) || block.type === 'quote')) {
        if (block.indent) return this.indent(selection, -1);
        this.replaceParagraph(index, '', 0, inputType);
        return;
      }
      // Enter on a trailing empty code line leaves the block.
      if (empty && fence.kind === 'inside') {
        const {open, close} = this.codeBlock(index);
        if (close < 0 && index === this.lines.length - 1) {
          this.replaceRange(base, base + line.text.length, `${fence.next.marker}\n`, {inputType});
          return;
        }
        if (close === index + 1 && index > open + 1) {
          const marker = this.lines[close].text;
          const after = close + 1 < this.lines.length ? '' : '\n';
          this.replaceRange(
            base - 1,
            base + line.text.length + 1 + marker.length,
            `\n${marker}${after}`,
            {
              inputType,
            },
          );
          this.setSelection(base + marker.length + 1);
          return;
        }
      }
      // At the start of a heading, a new paragraph opens above it.
      if (location.visible === 0 && !empty && block.type === 'heading') {
        this.replaceRange(base, base, '\n', {inputType});
        this.setSelection(base + 1 + block.prefix.length);
        return;
      }
      this.replaceVisibleRange(
        selection.start,
        selection.start,
        `\n${helpers.doc.continuation(block)}`,
        {
          inputType,
        },
      );
    }

    // Indents or outdents every list line the selection touches, keeping the
    // caret on the same visible characters.
    indent(selection, direction) {
      const first = this.visibleLocation(selection.start);
      const last = this.visibleLocation(selection.end);
      const texts = [];
      let changed = false;
      for (let index = first.line; index <= last.line; index++) {
        const line = this.lines[index];
        const next = helpers.doc.indentSource(line.text, line.block, direction);
        texts.push(next ?? line.text);
        changed ||= next !== null;
      }
      if (!changed) return;
      const start = this.offsets.prefix(first.line);
      const end = this.offsets.prefix(last.line) + this.lines[last.line].text.length;
      this.replaceRange(start, end, texts.join('\n'), {inputType: 'insertReplacementText'});
      this.setSelection(
        this.sourceForVisible(first.line, first.visible),
        this.sourceForVisible(last.line, last.visible),
        selection.direction,
      );
      if (this.history.length) this.history.at(-1).selectionAfter = this.selection();
    }

    // Converts the selected lines into `kind` in place, keeping their inline
    // text. Applying a line's own kind turns it back into a paragraph. The
    // slash menu passes `line`, `body` and `caret` for the line it edits.
    setBlock(kind, options = {}) {
      const selection = this.selection();
      const first = options.line ?? this.visibleLocation(selection.start).line;
      const last = options.line ?? this.visibleLocation(selection.end).line;
      const lines = this.lines.slice(first, last + 1);
      if (lines.some((line) => line.fence.kind !== 'none')) return;
      const bodies = lines.map((line, position) =>
        position === 0 && options.body !== undefined
          ? options.body
          : line.text.slice(bodyStart(line.block)),
      );
      if (options.body === undefined && lines.every((line) => isBlock(line.block, kind)))
        kind = 'paragraph';
      let source;
      let caret;
      if (kind === 'code' || kind === 'divider') {
        const block = helpers.doc.blockSource(kind, bodies.join('\n'));
        source = block.source;
        caret = block.bodyStart + (options.caret ?? bodies.join('\n').length);
      } else {
        const converted = bodies.map((body) => helpers.doc.blockSource(kind, body));
        if (converted.some((block) => !block)) return;
        source = converted.map((block) => block.source).join('\n');
        caret =
          options.caret === undefined ? source.length : converted[0].bodyStart + options.caret;
      }
      const start = this.offsets.prefix(first);
      const end = this.offsets.prefix(last) + this.lines[last].text.length;
      this.replaceRange(start, end, source, {inputType: 'insertReplacementText'});
      this.setSelection(start + caret);
      const transaction = this.history.at(-1);
      if (transaction) {
        transaction.selectionBefore = options.selectionBefore || selection;
        transaction.selectionAfter = this.selection();
      }
    }

    toggleTodo(line) {
      const block = line.block.type === 'todo' ? line.block : line.block.inner;
      if (block?.type !== 'todo') return;
      const base = this.offsets.prefix(line.index);
      const next = line.text.replace(
        /\[([ xX]?)\]/,
        (_, mark) => `[${/[xX]/.test(mark) ? ' ' : 'x'}]`,
      );
      this.replaceRange(base, base + line.text.length, next, {inputType: 'insertReplacementText'});
    }
  }

  global.VylkZenBlocks = {
    blockShortcut,
    attach(prototype, injected) {
      helpers = injected;
      for (const name of Object.getOwnPropertyNames(BlockMethods.prototype))
        if (name !== 'constructor') prototype[name] = BlockMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
