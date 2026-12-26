(function (global) {
  'use strict';

  // AI stays out of Zen mode.
  const actions = [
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

  function create({document, window, getEditor, isLocked, onUnsupported = () => {}}) {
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
    const styleButton = toolbar.querySelector('[data-zen-format="style"]');
    styleButton.setAttribute('aria-haspopup', 'menu');
    styleButton.setAttribute('aria-expanded', 'false');
    const styleMenu = global.VylkZenMenu.create({document, window});
    const popup = document.createElement('div');
    popup.id = 'zen-link-popup';
    popup.className = 'popover zen-link-popup';
    popup.hidden = true;
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'Edit link');
    popup.innerHTML = `<form>
      <div class="label-input">
        <input id="zen-link-text" class="label-input__control" type="text" autocomplete="off"
          placeholder=" " aria-label="Link text" aria-describedby="zen-link-error">
        <label class="label-input__label" for="zen-link-text">Text</label>
      </div>
      <div class="label-input">
        <input id="zen-link-url" class="label-input__control" type="text" inputmode="url"
          autocomplete="off" spellcheck="false" placeholder=" " aria-label="Link URL"
          aria-describedby="zen-link-error">
        <label class="label-input__label" for="zen-link-url">Link</label>
        <button type="submit" class="label-input__action" aria-label="Apply link" title="Apply link">
          <svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>
        </button>
      </div>
      <p id="zen-link-error" class="label-input__error" role="alert" hidden></p>
      </form>`;
    document.body.append(toolbar, popup);
    const textInput = popup.querySelector('#zen-link-text');
    const input = popup.querySelector('#zen-link-url');
    const error = popup.querySelector('#zen-link-error');
    const listeners = new window.AbortController();
    const {signal} = listeners;
    let saved = null;
    let anchor = null;
    let frame = null;
    let dismissed = null;
    let toolbarSelection = null;

    // A label is plain text in the field; brackets and backslashes would end
    // the label early, so they keep their Markdown escape.
    function escapeLabel(text) {
      return text.replace(/[\\[\]]/g, '\\$&');
    }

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
      toolbar.hidden = popup.hidden = true;
      saved = anchor = null;
      toolbarSelection = null;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
    }

    function selectedLink(editor, selection) {
      return editor.linkAt?.(selection.start, selection.end) || null;
    }

    function update() {
      frame = null;
      const editor = available();
      if (!editor) return hide();
      if (!popup.hidden || styleMenu.isOpen() || toolbar.contains(document.activeElement)) return;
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
      if (selection.isCollapsed) return hide();
      const link = selectedLink(editor, offsets);
      const rects = [...selection.getRangeAt(0).getClientRects()].filter((rect) => rect.height);
      const near = offsets.direction === 'backward' ? rects[0] : rects.at(-1);
      // Clear of every selected line: above the first or below the last.
      anchor = near
        ? {
            left: near.left,
            width: near.width,
            top: Math.min(...rects.map((rect) => rect.top)),
            bottom: Math.max(...rects.map((rect) => rect.bottom)),
          }
        : editor.caretRect();
      const bounds = editor.element.getBoundingClientRect();
      if (
        !anchor ||
        document.activeElement !== editor.element ||
        anchor.bottom < bounds.top ||
        anchor.top > bounds.bottom
      )
        return hide();
      toolbar.hidden = false;
      const states = editor.inlineFormatStates(offsets.start, offsets.end);
      const blocks = editor.canSetBlock();
      for (const button of toolbar.querySelectorAll('button')) {
        const action = byID.get(button.dataset.zenFormat);
        const kind = action?.kind;
        if (action?.block) button.disabled = !blocks;
        if (kind) {
          button.disabled = !editor.canFormat(offsets.start, offsets.end);
          button.setAttribute('aria-pressed', String(states[kind] ?? false));
        }
        if (button.dataset.zenFormat === 'link') {
          button.disabled = !editor.canLinkSelection(offsets.start, offsets.end);
          button.setAttribute('aria-label', link ? 'Edit link' : 'Link');
          button.title = button.disabled
            ? 'Select text on one line without spanning existing links'
            : link
              ? 'Edit link'
              : 'Link';
        }
      }
      placeNearSelection(window, toolbar, anchor);
    }

    function schedule() {
      if (!available()) return hide();
      if (frame === null) frame = window.requestAnimationFrame(update);
    }

    function restore(editor, selection) {
      editor.focus();
      editor.setSelection(selection.start, selection.end, selection.direction);
    }

    function closeLink() {
      const previous = saved;
      hide();
      if (previous && available() === previous.editor) restore(previous.editor, previous.back);
    }

    function openLink() {
      const editor = available();
      if (!editor) return;
      const back = editor.selection();
      const link = selectedLink(editor, back);
      // At a caret it links the word there, or adds a link with its own text.
      const atCaret = !link && back.start === back.end;
      const selection = atCaret ? editor.wordAt(back.start) : back;
      if (
        atCaret
          ? !editor.canAddLink(back.start)
          : !editor.canLinkSelection(selection.start, selection.end)
      )
        return;
      const text = link
        ? editor.visibleTextBetween(link.labelStart, link.labelEnd)
        : editor.visibleTextBetween(selection.start, selection.end);
      saved = {
        editor,
        selection,
        back,
        link,
        value: editor.source,
        revision: editor.documentRevision,
        text,
      };
      anchor ||= editor.caretRect();
      toolbar.hidden = true;
      popup.hidden = false;
      error.hidden = true;
      input.removeAttribute('aria-invalid');
      textInput.removeAttribute('aria-invalid');
      textInput.value = text;
      input.value = link?.href || '';
      if (anchor) placeNearSelection(window, popup, anchor);
      const first = text ? input : textInput;
      first.focus({preventScroll: true});
      first.select();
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
      const editor = available();
      const action = byID.get(type);
      if (!editor || !action) return;
      if (type === 'style') return openStyles(editor);
      if (action.block) {
        editor.setBlock(action.block);
        editor.settle();
        schedule();
        return;
      }
      const kind = action.kind;
      if (!kind) return;
      editor.applyFormat(kind);
      schedule();
    }

    function applyLink() {
      const state = saved;
      if (
        !state ||
        available() !== state.editor ||
        state.editor.source !== state.value ||
        state.editor.documentRevision !== state.revision
      )
        return hide();
      const inserts = !state.link && state.selection.start === state.selection.end;
      const typed =
        textInput.value.replace(/\s*\n\s*/g, ' ') || (inserts ? input.value.trim() : '');
      const unlink = !input.value.trim();
      const href = global.VylkMarkdownLinks.inputHref(input.value);
      if (state.link && input.value === state.link.href && typed === state.text) return closeLink();
      if (!unlink && !typed.trim()) {
        error.textContent = 'Enter the text the link shows.';
        error.hidden = false;
        textInput.setAttribute('aria-invalid', 'true');
        textInput.focus();
        if (anchor) placeNearSelection(window, popup, anchor);
        return;
      }
      if (!unlink && !href) {
        error.textContent = 'Enter a valid web, email, phone, or relative URL.';
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        if (anchor) placeNearSelection(window, popup, anchor);
        return;
      }
      const {editor, selection, link, value} = state;
      if (unlink && !link) return closeLink();
      const rawStart = link?.start ?? selection.start;
      const rawEnd = link?.end ?? selection.end;
      // A new link wraps whole format tokens: selecting "Docs" in "**Docs**"
      // links "**Docs**". An existing link keeps its bounds.
      const place = inserts ? editor.typingPlace(rawStart) : rawStart;
      const {start, end} =
        link || inserts
          ? {start: place, end: inserts ? place : rawEnd}
          : editor.expandVisibleRange(rawStart, rawEnd);
      // Unchanged text keeps the source label so its inline formatting stays.
      const label =
        typed === state.text
          ? value.slice(link ? link.labelStart : start, link ? link.labelEnd : end)
          : escapeLabel(typed);
      const title = link
        ? value
            .slice(link.labelEnd, link.end)
            .match(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))\s*\)$/s)?.[0]
            .slice(0, -1) || ''
        : '';
      if (!unlink && link?.title && !title) {
        onUnsupported('Edit this link in the Markdown editor to preserve its title.');
        return;
      }
      const insertion = unlink
        ? label
        : `[${label}](${global.VylkMarkdownLinks.destination(href)}${title})`;
      hide();
      if (insertion !== value.slice(start, end))
        editor.replaceRange(start, end, insertion, {inputType: 'insertReplacementText'});
      // The caret lands after the link, so typing goes on in plain text.
      const after = start + insertion.length;
      restore(editor, {start: after, end: after});
      editor.settle();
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
        const buttons = [...toolbar.querySelectorAll('button:not(:disabled)')];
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
    popup.addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        applyLink();
      },
      {signal},
    );
    input.addEventListener(
      'input',
      () => {
        if (!input.hasAttribute('aria-invalid')) return;
        if (input.value.trim() && !global.VylkMarkdownLinks.inputHref(input.value)) return;
        input.removeAttribute('aria-invalid');
        error.hidden = true;
        if (anchor) placeNearSelection(window, popup, anchor);
      },
      {signal},
    );
    textInput.addEventListener(
      'input',
      () => {
        if (!textInput.hasAttribute('aria-invalid') || !textInput.value.trim()) return;
        textInput.removeAttribute('aria-invalid');
        error.hidden = true;
        if (anchor) placeNearSelection(window, popup, anchor);
      },
      {signal},
    );
    popup.addEventListener(
      'focusout',
      (event) => {
        if (!popup.hidden && !popup.contains(event.relatedTarget)) hide();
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
          !popup.contains(event.target)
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
          toolbar.querySelector('button:not(:disabled)')?.focus();
        } else if (
          (!popup.hidden || !toolbar.hidden) &&
          event.key === 'Escape' &&
          !document.querySelector('.zen-slash-menu:not([hidden])')
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!popup.hidden) closeLink();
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
        } else if (!popup.hidden && popup.contains(event.target) && event.key !== 'Tab') {
          event.stopPropagation();
        }
      },
      {capture: true, signal},
    );
    document.addEventListener(
      'scroll',
      () => {
        if (!popup.hidden && anchor) placeNearSelection(window, popup, anchor);
        else schedule();
      },
      {capture: true, passive: true, signal},
    );
    window.addEventListener(
      'resize',
      () => {
        // Mobile keyboards may resize the viewport while this input is focused.
        if (!popup.hidden && anchor) placeNearSelection(window, popup, anchor);
        else if (!styleMenu.isOpen()) hide();
      },
      {signal},
    );
    window.visualViewport?.addEventListener(
      'resize',
      () => {
        if (!popup.hidden && anchor) placeNearSelection(window, popup, anchor);
        else schedule();
      },
      {signal},
    );

    return {
      format,
      hide,
      destroy() {
        hide();
        listeners.abort();
        styleMenu.destroy();
        toolbar.remove();
        popup.remove();
      },
    };
  }

  global.VylkZenToolbar = {create, placeNearSelection};
})(typeof window !== 'undefined' ? window : globalThis);
