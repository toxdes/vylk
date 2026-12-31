(function (global) {
  'use strict';

  function create({document, onInput, onLengthChange, window}) {
    const textarea = document.querySelector('#note-content');
    const zenElement = document.querySelector('#zen-source-editor');
    let zenEditor = null;
    // A note set while Zen is hidden is rendered when Zen is next shown.
    let zenStale = false;
    let writingPosition = null;
    let restoredScroll = false;
    // Set for a note that Rich shows in other forms than it is written in.
    let forms = null;

    // Whether Rich still holds the note as it was put there in those forms. Until its first
    // edit, and again when that is undone, the note is saved as it was written.
    const asWritten = () => Boolean(forms) && zenEditor.value === forms.text;
    const noteInZen = () => (asWritten() ? forms.source : zenEditor.value);
    const inZen = (offset) => (asWritten() ? forms.inRich(offset) : offset);
    const inNote = (offset) => (asWritten() ? forms.inNote(offset) : offset);

    function setZenValue() {
      forms = window.VylkZenForms?.toRich(textarea.value) || null;
      zenEditor.setValue(forms?.text ?? textarea.value);
      zenEditor.setSelection(inZen(textarea.selectionStart), inZen(textarea.selectionEnd));
    }

    function ensureZenEditor() {
      if (!zenEditor && zenElement && window.VylkZenEditor) {
        zenEditor = new window.VylkZenEditor(zenElement);
        setZenValue();
        zenEditor.addEventListener('input', (event) => {
          // Synchronizing the inactive editor on a view change is not a new
          // user edit; its textarea change has already been saved/queued.
          if (!zenEditor.active) return;
          onInput({
            inputType: event.detail?.inputType || '',
            data: event.detail?.data ?? null,
            length: event.detail?.length ?? zenEditor.length,
          });
        });
      }
      return zenEditor;
    }

    function zenActive() {
      return Boolean(zenEditor?.active);
    }

    // The note as it is saved.
    function value() {
      return zenActive() ? noteInZen() : textarea?.value || '';
    }

    // The text being edited, which the offsets of a selection or an edit belong to.
    function editedText() {
      return zenActive() ? zenEditor.value : textarea?.value || '';
    }

    function selection() {
      if (zenActive()) return zenEditor.selection();
      return {
        start: textarea?.selectionStart || 0,
        end: textarea?.selectionEnd || 0,
        direction: textarea?.selectionDirection || 'none',
      };
    }

    function setValue(nextValue, selectionStart = 0, selectionEnd = selectionStart) {
      writingPosition = null;
      restoredScroll = false;
      const source = String(nextValue ?? '');
      textarea.value = source;
      textarea.setSelectionRange(selectionStart, selectionEnd);
      // Setting a note snapshot is a document boundary, including while Zen is
      // inactive. Never carry one note's undo history into another note.
      if (zenEditor?.active) {
        setZenValue();
        zenElement.scrollTop = 0;
      } else if (zenEditor) {
        if (!zenStale) zenEditor.setValue('');
        forms = null;
        zenStale = true;
      }
      onLengthChange(source.length);
    }

    // The lines in view and where they are. What is out of view may not be laid out.
    function linesInView() {
      const view = zenElement.getBoundingClientRect();
      const inView = (element) => {
        const {top, bottom} = element.getBoundingClientRect();
        return bottom > view.top && top < view.bottom;
      };
      const line = '[data-zen-line]';
      return [...zenElement.children]
        .filter(inView)
        .flatMap((part) => (part.matches(line) ? [part] : [...part.querySelectorAll(line)]))
        .filter(inView)
        .map((element) => ({element, top: element.getBoundingClientRect().top}));
    }

    // The open note as another device changed it: the caret and what is in view stay. Only the
    // lines that differ are drawn again, so a file that is playing goes on.
    function updateValue(nextValue) {
      const {start, end, direction} = selection();
      const before = editedText();
      if (!zenActive()) {
        const {scrollTop} = textarea;
        setValue(nextValue);
        const moved = window.VylkZenText.movedOffset(before, editedText());
        textarea.setSelectionRange(moved(start), moved(end), direction);
        const stay = () => (textarea.scrollTop = scrollTop);
        stay();
        // Firefox scrolls a textarea to its caret a moment later.
        window.requestAnimationFrame(stay);
        return;
      }
      // At its top, a note shows what was added there.
      const lines = zenElement.scrollTop > 0 ? linesInView() : [];
      const source = String(nextValue ?? '');
      writingPosition = null;
      textarea.value = source;
      zenEditor.resetSession();
      // Not an edit made here.
      zenEditor.active = false;
      forms = window.VylkZenForms?.toRich(source) || null;
      const text = forms?.text ?? source;
      const moved = window.VylkZenText.movedOffset(before, text);
      zenEditor.applyValue(text, moved(start), moved(end), direction);
      zenEditor.cancelTypingAnchor();
      zenEditor.active = true;
      onLengthChange(source.length);
      const kept = lines.find(({element}) => element.isConnected);
      if (kept) zenElement.scrollTop += kept.element.getBoundingClientRect().top - kept.top;
    }

    function activateZen() {
      const editor = ensureZenEditor();
      if (!editor || editor.active) return;
      if (zenStale) {
        zenStale = false;
        setZenValue();
        zenElement.scrollTop = 0;
      }
      const {value: source, selectionStart, selectionEnd, selectionDirection} = textarea;
      const changed = noteInZen() !== source;
      const kept = writingPosition?.note;
      if (
        changed ||
        kept?.start !== selectionStart ||
        kept?.end !== selectionEnd ||
        (selectionStart !== selectionEnd && kept?.direction !== selectionDirection)
      )
        writingPosition = null;
      if (changed) {
        forms = window.VylkZenForms?.toRich(source) || null;
        editor.applyValue(forms?.text ?? source);
      }
      const visibleOffset = (offset) => {
        const link = editor.linkAt(inZen(offset));
        return link?.safeHref && inZen(offset) > link.labelEnd ? link.end : inZen(offset);
      };
      editor.setSelection(
        visibleOffset(selectionStart),
        visibleOffset(selectionEnd),
        selectionDirection,
      );
      editor.cancelTypingAnchor();
      editor.active = true;
    }

    function suspendZenWriting() {
      if (!zenActive() || writingPosition) return;
      if (zenEditor.composing) zenEditor.finishComposition();
      const selection = zenEditor.selection();
      writingPosition = {selection, scrollTop: zenElement.scrollTop};
      zenEditor.clearEditingState();
    }

    function resumeZenWriting() {
      if (!zenActive() || !writingPosition) return;
      const {selection, scrollTop} = writingPosition;
      writingPosition = null;
      zenEditor.setSelection(selection.start, selection.end, selection.direction);
      zenElement.scrollTop = scrollTop;
      restoredScroll = true;
      window.requestAnimationFrame(() => {
        restoredScroll = false;
      });
    }

    function resetZenSession() {
      writingPosition = null;
      restoredScroll = false;
      zenEditor?.resetSession();
    }

    function deactivateZen() {
      if (!zenActive()) return;
      suspendZenWriting();
      const {start, end, direction} = writingPosition.selection;
      writingPosition.note = {start: inNote(start), end: inNote(end), direction};
      textarea.value = noteInZen();
      textarea.setSelectionRange(inNote(start), inNote(end), direction);
      zenEditor.active = false;
    }

    function focus() {
      if (zenActive()) {
        zenEditor.focus({preventScroll: true});
        if (!restoredScroll)
          window.requestAnimationFrame(() => zenEditor?.ensureSelectionVisible());
      } else textarea?.focus({preventScroll: true});
    }

    return {
      activateZen,
      deactivateZen,
      editedText,
      resumeZenWriting,
      resetZenSession,
      focus,
      selection,
      setValue,
      textarea,
      updateValue,
      value,
      zenActive,
      zenEditor: () => zenEditor,
    };
  }

  global.VylkEditorSource = {create};
})(typeof window !== 'undefined' ? window : globalThis);
