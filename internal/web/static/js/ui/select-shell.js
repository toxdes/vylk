/* Native pickers sit in a shell that draws the app's chevron icon beside them. */
export function selectShell(document, select, {quiet = false} = {}) {
  const shell = document.createElement('span');
  shell.className = quiet ? 'select select--quiet' : 'select';
  shell.append(select);
  shell.insertAdjacentHTML(
    'beforeend',
    `<svg class="icon select-chevron" aria-hidden="true"><use href="#icon-${quiet ? 'selector' : 'chevron-down'}"></use></svg>`,
  );
  return shell;
}
