(function (global) {
  'use strict';

  const navigation = global.VylkZenNavigation;

  const caretKeys = new Set(
    'ArrowUp ArrowDown ArrowLeft ArrowRight Home End PageUp PageDown'.split(' '),
  );
  const modifiers = new Set(['Shift', 'Control', 'Alt', 'Meta']);

  // The keys pressed together, as `Mod+Shift+z`. `Mod` is Ctrl or Cmd.
  function chordOf({key = '', ctrlKey, metaKey, altKey, shiftKey}) {
    const mod = (ctrlKey || metaKey) && 'Mod';
    const name = key.length === 1 ? key.toLowerCase() : key;
    return [mod, altKey && 'Alt', shiftKey && 'Shift', name].filter(Boolean).join('+');
  }

  const format = (kind) => (editor) => void editor.applyFormat(kind);

  // What the keys do. One that returns false leaves them to the browser.
  const commands = {
    // Alt+Shift+Left/Right stays word selection on macOS.
    'Alt+Shift+ArrowUp': (editor) => editor.moveSelected(-1),
    'Alt+Shift+ArrowDown': (editor) => editor.moveSelected(1),
    'Alt+F10': (editor) => void editor.openBlockMenu(),
    Escape: (editor) => editor.escapeEditor(),
    'Mod+z': (editor) => editor.undo(),
    'Mod+Shift+z': (editor) => editor.redo(),
    'Mod+y': (editor) => editor.redo(),
    'Mod+Home': (editor) => editor.goTo(editor.noteStart()),
    'Mod+End': (editor) => editor.goTo(editor.noteEnd()),
    // The browser's own Select all stops short when a table ends the note.
    'Mod+a': (editor) => void editor.selectNote(),
    'Mod+Enter': (editor) => editor.toggleTodos(),
    Tab: (editor) => editor.tab(1),
    'Shift+Tab': (editor) => editor.tab(-1),
    // The same levels without the moves Tab makes elsewhere, where the key is the browser's.
    'Mod+]': (editor, {metaKey}) => !metaKey && editor.changeLevel(editor.selection(), 1) !== null,
    'Mod+[': (editor, {metaKey}) => !metaKey && editor.changeLevel(editor.selection(), -1) !== null,
    'Mod+u': format('underline'),
    'Mod+`': format('codespan'),
    'Mod+Shift+e': format('codespan'),
    'Mod+Shift+x': format('del'),
    'Mod+e'(editor) {
      const {start, end} = editor.selection();
      if (start === end) return false;
      editor.applyFormat('codespan');
    },
  };

  // What keys do before the browser sees them.
  class Keys {
    onKeyDown(event) {
      this.flushPointerReveal();
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      this.touch();
      this.leaveTodoBox();
      const chord = chordOf(event);
      const modifierOnly = modifiers.has(event.key);
      // A vertical run keeps the pixel column that started it, so five
      // presses down and five back return to the exact caret.
      const keepsColumn = /^(?:ArrowUp|ArrowDown|Shift\+Arrow\w+)$/.test(chord);
      if (!modifierOnly && !keepsColumn) this.selectionGoalX = null;
      for (const list of [this.slash, this.mention])
        if (list?.isOpen() && list.onKey(event)) return;
      const leaves = this.escaped && event.key === 'Tab';
      if (!modifierOnly) this.escaped = false;
      if (leaves) {
        event.preventDefault();
        this.element.blur();
        this.element.dispatchEvent(new global.CustomEvent('zenleave', {bubbles: true}));
        return;
      }
      if (
        this.keyTable(event) ||
        this.keyFormula(event) ||
        this.blockArrow(event) ||
        this.shiftArrow(event) ||
        this.math?.key(event)
      )
        return;
      if (chord === 'Mod+Shift+v') this.pastePlain = true;
      if (Object.hasOwn(commands, chord)) {
        if (commands[chord](this, event) !== false) event.preventDefault();
      } else if (caretKeys.has(event.key)) {
        if (event.key.startsWith('Page')) this.clearNodeSelection();
        this.leavePlace();
      }
    }

    // The caret goes elsewhere, so what is typed next has nothing to do with the last.
    leavePlace() {
      this.pendingFormats = null;
      this.typingGroup = null;
      this.typedIndent = null;
      this.cancelTypingAnchor();
    }

    moveSelected(direction) {
      this.clearNodeSelection();
      this.moveBlock(direction);
    }

    goTo(offset) {
      this.leavePlace();
      this.clearNodeSelection();
      this.setSelection(offset);
      this.scheduleTypingAnchor();
    }

    // Tab never moves the focus: only Escape and then Tab leaves the editor. Lists
    // indent, code indents with spaces, a section title steps into its body and the
    // body steps back. Tables handle Tab before this.
    tab(direction) {
      const selection = this.selection();
      const first = this.offsets.locate(selection.start).line;
      const last = this.offsets.locate(selection.end).line;
      const rows = this.lines.slice(first, last + 1);
      if (rows.some(({block}) => block.type.startsWith('details-'))) {
        if (first === last) this.sectionTab(first, direction < 0);
        return;
      }
      const moved = this.changeLevel(selection, direction);
      const prose = moved === null && !rows.some((line) => line.fence.kind === 'inside');
      if (prose && direction < 0) this.sectionTab(first, true);
    }

    onKeyUp(event) {
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      if (event.key.toLowerCase() === 'v') this.pastePlain = false;
      if (event.shiftKey && (event.key === 'PageUp' || event.key === 'PageDown')) {
        navigation.snapFocus(this, event.key === 'PageUp' ? -1 : 1);
        return;
      }
      if (!event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key))
        this.scheduleTypingAnchor();
    }

    // Arrow keys move between blocks once the caret reaches the block's edge;
    // before that the browser's own line movement is right.
    blockArrow(event) {
      const step = {ArrowLeft: -1, ArrowRight: 1}[event.key];
      const byWord = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
      if (step && byWord && navigation.passFile(this, step, false)) {
        event.preventDefault();
        return true;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        const moved = navigation.moveHorizontal(this, direction);
        if (moved) event.preventDefault();
        return Boolean(moved);
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
      const moved = navigation.moveVertical(this, event.key === 'ArrowUp' ? -1 : 1);
      if (moved) event.preventDefault();
      return Boolean(moved);
    }

    // Shift+arrows extend the selection across visible blocks. A table cell
    // range is handled before this in `keyTable`; word/line keys stay native.
    shiftArrow(event) {
      if (!event.shiftKey || event.altKey) return false;
      if (event.ctrlKey || event.metaKey) {
        if (event.key === 'Home' || event.key === 'End') {
          const moved = navigation.extendToBound(this, event.key === 'Home' ? 'start' : 'end');
          if (moved) event.preventDefault();
          return Boolean(moved);
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
        const moved = navigation.extendParagraph(this, event.key === 'ArrowUp' ? -1 : 1);
        if (moved) event.preventDefault();
        return Boolean(moved);
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
      const moved = navigation.extendSelection(this, event.key);
      if (moved) event.preventDefault();
      return Boolean(moved);
    }

    navigateBlock(direction, options = {}) {
      return navigation.moveVertical(this, direction, options) || false;
    }

    // Escape clears a node selection. With nothing to close it only lets the next Tab
    // leave the editor, so that a press too many loses no typing. Zen mode keeps its own
    // Escape handling, which leaves the mode.
    escapeEditor() {
      if (this.nodeSelection) {
        this.clearNodeSelection();
        return true;
      }
      if (this.element.closest?.('#editor')?.classList.contains('zen-mode')) return false;
      this.escaped = true;
      this.announce('Press Tab to leave the editor');
      return true;
    }

    // Moves the selected list items a level in or out, or the selected lines of code by two
    // spaces. Returns whether anything moved, and null where there is neither.
    changeLevel(selection, direction) {
      const first = this.offsets.locate(selection.start).line;
      const last = this.offsets.locate(selection.end).line;
      const rows = this.lines.slice(first, last + 1);
      const text = ({block, fence}) =>
        fence.kind === 'none' && !['code', 'table', 'divider'].includes(block.type);
      if (rows.some((line) => text(line) && this.itemAround(line.index) >= 0))
        return this.indent(selection, direction);
      const code = ({block, fence}) => block.type === 'code' || fence.kind !== 'none';
      if (!rows.some(code) || rows.some(({block}) => block.type === 'math')) return null;
      if (direction > 0 && selection.start === selection.end) {
        this.replaceSelection('  ');
        return true;
      }
      return this.shiftCode(selection, direction);
    }
  }

  global.VylkZenEditor.add(Keys);
})(typeof window !== 'undefined' ? window : globalThis);
