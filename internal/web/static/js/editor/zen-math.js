(function (global) {
  'use strict';

  // The rendered formula lives in the opener row and is a pure function of the
  // source lines. This controller repaints only the blocks a refresh touched and
  // owns the caret rules at the block's edges.
  function create({document, window, getEditor}) {
    // A note without formulas never pays for a controller or a document listener.
    let listeners = null;

    function ensureListeners() {
      if (listeners) return;
      listeners = new window.AbortController();
      document.addEventListener(
        'vylkmathready',
        () => {
          const surface = getEditor()?.element;
          if (!surface) return;
          for (const preview of surface.querySelectorAll(
            '[data-zen-math-preview][aria-busy="true"]',
          ))
            paint(preview, preview.dataset.mathSource);
          for (const formula of surface.querySelectorAll('.zen-md-math[data-state="pending"]'))
            paintInline(formula);
        },
        {signal: listeners.signal},
      );
    }

    function bodySource(editor, anchor) {
      const lines = [];
      for (let index = anchor + 1; index < editor.lines.length; index++) {
        const entry = editor.lines[index];
        if (entry.block.math?.anchor !== anchor) break;
        if (entry.block.math.role === 'body') lines.push(entry.block.body ?? entry.text);
      }
      return lines.join('\n');
    }

    function paint(preview, source) {
      if (!source.trim()) {
        preview.replaceChildren();
        preview.dataset.state = 'empty';
        preview.removeAttribute('aria-busy');
        return;
      }
      const result = global.VylkMath.render(source);
      if (result.pending) {
        preview.setAttribute('aria-busy', 'true');
        if (!preview.firstChild) {
          const pending = document.createElement('p');
          pending.className = 'zen-math-pending';
          pending.textContent = 'Rendering math…';
          preview.replaceChildren(pending);
        }
        return;
      }
      preview.removeAttribute('aria-busy');
      if (result.error) {
        preview.dataset.state = 'error';
        const message = document.createElement('p');
        message.className = 'zen-math-error';
        message.textContent = result.error;
        preview.replaceChildren(message);
        return;
      }
      preview.dataset.state = 'ready';
      global.VylkMath.mount(document, preview, result.html);
    }

    // What each inline formula shows. A line's update keeps the element but not its state.
    const painted = new WeakMap();

    function paintInline(formula) {
      const view = formula.firstChild;
      const {tex} = view.dataset;
      let shown = painted.get(view);
      if (shown?.tex !== tex || shown.state === 'pending') {
        const result = global.VylkMath.render(tex, {inline: true});
        const state = result.html ? 'ready' : result.pending ? 'pending' : 'error';
        shown = {tex, state, message: result.error || ''};
        painted.set(view, shown);
        const root = view.shadowRoot || view.attachShadow({mode: 'open'});
        global.VylkMath.mount(document, root, result.html);
      }
      formula.dataset.state = shown.state;
      formula.toggleAttribute('title', Boolean(shown.message));
      if (shown.message) formula.title = shown.message;
    }

    // A touch screen cannot find the source row by tapping the preview alone,
    // so every formula carries a visible edit control.
    function ensureEdit(editor, anchor) {
      const element = editor.lines[anchor]?.element;
      if (!element || element.querySelector(':scope > .zen-math-edit')) return;
      const button = global.VylkZenInline.iconButton('zen-math-edit', 'Edit formula', 'edit');
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const current = getEditor();
        const body = current?.lines[anchor + 1];
        if (!body) return;
        current.focus();
        current.setSelection(current.offsets.prefix(body.index));
      });
      element.append(button);
    }

    function sync(from, to) {
      const editor = getEditor();
      if (!editor) return;
      const first = Math.max(0, from);
      const last = Math.min(to, editor.lines.length - 1);
      for (let index = first; index <= last; index++) {
        const line = editor.lines[index];
        if (line?.state.formulas.length) {
          ensureListeners();
          line.element.querySelectorAll('.zen-md-math').forEach(paintInline);
        }
        if (line?.block.type !== 'math-open') continue;
        ensureListeners();
        const preview = line.element.querySelector?.('[data-zen-math-preview]');
        if (!preview) continue;
        const source = bodySource(editor, line.block.math.anchor);
        if (preview.dataset.mathSource === source && (preview.firstChild || !source)) continue;
        preview.dataset.mathSource = source;
        paint(preview, source);
        ensureEdit(editor, index);
      }
    }

    // ArrowUp/Down at a formula's edge crosses its hidden fence rows: out of
    // the source to the neighbouring line, or from a neighbour into the source.
    function key(event) {
      const editor = getEditor();
      const direction = {ArrowUp: -1, ArrowDown: 1}[event.key];
      if (!editor || !direction || event.isComposing) return false;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      const selection = editor.selection();
      if (selection.start !== selection.end) return false;
      const {line: index, visible} = editor.visibleLocation(selection.start);
      const line = editor.lines[index];
      const edge = direction < 0 ? 0 : global.VylkZenInline.visibleLength(line?.element);
      if (!line || visible !== edge) return false;
      const near = editor.lines[index + direction]?.block.type;
      let target = null;
      if (line.block.type === 'math' && near !== 'math')
        target = editor.nearestVisibleLine(direction < 0 ? index - 2 : index + 1, direction);
      else if (near === (direction < 0 ? 'math-close' : 'math-open'))
        target =
          editor.lines[index + 2 * direction]?.block.type === 'math' ? index + 2 * direction : null;
      if (target === null || target < 0) return false;
      event.preventDefault();
      editor.pendingFormats = null;
      editor.typingGroup = null;
      editor.setSelection(direction < 0 ? editor.lineEnd(target) : editor.offsets.prefix(target));
      return true;
    }

    return {
      sync,
      key,
      destroy() {
        listeners?.abort();
      },
    };
  }

  global.VylkZenMath = {
    create,
  };
})(typeof window !== 'undefined' ? window : globalThis);
