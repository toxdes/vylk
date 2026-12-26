// User-level queries for jsdom tests: find controls the way a person does (role and
// accessible name), and act through real DOM events instead of app internals.
import {vi} from 'vitest';

export function accessibleName(element) {
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy)
    return labelledBy
      .split(/\s+/)
      .map((id) => element.ownerDocument.getElementById(id)?.textContent.trim() || '')
      .join(' ')
      .trim();
  if (element.getAttribute('aria-label')) return element.getAttribute('aria-label').trim();
  if (element.id) {
    const label = element.ownerDocument.querySelector(`label[for="${element.id}"]`);
    if (label) return label.textContent.replace(/\s+/g, ' ').trim();
  }
  const wrapping = element.matches('input, select, textarea') && element.closest('label');
  if (wrapping) return wrapping.textContent.replace(/\s+/g, ' ').trim();
  return element.textContent.replace(/\s+/g, ' ').trim();
}

const ROLES = {
  button: 'button, [role="button"]',
  link: 'a[href], [role="link"]',
  combobox: 'select, [role="combobox"]',
  dialog: '[role="dialog"], [role="alertdialog"]',
  // Password fields have no ARIA role; people still find them as text fields.
  textbox:
    'textarea, input:not([type]), input[type="text"], input[type="url"], input[type="password"], [role="textbox"]',
  spinbutton: 'input[type="number"], [role="spinbutton"]',
  checkbox: 'input[type="checkbox"], [role="checkbox"]',
  tab: '[role="tab"]',
  menu: '[role="menu"]',
  menuitem: '[role="menuitem"]',
  menuitemradio: '[role="menuitemradio"]',
  listbox: '[role="listbox"]',
  option: '[role="option"]',
};

// Hidden by the `hidden` attribute or the app's `.hidden` class, on itself or an ancestor,
// or inert: jsdom does not reflect the `inert` property as an attribute.
export function visible(element) {
  if (!element?.isConnected || element.closest('[hidden], .hidden, [inert]')) return false;
  for (let node = element; node; node = node.parentElement) if (node.inert === true) return false;
  return true;
}

export function all(root, role, name) {
  const scope = root.querySelectorAll ? root : root.document;
  return [...scope.querySelectorAll(ROLES[role])].filter(
    (element) =>
      visible(element) &&
      (name === undefined ||
        (name instanceof RegExp
          ? name.test(accessibleName(element))
          : accessibleName(element) === name)),
  );
}

export function get(root, role, name) {
  const found = all(root, role, name);
  if (found.length !== 1)
    throw new Error(`expected one visible ${role} named ${name}, found ${found.length}`);
  return found[0];
}

// A ceiling, not a delay: it only matters when the condition never holds.
export const until = (assertion, timeout = 15000) => vi.waitFor(assertion, {timeout, interval: 10});

// The open menu, and its items as people read them: one that is off says so.
export const openMenu = (document) => document.querySelector('.zen-menu:not([hidden])');
export const menuItems = (document) =>
  [...openMenu(document).querySelectorAll('.menu-item')].map(
    (item) => `${item.textContent}${item.disabled ? ' (off)' : ''}`,
  );
export const chooseItem = (document, label) =>
  click(get(openMenu(document) || document, 'button', label));

export const disabled = (element) =>
  element.disabled || element.getAttribute('aria-disabled') === 'true';

// Like a person, wait until the control can be used: a click on a
// disabled button does nothing. A function target is re-queried, since a re-render
// replaces elements.
export async function click(target) {
  const find = typeof target === 'function' ? target : () => target;
  const element = await until(() => {
    const element = find();
    if (!visible(element)) throw new Error(`not visible: ${element?.id || element?.className}`);
    if (disabled(element)) throw new Error(`disabled: ${element?.id || element?.className}`);
    return element;
  });
  // A pointer click focuses the control before it activates.
  element.focus();
  element.click();
  return element;
}

export function fill(element, value) {
  const window = element.ownerDocument.defaultView;
  element.focus();
  element.value = value;
  element.dispatchEvent(new window.InputEvent('input', {bubbles: true, inputType: 'insertText'}));
  element.dispatchEvent(new window.Event('change', {bubbles: true}));
}

export function select(element, value) {
  const window = element.ownerDocument.defaultView;
  element.value = value;
  element.dispatchEvent(new window.Event('input', {bubbles: true}));
  element.dispatchEvent(new window.Event('change', {bubbles: true}));
}

export function press(element, key, init = {}) {
  const window = element.ownerDocument.defaultView;
  const options = {key, bubbles: true, cancelable: true, ...init};
  const down = element.dispatchEvent(new window.KeyboardEvent('keydown', options));
  element.dispatchEvent(new window.KeyboardEvent('keyup', options));
  return down;
}

// Picks a view from the view switch: Zen's own while Zen is on, otherwise the header's.
export async function chooseView(document, name) {
  const scope = document.querySelector('#editor.zen-mode')
    ? document.querySelector('.zen-controls')
    : document.querySelector('#view-controls');
  await click(get(scope, 'button', name));
}
