(function (root) {
  'use strict';

  // The five GitHub alert kinds and the icon and label each one shows. The Rich
  // editor and the preview worker both read this list, so their vocabulary cannot
  // drift apart.
  const types = Object.freeze([
    Object.freeze({kind: 'NOTE', label: 'Note', icon: 'info-circle'}),
    Object.freeze({kind: 'TIP', label: 'Tip', icon: 'sparkles'}),
    Object.freeze({kind: 'IMPORTANT', label: 'Important', icon: 'alert-circle'}),
    Object.freeze({kind: 'WARNING', label: 'Warning', icon: 'alert-triangle'}),
    Object.freeze({kind: 'CAUTION', label: 'Caution', icon: 'shield-alert'}),
  ]);
  const byKind = new Map(types.map((entry) => [entry.kind, entry]));

  function type(kind) {
    return byKind.get(String(kind || '').toUpperCase()) || null;
  }

  root.VylkCalloutTypes = Object.freeze({types, type});
})(typeof window !== 'undefined' ? window : globalThis);
