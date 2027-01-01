// A ⋯ button that opens a short list of actions. One menu is open at a time; Escape,
// a click elsewhere, or choosing an action closes it.
let openMenu = null;

export function createMenu({document, label, items}) {
  const anchor = document.createElement('div');
  anchor.className = 'menu-anchor';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'icon-btn menu-trigger';
  trigger.title = label;
  trigger.setAttribute('aria-label', label);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.innerHTML = globalThis.VylkIcon.html('dots');
  const list = document.createElement('div');
  list.className = 'menu';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', label);
  list.hidden = true;
  for (const item of items) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = item.danger ? 'menu-item danger' : 'menu-item';
    option.setAttribute('role', 'menuitem');
    option.tabIndex = -1;
    option.textContent = item.label;
    option.disabled = Boolean(item.disabled);
    if (item.title) option.title = item.title;
    option.addEventListener('click', () => {
      close();
      item.run();
    });
    list.append(option);
  }
  anchor.append(trigger, list);
  let release = null;
  const options = () => [...list.querySelectorAll('[role="menuitem"]:not(:disabled)')];

  function onPointerDown(event) {
    if (!anchor.contains(event.target)) close();
  }

  function open() {
    openMenu?.close();
    openMenu = {close};
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onPointerDown, true);
    release = globalThis.VylkBackButton.watch(document.defaultView, list);
    options()[0]?.focus();
    // At the bottom of a small dialog, the menu reaches past what shows.
    list.scrollIntoView?.({block: 'nearest'});
  }

  function close({focus = false} = {}) {
    if (list.hidden) return;
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onPointerDown, true);
    release();
    if (openMenu?.close === close) openMenu = null;
    if (focus) trigger.focus();
  }

  trigger.addEventListener('click', () => (list.hidden ? open() : close()));
  list.addEventListener('keydown', (event) => {
    const all = options();
    const at = all.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      // Close only the menu, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      close({focus: true});
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      all[(at + step + all.length) % all.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      all[event.key === 'Home' ? 0 : all.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });
  return anchor;
}
