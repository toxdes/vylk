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
      this.slash?.close();
      const step = this.history.pop();
      if (!step) return;
      this.replaceRange(step.start, step.start + step.inserted.length, step.removed, {
        inputType: 'historyUndo',
        record: false,
      });
      this.restoreSelection(step.selectionBefore);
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
    attach(prototype) {
      for (const name of Object.getOwnPropertyNames(HistoryMethods.prototype))
        if (name !== 'constructor') prototype[name] = HistoryMethods.prototype[name];
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
