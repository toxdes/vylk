import js from '@eslint/js';
import globals from 'globals';

const sourceGlobals = {
  ...globals.browser,
  ...globals.worker,
  marked: 'readonly',
  module: 'readonly',
  VylkAssetReader: 'readonly',
  VylkInteractive: 'readonly',
  VylkMerge: 'readonly',
};

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'internal/web/static/vendor/marked.min.js'],
  },
  {
    ...js.configs.recommended,
    files: ['internal/web/static/**/*.js'],
    ignores: ['internal/web/static/**/*.test.js', 'internal/web/static/vendor/**'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: sourceGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': [
        'error',
        {
          args: 'none',
          caughtErrors: 'none',
          ignoreRestSiblings: true,
        },
      ],
      // Best-effort cleanup and optional browser APIs intentionally ignore
      // failures in this client-side code.
      'no-empty': ['error', {allowEmptyCatch: true}],
      'no-control-regex': 'off',
      'no-extra-boolean-cast': 'off',
      'no-useless-assignment': 'off',
      'no-useless-escape': 'off',
      // Sizes come from design tokens; computed geometry (template literals) is fine.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "AssignmentExpression[left.object.property.name='style'] > Literal.right[value=/\\d(px|r?em)\\b/]",
          message: 'Use a design token: set a class or custom property instead of a literal size.',
        },
      ],
    },
  },
  {
    files: [
      'internal/web/static/js/core/vault-kdf-worker.js',
      'internal/web/static/js/editor/ai-controller.js',
      'internal/web/static/js/editor/ai-context-highlight.js',
      'internal/web/static/js/editor/ai-panel-controls.js',
      'internal/web/static/js/editor/ai-provider-picker.js',
      'internal/web/static/js/editor/ai-agent-menu.js',
      'internal/web/static/js/editor/ai-mobile-tabs.js',
      'internal/web/static/js/editor/ai-discard-guard.js',
      'internal/web/static/js/editor/ai-word-diff.js',
      'internal/web/static/js/editor/ai-line-changes.js',
      'internal/web/static/js/editor/ai-rich-review.js',
      'internal/web/static/js/editor/ai-rebase.js',
      'internal/web/static/js/ui/ai-settings.js',
      'internal/web/static/js/ui/ai-agents.js',
      'internal/web/static/js/ui/menu.js',
      'internal/web/static/js/ui/select-shell.js',
    ],
    languageOptions: {sourceType: 'module'},
  },
  {
    ...js.configs.recommended,
    files: ['*.config.js', 'internal/web/static/**/*.test.js', 'test/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.worker,
      },
    },
  },
];
