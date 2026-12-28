(function (global) {
  'use strict';

  const navigation = global.VylkZenNavigation;

  const formatShortcuts = {
    u: 'underline',
    '`': 'codespan',
    x: 'del',
    e: 'codespan',
  };

  // What keys do before the browser sees them.
  class Keys {
    onKeyDown(event) {
      this.flushPointerReveal();
      if (!this.active || this.composing || event.isComposing || event.keyCode === 229) return;
      this.touch();
      this.leaveTodoBox();
      const shiftArrowKey =
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key);
      const modifierOnly = ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key);
      // A plain vertical run keeps the pixel column that started it, so five
      // presses down and five back return to the exact caret.
      const verticalArrow =
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown');
      if (!shiftArrowKey && !modifierOnly && !verticalArrow) this.selectionGoalX = null;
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
      if (this.keyTable?.(event)) return;
      if (this.keyFormula?.(event)) return;
      if (this.blockArrow?.(event)) return;
      if (this.shiftArrow?.(event)) return;
      if (this.math?.key?.(event)) return;
      const mod = event.ctrlKey || event.metaKey;
      // Alt+Shift+Left/Right stays word selection on macOS.
      if (event.altKey && event.shiftKey && !mod && /^Arrow(Up|Down)$/.test(event.key)) {
        event.preventDefault();
        this.clearNodeSelection();
        this.moveBlock(event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (event.altKey && !mod && !event.shiftKey && event.key === 'F10') {
        event.preventDefault();
        this.openBlockMenu();
        return;
      }
      if (
        event.key === 'Escape' &&
        !mod &&
        !event.altKey &&
        !event.shiftKey &&
        this.escapeEditor()
      ) {
        event.preventDefault();
        return;
      }
      if (
        [
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'Home',
          'End',
          'PageUp',
          'PageDown',
        ].includes(event.key)
      ) {
        if (event.key.startsWith('Page')) this.clearNodeSelection();
        this.pendingFormats = null;
        this.typingGroup = null;
        this.typedIndent = null;
        this.cancelTypingAnchor();
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 'v') this.pastePlain = true;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) this.redo();
        else this.undo();
      } else if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        this.redo();
      } else if (
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'Home' || event.key === 'End')
      ) {
        event.preventDefault();
        this.clearNodeSelection();
        this.setSelection(event.key === 'Home' ? this.noteStart() : this.noteEnd());
        this.scheduleTypingAnchor();
      } else if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
        // The browser's own Select all stops short when a table ends the note.
        event.preventDefault();
        this.selectNote();
      } else if (mod && !event.altKey && !event.shiftKey && event.key === 'Enter') {
        if (this.toggleTodos()) event.preventDefault();
      } else if (event.key === 'Tab' && !mod && !event.altKey) {
        // Tab never moves the focus: only Escape and then Tab leaves the editor. Lists
        // indent, code indents with spaces, a section title steps into its body and the
        // body steps back. Tables handle Tab before this branch.
        const selection = this.selection();
        const first = this.offsets.locate(selection.start).line;
        const last = this.offsets.locate(selection.end).line;
        const rows = this.lines.slice(first, last + 1);
        const sectionRow = (line) =>
          ['details-open', 'details-summary', 'details-close'].includes(line.block.type);
        if (rows.some(sectionRow)) {
          if (first === last) this.sectionTab(first, event.shiftKey);
        } else {
          const moved = this.changeLevel(selection, event.shiftKey ? -1 : 1);
          const prose = moved === null && !rows.some((line) => line.fence.kind === 'inside');
          if (prose && event.shiftKey) this.sectionTab(first, true);
        }
        event.preventDefault();
      } else if (
        event.ctrlKey &&
        !(event.metaKey || event.altKey || event.shiftKey) &&
        (event.key === ']' || event.key === '[')
      ) {
        // The same levels without the moves Tab makes elsewhere, where the key is the browser's.
        if (this.changeLevel(this.selection(), event.key === ']' ? 1 : -1) !== null)
          event.preventDefault();
      } else if (mod && !event.altKey) {
        const key = event.key.toLowerCase();
        const kind = formatShortcuts[key];
        // Ctrl+Shift+U belongs to Attach files; only unshifted U and backtick
        // are formatting aliases. E and X require the shift modifier.
        const allowed =
          key === 'u' || key === '`'
            ? !event.shiftKey
            : key === 'x' || key === 'e'
              ? event.shiftKey
              : false;
        if (kind && allowed) {
          event.preventDefault();
          this.applyFormat(kind);
        } else if (key === 'e' && !event.shiftKey) {
          const selection = this.selection();
          if (selection.start !== selection.end) {
            event.preventDefault();
            this.applyFormat('codespan');
          }
        }
      }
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
