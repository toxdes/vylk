(function (root) {
  'use strict';

  const LIMIT = 8;

  // Tags not on the note, ranked by prefix match, then use count, then name; plus an
  // option to create the query when no tag matches it, ignoring case.
  function suggestions(counts, query, selected, limit = LIMIT) {
    const {same} = root.VylkTags;
    const text = query.trim().replace(/\s+/g, ' ');
    const needle = text.toLocaleLowerCase();
    const matches = [...counts]
      .filter(
        ([tag]) =>
          !selected.some((name) => same(name, tag)) && tag.toLocaleLowerCase().includes(needle),
      )
      .sort(
        ([left, leftCount], [right, rightCount]) =>
          Number(right.toLocaleLowerCase().startsWith(needle)) -
            Number(left.toLocaleLowerCase().startsWith(needle)) ||
          rightCount - leftCount ||
          left.localeCompare(right),
      )
      .slice(0, limit)
      .map(([tag, count]) => ({tag, count, create: false}));
    const exists = [...counts.keys(), ...selected].some((tag) => same(tag, text));
    if (text && !exists) matches.push({tag: text, count: 0, create: true});
    return matches;
  }

  // `field` holds the saved comma-separated value; chips and the entry are its only editors.
  function create({document, field, entry, loadNotes, tagColors}) {
    const {add, join, split} = root.VylkTags;
    const wrapper = entry.closest('.note-tags-field');
    const chips = document.createElement('ul');
    chips.className = 'tag-input-chips';
    chips.setAttribute('aria-label', 'Tags on this note');
    entry.before(chips);
    const listbox = document.createElement('ul');
    listbox.id = `${entry.id}-suggestions`;
    listbox.className = 'tag-suggestions';
    listbox.setAttribute('role', 'listbox');
    listbox.setAttribute('aria-label', 'Tag suggestions');
    listbox.hidden = true;
    const announcer = document.createElement('span');
    announcer.className = 'sr-only';
    announcer.setAttribute('aria-live', 'polite');
    wrapper.append(listbox, announcer);
    entry.setAttribute('role', 'combobox');
    entry.setAttribute('aria-autocomplete', 'list');
    entry.setAttribute('aria-controls', listbox.id);
    entry.setAttribute('aria-expanded', 'false');

    let tags = [];
    let counts = new Map();
    let options = [];
    let active = -1;
    let loadGeneration = 0;

    function locked() {
      return entry.readOnly || entry.disabled;
    }

    function renderChips() {
      chips.replaceChildren(
        ...tags.map((tag) => {
          const chip = document.createElement('li');
          chip.className = 'tag';
          chip.dataset.tag = tag;
          chip.dataset.color = tagColors?.get(tag) || '';
          const dot = document.createElement('span');
          dot.className = 'tag-dot';
          dot.setAttribute('aria-hidden', 'true');
          const name = document.createElement('span');
          name.className = 'tag-name';
          name.textContent = tag;
          name.title = tag;
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'tag-remove';
          remove.tabIndex = -1;
          remove.setAttribute('aria-label', `Remove ${tag}`);
          remove.innerHTML =
            '<svg class="icon" aria-hidden="true"><use href="#icon-x"></use></svg>';
          chip.append(dot, name, remove);
          return chip;
        }),
      );
      chips.hidden = !tags.length;
      // A class, not `:has(.tag)`: that selector restyles the page on every DOM insert.
      wrapper.classList.toggle('has-tags', tags.length > 0);
      updatePlaceholder();
    }

    function updatePlaceholder() {
      entry.placeholder = tags.length ? 'Add tag' : 'Add tags';
    }

    function announce(message) {
      announcer.textContent = '';
      announcer.textContent = message;
    }

    function commit(next) {
      tags = next;
      field.value = join(tags);
      renderChips();
      field.dispatchEvent(new document.defaultView.Event('input', {bubbles: true}));
    }

    function flash(names) {
      for (const chip of chips.children) {
        if (!names.includes(chip.dataset.tag)) continue;
        chip.classList.remove('is-duplicate');
        void chip.offsetWidth;
        chip.classList.add('is-duplicate');
      }
      announce(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} already on this note.`);
    }

    function addText(raw) {
      if (locked() || !split(raw).length) return;
      const result = add(tags, raw, [...counts.keys()]);
      if (result.tags.length !== tags.length) {
        const added = result.tags.slice(tags.length);
        tagColors?.assign(added);
        commit(result.tags);
        announce(`Added ${added.join(', ')}.`);
      }
      if (result.duplicates.length) flash(result.duplicates);
    }

    function removeAt(index) {
      if (locked() || !tags[index]) return;
      const removed = tags[index];
      commit(tags.filter((_, position) => position !== index));
      announce(`Removed ${removed}.`);
    }

    function moveTag(from, to) {
      if (locked() || to < 0 || to >= tags.length || from === to) return;
      const next = tags.filter((_, position) => position !== from);
      next.splice(to, 0, tags[from]);
      commit(next);
      announce(`Moved ${tags[to]} to position ${to + 1} of ${tags.length}.`);
    }

    function removeButtons() {
      return [...chips.querySelectorAll('.tag-remove')];
    }

    function focusChip(index) {
      const buttons = removeButtons();
      if (index < 0 || index >= buttons.length) entry.focus();
      else buttons[index].focus();
    }

    function setActive(index) {
      active = index;
      [...listbox.children].forEach((option, position) =>
        option.setAttribute('aria-selected', String(position === index)),
      );
      if (index < 0) entry.removeAttribute('aria-activedescendant');
      else entry.setAttribute('aria-activedescendant', listbox.children[index].id);
    }

    function close() {
      listbox.hidden = true;
      entry.setAttribute('aria-expanded', 'false');
      setActive(-1);
    }

    function render() {
      options = locked() ? [] : suggestions(counts, entry.value, tags);
      if (!options.length || document.activeElement !== entry) {
        close();
        return;
      }
      listbox.replaceChildren(
        ...options.map((option, index) => {
          const item = document.createElement('li');
          item.id = `${listbox.id}-${index}`;
          item.className = 'tag-suggestion';
          item.setAttribute('role', 'option');
          item.dataset.color = (!option.create && tagColors?.get(option.tag)) || '';
          if (!option.create) {
            const dot = document.createElement('span');
            dot.className = 'tag-dot';
            dot.setAttribute('aria-hidden', 'true');
            item.append(dot);
          } else item.classList.add('is-create');
          const label = document.createElement('span');
          label.className = 'tag-suggestion-name';
          label.textContent = option.create ? `Create “${option.tag}”` : option.tag;
          item.append(label);
          if (!option.create) {
            const count = document.createElement('span');
            count.className = 'tag-suggestion-count';
            count.textContent = String(option.count);
            item.append(count);
          }
          return item;
        }),
      );
      listbox.hidden = false;
      placeListbox();
      entry.setAttribute('aria-expanded', 'true');
      setActive(entry.value.trim() ? 0 : -1);
    }

    // The list opens just below the line being typed on, its names in line with the typed
    // text. It shifts left only as far as it must to stay within the field, and opens above
    // the line when the window has no room below.
    function placeListbox() {
      const name = listbox.querySelector('.tag-suggestion-name');
      const inset = name
        ? name.getBoundingClientRect().left - listbox.getBoundingClientRect().left
        : 0;
      const room = wrapper.clientWidth - listbox.offsetWidth;
      const left = Math.max(0, Math.min(entry.offsetLeft - inset, room));
      const gap = parseFloat(document.defaultView.getComputedStyle(listbox).marginTop) || 0;
      const lineTop = wrapper.getBoundingClientRect().top + wrapper.clientTop + entry.offsetTop;
      const below = entry.offsetTop + entry.offsetHeight;
      const fitsBelow =
        lineTop + entry.offsetHeight + gap + listbox.offsetHeight + gap <=
        document.defaultView.innerHeight;
      const fitsAbove = lineTop - gap - listbox.offsetHeight - gap >= 0;
      const top =
        fitsBelow || !fitsAbove ? below : entry.offsetTop - listbox.offsetHeight - 2 * gap;
      listbox.style.setProperty('--suggestions-left', `${left}px`);
      listbox.style.setProperty('--suggestions-top', `${top}px`);
    }

    function choose(index) {
      const option = options[index];
      if (!option) return;
      entry.value = '';
      addText(option.tag);
      render();
    }

    async function loadCounts() {
      const generation = ++loadGeneration;
      const next = root.VylkTags.count(await loadNotes());
      for (const name of tagColors?.names?.() || []) if (!next.has(name)) next.set(name, 0);
      if (generation !== loadGeneration) return;
      counts = next;
      render();
    }

    // Typed or pasted commas finish the tags before them; the rest stays in the entry.
    entry.addEventListener('input', () => {
      const cut = entry.value.lastIndexOf(',');
      if (cut !== -1) {
        const finished = entry.value.slice(0, cut);
        entry.value = entry.value.slice(cut + 1).trimStart();
        addText(finished);
      }
      render();
    });
    // Counts only rank suggestions; if local storage has closed (lock, sign-out), keep the last ones.
    entry.addEventListener('focus', () => void loadCounts().catch(() => {}));
    entry.addEventListener('click', render);
    // Leaving the field keeps what was typed, so the note never hides an unsaved tag.
    entry.addEventListener('blur', () => {
      close();
      if (entry.value.trim()) {
        addText(entry.value);
        entry.value = '';
      }
    });
    entry.addEventListener('keydown', (event) => {
      const atStart = entry.selectionStart === 0 && entry.selectionEnd === 0;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (active >= 0) choose(active);
        else if (entry.value.trim()) {
          addText(entry.value);
          entry.value = '';
          render();
        }
      } else if (event.key === 'Tab' && entry.value.trim()) {
        addText(entry.value);
        entry.value = '';
        close();
      } else if (event.key === 'Escape' && (!listbox.hidden || entry.value)) {
        // Escape cancels the half-typed tag; every other way out keeps it.
        event.preventDefault();
        event.stopPropagation();
        entry.value = '';
        close();
      } else if ((event.key === 'Backspace' || event.key === 'ArrowLeft') && atStart) {
        // The first press selects the last chip; deleting it takes a second press.
        if (!tags.length || locked()) return;
        event.preventDefault();
        close();
        focusChip(tags.length - 1);
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !listbox.hidden) {
        event.preventDefault();
        // Positions cycle through "no option" (-1) and every option.
        const positions = options.length + 1;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive(((((active + 1 + step) % positions) + positions) % positions) - 1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        render();
      }
    });

    chips.addEventListener('keydown', (event) => {
      const button = event.target.closest('.tag-remove');
      if (!button) return;
      const index = removeButtons().indexOf(button);
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const to = index + (event.key === 'ArrowLeft' ? -1 : 1);
        moveTag(index, to);
        focusChip(Math.max(0, Math.min(to, tags.length - 1)));
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
        removeAt(index);
        // Backspace steps back, Delete forward; past either end lands in the entry.
        if (event.key === 'Delete') focusChip(index);
        else focusChip(index > 0 ? index - 1 : tags.length ? 0 : -1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        focusChip(Math.max(0, index - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        focusChip(index + 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        entry.focus();
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        entry.focus();
      }
    });
    chips.addEventListener('click', (event) => {
      const button = event.target.closest('.tag-remove');
      if (!button) return;
      const index = removeButtons().indexOf(button);
      const fromKeyboard = document.activeElement === button;
      removeAt(index);
      if (fromKeyboard) focusChip(Math.min(index, tags.length - 1));
      else entry.focus();
    });
    // Dragging a chip reorders it; the chip follows the pointer's slot live and the new
    // order commits on release. A press without movement still focuses the entry.
    chips.addEventListener('pointerdown', (event) => {
      const chip = event.target.closest('.tag');
      if (!chip || event.target.closest('.tag-remove') || event.button !== 0 || locked()) return;
      event.preventDefault();
      event.stopPropagation();
      const from = [...chips.children].indexOf(chip);
      const start = {x: event.clientX, y: event.clientY};
      let to = from;
      let dragging = false;
      const moves = new document.defaultView.AbortController();
      const move = (pointer) => {
        if (!dragging && Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 4)
          return;
        dragging = true;
        chip.classList.add('is-dragging');
        const others = [...chips.children].filter((other) => other !== chip);
        let slot = others.findIndex((other) => {
          const box = other.getBoundingClientRect();
          return (
            pointer.clientY < box.top ||
            (pointer.clientY <= box.bottom && pointer.clientX < box.left + box.width / 2)
          );
        });
        if (slot === -1) slot = others.length;
        if (slot === to) return;
        to = slot;
        chips.insertBefore(chip, others[slot] || null);
      };
      const end = () => {
        moves.abort();
        chip.classList.remove('is-dragging');
        if (!dragging) entry.focus();
        else if (to !== from) moveTag(from, to);
        else renderChips();
      };
      document.addEventListener('pointermove', move, {signal: moves.signal});
      document.addEventListener('pointerup', end, {signal: moves.signal});
      document.addEventListener('pointercancel', end, {signal: moves.signal});
    });
    // The whole field is the hit area for the entry.
    wrapper.addEventListener('pointerdown', (event) => {
      if (event.target.closest('button, input, .tag-suggestions')) return;
      event.preventDefault();
      entry.focus();
    });
    // Keep focus in the entry so a pick never blurs and commits the half-typed text.
    listbox.addEventListener('pointerdown', (event) => event.preventDefault());
    listbox.addEventListener('click', (event) => {
      const item = event.target.closest('.tag-suggestion');
      if (item) choose([...listbox.children].indexOf(item));
    });

    // Loads a saved value as-is; only edits rewrite it in canonical form.
    function setValue(value) {
      field.value = value || '';
      tags = add([], field.value).tags;
      entry.value = '';
      close();
      renderChips();
    }

    function focus() {
      entry.focus({preventScroll: true});
    }

    setValue(field.value);
    return {focus, refresh: renderChips, setValue};
  }

  root.VylkTagInput = {create, suggestions};
})(typeof window !== 'undefined' ? window : globalThis);
