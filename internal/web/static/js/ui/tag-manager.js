(function (root) {
  'use strict';

  const byName = new Intl.Collator(undefined, {sensitivity: 'base'});

  // Every tag a note uses or the registry holds: the tag bar's tags in bar order, then the
  // rest alphabetically so rows stay put while editing.
  function listTags(notes, registered, arranged = null) {
    const counts = root.VylkTags.count(notes);
    const ranked = arranged ? [] : root.VylkTags.rank(counts);
    for (const name of registered) if (!counts.has(name)) counts.set(name, 0);
    const bar = root.VylkTags.bar(ranked, arranged).filter((name) => counts.has(name));
    const hidden = [...counts.keys()].filter((name) => !bar.includes(name)).sort(byName.compare);
    return [
      ...bar.map((name) => ({name, count: counts.get(name), shown: true})),
      ...hidden.map((name) => ({name, count: counts.get(name), shown: false})),
    ];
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
        element(
          'button',
          {
            type: 'button',
            className: 'icon-btn tag-row-handle',
            title: 'Drag to reorder',
            'aria-label': `Move ${name}`,
            'aria-describedby': 'tags-move-hint',
          },
          [icon('grip-vertical')],
        ),
      ]);
    }

    function groupLabel(text, className) {
      return element('li', {className: `tags-group ${className}`}, [
        element('span', {textContent: text}),
      ]);
    }

    // Rows are rebuilt on every change; `focus` names the control to return to.
    function render(focus) {
      summary.textContent = tags.length
        ? `${tags.length} ${tags.length === 1 ? 'tag' : 'tags'}. Changes apply to every note with the tag.`
        : 'No tags yet. Add one here or type it into a note.';
      const rowsFor = (tag) => {
        const rows = [row(tag)];
        if (paletteFor === tag.name) rows.push(paletteRow(tag.name));
        if (confirming?.tag === tag.name) rows.push(confirmRow());
        return rows;
      };
      const shown = tags.filter((tag) => tag.shown);
      const hidden = tags.filter((tag) => !tag.shown);
      list.replaceChildren(
        ...(tags.length
          ? [
              groupLabel(
                tagColors.bar() ? 'Shown in bar' : 'Shown in bar · most used',
                'tags-group-shown',
              ),
              ...(shown.length
                ? shown.flatMap(rowsFor)
                : [
                    element('li', {
                      className: 'tags-bar-empty',
                      textContent: 'Drag tags here to show them in the bar.',
                    }),
                  ]),
              groupLabel('Hidden from bar', 'tags-group-hidden'),
              ...hidden.flatMap(rowsFor),
            ]
          : []),
      );
      list.setAttribute('aria-busy', String(busy));
      if (focus) focusRow(focus);
    }

    function focusRow(focus) {
      const target = [...list.querySelectorAll('.tag-row')].find(
        (item) => item.dataset.tag === focus.tag,
      );
      const after = target?.nextElementSibling;
      const control = {
        color: () => target?.querySelector('.tag-row-color'),
        confirm: () => after?.querySelector('[data-action="cancel"]'),
        delete: () => target?.querySelector('.tag-row-delete'),
        handle: () => target?.querySelector('.tag-row-handle'),
        name: () => target?.querySelector('.tag-row-name'),
        swatch: () => after?.querySelector('.tag-swatch[aria-pressed="true"], .tag-swatch'),
      }[focus.part]?.();
      (control || newName).focus();
    }

    async function reload(focus) {
      tags = listTags(await loadNotes(), tagColors.names(), tagColors.bar());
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
        const palette = button.closest('.tag-palette');
        const current = palette.previousElementSibling;
        current.replaceWith(row(tags.find((item) => item.name === tag)));
        palette.remove();
        focusRow({tag, part: 'color'});
        onChange();
      } else if (action === 'color') {
        paletteFor = paletteFor === tag ? null : tag;
        const focus = {tag, part: paletteFor ? 'swatch' : 'color'};
        if (confirming) {
          confirming = null;
          render(focus);
          return;
        }
        list.querySelector('.tag-palette')?.remove();
        list
          .querySelector('.tag-row-color[aria-expanded="true"]')
          ?.setAttribute('aria-expanded', 'false');
        if (paletteFor) {
          button.setAttribute('aria-expanded', 'true');
          button.closest('.tag-row').after(paletteRow(tag));
        }
        focusRow(focus);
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
      const handle = event.target.closest('.tag-row-handle');
      if (handle && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !busy) {
        event.preventDefault();
        step(handle.closest('.tag-row').dataset.tag, event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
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

    // Saves `shown` as the bar, in order; every other tag is hidden from it.
    function arrange(shown, focus) {
      tagColors.arrange(shown);
      const byName = new Map(tags.map((tag) => [tag.name, tag]));
      tags = [
        ...shown.map((name) => ({...byName.get(name), shown: true})),
        ...tags
          .filter((tag) => !shown.includes(tag.name))
          .sort((left, right) =>
            left.name.localeCompare(right.name, undefined, {sensitivity: 'base'}),
          )
          .map((tag) => ({...tag, shown: false})),
      ];
      render(focus);
      onChange();
    }

    // Arrow keys on a handle move the tag one place; past the last shown tag it leaves the
    // bar, and from the hidden group it joins the end of the bar.
    function step(name, direction) {
      const shown = tags.filter((tag) => tag.shown).map((tag) => tag.name);
      const index = shown.indexOf(name);
      const focus = {tag: name, part: 'handle'};
      if (index === -1) {
        if (direction < 0) arrange([...shown, name], focus);
        return;
      }
      const other = index + direction;
      if (other < 0) return;
      if (other === shown.length) shown.splice(index, 1);
      else [shown[index], shown[other]] = [shown[other], shown[index]];
      arrange(shown, focus);
    }

    // Dragging a handle moves its row live; dropping saves the rows above the divider as the bar.
    let drag = null;

    function shownRows() {
      const divider = list.querySelector('.tags-group-hidden');
      return [...list.querySelectorAll('.tag-row')].filter(
        (node) =>
          node.compareDocumentPosition(divider) &
          document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }

    list.addEventListener('pointerdown', (event) => {
      const handle = event.target.closest('.tag-row-handle');
      if (!handle || busy || event.button !== 0) return;
      event.preventDefault();
      paletteFor = null;
      confirming = null;
      for (const node of list.querySelectorAll('.tag-palette, .tag-row-confirm')) node.remove();
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured; the drag still follows bubbling moves.
      }
      const row = handle.closest('.tag-row');
      row.classList.add('is-dragging');
      list.classList.add('is-sorting');
      drag = {row, pointerId: event.pointerId};
    });

    list.addEventListener('pointermove', (event) => {
      if (event.pointerId !== drag?.pointerId) return;
      const bounds = list.getBoundingClientRect();
      const edge = Math.min(32, bounds.height / 4);
      if (event.clientY < bounds.top + edge) list.scrollTop -= 8;
      else if (event.clientY > bounds.bottom - edge) list.scrollTop += 8;
      const before = [...list.querySelectorAll('.tag-row, .tags-group-hidden')].find((node) => {
        if (node === drag.row) return false;
        const rect = node.getBoundingClientRect();
        return event.clientY < rect.top + rect.height / 2;
      });
      if (!before) list.append(drag.row);
      else if (drag.row.nextElementSibling !== before) list.insertBefore(drag.row, before);
      const empty = list.querySelector('.tags-bar-empty');
      if (empty) empty.hidden = shownRows().length > 0;
    });

    function drop(event) {
      if (event.pointerId !== drag?.pointerId) return;
      const {row} = drag;
      drag = null;
      list.classList.remove('is-sorting');
      row.classList.remove('is-dragging');
      const shown = shownRows().map((node) => node.dataset.tag);
      const before = tags.filter((tag) => tag.shown).map((tag) => tag.name);
      const focus = {tag: row.dataset.tag, part: 'handle'};
      if (event.type === 'pointerup' && shown.join('\n') !== before.join('\n'))
        arrange(shown, focus);
      else render(focus);
    }

    list.addEventListener('pointerup', drop);
    list.addEventListener('pointercancel', drop);

    async function open() {
      paletteFor = null;
      confirming = null;
      newName.value = '';
      tags = listTags(await loadNotes(), tagColors.names(), tagColors.bar());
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
