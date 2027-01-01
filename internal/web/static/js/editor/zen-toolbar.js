(function (global) {
  'use strict';

  const actions = [
    {id: 'ai', label: 'Use AI', icon: 'sparkles'},
    {id: 'style', label: 'Text style', icon: 'letter-case', block: 'paragraph'},
    {id: 'bold', label: 'Bold', icon: 'bold', kind: 'strong'},
    {id: 'italic', label: 'Italic', icon: 'italic', kind: 'em'},
    {id: 'strike', label: 'Strikethrough', icon: 'strikethrough', kind: 'del'},
    {id: 'underline', label: 'Underline', icon: 'underline', kind: 'underline'},
    {id: 'link', label: 'Link', icon: 'link'},
    {id: 'quote', label: 'Quote', icon: 'quote', block: 'quote'},
    {id: 'code', label: 'Inline code', icon: 'code', kind: 'codespan'},
    {id: 'codeblock', label: 'Code block', icon: 'code-block', block: 'code'},
    {id: 'bullet', label: 'Bulleted list', icon: 'list', block: 'bullet'},
    {id: 'ordered', label: 'Numbered list', icon: 'list-ordered', block: 'ordered'},
    {id: 'todo', label: 'Checklist', icon: 'check-square', block: 'todo'},
    {id: 'divider', label: 'Divider', icon: 'minus', block: 'divider'},
  ];
  const byID = new Map(actions.map((action) => [action.id, action]));
  const toggles = new Set(['quote', 'bullet', 'ordered', 'todo']);
  const styles = [
    {action: 'paragraph', label: 'Text', icon: 'letter-t'},
    {action: 'heading-1', label: 'Heading 1', icon: 'h1'},
    {action: 'heading-2', label: 'Heading 2', icon: 'h2'},
    {action: 'heading-3', label: 'Heading 3', icon: 'h3'},
  ];

  // Shared by the Zen toolbar and the AI selection launcher. The element's own
  // padding is the gutter; topBoundary keeps it below sticky editor chrome.
  // Menus owned by a block pass `preferBelow` so they never cover that block.
  // The docked view bar is fixed to the bottom of a phone; a popover may not
  // sit under it. On a desktop the same toolbar sits above the panels.
  function dockedBarTop(window) {
    const bar = window.document?.querySelector('#editor .editor-toolbar');
    const box = bar?.getBoundingClientRect?.();
    const height = window.visualViewport?.height || window.innerHeight;
    return box && box.height > 0 && box.top > height / 2 ? box.top : null;
  }

  function placeNearSelection(
    window,
    element,
    rect,
    topBoundary = 0,
    gap = 6,
    preferBelow = false,
  ) {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth;
    const height = viewport?.height || window.innerHeight;
    const limit = Math.min(top + height, dockedBarTop(window) ?? top + height);
    const gutter = parseFloat(window.getComputedStyle(element).paddingLeft) || 0;
    const origin = element.ownerDocument.body.getBoundingClientRect().left;
    element.style.maxWidth = `${Math.max(0, width - origin - gutter * 2)}px`;
    element.style.maxHeight = `${Math.max(0, limit - top - gutter * 2)}px`;
    const barWidth = element.offsetWidth;
    const barHeight = element.offsetHeight;
    const x = Math.max(
      left + origin + gutter,
      Math.min(
        rect.left + rect.width / 2 - barWidth / 2,
        left + width - origin - barWidth - gutter,
      ),
    );
    element.style.left = `${x - origin}px`;
    const rectBottom = rect.bottom ?? rect.top + (rect.height || 0);
    const minimum = Math.max(top + gutter, topBoundary);
    const maximum = limit - barHeight - gutter;
    const above = rect.top - barHeight - gap;
    const below = rectBottom + gap;
    let y = preferBelow ? below : above;
    if (preferBelow ? y > maximum : y < minimum) y = preferBelow ? above : below;
    element.style.top = `${Math.max(minimum, Math.min(y, maximum))}px`;
  }

  function create({
    document,
    window,
    getEditor,
    isLocked,
    onUnsupported = () => {},
    // Opens AI with the selected text. AI stays out of Zen mode.
    canUseAI = () => false,
    useAI = () => {},
    // The link the caret or the selection is in, with the space it and the toolbar take; or null.
    onLink = () => {},
  }) {
    const toolbar = document.createElement('div');
    toolbar.id = 'zen-selection-toolbar';
    toolbar.className = 'popover icon-toolbar zen-selection-toolbar';
    toolbar.hidden = true;
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Format selected text');
    toolbar.setAttribute('aria-keyshortcuts', 'Alt+F10');
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.dataset.zenFormat = action.id;
      button.setAttribute('aria-label', action.label);
      button.title = action.label;
      button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${action.icon}"></use></svg>`;
      toolbar.append(button);
    }
    toolbar.querySelector('[data-zen-format="ai"]').hidden = true;
    const styleButton = toolbar.querySelector('[data-zen-format="style"]');
    styleButton.setAttribute('aria-haspopup', 'menu');
    styleButton.setAttribute('aria-expanded', 'false');
    const styleMenu = global.VylkZenMenu.create({document, window});
    document.body.append(toolbar);
    const listeners = new window.AbortController();
    const {signal} = listeners;
    let anchor = null;
    let frame = null;
    let dismissed = null;
    let toolbarSelection = null;
    // The text as the last update saw it.
    let seen = null;

    function available() {
      const editor = getEditor();
      return editor?.active &&
        !editor.composing &&
        !editor.selecting &&
        !isLocked() &&
        !editor.element.closest('.hidden, .panel-hidden')
        ? editor
        : null;
    }

    function hide() {
      toolbar.hidden = true;
      onLink(null);
      linkBox.hide();
      anchor = null;
      toolbarSelection = null;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
    }

    // By touch, text is selected with the phone's own handles and menu around it. The toolbar
    // stays clear of them: it takes the place of the view bar, above the keyboard.
    function dock() {
      const docked = window.matchMedia('(pointer: coarse)').matches;
      toolbar.classList.toggle('is-docked', docked);
      if (!docked) return false;
      const {offsetTop = 0, height = window.innerHeight} = window.visualViewport || {};
      toolbar.removeAttribute('style');
      toolbar.style.bottom = `${Math.max(0, window.innerHeight - offsetTop - height)}px`;
      return true;
    }

    function selectedLink(editor, selection) {
      return editor.linkAt?.(selection.start, selection.end) || null;
    }

    function rectOf(rects, near) {
      return {
        left: near.left,
        width: near.width,
        top: Math.min(...rects.map((rect) => rect.top)),
        bottom: Math.max(...rects.map((rect) => rect.bottom)),
      };
    }

    function update() {
      frame = null;
      const editor = available();
      if (!editor) return hide();
      if (linkBox.isOpen() || styleMenu.isOpen() || toolbar.contains(document.activeElement))
        return;
      const selection = window.getSelection();
      if (
        !selection?.rangeCount ||
        !editor.element.contains(selection.anchorNode) ||
        !editor.element.contains(selection.focusNode)
      )
        return hide();
      const offsets = editor.selection();
      if (
        editor.pendingFormats &&
        (offsets.start !== offsets.end || offsets.start !== editor.pendingFormats.caret)
      )
        editor.pendingFormats = null;
      if (
        dismissed?.editor === editor &&
        dismissed.revision === editor.documentRevision &&
        dismissed.start === offsets.start &&
        dismissed.end === offsets.end
      )
        return;
      dismissed = null;
      const typed = seen !== null && seen !== editor.source;
      seen = editor.source;
      const link = selectedLink(editor, offsets);
      const linkElement = link && editor.linkElement(link);
      // A caret gets the toolbar where it moves into a link, not where typing leaves it.
      if (selection.isCollapsed) {
        if (typed) dismissed = {...offsets, editor, revision: editor.documentRevision};
        if (typed || !linkElement || editor.touched) return hide();
      }
      const shown = selection.isCollapsed ? linkElement : selection.getRangeAt(0);
      const rects = [...shown.getClientRects()].filter((rect) => rect.height);
      const near = offsets.direction === 'backward' ? rects[0] : rects.at(-1);
      // Clear of every selected line: above the first or below the last.
      anchor = near ? rectOf(rects, near) : editor.caretRect();
      if (!anchor || document.activeElement !== editor.element) return hide();
      const docked = dock();
      const bounds = editor.element.getBoundingClientRect();
      if (!docked && (anchor.bottom < bounds.top || anchor.top > bounds.bottom)) return hide();
      toolbar.hidden = false;
      const states = editor.inlineFormatStates(offsets.start, offsets.end);
      const blocks = editor.canSetBlock();
      const inBlocks = blocks ? editor.blockStates() : {};
      for (const button of toolbar.querySelectorAll('button')) {
        const action = byID.get(button.dataset.zenFormat);
        const kind = action?.kind;
        if (action?.id === 'ai') button.hidden = selection.isCollapsed || !canUseAI();
        if (action?.block) button.disabled = !blocks;
        if (toggles.has(action?.block))
          button.setAttribute('aria-pressed', String(inBlocks[action.block] ?? false));
        if (kind) {
          button.disabled = !editor.canFormat(offsets.start, offsets.end);
          button.setAttribute('aria-pressed', String(states[kind] ?? false));
        }
        if (button.dataset.zenFormat === 'link') {
          button.disabled = !editor.canLinkSelection(offsets.start, offsets.end);
          button.setAttribute('aria-label', link ? 'Edit link' : 'Link');
          // Not `aria-pressed`: the button edits the link, it does not take it off.
          button.classList.toggle('is-active', Boolean(link));
          button.title = button.disabled
            ? 'Select text on one line, outside other links'
            : link
              ? 'Edit link'
              : 'Link';
        }
      }
      if (!docked) placeNearSelection(window, toolbar, anchor);
      if (!linkElement || editor.touched) onLink(null);
      else onLink(linkElement, rectOf([anchor, toolbar.getBoundingClientRect()], anchor));
    }

    function schedule() {
      if (!available()) return hide();
      if (frame === null) frame = window.requestAnimationFrame(update);
    }

    function restore(editor, selection) {
      editor.focus();
      editor.setSelection(selection.start, selection.end, selection.direction);
    }

    const linkBox = global.VylkZenLinkBox.create({
      document,
      window,
      getEditor: available,
      linkAt: selectedLink,
      place: (popup, rect, below) => placeNearSelection(window, popup, rect, 0, 6, below),
      restore,
      onClose: () => (anchor = null),
      onUnsupported,
    });

    // `at` is the link on screen, when a menu asks to edit it.
    function openLink(at = anchor) {
      if (!linkBox.open(at)) return;
      toolbar.hidden = true;
      onLink(null);
    }

    function openStyles(editor) {
      const current = editor.textStyle();
      styleMenu.open({
        editor,
        focusOnClose: 'editor',
        items: styles.map((style) => ({...style, checked: style.action === current})),
        label: 'Text style',
        onChoose(style) {
          if (style !== current) editor.setBlock(style);
          editor.settle();
          schedule();
        },
        revision: editor.documentRevision,
        trigger: styleButton,
      });
      styleButton.setAttribute('aria-expanded', 'true');
    }

    function format(type) {
      const focused = toolbarSelection;
      if (focused && document.activeElement?.closest('.zen-selection-toolbar')) {
        if (available() !== focused.editor || focused.editor.documentRevision !== focused.revision)
          return hide();
        restore(focused.editor, focused.selection);
      }
      if (type === 'link') return openLink();
      if (type === 'ai') {
        hide();
        return useAI();
      }
      const editor = available();
      const action = byID.get(type);
      if (!editor || !action) return;
      if (type === 'style') return openStyles(editor);
      if (action.block) {
        editor.setBlock(action.block);
        editor.settle();
        seen = editor.source;
        schedule();
        return;
      }
      const kind = action.kind;
      if (!kind) return;
      editor.applyFormat(kind);
      schedule();
    }

    toolbar.addEventListener('pointerdown', (event) => event.preventDefault(), {signal});
    toolbar.addEventListener(
      'click',
      (event) => {
        const action = event.target.closest('[data-zen-format]')?.dataset.zenFormat;
        if (action) format(action);
      },
      {signal},
    );
    toolbar.addEventListener(
      'keydown',
      (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = [...toolbar.querySelectorAll('button:not(:disabled, [hidden])')];
        const index = buttons.indexOf(document.activeElement);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : (index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      },
      {signal},
    );
    document.addEventListener('selectionchange', schedule, {signal});
    document.addEventListener(
      'zenformatunsupported',
      (event) => onUnsupported(event.detail.message),
      {signal},
    );
    document.addEventListener(
      'zendropunsupported',
      () => onUnsupported('This selection cannot be moved to that position.'),
      {signal},
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (
          !styleMenu.isOpen() &&
          !toolbar.contains(event.target) &&
          !event.target.closest?.('.hover-card') &&
          !linkBox.contains(event.target)
        ) {
          dismissed = null;
          hide();
        }
      },
      {signal},
    );
    // Capture before the application's Escape handler, so dismissing a popup
    // never also exits Zen mode or triggers a document shortcut in the URL field.
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.isComposing || event.keyCode === 229 || getEditor()?.composing) return;
        if (styleMenu.isOpen()) return;
        if (!toolbar.hidden && event.altKey && event.key === 'F10') {
          const editor = available();
          if (!editor) return;
          toolbarSelection = {
            editor,
            revision: editor.documentRevision,
            selection: editor.selection(),
          };
          event.preventDefault();
          event.stopImmediatePropagation();
          toolbar.querySelector('button:not(:disabled, [hidden])')?.focus();
        } else if (
          (linkBox.isOpen() || !toolbar.hidden) &&
          event.key === 'Escape' &&
          !document.querySelector('.zen-suggest:not([hidden])')
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (linkBox.isOpen()) linkBox.closeList() || linkBox.close();
          else {
            const editor = available();
            const selection =
              toolbarSelection?.editor === editor
                ? toolbarSelection.selection
                : editor?.selection();
            if (editor) dismissed = {...selection, editor, revision: editor.documentRevision};
            hide();
            if (editor) restore(editor, selection);
          }
        } else if (linkBox.contains(event.target) && event.key !== 'Tab') {
          // The document's shortcuts must not see what is typed in the box.
          linkBox.onKey(event);
          event.stopPropagation();
        }
      },
      {capture: true, signal},
    );
    document.addEventListener(
      'scroll',
      () => {
        if (linkBox.isOpen()) linkBox.position();
        else schedule();
      },
      {capture: true, passive: true, signal},
    );
    window.addEventListener(
      'resize',
      () => {
        // Mobile keyboards may resize the viewport while this input is focused.
        if (linkBox.isOpen()) linkBox.position();
        else if (!styleMenu.isOpen()) hide();
      },
      {signal},
    );
    window.visualViewport?.addEventListener(
      'resize',
      () => {
        if (linkBox.isOpen()) linkBox.position();
        else schedule();
      },
      {signal},
    );

    return {
      editLink: openLink,
      format,
      hide,
      destroy() {
        hide();
        listeners.abort();
        styleMenu.destroy();
        toolbar.remove();
        linkBox.destroy();
      },
    };
  }

  global.VylkZenToolbar = {create, placeNearSelection};
})(typeof window !== 'undefined' ? window : globalThis);
