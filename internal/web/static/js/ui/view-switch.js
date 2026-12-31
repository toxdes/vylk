(function (root) {
  'use strict';

  const VIEWS = [
    {panel: 'rich', label: 'Rich', icon: '#icon-file-text'},
    {panel: 'editor', label: 'Markdown', icon: '#icon-code'},
    {panel: 'preview', label: 'Preview', icon: '#icon-eye-bolt'},
    {panel: 'both', label: 'Split', icon: '#icon-layout-columns'},
  ];

  // One icon button per view; the pressed one takes the accent colour.
  function create({anchor, onChoose}) {
    anchor.innerHTML = VIEWS.map(
      (view) => `
      <button type="button" class="view-control" data-panel="${view.panel}"
        title="${view.label}" aria-label="${view.label}" aria-pressed="false">
        <svg class="icon" aria-hidden="true"><use href="${view.icon}"></use></svg>
      </button>`,
    ).join('');
    anchor.addEventListener('click', (event) => {
      const option = event.target.closest('.view-control');
      if (option && option.getAttribute('aria-pressed') !== 'true') onChoose(option.dataset.panel);
    });

    function update(panel) {
      for (const option of anchor.querySelectorAll('.view-control'))
        option.setAttribute('aria-pressed', String(option.dataset.panel === panel));
    }

    return {update};
  }

  // One button for every view and Zen, where the bar has no room for a button each.
  function createMenu({document, window, trigger, onChoose}) {
    const menu = root.VylkZenMenu.create({document, window});
    let current = null;

    function items() {
      // Side by side has no room on a phone; its shortcut still applies.
      const shown = VIEWS.filter(({panel}) => panel !== 'both' || panel === current);
      return [
        ...shown.map(({panel, label, icon}) => ({
          label,
          icon: icon.replace('#icon-', ''),
          action: panel,
          checked: panel === current,
        })),
        {label: 'Zen', icon: 'zen', action: 'zen'},
      ];
    }

    trigger.addEventListener('click', () => {
      if (menu.isOpen()) return menu.close({refocus: true});
      menu.open({
        items: items(),
        label: 'View',
        onChoose: (action) => (action === current ? trigger.focus() : onChoose(action)),
        trigger,
      });
      trigger.setAttribute('aria-expanded', 'true');
    });

    function update(panel) {
      current = panel;
      const {label, icon} = VIEWS.find((view) => view.panel === panel);
      trigger.title = trigger.ariaLabel = `View: ${label}`;
      trigger.querySelector('use').setAttribute('href', icon);
    }

    return {update};
  }

  root.VylkViewSwitch = Object.freeze({create, createMenu});
})(typeof window !== 'undefined' ? window : globalThis);
