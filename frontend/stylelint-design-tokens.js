// Scale values come from settings/_tokens.scss and settings/_document.scss. A raw number here is a one-off: use the
// nearest token, add a token when the scale lacks the value, or explain the exception.
import stylelint from 'stylelint';

const ruleName = 'vylk/design-tokens';
const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (prop, value) => `Use a design token for "${prop}" instead of "${value}"`,
});

const LENGTH = /^-?(\d*\.)?\d+(px|r?em|ch|ex|s|ms)$/i;
const NUMBER = /^-?(\d*\.)?\d+$/;
const SCALED = [
  /^(margin|padding|inset|gap|row-gap|column-gap|top|right|bottom|left)(-|$)/,
  /^(min-|max-)?(width|height|inline-size|block-size)$/,
  /^(font-size|letter-spacing|border-radius|box-shadow|outline-offset)$/,
  /^(border|outline)(-[a-z]+)*$/,
  /^(transition|animation)(-duration|-delay)?$/,
];
// Unitless properties: z-index below 10 orders siblings inside one component.
const UNITLESS = {
  'z-index': (n) => Math.abs(n) < 10,
  opacity: (n) => n === 0 || n === 1,
  'line-height': () => false,
  'font-weight': () => false,
};

function rawTokens(value) {
  // Fallbacks inside var() are tokens' business; strip them with the call. `token * 1em`
  // converts a unitless token to the current font size, so it is not a raw value.
  const bare = value
    .replace(/var\([^()]*(\([^()]*\))*[^()]*\)/g, ' ')
    .replace(/\*\s*1r?em\b|\b1r?em\s*\*/g, ' ');
  return bare.split(/[\s,()/*+]+/).filter(Boolean);
}

function rule(enabled) {
  return (root, result) => {
    if (!enabled || /settings\/_(tokens|document)\.scss$/.test(root.source?.input.file || ''))
      return;
    root.walkDecls((decl) => {
      if (decl.parent?.parent?.type === 'atrule' && /keyframes$/.test(decl.parent.parent.name))
        return;
      const prop = decl.prop.toLowerCase();
      const unitless = UNITLESS[prop];
      // A custom property outside the tokens file is a local alias, not a new scale value.
      const scaled = prop.startsWith('--') || SCALED.some((pattern) => pattern.test(prop));
      if (!unitless && !scaled) return;
      const raw = rawTokens(decl.value).filter((token) =>
        unitless
          ? NUMBER.test(token) && !unitless(Number(token))
          : LENGTH.test(token) && Number.parseFloat(token) !== 0,
      );
      if (raw.length)
        stylelint.utils.report({
          ruleName,
          result,
          node: decl,
          message: messages.rejected(prop, raw.join(' ')),
        });
    });
  };
}

rule.ruleName = ruleName;
rule.messages = messages;
export default stylelint.createPlugin(ruleName, rule);
