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

  root.VylkViewSwitch = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
