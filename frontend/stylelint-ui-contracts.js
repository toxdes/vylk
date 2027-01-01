// Interface rules every screen keeps. Note, preview and Zen document text follows Markdown,
// so these rules check UI chrome only.
import stylelint from 'stylelint';

const DOCUMENT =
  /\.preview\b|#note-content|\.zen-(?:page|source-editor|md-|editor-line|code-group|quote-group|list)|blockquote/;
const CLEAR = /^(?:0|none|hidden|transparent|inherit|unset|initial)$/;

// The rule's selector with its SCSS ancestors, so nested rules are judged in context.
function context(node) {
  const selectors = [];
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.type === 'rule') selectors.unshift(parent.selector);
  return selectors.join(' ');
}

function plugin(name, message, check) {
  const ruleName = `vylk/${name}`;
  const messages = stylelint.utils.ruleMessages(ruleName, {rejected: message});
  const rule = (enabled) => (root, result) => {
    if (!enabled || /settings\/_(tokens|document)\.scss$/.test(root.source?.input.file || ''))
      return;
    root.walkDecls((decl) => {
      const selector = context(decl);
      if (!selector || DOCUMENT.test(selector) || !check(decl, selector)) return;
      stylelint.utils.report({
        ruleName,
        result,
        node: decl,
        message: messages.rejected(decl.prop, decl.value),
      });
    });
  };
  rule.ruleName = ruleName;
  rule.messages = messages;
  return stylelint.createPlugin(ruleName, rule);
}

