(function (global) {
  'use strict';

  // The box of a line on screen, and the controls in it. Its text is `VylkZenInline`'s.

  const {isList} = global.VylkZenPlaces;

  // Lines that show none of their source.
  const structural = new Set([
    'callout',
    'details-close',
    'details-open',
    'divider',
    'math-close',
    'math-open',
  ]);
  // In a list item these are set in to its text. Its own lines are in its box.
  const inset = new Set(['details-summary', 'divider', 'heading', 'paragraph']);

  const generated = '[data-zen-line], .zen-list-nested';

  // Sets a box in as deep as the list item it belongs to.
  function setDepth(box, depth) {
    if (depth) box.style.setProperty('--zen-list-depth', depth);
    else if (box.hasAttribute('style')) {
      box.style.removeProperty('--zen-list-depth');
      if (!box.style.cssText) box.removeAttribute('style');
    }
  }

  // How many items of its innermost quote, or of the quote `quotes` deep, a line is in.
  const depthOf = ({levels}, quotes = levels.length - 1) => levels[quotes].length;

  // A non-editable icon button inside a line.
  function iconButton(className, label, icon, data = {}, attributes = {}) {
    const button = document.createElement('button');
    Object.assign(button, {type: 'button', className, contentEditable: 'false', title: label});
    Object.assign(button.dataset, data);
    for (const [name, value] of Object.entries({'aria-label': label, ...attributes}))
      button.setAttribute(name, value);
    button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${icon}"></use></svg>`;
    return button;
  }

  // Puts the classes and attributes of `block` on its line.
  function decorate(element, block) {
    const data = element.dataset;
    // A list item inside a quote is an <li>; `groupLines` puts it in a list.
    const item = block.inner || block;
    element.className = `zen-editor-line zen-block-${block.type}`;
    element.setAttribute('data-zen-line', '');
    if (item.level) element.classList.add('zen-block-heading', `zen-md-h${item.level}`);
    if (inset.has(item.type)) setDepth(element, depthOf(block));
    if (block.type === 'code') {
      element.classList.add('zen-code-line');
      if (block.opener) {
        element.classList.add('zen-code-first');
        data.language = block.language;
      }
      if (block.closer) element.classList.add('zen-code-last');
    }
    if (block.details) {
      const {depth, hidden, firstBody} = block.details;
      if (depth) {
        data.detailsDepth = String(depth);
        element.style.setProperty('--zen-details-depth', String(depth));
      }
      if (hidden) element.classList.add('zen-details-hidden');
      if (firstBody) data.detailsBodyStart = '';
    }
    if (item.type === 'todo') {
      data.type = 'todo_item';
      data.done = String(item.checked);
    }
    if (isList(item.type)) data.indent = item.indent || 0;
    if (block.type === 'math-close') element.setAttribute('aria-hidden', 'true');
    if (block.type === 'math') data.mathEmpty = String(!block.body);
    if (block.type === 'details-summary') {
      data.empty = String(!block.body);
      data.open = String(block.open);
    }
  }

  // The rendered formula, above its source lines. The caret there is in the first of them.
  function mathPreview() {
    const preview = document.createElement('div');
    preview.className = 'zen-math-preview';
    preview.contentEditable = 'false';
    preview.setAttribute('data-zen-math-preview', '');
    preview.setAttribute('aria-busy', 'true');
    return [preview];
  }

  function rule() {
    const hr = document.createElement('hr');
    hr.contentEditable = 'false';
    return [hr, document.createElement('br')];
  }

  function calloutPicker({callout}) {
    const {label, icon} = global.VylkCalloutTypes.type(callout?.kind) || {
      label: 'Note',
      icon: 'info-circle',
    };
    const picker = iconButton(
      'zen-callout-picker',
      `Callout type: ${label}`,
      icon,
      {zenCalloutPicker: ''},
      {'aria-haspopup': 'menu', 'aria-expanded': 'false'},
    );
    picker.title = 'Change callout type';
    picker.insertAdjacentHTML('beforeend', `<span>${label}</span>`);
    return [picker];
  }

  function sectionToggle({open}) {
    const label = open ? 'Collapse section' : 'Expand section';
    const data = {zenDetailsToggle: ''};
    const attributes = {'aria-expanded': String(open)};
    return [iconButton('zen-details-toggle', label, 'chevron-right', data, attributes)];
  }

  function taskBox({checked}) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'zen-todo-checkbox';
    checkbox.checked = checked;
    checkbox.tabIndex = -1;
    checkbox.contentEditable = 'false';
    checkbox.setAttribute('aria-label', 'Toggle task');
    // The label carries the touch hit area; a tap anywhere in it toggles.
    const hit = document.createElement('label');
    hit.className = 'zen-todo-hit';
    hit.contentEditable = 'false';
    hit.append(checkbox);
    return [hit];
  }

  const drawn = {
    'math-open': mathPreview,
    divider: rule,
    callout: calloutPicker,
    'details-summary': sectionToggle,
  };

  // What the line of `block` shows in front of its text.
  function controls(block) {
    const item = block.inner || block;
    if (item.type === 'todo') return taskBox(item);
    return drawn[block.type]?.(block) || [];
  }

  global.VylkZenLine = {
    controls,
    decorate,
    depthOf,
    generated,
    iconButton,
    setDepth,
    structural,
  };
})(typeof window !== 'undefined' ? window : globalThis);
