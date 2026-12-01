import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./tags.js');
await import('./tag-colors.js');
await import('./dashboard.js');

function memoryDeviceState() {
  const values = new Map();
  return {get: (key) => values.get(key), set: (key, value) => values.set(key, value)};
}

function createDashboard(overrides = {}) {
  const dom = new JSDOM(
    `<p id="note-count"></p><input id="note-search">
     <button id="filters-toggle" aria-expanded="false"></button>
     <div id="dashboard-filters"></div>
     <div class="note-scope"><button data-scope="all"></button><button data-scope="pinned"></button></div>
     <div id="tag-bar"></div>
     <select id="note-sort"><option value="updated">Last edited</option><option value="title">Title</option></select>
     <div class="note-view"><button data-view="list"></button><button data-view="grid"></button><button data-view="split"></button></div>
     <div id="note-browser">
       <ul id="note-list"></ul>
       <article id="note-reader" hidden>
         <h2 class="note-reader-title"></h2><span class="note-reader-tags"></span><span class="note-reader-time"></span>
         <button class="note-reader-open"></button><div class="note-reader-body"></div>
       </article>
     </div>`,
  );
  const opened = [];
  const pinned = [];
  const dashboard = globalThis.VylkDashboard.create({
    document: dom.window.document,
    searchDelay: 0,
    emptyState: () => 'ready',
    escapeHTML: (value) => value,
    formatDate: (value) => `date:${value}`,
    onOpen: (id) => opened.push(id),
    onPin: (id) => pinned.push(id),
    ...overrides,
  });
  return {dashboard, document: dom.window.document, opened, pinned};
}

