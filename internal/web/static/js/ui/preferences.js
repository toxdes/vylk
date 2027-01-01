(function (root) {
  'use strict';

  const defaults = {
    aiEnabled: false,
    revision: 1,
    reduceMotion: 'system',
    autoSave: true,
    startView: 'rich',
    startZen: false,
    hideSaveButton: true,
    saveButtonLocation: 'panel',
    showTags: false,
    viewControlsPosition: 'top-bar',
    hideCursorHighlight: false,
    hideSyntaxHighlight: false,
    interactivePreview: true,
    homeHideContent: false,
    homeHideSensitive: false,
    homeDefaultLayout: 'list',
    showAppVersion: false,
    showEncryptionStatus: true,
    statusDisplay: 'normal',
    imageQuality: 'compressed',
    unusedFiles: 'keep',
    thumbnails: true,
    linkPreviews: false,
    contentWidth: 'standard',
    zenPageWidth: 'standard',
    theme: 'default-light',
    accentColor: '',
    fontFamily: 'system-sans',
    fontFamilyGoogle: false,
    fontSize: '1rem',
    editorFontFamily: 'system-monospace',
    editorFontFamilyGoogle: false,
    editorFontSize: '1rem',
    previewFontFamily: 'system-sans',
    previewFontFamilyGoogle: false,
    previewFontSize: '1rem',
    zenFontFamily: 'Inter',
    zenFontFamilyGoogle: true,
    zenFontSize: '1.25rem',
    zenWordCount: true,
    zenShowTitle: true,
    zenShowControls: true,
    zenInteractivePreview: false,
    shortcutPrefix: {steps: [{key: 'e', modifiers: ['Mod']}]},
    keyboardShortcuts: {},
    shortcutConfirmationSkips: {},
  };
  const contentWidths = ['compact', 'medium', 'standard', 'wide', 'extra-wide', 'full'];
  const homeLayouts = ['list', 'grid', 'split'];
  const fontSizeOptions = [
    {value: '0.8rem', label: '80%'},
    {value: '0.9rem', label: '90%'},
    {value: '1rem', label: '100%'},
    {value: '1.1rem', label: '110%'},
    {value: '1.25rem', label: '125%'},
    {value: '1.5rem', label: '150%'},
  ];
  const fontSizes = fontSizeOptions.map((option) => option.value);

  function validAccentColor(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '';
  }

  function validFontValue(value) {
    if (typeof value !== 'string') return false;
    const normalized = value.trim();
    return (
      Boolean(normalized) &&
      normalized.length <= 120 &&
      !/[\u0000-\u001f\u007f"\\;,]/.test(normalized)
    );
  }

  function normalizeFontValue(value, key) {
    if (value === 'system')
      return ['editorFontFamily', 'zenFontFamily'].includes(key)
        ? 'system-monospace'
        : 'system-sans';
    return validFontValue(value) ? value.trim() : defaults[key];
  }

  function normalizeFontSizeValue(value, key) {
    return typeof value === 'string' && fontSizes.includes(value.trim())
      ? value.trim()
      : defaults[key];
  }

  function legacyThemeID() {
    const saved = root.localStorage.getItem('theme');
    if (saved === 'dark') return 'default-dark';
    if (saved === 'light') return 'default-light';
    return root.matchMedia('(prefers-color-scheme:dark)').matches
      ? 'default-dark'
      : 'default-light';
  }

  function normalizeShortcutOverrides(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const entries = Object.entries(value)
      .slice(0, 64)
      .flatMap(([id, binding]) => {
        if (!/^[a-z][a-z0-9.-]{0,63}$/.test(id)) return [];
        if (binding === null) return [[id, null]];
        const normalized = root.VylkShortcuts?.normalizeBinding(binding);
        return normalized ? [[id, normalized]] : [];
      });
    return Object.fromEntries(entries);
  }

  function normalizeShortcutPrefix(value) {
    const binding = root.VylkShortcuts?.normalizeBinding(value);
    if (!root.VylkShortcuts?.isAllowedPrefix(binding)) return defaults.shortcutPrefix;
    return binding;
  }

  function normalizeShortcutConfirmationSkips(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 64)
        .filter(([id, skip]) => /^[a-z][a-z0-9.-]{0,63}$/.test(id) && skip === true),
    );
  }

  function normalize(value = {}, fallback = {}) {
    const merged = {...defaults, ...fallback, ...value};
    merged.aiEnabled = merged.aiEnabled === true;
    if (!['system', 'always', 'never'].includes(merged.reduceMotion))
      merged.reduceMotion = defaults.reduceMotion;
    merged.revision =
      Number.isSafeInteger(Number(merged.revision)) && Number(merged.revision) > 0
        ? Number(merged.revision)
        : 1;
    if (!['normal', 'compact', 'off'].includes(merged.statusDisplay))
      merged.statusDisplay = defaults.statusDisplay;
    if (!['compressed', 'original'].includes(merged.imageQuality))
      merged.imageQuality = defaults.imageQuality;
    if (!['keep', 'delete-30d'].includes(merged.unusedFiles))
      merged.unusedFiles = defaults.unusedFiles;
    if (!contentWidths.includes(merged.contentWidth)) merged.contentWidth = defaults.contentWidth;
    if (!contentWidths.includes(merged.zenPageWidth)) merged.zenPageWidth = defaults.zenPageWidth;
    const savedStartView = value.startView ?? fallback.startView;
    merged.startZen = Boolean(merged.startZen);
    // Zen was a view; it is now Rich with Start in Zen.
    if (savedStartView === 'zen') {
      merged.startView = 'rich';
      merged.startZen = true;
    } else if (['rich', 'editor', 'preview', 'split'].includes(savedStartView))
      merged.startView = savedStartView;
    else {
      const hidePreview = value.hidePreview ?? fallback.hidePreview;
      merged.startView =
        hidePreview == null ? defaults.startView : hidePreview ? 'editor' : 'split';
    }
    if (!['panel', 'header'].includes(merged.saveButtonLocation))
      merged.saveButtonLocation = defaults.saveButtonLocation;
    const themes = new Set((root.VylkThemes || []).map((theme) => theme.id));
    if (!value.theme && !fallback.theme) merged.theme = legacyThemeID();
    if (!themes.has(merged.theme)) merged.theme = legacyThemeID();
    merged.accentColor = validAccentColor(merged.accentColor);
    ['fontFamily', 'editorFontFamily', 'previewFontFamily', 'zenFontFamily'].forEach((key) => {
      merged[key] = normalizeFontValue(merged[key], key);
    });
    ['fontSize', 'editorFontSize', 'previewFontSize', 'zenFontSize'].forEach((key) => {
      merged[key] = normalizeFontSizeValue(merged[key], key);
    });
    merged.shortcutPrefix = normalizeShortcutPrefix(merged.shortcutPrefix);
    merged.keyboardShortcuts = normalizeShortcutOverrides(merged.keyboardShortcuts);
    merged.shortcutConfirmationSkips = normalizeShortcutConfirmationSkips(
      merged.shortcutConfirmationSkips,
    );
    merged.homeHideContent = Boolean(merged.homeHideContent);
    merged.homeHideSensitive = Boolean(merged.homeHideSensitive);
    merged.showAppVersion = Boolean(merged.showAppVersion);
    merged.showEncryptionStatus = Boolean(merged.showEncryptionStatus);
    if (!homeLayouts.includes(merged.homeDefaultLayout)) merged.homeDefaultLayout = 'list';
    merged.zenWordCount = Boolean(merged.zenWordCount);
    merged.zenShowTitle = Boolean(merged.zenShowTitle);
    merged.zenShowControls = Boolean(merged.zenShowControls);
    merged.zenInteractivePreview = Boolean(merged.zenInteractivePreview);
    delete merged.hidePreview;
    delete merged.hideHeaderOnFullscreen;
    return merged;
  }

  function valuesEqual(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  function mergeNestedPatch(current, base, desired) {
    if (
      !current ||
      typeof current !== 'object' ||
      !base ||
      typeof base !== 'object' ||
      !desired ||
      typeof desired !== 'object'
    )
      return null;
    const merged = {...current};
    let conflict = false;
    let changed = false;
    new Set([...Object.keys(base), ...Object.keys(desired)]).forEach((key) => {
      const currentValue = Object.hasOwn(current, key) ? current[key] : undefined;
      const baseValue = Object.hasOwn(base, key) ? base[key] : undefined;
      const desiredValue = Object.hasOwn(desired, key) ? desired[key] : undefined;
      if (valuesEqual(baseValue, desiredValue)) return;
      if (!valuesEqual(currentValue, baseValue) && !valuesEqual(currentValue, desiredValue)) {
        conflict = true;
        return;
      }
      changed = true;
      if (desiredValue === undefined) delete merged[key];
      else merged[key] = desiredValue;
    });
    return {value: merged, conflict, changed};
  }

  root.VylkPreferences = {
    defaults,
    fontSizeOptions,
    mergeNestedPatch,
    normalize,
    validFontValue,
    valuesEqual,
  };
})(typeof window !== 'undefined' ? window : globalThis);
