(function (global) {
  'use strict';

  // A pause this long starts a new undo step.
  const pause = 500;

  // One step that does what `first` and then `second` did. `read` gives the
  // text after both.
  function mergeSteps(first, second, read) {
    const start = Math.min(first.start, second.start);
    const firstEnd = first.start + first.inserted.length;
    const end = Math.max(firstEnd, second.start + second.removed.length);
    const after = read(start, end + second.inserted.length - second.removed.length);
    const between =
      after.slice(0, second.start - start) +
      second.removed +
      after.slice(second.start - start + second.inserted.length);
    return {
      start,
      removed:
        between.slice(0, first.start - start) + first.removed + between.slice(firstEnd - start),
      inserted: after,
    };
  }

  // What starts a block, at the end of the text typed so far.
  const blockMark = /(^|[\s>])(-{3}|[-+*>]|#{1,6}|\d{1,9}[.)]|\[[ xX]?\])[ \t]*$/;
  const wholeMark = /(?:\*{3}|_{3}|`{3})$/;

  // The offsets where backslashes keep the mark that ends `text` as typed, or null.
  function blockEscapes(text) {
    const whole = wholeMark.exec(text);
    if (whole) return [0, 1, 2].map((offset) => whole.index + offset);
    const match = blockMark.exec(text);
    if (!match) return null;
    const [, lead, mark] = match;
    const start = match.index + lead.length;
    return [/^\d/.test(mark) ? start + mark.length - 1 : start];
  }

  // The same for the inline marks around what the character at `typed` completed.
  function inlineEscapes(spans, typed) {
    const escapes = new Set();
    let outer = null;
    for (const {kind, start, contentStart, contentEnd, end} of spans) {
      const inMark =
        (typed >= start && typed < contentStart) || (typed >= contentEnd && typed < end);
      // The marks of `***both***` are one run.
      const inRun = outer?.contentStart === start && outer.contentEnd === end;
      if (!inMark && !inRun) continue;
      if (['strong', 'em', 'del', 'codespan', 'math'].includes(kind)) {
        for (let offset = start; offset < contentStart; offset++) escapes.add(offset);
        for (let offset = contentEnd; offset < end; offset++) escapes.add(offset);
        outer = {contentStart, contentEnd};
      } else if (kind === 'underline') escapes.add(start).add(contentEnd);
      else escapes.add(kind === 'image' ? start + 1 : start);
    }
    return escapes.size ? [...escapes].sort((left, right) => left - right) : null;
  }

  // Undo steps, and the empty paragraph that is not saved until it has text.
  // `attach` copies these onto the editor prototype.
  class HistoryMethods {
    // A run of typing, or of deleting, is one step until a pause.
    recordChange({group, ...step}) {
      const now = global.performance.now();
      const previous = this.history.at(-1);
      const {selectionBefore} = step;
      const read = (start, end) => this.textBetween(start, end);
      const run =
        group &&
        this.typingGroup === group &&
        now - this.stepTime < pause &&
        previous?.selectionAfter.start === selectionBefore.start &&
        previous.selectionAfter.end === selectionBefore.end;
      step.selectionAfter = this.selection();
      if (this.draft) {
        const {selectionBefore: before} = this.draft;
        this.history.push({
          ...step,
          ...mergeSteps(this.draft, step, read),
          selectionBefore: before,
        });
        this.draft = null;
      } else if (run) {
        Object.assign(previous, mergeSteps(previous, step, read));
        previous.selectionAfter = step.selectionAfter;
      } else this.history.push(step);
      if (this.history.length > 200) this.history.shift();
      this.openStep = this.history.at(-1);
      this.stepTime = now;
      this.typingGroup = group;
      this.future = [];
    }

    // The typing that a character at the caret goes on with, as one step, and how many
    // steps hold it.
    typingRun() {
      const last = this.history.at(-1);
      const {start, end} = this.selection();
      if (last?.selectionAfter.start !== start || last.selectionAfter.end !== end) return null;
      const typed = this.history.at(-2);
      if (last.automatic && typed) {
        const both = mergeSteps(typed, last, (from, to) => this.textBetween(from, to));
        return {steps: 2, last, step: {...typed, ...both}};
      }
      const running =
        this.typingGroup === 'type' && global.performance.now() - this.stepTime < pause;
      return {steps: running ? 1 : 0, last, step: running && {...last}};
    }

    // A typed character that turned into formatting, such as the space after `-` or the
    // second `*`, leaves two undo steps: the text as typed, kept by backslashes, and its
    // change into formatting. `old` is the line before the character, `text` the line with
    // it, and `change` the step that did both.
    keepTyped(run, {base, old, text, typed, escapes, change}) {
      const last = this.history.at(-1);
      let literal = text;
      for (const at of [...escapes].reverse())
        literal = `${literal.slice(0, at)}\\${literal.slice(at)}`;
      const caret = base + typed + 1 + escapes.filter((at) => at <= typed).length;
      const step = mergeSteps({start: base, removed: literal, inserted: old}, change, (from, to) =>
        this.textBetween(from, to),
      );
      // The text between two offsets of the note as typed.
      const read = (from, to) => {
        const start = Math.min(from, step.start);
        const end = Math.max(to, step.start + step.removed.length);
        const around =
          this.textBetween(start, step.start) +
          step.removed +
          this.textBetween(
            step.start + step.inserted.length,
            end + step.inserted.length - step.removed.length,
          );
        return around.slice(from - start, to - start);
      };
      const rewrite = {start: base, removed: old, inserted: literal};
      const selection = {start: caret, end: caret, direction: 'none'};
      const plain = {
        selectionBefore: (run?.step || last).selectionBefore,
        ...(run?.step ? mergeSteps(run.step, rewrite, read) : rewrite),
        selectionAfter: selection,
      };
      const steps = (run?.steps || 0) + (last === run?.last ? 0 : 1);
      Object.assign(last, step, {automatic: true, selectionBefore: selection});
      this.history.splice(-Math.max(steps, 1), Math.max(steps, 1), plain, last);
      this.openStep = last;
      this.typingGroup = null;
    }

    // Looks at the character just typed at `typed` in line `index`, which was `old`.
    checkTyped(run, index, old, typed) {
      const {text, block, state} = this.lines[index];
      const hidden =
        block.type === 'divider'
          ? text.length
          : (block.prefix?.length || 0) + (block.inner?.prefix.length || 0);
      const spans = [...state.spans, ...state.formulas];
      const escapes =
        typed < hidden ? blockEscapes(text.slice(0, typed + 1)) : inlineEscapes(spans, typed);
      if (!escapes) {
        // `***` was the start of `***bold***`, not a divider.
        if (run?.steps === 2 && wholeMark.test(old)) {
          const last = this.history.at(-1);
          const step = mergeSteps(run.step, last, (from, to) => this.textBetween(from, to));
          this.history.splice(-3, 3, Object.assign(last, run.step, step));
          this.typingGroup = 'type';
        }
        return;
      }
      const base = this.offsets.prefix(index);
      const change = {start: base, removed: old, inserted: text};
      this.keepTyped(run, {base, old, text, typed, escapes, change});
    }

    // Runs a command that takes several edits as one undo step.
    inOneStep(command) {
      const before = this.history.length;
      command();
      const {history} = this;
      while (history.length > before + 1) {
        const last = history.pop();
        const step = history.at(-1);
        Object.assign(
          step,
          mergeSteps(step, last, (start, end) => this.textBetween(start, end)),
        );
        this.openStep = step;
        if (this.listEdit?.step === last) this.listEdit.step = step;
      }
    }

    // Ends a command: numbers the lists it touched, now that no edit sees offsets
    // move, and stores where it left the caret, for redo.
    settle() {
      this.settleLists();
      if (this.openStep) this.openStep.selectionAfter = this.selection();
      this.openStep = null;
    }

    // Gives the last undo step the selection from before a multi-step edit.
    amendLastStep(selectionBefore) {
      const step = this.history.at(-1);
      if (!step) return;
      step.selectionBefore = selectionBefore;
      step.selectionAfter = this.selection();
    }

    undo() {
      this.dropDraft();
      this.pendingFormats = null;
      this.typingGroup = null;
      this.closeLists();
      const step = this.history.pop();
      if (!step) return;
      this.replaceRange(step.start, step.start + step.inserted.length, step.removed, {
        inputType: 'historyUndo',
        record: false,
      });
      this.restoreSelection(step.selectionBefore);
      if (this.history.at(-1)?.automatic) this.keepPlace(step.selectionBefore.start);
      this.future.push(step);
    }

    redo() {
      this.dropDraft();
      this.pendingFormats = null;
      this.typingGroup = null;
      const step = this.future.pop();
      if (!step) return;
      this.replaceRange(step.start, step.start + step.removed.length, step.inserted, {
        inputType: 'historyRedo',
        record: false,
      });
      this.restoreSelection(step.selectionAfter);
      if (step.automatic) this.keepPlace(step.selectionAfter.start);
      this.history.push(step);
    }

    restoreSelection(selection) {
      if (selection) this.setSelection(selection.start, selection.end, selection.direction);
    }

    // Puts the caret in a new empty paragraph above the first block or below the
    // last. It is part of the note only once something is typed in it.
    startParagraph(direction) {
      this.dropDraft();
      const selectionBefore = this.selection();
      const {source} = this;
      const blank = direction < 0 ? /^\n*/.exec(source)[0] : /\n*$/.exec(source)[0];
      // A note without text is an empty paragraph already.
      const inserted = blank === source ? '' : '\n'.repeat(Math.max(0, 2 - blank.length));
      const start = direction < 0 ? 0 : this.length;
      if (inserted) {
        this.replaceRange(start, start, inserted, {record: false, draft: true});
        const caret = direction < 0 ? 0 : this.length;
        this.draft = {start, removed: '', inserted, selectionBefore, caret};
      }
      this.setSelection(direction < 0 ? 0 : this.length);
    }

    // The same below line `index`, for text that goes on after a picture or a file.
    startParagraphBelow(index) {
      this.dropDraft();
      const selectionBefore = this.selection();
      const {gap: inserted, caret: at} = this.paragraphBelow(index);
      const start = this.lineEnd(index);
      const caret = start + at;
      this.replaceRange(start, start, inserted, {record: false, draft: true});
      this.draft = {start, removed: '', inserted, selectionBefore, caret};
      this.setSelection(caret);
    }

    dropDraft() {
      const {draft} = this;
      if (!draft) return;
      this.draft = null;
      const {start, end, direction} = this.selection();
      const size = draft.inserted.length;
      const kept = (offset) =>
        offset < draft.start ? offset : Math.max(draft.start, offset - size);
      this.replaceRange(draft.start, draft.start + size, '', {record: false, draft: true});
      this.setSelection(kept(start), kept(end), direction);
    }

    // The empty paragraph goes when the caret leaves it.
    leaveDraft() {
      if (!this.draft || this.composing) return;
      const {start, end} = this.selection();
      if (start !== this.draft.caret || end !== this.draft.caret) this.dropDraft();
    }
  }

  global.VylkZenHistory = {
    blockEscapes,
    attach(prototype) {
      for (const name of Object.getOwnPropertyNames(HistoryMethods.prototype))
        if (name !== 'constructor') prototype[name] = HistoryMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