describe('dashboard view', () => {
  test('search matches every term across title, tags, and body, within the active tag', () => {
    const view = createDashboard();
    view.dashboard.render(
      [
        {id: 'a', title: 'Roadmap', tags: 'work', content: 'Ship offline sync', updated_at: '1'},
        {
          id: 'b',
          title: 'Groceries',
          tags: 'home',
          content: 'Coffee and sync cable',
          updated_at: '2',
        },
        {id: 'c', title: 'Reading', tags: 'work', content: 'Books', updated_at: '3'},
      ],
      new Set(),
    );
    const search = view.document.querySelector('#note-search');
    const titles = () =>
      [...view.document.querySelectorAll('.note-title')].map((node) => node.textContent);
    search.value = 'SYNC';
    search.dispatchEvent(new view.document.defaultView.Event('input'));
    expect(titles()).toEqual(['Roadmap', 'Groceries']);
    search.value = 'sync work';
    search.dispatchEvent(new view.document.defaultView.Event('input'));
    expect(titles()).toEqual(['Roadmap']);
    view.document.querySelector('[data-tag="home"]').click();
    expect(view.document.querySelector('.note-empty').textContent).toBe(
      'No notes match "sync work"',
    );
  });

  test('reconciles rows and filters notes by tag', () => {
    const view = createDashboard();
    const notes = [
      {id: 'a', title: 'Alpha', tags: 'work, shared', updated_at: 'one', pinned: true},
      {id: 'b', title: 'Beta', tags: 'home', updated_at: 'two'},
    ];
    view.dashboard.render(notes, new Set(['b']));

    expect(view.document.querySelectorAll('.note-item-row')).toHaveLength(2);
    expect(view.document.querySelector('[data-note-id="b"] .note-conflict').textContent).toBe(
      'Conflict',
    );

    view.document.querySelector('[data-tag="work"]').click();
    expect(
      [...view.document.querySelectorAll('.note-title')].map((node) => node.textContent),
    ).toEqual(['Alpha']);
  });

  test('delegates note and pin actions', () => {
    const view = createDashboard();
    view.dashboard.render([{id: 'a', title: 'Alpha'}], new Set());

    view.document.querySelector('.note-item').click();
    view.document.querySelector('.note-item-row').click();
    view.document.querySelector('.note-pin').click();

    expect(view.opened).toEqual(['a', 'a']);
    expect(view.pinned).toEqual(['a']);
  });

  test('renders the lifecycle-specific empty state', () => {
    const view = createDashboard({emptyState: () => 'offline-empty'});
    view.dashboard.render([], new Set());
    expect(view.document.querySelector('.note-empty').textContent).toBe(
      'No notes are available on this device yet.',
    );
  });

  test('folds filters behind one toggle that marks an applied filter', () => {
    const view = createDashboard();
    view.dashboard.render(
      [{id: 'a', title: 'Roadmap', tags: 'work', content: '', updated_at: '1', pinned: true}],
      new Set(),
    );
    const toggle = view.document.querySelector('#filters-toggle');
    const filters = view.document.querySelector('#dashboard-filters');
    expect(toggle.classList.contains('is-active')).toBe(false);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(filters.classList.contains('is-open')).toBe(true);
    view.document.querySelector('[data-scope="pinned"]').click();
    expect(toggle.classList.contains('is-active')).toBe(true);
    view.document.querySelector('[data-scope="all"]').click();
    view.document.querySelector('[data-tag="work"]').click();
    expect(toggle.classList.contains('is-active')).toBe(true);
    toggle.click();
    expect(filters.classList.contains('is-open')).toBe(false);
  });

  test('scopes to pinned notes, sorts by title, and counts every note', () => {
    const view = createDashboard();
    view.dashboard.render(
      [
        {id: 'a', title: 'Zeta', pinned: true, updated_at: '1'},
        {id: 'b', title: 'Alpha', updated_at: '2'},
        {id: 'c', title: 'Beta', pinned: true, updated_at: '3'},
      ],
      new Set(),
    );
    const titles = () =>
      [...view.document.querySelectorAll('.note-title')].map((node) => node.textContent);
    expect(view.document.querySelector('#note-count').textContent).toBe('3 notes · 2 pinned');
    const sort = view.document.querySelector('#note-sort');
    sort.value = 'title';
    sort.dispatchEvent(new view.document.defaultView.Event('change'));
    expect(titles()).toEqual(['Beta', 'Zeta', 'Alpha']);
    view.document.querySelector('[data-scope="pinned"]').click();
    expect(titles()).toEqual(['Beta', 'Zeta']);
  });

  test('shows the most-used tags as chips and the rest behind the tag menu', () => {
    const view = createDashboard();
    const tags = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    view.dashboard.render(
      tags.map((tag, index) => ({id: tag, title: tag, tags: tags.slice(index).join(',')})),
      new Set(),
    );
    const chips = [...view.document.querySelectorAll('.tag-chip')].map((chip) => chip.dataset.tag);
    expect(chips).toEqual(['g', 'f', 'e', 'd', 'c']);
    expect(view.document.querySelector('.tag-more').textContent).toBe('2 more');
    view.document.querySelector('.tag-more').click();
    view.document.querySelector('.tag-option-pick[data-tag="a"]').click();
    expect(view.document.querySelector('.tag-chip[aria-pressed="true"]').dataset.tag).toBe('a');
    expect(
      [...view.document.querySelectorAll('.note-title')].map((node) => node.textContent),
    ).toEqual(['a']);
  });

  test('colours every tag it shows and keeps a chosen colour', () => {
    const tagColors = globalThis.VylkTagColors.create();
    tagColors.set('blog', 'red');
    const view = createDashboard({tagColors});
    view.dashboard.render([{id: 'n', title: 'n', tags: 'blog, ideas, work'}], new Set());
    const colors = [...view.document.querySelectorAll('.tag-chip')].map((chip) => [
      chip.dataset.tag,
      chip.dataset.color,
    ]);
    expect(colors.find(([tag]) => tag === 'blog')[1]).toBe('red');
    expect(colors.every(([, color]) => color)).toBe(true);
    expect(new Set(colors.map(([, color]) => color)).size).toBe(3);
  });

  test('filters by a tag whose name holds a quote', () => {
    const view = createDashboard({
      escapeHTML: (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    });
    view.dashboard.render(
      [
        {id: 'q', title: 'Quoted', tags: 'say "hi"'},
        {id: 'p', title: 'Plain', tags: 'other'},
      ],
      new Set(),
    );
    view.document.querySelector('.tag-chip[data-tag="say \\"hi\\""]').click();
    expect(
      [...view.document.querySelectorAll('.note-title')].map((node) => node.textContent),
    ).toEqual(['Quoted']);
  });

  test('opens tag management from the tag menu and closes the menu', () => {
    let managed = 0;
    const view = createDashboard({onManageTags: () => managed++});
    view.dashboard.render([], new Set());
    const more = view.document.querySelector('.tag-more');
    expect(more.textContent).toBe('Tags');
    more.click();
    view.document.querySelector('.tag-menu-manage').click();
    expect(managed).toBe(1);
    expect(view.document.querySelector('.tag-menu').hidden).toBe(true);
  });
});

describe('views', () => {
  const notes = [
    {id: 'a', title: 'Roadmap', tags: 'work', content: '# Roadmap\n\nShip sync', updated_at: '2'},
    {id: 'b', title: 'Groceries', tags: '', content: 'Coffee', updated_at: '1'},
  ];
  // Stands in for the app's Markdown pipeline.
  function renderNote(document, markdown) {
    const template = document.createElement('template');
    template.innerHTML = markdown
      .split('\n\n')
      .map((block) => (block.startsWith('# ') ? `<h1>${block.slice(2)}</h1>` : `<p>${block}</p>`))
      .join('');
    return template.content;
  }

  function splitDashboard(deviceState = memoryDeviceState()) {
    let document = null;
    const view = createDashboard({
      deviceState,
      renderNote: (markdown) => renderNote(document, markdown),
    });
    document = view.document;
    return view;
  }

  test('remembers the chosen view on this device', () => {
    const deviceState = memoryDeviceState();
    const first = splitDashboard(deviceState);
    first.document.querySelector('[data-view="grid"]').click();
    expect(first.document.querySelector('#note-browser').dataset.view).toBe('grid');
    expect(first.document.querySelector('[data-view="grid"]').getAttribute('aria-pressed')).toBe(
      'true',
    );

    const second = splitDashboard(deviceState);
    expect(second.document.querySelector('#note-browser').dataset.view).toBe('grid');
  });

  test('remembers the sort order and applies a layout saved on the server', () => {
    const deviceState = memoryDeviceState();
    const view = splitDashboard(deviceState);
    view.dashboard.render(notes, new Set());
    const sort = view.document.querySelector('#note-sort');
    sort.value = 'title';
    sort.dispatchEvent(new view.document.defaultView.Event('change'));
    expect(deviceState.get('noteSort')).toBe('title');
    expect(splitDashboard(deviceState).document.querySelector('#note-sort').value).toBe('title');

    deviceState.set('noteView', 'grid');
    deviceState.set('noteSort', 'updated');
    view.dashboard.applyLayout();
    expect(view.document.querySelector('#note-browser').dataset.view).toBe('grid');
    expect(sort.value).toBe('updated');
  });

  test('split view previews the clicked note and opens it on a double click or Edit', () => {
    const view = splitDashboard();
    const {document} = view;
    view.dashboard.render(notes, new Set());
    document.querySelector('[data-view="split"]').click();
    const reader = document.querySelector('#note-reader');
    expect(reader.hidden).toBe(false);
    expect(reader.querySelector('.note-reader-title').textContent).toBe('Roadmap');
    // The leading heading repeats the title, so only the body shows.
    expect(reader.querySelector('.note-reader-body').innerHTML).toBe('<p>Ship sync</p>');

    const MouseEvent = document.defaultView.MouseEvent;
    const groceries = document.querySelector('.note-item[data-id="b"]');
    groceries.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1}));
    expect(view.opened).toEqual([]);
    expect(reader.querySelector('.note-reader-title').textContent).toBe('Groceries');
    expect(groceries.getAttribute('aria-current')).toBe('true');

    groceries.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 2}));
    reader.querySelector('.note-reader-open').click();
    expect(view.opened).toEqual(['b', 'b']);
  });

  test('list view opens a note on click and hides the preview', () => {
    const view = splitDashboard();
    view.dashboard.render(notes, new Set());
    expect(view.document.querySelector('#note-reader').hidden).toBe(true);
    view.document
      .querySelector('.note-item[data-id="b"]')
      .dispatchEvent(new view.document.defaultView.MouseEvent('click', {bubbles: true, detail: 1}));
    expect(view.opened).toEqual(['b']);
  });
});

describe('row text', () => {
  test('previews the body as plain text without repeating the title', () => {
    expect(
      globalThis.VylkDashboard.snippet(
        '# Plan\n\nGoals for **Q3**.\n\n- [ ] Ship [sync](https://x)\n| a | b |\n| --- | --- |',
        'Plan',
      ),
    ).toBe('Goals for Q3. · Ship sync · a · b');
  });

  test('describes recent edits relatively and older ones by date', () => {
    const now = new Date(2026, 10, 27, 12, 0);
    const at = (...parts) => new Date(...parts).toISOString();
    const relative = globalThis.VylkDashboard.relativeTime;
    expect(relative(at(2026, 10, 27, 11, 59, 40), now)).toBe('Just now');
    expect(relative(at(2026, 10, 27, 11, 15), now)).toBe('45m ago');
    expect(relative(at(2026, 10, 27, 9, 0), now)).toBe('3h ago');
    expect(relative(at(2026, 10, 26, 23, 0), now)).toBe('Yesterday');
    expect(relative(at(2026, 10, 20, 9, 0), now)).toMatch(/20/);
    expect(relative('garbage', now)).toBe('');
  });
});
