(function (root) {
  'use strict';

  // Errors show where they apply: under the field that caused them, or in an alert dialog
  // when no single field is at fault (network, server, or flow failures).
  function create({document, openModal, closeModal}) {
    const modal = document.querySelector('#alert-modal');
    const title = document.querySelector('#alert-title');
    const message = document.querySelector('#alert-message');
    document.querySelector('#alert-ok')?.addEventListener('click', () => closeModal(modal));
    modal?.querySelector('.modal-backdrop')?.addEventListener('click', () => closeModal(modal));
    let sequence = 0;

    function alert(text, heading = 'Something went wrong') {
      if (!text) return;
      title.textContent = heading;
      message.textContent = text;
      openModal(modal);
    }

    // The block the error follows: a labelled field, a checkbox row, or the element itself.
    function anchorFor(target) {
      return target.closest('.label-input, label, .vault-check') || target;
    }

    function errorFor(target) {
      const id = target.dataset.fieldError;
      return id ? document.getElementById(id) : null;
    }

    function clearField(target) {
      const node = errorFor(target);
      if (!node) return;
      node.remove();
      delete target.dataset.fieldError;
      target.removeAttribute('aria-invalid');
      const describedBy = (target.getAttribute('aria-describedby') || '')
        .split(/\s+/)
        .filter((id) => id && id !== node.id);
      if (describedBy.length) target.setAttribute('aria-describedby', describedBy.join(' '));
      else target.removeAttribute('aria-describedby');
    }

    // `target` may list candidates; the first one shown wins (a word input hides once all
    // 24 words are in, so its list takes the error instead).
    function field(target, text) {
      if (Array.isArray(target))
        target = target.find((node) => node && !node.closest('[hidden], .hidden')) || target[0];
      if (!target) return;
      clearField(target);
      if (!text) return;
      const node = document.createElement('p');
      node.id = `field-error-${++sequence}`;
      node.className = 'field-error';
      node.setAttribute('role', 'alert');
      node.textContent = text;
      anchorFor(target).after(node);
      target.dataset.fieldError = node.id;
      if (target.matches('input, select, textarea')) target.setAttribute('aria-invalid', 'true');
      const describedBy = target.getAttribute('aria-describedby');
      target.setAttribute('aria-describedby', describedBy ? `${describedBy} ${node.id}` : node.id);
      // Fixing the field clears its error.
      const events = target.matches('input[type="checkbox"]') ? ['change'] : ['input', 'change'];
      const reset = () => {
        clearField(target);
        events.forEach((type) => target.removeEventListener(type, reset));
      };
      events.forEach((type) => target.addEventListener(type, reset));
    }

    function clear(scope) {
      scope?.querySelectorAll('[data-field-error]').forEach(clearField);
    }

    return {alert, clear, field};
  }

  root.VylkErrors = {create};
})(typeof window === 'undefined' ? globalThis : window);
