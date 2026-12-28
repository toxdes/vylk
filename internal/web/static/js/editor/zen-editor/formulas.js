(function (global) {
  'use strict';

  const formulaIn = (node) => (node?.classList?.contains('zen-md-math') ? node : null);

  // Its hidden view must not be a caret stop.
  function showSource(formula, shown) {
    formula.classList.toggle('is-editing', shown);
    if (shown) formula.firstChild.removeAttribute('contenteditable');
    else formula.firstChild.contentEditable = 'false';
  }

  // The formula the caret is in or beside.
  function formulaAt({focusNode: node, focusOffset: offset}) {
    const around = global.VylkZenInline.closest(node, '.zen-md-math');
    if (around) return around;
    if (node.nodeType !== 3)
      return formulaIn(node.childNodes[offset]) || formulaIn(node.childNodes[offset - 1]);
    return (
      (offset === node.length && formulaIn(node.nextSibling)) ||
      (offset === 0 && formulaIn(node.previousSibling)) ||
      null
    );
  }

  // Inline formulas show their source while the caret is in them.
  class Formulas {
    // A formula shows its source while the caret touches it. A selected range shows the
    // formulas as they are.
    syncFormula() {
      const selection = global.getSelection?.();
      if (!selection || this.untouched) return;
      const inside = this.element.contains(selection.focusNode);
      if (inside && !selection.isCollapsed) return;
      const open = inside ? formulaAt(selection) : null;
      if (this.openFormula && this.openFormula !== open) showSource(this.openFormula, false);
      this.openFormula = open;
      if (open) showSource(open, true);
    }

    // Browsers stop twice at a formula's edge and lose the end of a line that a formula
    // starts or ends, so the keys that pass one are handled here.
    keyFormula(event) {
      const {key, shiftKey} = event;
      if (event.altKey || event.ctrlKey || event.metaKey) return false;
      const selection = global.getSelection?.();
      const element = global.VylkZenInline.closest(selection?.focusNode, '[data-zen-line]');
      const formulas = element?.querySelectorAll('.zen-md-math');
      if (!formulas?.length || !this.element.contains(element)) return false;
      if (key === 'Home' || key === 'End') {
        if (!selection.modify) return false;
        // Over plain source the browser finds the row's edge.
        for (const formula of formulas) showSource(formula, true);
        const direction = key === 'Home' ? 'backward' : 'forward';
        selection.modify(shiftKey ? 'extend' : 'move', direction, 'lineboundary');
        this.syncFormula();
        for (const formula of formulas)
          if (formula !== this.openFormula) showSource(formula, false);
      } else {
        const step = {ArrowLeft: -1, ArrowRight: 1}[key];
        if (!step || shiftKey || !selection.isCollapsed || !this.openFormula) return false;
        const cell = this.currentCell?.();
        const {line, visible} = cell || this.visibleLocation(this.selection().start);
        const index = cell ? line.index : line;
        const state = cell ? cell.cell.state : this.lines[index].state;
        const next = visible + step;
        // Half of a character outside the basic plane is no place for the caret.
        const half = /[\udc00-\udfff]/.test(state.text[next] ?? '');
        if (next < 0 || next > state.visible || half) return false;
        if (cell) this.cellCaret(index, cell.column, next);
        else this.setSelection(this.sourceForVisible(index, next));
      }
      event.preventDefault();
      this.pendingFormats = null;
      this.typingGroup = null;
      return true;
    }

    // A click on a formula puts the caret at the end of its source. The press may already
    // show the source and move the text, so it decides which formula was clicked.
    openPressedFormula() {
      const formula = this.pressedFormula;
      this.pressedFormula = null;
      if (!formula?.isConnected || !global.getSelection?.()?.isCollapsed) return false;
      const source = formula.lastChild.firstChild;
      this.setSelection(this.pointOffset(source, source.length - 1));
      return true;
    }
  }

  global.VylkZenEditor.add(Formulas);
})(typeof window !== 'undefined' ? window : globalThis);
