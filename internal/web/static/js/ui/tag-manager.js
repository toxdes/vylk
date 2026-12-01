(function (root) {
  'use strict';

  // Every tag a note uses or the registry holds, alphabetical so rows stay put while editing.
  function listTags(notes, registered) {
    const counts = root.VylkTags.count(notes);
    for (const name of registered) if (!counts.has(name)) counts.set(name, 0);
    return [...counts]
      .map(([name, count]) => ({name, count}))
      .sort((left, right) => left.name.localeCompare(right.name, undefined, {sensitivity: 'base'}));
  }

  function findTag(tags, name, except) {
    return tags.find((tag) => tag.name !== except && root.VylkTags.same(tag.name, name));
  }

  function notesLabel(count) {
    return `${count} ${count === 1 ? 'note' : 'notes'}`;
  }

  function create({document, errors, loadNotes, modal, onChange, retag, showToast, tagColors}) {
    const dialog = document.querySelector('#tags-modal');
    const form = dialog.querySelector('#tags-new-form');
    const newName = dialog.querySelector('#tags-new-name');
    const list = dialog.querySelector('#tags-list');
    const summary = dialog.querySelector('#tags-summary');
    const palette = root.VylkTagColors.PALETTE;
    let tags = [];
    let paletteFor = null;
    // A pending destructive step: {kind: 'delete' | 'merge', tag, into}.
    let confirming = null;
    let busy = false;

    function element(tag, props = {}, children = []) {
      const node = document.createElement(tag);
      for (const [key, value] of Object.entries(props)) {
        if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key in node && !key.includes('-')) node[key] = value;
        else node.setAttribute(key, value);
      }
      node.append(...children);
      return node;
    }

    function dot() {
      return element('span', {className: 'tag-dot', 'aria-hidden': 'true'});
    }

    function icon(name) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'icon');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', `#icon-${name}`);
      svg.append(use);
      return svg;
    }

    function colorLabel(id) {
      return palette.find((color) => color.id === id)?.label || 'None';
    }

    // Results of a change (added, renamed, recoloured, …) confirm as toasts.
    function confirmDone(message) {
      if (message) showToast(message, 'success');
    }

    function confirmRow() {
      const {kind, tag, into} = confirming;
      const count = tags.find((entry) => entry.name === tag)?.count || 0;
      const message =
        kind === 'delete'
          ? `Remove “${tag}” from ${notesLabel(count)}? The ${count === 1 ? 'note stays' : 'notes stay'}.`
          : `Merge “${tag}” into “${into}”? Notes tagged “${tag}” will be tagged “${into}”.`;
      return element('li', {className: 'tag-row-confirm', role: 'alert'}, [
        element('span', {textContent: message}),
        element('span', {className: 'tag-row-confirm-actions'}, [
          element('button', {
            type: 'button',
            className: 'btn-secondary',
            textContent: 'Cancel',
            dataset: {action: 'cancel'},
          }),
          element('button', {
            type: 'button',
            className: 'btn-primary danger',
            textContent: kind === 'delete' ? 'Delete tag' : 'Merge',
            dataset: {action: 'confirm'},
          }),
        ]),
      ]);
    }

    function paletteRow(tag) {
      return element(
        'li',
        {className: 'tag-palette', role: 'group', 'aria-label': `Colour for ${tag}`},
        palette.map((color) =>
          element(
            'button',
            {
              type: 'button',
              className: 'tag-swatch',
              title: color.label,
              'aria-label': color.label,
              'aria-pressed': String(tagColors.get(tag) === color.id),
              dataset: {swatch: color.id, color: color.id},
            },
            [dot()],
          ),
        ),
      );
    }

    function row({name, count}) {
      const color = tagColors.get(name) || '';
      return element('li', {className: 'tag-row', dataset: {tag: name, color}}, [
        element(
          'button',
          {
            type: 'button',
            className: 'tag-row-color',
            title: 'Change colour',
            'aria-label': `Colour for ${name}: ${colorLabel(color)}`,
            'aria-expanded': String(paletteFor === name),
            dataset: {action: 'color'},
          },
          [dot()],
        ),
        element('input', {
          className: 'tag-row-name',
          type: 'text',
          defaultValue: name,
          autocomplete: 'off',
          spellcheck: false,
          'aria-label': `Rename ${name}`,
        }),
        element('span', {className: 'tag-row-count', textContent: notesLabel(count)}),
        element(
          'button',
          {
            type: 'button',
            className: 'icon-btn tag-row-delete',
            title: 'Delete tag',
            'aria-label': `Delete ${name}`,
            dataset: {action: 'delete'},
          },
          [icon('trash')],
        ),
      ]);
    }

    // Rows are rebuilt on every change; `focus` names the control to return to.
    function render(focus) {
      summary.textContent = tags.length
        ? `${tags.length} ${tags.length === 1 ? 'tag' : 'tags'}. Changes apply to every note with the tag.`
        : 'No tags yet. Add one here or type it into a note.';
      list.replaceChildren(
        ...tags.flatMap((tag) => {
          const rows = [row(tag)];
          if (paletteFor === tag.name) rows.push(paletteRow(tag.name));
          if (confirming?.tag === tag.name) rows.push(confirmRow());
          return rows;
        }),
      );
      list.setAttribute('aria-busy', String(busy));
      if (!focus) return;
      const target = [...list.querySelectorAll('.tag-row')].find(
        (item) => item.dataset.tag === focus.tag,
      );
      const after = target?.nextElementSibling;
      const control = {
        color: () => target?.querySelector('.tag-row-color'),
        confirm: () => after?.querySelector('[data-action="cancel"]'),
        delete: () => target?.querySelector('.tag-row-delete'),
        name: () => target?.querySelector('.tag-row-name'),
        swatch: () => after?.querySelector('.tag-swatch[aria-pressed="true"], .tag-swatch'),
      }[focus.part]?.();
      (control || newName).focus();
    }

    async function reload(focus) {
      tags = listTags(await loadNotes(), tagColors.names());
      if (paletteFor && !tags.some((tag) => tag.name === paletteFor)) paletteFor = null;
      render(focus);
    }

    async function run(task, focus) {
      if (busy) return;
      busy = true;
      confirming = null;
      render();
      try {
        confirmDone(await task());
      } catch (error) {
        console.error('tag change failed', error);
        showToast('Could not change the tag. Try again.', 'error');
      } finally {
        busy = false;
        await reload(focus);
        onChange();
      }
    }

    function skippedNote(skipped) {
      return skipped ? ` ${notesLabel(skipped)} with a sync conflict kept the old tag.` : '';
    }

    function rename(from, to) {
      return run(
        async () => {
          const {changed, skipped} = await retag(from, to);
          tagColors.rename(from, to);
          return `Renamed to “${to}” in ${notesLabel(changed)}.${skippedNote(skipped)}`;
        },
        {tag: to, part: 'name'},
      );
    }

    function merge(from, into) {
      return run(
        async () => {
          const {changed, skipped} = await retag(from, into);
          tagColors.rename(from, into);
          return `Merged into “${into}” in ${notesLabel(changed)}.${skippedNote(skipped)}`;
        },
        {tag: into, part: 'name'},
      );
    }

    function remove(tag) {
      const next = tags[tags.findIndex((entry) => entry.name === tag) + 1]?.name;
      return run(
        async () => {
          const {changed, skipped} = await retag(tag, null);
          if (!skipped) tagColors.set(tag, null);
          return `Deleted “${tag}”${changed ? ` from ${notesLabel(changed)}` : ''}.${skippedNote(skipped)}`;
        },
        next ? {tag: next, part: 'delete'} : {part: 'new'},
      );
    }

    function commitName(input) {
      const from = input.closest('.tag-row').dataset.tag;
      const parsed = root.VylkTags.parseName(input.value);
      if (parsed.error) {
        input.value = from;
        errors.field(input, parsed.error);
        return;
      }
      if (parsed.name === from) {
        input.value = from;
        return;
      }
      const existing = findTag(tags, parsed.name, from);
      if (existing) {
        confirming = {kind: 'merge', tag: from, into: existing.name};
        paletteFor = null;
        render({tag: from, part: 'confirm'});
        return;
      }
      void rename(from, parsed.name);
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const parsed = root.VylkTags.parseName(newName.value);
      if (parsed.error) {
        errors.field(newName, parsed.error);
        return;
      }
      const existing = findTag(tags, parsed.name);
      if (existing) {
        errors.field(newName, `“${existing.name}” already exists.`);
        render({tag: existing.name, part: 'name'});
        return;
      }
      tagColors.assign([parsed.name]);
      newName.value = '';
      confirmDone(`Added “${parsed.name}”.`);
      void reload({part: 'new'});
      onChange();
    });

    list.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button || busy) return;
      const tag = button.closest('.tag-row')?.dataset.tag || confirming?.tag || paletteFor;
      const action = button.dataset.action;
      if (button.dataset.swatch) {
        tagColors.set(tag, button.dataset.swatch);
        paletteFor = null;
        confirmDone(`“${tag}” is now ${colorLabel(button.dataset.swatch).toLocaleLowerCase()}.`);
        render({tag, part: 'color'});
        onChange();
      } else if (action === 'color') {
        paletteFor = paletteFor === tag ? null : tag;
        confirming = null;
        render({tag, part: paletteFor ? 'swatch' : 'color'});
      } else if (action === 'delete') {
        const count = tags.find((entry) => entry.name === tag)?.count || 0;
        if (!count) {
          void remove(tag);
          return;
        }
        confirming = {kind: 'delete', tag};
        paletteFor = null;
        render({tag, part: 'confirm'});
      } else if (action === 'cancel') {
        const part = confirming.kind === 'delete' ? 'delete' : 'name';
        confirming = null;
        render({tag, part});
      } else if (action === 'confirm') {
        const {kind, into} = confirming;
        void (kind === 'delete' ? remove(tag) : merge(tag, into));
      }
    });

    list.addEventListener('keydown', (event) => {
      const input = event.target.closest('.tag-row-name');
      if (
        event.key === 'Escape' &&
        (confirming || paletteFor || input?.value !== input?.defaultValue)
      ) {
        // Back out of the open step before Escape closes the dialog.
        event.stopPropagation();
        event.preventDefault();
        const tag = confirming?.tag || paletteFor || input?.closest('.tag-row').dataset.tag;
        const part = paletteFor ? 'color' : 'name';
        confirming = null;
        paletteFor = null;
        render({tag, part});
        return;
      }
      if (input && event.key === 'Enter') {
        event.preventDefault();
        commitName(input);
      }
    });

    list.addEventListener('change', (event) => {
      const input = event.target.closest('.tag-row-name');
      if (input && !busy) commitName(input);
    });

    async function open() {
      paletteFor = null;
      confirming = null;
      newName.value = '';
      tags = listTags(await loadNotes(), tagColors.names());
      render();
      modal.open(dialog);
    }

    function close() {
      modal.close(dialog);
    }

    return {close, open};
  }

  root.VylkTagManager = {create, listTags};
})(typeof window !== 'undefined' ? window : globalThis);