const visible = (value) =>
  !value.split(/\s+/).some((part) => CLEAR.test(part) || /var\(--[\w-]*transparent/.test(part));

// A one-sided left edge reads as a stripe; quote bars live in document text.
const noEdgeBorder = plugin(
  'no-edge-border',
  (prop, value) => `No left-edge border in interface chrome ("${prop}: ${value}")`,
  (decl) =>
    /^border-(?:left|inline-start)(?:-width|-style)?$/.test(decl.prop) &&
    visible(decl.value) &&
    !decl.parent.nodes.some(
      (node) =>
        node.type === 'decl' &&
        /^border-(?:right|inline-end|inline)(?:-width|-style)?$|^border(?:-width|-style)?$/.test(
          node.prop,
        ),
    ),
);

// Icon-only buttons are the bare glyph in every state; only their colour changes.
const iconOnly = (selector) =>
  selector
    .split(',')
    .every((part) => /\.icon-btn\b/.test(part) && !/\.btn-(?:text|primary|secondary)\b/.test(part));
const bareIconButtons = plugin(
  'bare-icon-buttons',
  (prop, value) => `Icon buttons stay bare glyphs: no fill, frame or padding ("${prop}: ${value}")`,
  (decl, selector) => {
    if (!iconOnly(selector)) return false;
    if (/^background(?:-color)?$|^box-shadow$/.test(decl.prop)) return visible(decl.value);
    if (/^padding(?:-|$)/.test(decl.prop)) return visible(decl.value);
    if (/^border(?:-(?:top|right|bottom|left|width|style))?$/.test(decl.prop))
      return visible(decl.value) && !/transparent/.test(decl.value);
    return false;
  },
);

// Neighbouring single-line controls share one height because each takes a control token.
const CONTROL =
  /\.btn-(?:primary|secondary|text)\b|\.icon-btn\b|\.label-input\b|(?:^|[\s,>+~(])(?:input|select|button)\b/;
const NOT_LINE_CONTROL = /type=['"]?(?:checkbox|radio)|textarea/;
const controlHeight = plugin(
  'control-height',
  (prop, value) => `Control heights use a --control-* token ("${prop}: ${value}")`,
  (decl, selector) =>
    /^(?:min-)?(?:height|block-size)$/.test(decl.prop) &&
    CONTROL.test(selector) &&
    !NOT_LINE_CONTROL.test(selector) &&
    !/^(?:auto|0|100%|inherit|unset|initial|fit-content)$/.test(decl.value.trim()) &&
    !/^var\(--(?:control-[\w-]*(?:height|size)|icon-button-size)\)$/.test(decl.value.trim()),
);

// Rich block rhythm is a token decision. A block margin or height in the editor
// overlay may only take a token value; a raw length bypasses the spacing model.
const RHYTHM_SELECTOR =
  /\.zen-block-(?:blank|heading|divider)|\.zen-quote-group|\.zen-table-(?:scroll|frame)/;
const RHYTHM_PROP = /^(?:margin(?:-(?:block|top|bottom|inline|start|end))*|height|min-height)$/;
const RAW_LENGTH = /(?:\d*\.)?\d+(?:px|rem|em|pt|vh|vw|ch)\b/;
const blockRhythm = stylelint.createPlugin('vylk/block-rhythm', (enabled) => (root, result) => {
  const file = root.source?.input.file || '';
  if (!enabled || !/_editor-overlay\.scss$/.test(file)) return;
  root.walkDecls((decl) => {
    if (!RHYTHM_PROP.test(decl.prop)) return;
    const selector = context(decl);
    if (!selector || !RHYTHM_SELECTOR.test(selector)) return;
    const bare = decl.value.replace(/var\([^()]*(?:\([^()]*\))*[^()]*\)/g, ' ');
    if (!RAW_LENGTH.test(bare)) return;
    stylelint.utils.report({
      ruleName: 'vylk/block-rhythm',
      result,
      node: decl,
      message: `Block ${decl.prop} uses a raw length ("${decl.value}"); use a --doc-* gap token`,
    });
  });
});

// Interface type comes from the scale. Note text follows the user's document sizes, and an
// @font-face weight range describes the font file.
const TYPE = {
  'font-size': /^var\(--text-[\w-]+\)$/,
  'font-weight': /^var\(--weight-[\w-]+\)$/,
  'line-height': /^(?:var\(--(?:leading-[\w-]+|control-height)\)|normal)$/,
  'letter-spacing': /^(?:var\(--tracking-[\w-]+\)|0|normal)$/,
  'outline-offset': /^var\(--focus-offset(?:-inset)?\)$/,
  'text-underline-offset': /^var\(--underline-offset\)$/,
};
const documentText = (decl, selector) =>
  /_editor-content\.scss$/.test(decl.source.input.file || '') ||
  /(?:^|,\s*)(?:html|body)$|\.editor-current-line/.test(selector);
const typeTokens = plugin(
  'type-tokens',
  (prop, value) => `Use the type scale for "${prop}" instead of "${value}"`,
  (decl, selector) =>
    Object.hasOwn(TYPE, decl.prop) &&
    decl.value !== 'inherit' &&
    !TYPE[decl.prop].test(decl.value) &&
    !documentText(decl, selector),
);

const colorTokens = plugin(
  'color-tokens',
  (prop, value) => `Use a colour token for "${prop}" instead of "${value}"`,
  (decl, selector) =>
    /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\((?!from)/i.test(decl.value) &&
    !documentText(decl, selector),
);

// Shared components own their dimensions and typography.
const oneOwner = plugin(
  'one-owner',
  (prop) => `Set "${prop}" in the shared component stylesheet`,
  (decl) => {
    const file = decl.source.input.file || '';
    const selector = decl.parent.selector?.replace(/:not\([^)]*\)/g, '') || '';
    return (
      (/^(?:width|inline-size)$/.test(decl.prop) &&
        /\.tag(?:[:.,]|$)/.test(selector) &&
        !file.endsWith('/_tags.scss')) ||
      (/^(?:width|height|stroke-width)$/.test(decl.prop) &&
        /\.icon\b(?!-)|\.vault-status-icon\b/.test(selector) &&
        !file.endsWith('/_icons.scss')) ||
      (/^font(?:-size|-weight)?$/.test(decl.prop) &&
        /\.btn-(?:primary|secondary|text)\b(?!-)/.test(selector) &&
        !file.endsWith('/_controls.scss'))
    );
  },
);

// A modal opened from another sits above it and dims it, whatever kind of modal it is.
const modalStack = plugin(
  'modal-stack',
  (prop, value) => `Modals stack by --modal-depth and dim what they cover ("${prop}: ${value}")`,
  (decl) => {
    const selector = decl.parent.selector || '';
    if (/\.modal-backdrop\b/.test(selector))
      return (
        (decl.prop === 'opacity' && Number(decl.value) === 0) ||
        (decl.prop === 'display' && decl.value === 'none') ||
        (decl.prop === 'background' && /^(?:none|transparent)$/.test(decl.value))
      );
    return (
      decl.prop === 'z-index' &&
      /^\.modal\b|-modal\b/.test(selector) &&
      !decl.value.includes('--modal-depth')
    );
  },
);

export default [
  noEdgeBorder,
  bareIconButtons,
  controlHeight,
  blockRhythm,
  typeTokens,
  colorTokens,
  oneOwner,
  modalStack,
];
