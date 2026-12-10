(function (root) {
  'use strict';

  const VIEWS = [
    {panel: 'rich', label: 'Rich', icon: '#icon-edit'},
    {panel: 'editor', label: 'Markdown', icon: '#icon-code'},
    {panel: 'preview', label: 'Preview', icon: '#icon-eye-bolt'},
    {panel: 'both', label: 'Split', icon: '#icon-layout-columns'},
  ];

  // One button per view; the pressed one also shows its name.
  function create({anchor, onChoose}) {
    anchor.innerHTML = VIEWS.map(
      (view) => `
      <button type="button" class="view-option" data-panel="${view.panel}"
        aria-label="${view.label}" aria-pressed="false">
        <svg class="icon" aria-hidden="true"><use href="${view.icon}"></use></svg
        ><span class="view-option-label" aria-hidden="true">${view.label}</span>
      </button>`,
    ).join('');
    anchor.addEventListener('click', (event) => {
      const option = event.target.closest('.view-option');
      if (option && option.getAttribute('aria-pressed') !== 'true') onChoose(option.dataset.panel);
    });

    function update(panel) {
      for (const option of anchor.querySelectorAll('.view-option'))
        option.setAttribute('aria-pressed', String(option.dataset.panel === panel));
    }

    return {update};
  }

  root.VylkViewSwitch = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
