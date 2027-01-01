import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./tags.js');
await import('./icon.js');
await import('./tag-colors.js');
await import('../core/back-button.js');
await import('../core/note-summary.js');
await import('./dashboard.js');

function memoryDeviceState() {
  const values = new Map();
  return {get: (key) => values.get(key), set: (key, value) => values.set(key, value)};
}

function createDashboard({setup, ...overrides} = {}) {
  const dom = new JSDOM(
    `<p id="note-count"></p><input id="note-search">
     <button id="filters-toggle" aria-expanded="false"></button>
     <div id="dashboard-filters"></div>
     <div class="note-scope"><button data-scope="all"></button><button data-scope="pinned"></button></div>
     <div id="tag-bar"></div>
     <select id="note-sort"><option value="updated">Last edited</option><option value="title">Title</option></select>
     <div class="note-layout"><button data-layout="list"></button><button data-layout="grid"></button><button data-layout="split"></button></div>
     <div id="note-browser">
       <ul id="note-list"></ul>
       <article id="note-reader" hidden>
         <h2 class="note-reader-title"></h2><span class="note-reader-tags"></span><span class="note-reader-time"></span>
         <button class="note-reader-open"></button><div class="note-reader-body"></div>
       </article>
     </div>`,
  );
  setup?.(dom.window);
  const opened = [];
  const pinned = [];
  const dashboard = globalThis.VylkDashboard.create({
    document: dom.window.document,
    searchDelay: 0,
    partialDelay: 0,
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
  test('search matches every term across title, tags, and body, within the active tag', async () => {
    const view = createDashboard({
      searchNotes: async (terms, {within}) =>
        new Map(
          [
            ['a', 'Ship offline sync'],
            ['b', 'Coffee and sync cable'],
          ].filter(
            ([id]) => (!within || within.has(id)) && (!terms.includes('work') || id === 'a'),
          ),
        ),
    });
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
    await Promise.resolve();
    expect(titles()).toEqual(['Roadmap', 'Groceries']);
    search.value = 'sync work';
    search.dispatchEvent(new view.document.defaultView.Event('input'));
    await Promise.resolve();
    expect(titles()).toEqual(['Roadmap']);
    expect(view.document.querySelector('#note-count').textContent).toBe('1 match for "sync work"');
    view.document.querySelector('[data-tag="home"]').click();
    await Promise.resolve();
    expect(view.document.querySelector('.note-empty').textContent).toBe(
      'No notes match "sync work"',
    );
    expect(view.document.querySelector('#note-count').textContent).toBe(
      '0 matches for "sync work"',
    );

    // Escape clears the query and brings the earlier matches back.
    view.document.querySelector('[data-tag="home"]').click();
    await Promise.resolve();
    search.value = 'sync';
    search.dispatchEvent(new view.document.defaultView.Event('input'));
    await Promise.resolve();
    expect(titles()).toEqual(['Roadmap', 'Groceries']);
    search.dispatchEvent(
      new view.document.defaultView.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
    );
    expect(search.value).toBe('');
    expect(titles()).toEqual(['Roadmap', 'Groceries', 'Reading']);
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

  test('shows a spinner while loading and a first-note prompt when there are no notes', () => {
    let state = 'loading';
    let created = 0;
    const view = createDashboard({emptyState: () => state, onCreate: () => created++});
    view.dashboard.render([], new Set());
    const loading = view.document.querySelector('.note-empty');
    expect(loading.getAttribute('role')).toBeNull();
    expect(loading.querySelector('[role="status"]')).not.toBeNull();
    expect(loading.querySelector('.spinner')).not.toBeNull();
    expect(loading.textContent).toBe('Loading notes…');

    state = 'ready';
    view.dashboard.render([], new Set());
    const start = view.document.querySelector('.note-start');
    expect(start.querySelector('.note-start-title').textContent).toBe('No notes');
    start.querySelector('.note-start-create').click();
    expect(created).toBe(1);

    // Filters that hide every note are not the first-run state.
    view.document.querySelector('[data-scope="pinned"]').click();
    expect(view.document.querySelector('.note-start')).toBeNull();
    expect(view.document.querySelector('.note-empty').textContent).toBe('No notes');
  });

  test('renders the lifecycle-specific empty state', () => {
    const view = createDashboard({emptyState: () => 'offline-empty'});
    view.dashboard.render([], new Set());
    expect(view.document.querySelector('.note-empty').textContent).toBe('No notes on this device.');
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
    expect(view.document.querySelector('#note-count').textContent).toBe('3 notes, 2 pinned');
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

describe('layouts', () => {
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

  test('remembers the chosen layout on this device', () => {
    const deviceState = memoryDeviceState();
    const first = splitDashboard(deviceState);
    first.document.querySelector('[data-layout="grid"]').click();
    expect(first.document.querySelector('#note-browser').dataset.layout).toBe('grid');
    expect(first.document.querySelector('[data-layout="grid"]').getAttribute('aria-pressed')).toBe(
      'true',
    );

    const second = splitDashboard(deviceState);
    expect(second.document.querySelector('#note-browser').dataset.layout).toBe('grid');
  });

  test('follows the default layout until this device picks one', () => {
    const view = splitDashboard();
    const shown = () => view.document.querySelector('#note-browser').dataset.layout;
    view.dashboard.setDefaultLayout('grid');
    expect(shown()).toBe('grid');
    view.document.querySelector('[data-layout="list"]').click();
    // The device's pick wins over a later default.
    view.dashboard.setDefaultLayout('split');
    expect(shown()).toBe('list');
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

    deviceState.set('noteLayout', 'grid');
    deviceState.set('noteSort', 'updated');
    view.dashboard.applyDeviceState();
    expect(view.document.querySelector('#note-browser').dataset.layout).toBe('grid');
    expect(sort.value).toBe('updated');
  });

  test('split view previews the clicked note and opens it on a double click or Edit', () => {
    const view = splitDashboard();
    const {document} = view;
    view.dashboard.render(notes, new Set());
    document.querySelector('[data-layout="split"]').click();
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

describe('stored bodies', () => {
  // Summaries as the offline store returns them: no bodies.
  const summaries = [
    {id: 'a', title: 'Roadmap', tags: 'work', snippet: 'Ship sync', updated_at: '2'},
    {id: 'b', title: 'Groceries', tags: '', snippet: 'Coffee', updated_at: '1'},
  ];
  const bodies = {a: '# Roadmap\n\nShip sync', b: 'Coffee and oat milk'};

  function deferred() {
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    return {promise, resolve};
  }

  function search(view, value) {
    const input = view.document.querySelector('#note-search');
    input.value = value;
    input.dispatchEvent(new view.document.defaultView.Event('input'));
  }

  const ids = (view) =>
    [...view.document.querySelectorAll('.note-item-row')].map((row) => row.dataset.noteId);

  test('shows title and tag matches at once and body matches when the scan finishes', async () => {
    const scans = [];
    const view = createDashboard({
      searchNotes: (terms, options) => {
        const scan = {terms, options, ...deferred()};
        scans.push(scan);
        return scan.promise;
      },
    });
    view.dashboard.render(summaries, new Set());
    const list = view.document.querySelector('#note-list');

    search(view, 'oat');
    expect(list.textContent).toBe('Searching…');
    expect(list.getAttribute('aria-busy')).toBe('true');
    scans[0].resolve(new Map([['b', '']]));
    await scans[0].promise;
    await Promise.resolve();
    expect(ids(view)).toEqual(['b']);
    expect(list.hasAttribute('aria-busy')).toBe(false);

    // A longer query re-checks only the earlier matches.
    search(view, 'oat milk');
    expect(scans[1].options.within).toEqual(new Map([['b', '']]));
    // A title match shows before its scan finishes; a newer query aborts the older scan.
    search(view, 'road');
    expect(ids(view)).toEqual(['a']);
    expect(scans[1].options.signal.aborted).toBe(true);
    expect(scans[2].options.within).toBeNull();

    search(view, '');
    expect(scans[2].options.signal.aborted).toBe(true);
    expect(list.hasAttribute('aria-busy')).toBe(false);
    expect(ids(view)).toEqual(['a', 'b']);
  });

  test('title only hides previews, except the line a search matched', async () => {
    const view = createDashboard({
      partialDelay: 50,
      searchNotes: async () => new Map([['b', 'Coffee and oat milk']]),
    });
    view.dashboard.render(summaries, new Set());
    const previews = () =>
      [...view.document.querySelectorAll('.note-snippet')].map((node) => node.textContent);
    expect(previews()).toEqual(['Ship sync', 'Coffee']);
    view.dashboard.setTitleOnly(true);
    expect(previews()).toEqual(['', '']);
    search(view, 'oat');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previews()).toEqual(['Coffee and oat milk']);
    search(view, '');
    expect(previews()).toEqual(['', '']);
  });

  test('a fast scan shows its results without a "Searching…" flash', async () => {
    const view = createDashboard({partialDelay: 50, searchNotes: async () => new Map([['b', '']])});
    view.dashboard.render(summaries, new Set());
    search(view, 'oat');
    // The previous list stays until the results are ready.
    expect(ids(view)).toEqual(['a', 'b']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ids(view)).toEqual(['b']);
  });

  test('a slow scan shows title and tag matches first', async () => {
    const view = createDashboard({partialDelay: 5, searchNotes: () => new Promise(() => {})});
    view.dashboard.render(summaries, new Set());
    search(view, 'work');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ids(view)).toEqual(['a']);
    expect(view.document.querySelector('#note-list').getAttribute('aria-busy')).toBe('true');
    // Title matches are listed; a status row says bodies are still being searched.
    const status = view.document.querySelector('.note-searching');
    expect(status.textContent).toBe('Searching note text…');
    expect(status.querySelector('.spinner')).not.toBeNull();
  });

  test('a scan that finds nothing says so, and a failed scan keeps title matches', async () => {
    let fail = false;
    const view = createDashboard({
      searchNotes: async () => {
        if (fail) throw new Error('locked');
        return new Map();
      },
    });
    view.dashboard.render(summaries, new Set());
    search(view, 'nothing');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.document.querySelector('#note-list').textContent).toBe('No notes match "nothing"');

    fail = true;
    const warn = console.warn;
    console.warn = () => {};
    try {
      search(view, 'groceries');
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      console.warn = warn;
    }
    expect(ids(view)).toEqual(['b']);
  });

  test('the split reader loads the body and swaps title and text together', async () => {
    const loads = new Map();
    let document = null;
    const view = createDashboard({
      deviceState: {get: () => 'split', set: () => {}},
      loadNote: (id) => {
        const load = deferred();
        loads.set(id, load);
        return load.promise;
      },
      renderNote: (markdown) => {
        const template = document.createElement('template');
        template.innerHTML = `<p>${markdown}</p>`;
        return template.content;
      },
    });
    document = view.document;
    view.dashboard.render(summaries, new Set());
    const title = document.querySelector('.note-reader-title');
    const body = document.querySelector('.note-reader-body');

    loads.get('a').resolve({...summaries[0], content: bodies.a});
    await loads.get('a').promise;
    await Promise.resolve();
    expect([title.textContent, body.textContent]).toEqual(['Roadmap', bodies.a]);

    // Until the next body arrives, the reader keeps the previous note whole.
    document.querySelector('.note-item[data-id="b"]').click();
    expect([title.textContent, body.textContent]).toEqual(['Roadmap', bodies.a]);
    loads.get('b').resolve({...summaries[1], content: bodies.b});
    await loads.get('b').promise;
    await Promise.resolve();
    expect([title.textContent, body.textContent]).toEqual(['Groceries', bodies.b]);
  });

  test('marking a note sensitive cancels its split preview without reading it again', async () => {
    const pending = deferred();
    const reads = [];
    const view = createDashboard({
      deviceState: {get: () => 'split', set: () => {}},
      loadNote: (id) => {
        reads.push(id);
        return pending.promise;
      },
      renderNote: (markdown) => markdown,
    });
    const note = summaries[0];
    view.dashboard.render([note], new Set());
    view.dashboard.render([{...note, sensitive: true}], new Set());
    pending.resolve({...note, content: bodies.a});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toEqual([note.id]);
    const reader = view.document.querySelector('#note-reader');
    expect(reader.querySelector('.note-reader-title').textContent).toBe('Hidden for privacy');
    expect(reader.querySelector('.note-reader-body').textContent).toBe('');
  });

  test('the lock stays beside the time as it changes and clears when unmarked', () => {
    let time = new Date(2026, 10, 27, 12, 0);
    const {dashboard, document} = createDashboard({now: () => time});
    const note = {...summaries[0], updated_at: time.toISOString()};
    dashboard.render([{...note, sensitive: true}], new Set());
    const meta = document.querySelector('.note-meta');
    const lock = meta.querySelector('use[href="#icon-lock"]');
    expect(lock).not.toBeNull();
    expect(meta.firstElementChild.contains(lock)).toBe(true);
    time = new Date(time.getTime() + 60000);
    dashboard.refreshTimes();
    expect(meta.textContent).toBe('1m ago');
    expect(meta.contains(lock)).toBe(true);
    dashboard.render([note], new Set());
    expect(meta.querySelector('svg')).toBeNull();
    expect(document.querySelector('.note-title').textContent).toBe(note.title);
  });

  test('the footer counts hidden notes after the visible rows in each layout', () => {
    const {dashboard, document} = createDashboard();
    dashboard.setHideSensitive(true);
    const list = document.querySelector('#note-list');
    const hidden = summaries.map((note) => ({...note, sensitive: true}));
    dashboard.render([...hidden, {id: 'c', title: 'Visible', content: ''}], new Set());
    for (const layout of ['list', 'grid', 'split']) {
      document.querySelector(`.note-layout [data-layout="${layout}"]`).click();
      expect(list.children).toHaveLength(2);
      expect(list.firstElementChild.textContent).toContain('Visible');
      expect(list.lastElementChild.textContent).toBe('2 sensitive notes hidden · Preferences');
      expect(list.lastElementChild.querySelector('a').getAttribute('href')).toBe(
        '/preferences/home',
      );
    }
    dashboard.render(summaries, new Set());
    expect(list.children).toHaveLength(2);
    expect(list.textContent).not.toContain('hidden');
    expect(list.querySelector('.note-hidden-count')).toBeNull();
  });

  test('the split reader reads a body again after a failed read', async () => {
    let fail = true;
    const note = {id: 'a', title: 'A', tags: '', updated_at: '2026-01-01T10:00:00Z', revision: 1};
    const view = createDashboard({
      deviceState: {get: () => 'split', set: () => {}},
      loadNote: async () => {
        if (fail) throw new Error('busy');
        return {...note, content: 'Body'};
      },
      renderNote: (markdown) => new JSDOM('').window.document.createTextNode(markdown),
    });
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    view.dashboard.render([note], new Set());
    await settled();
    fail = false;
    view.dashboard.render([note], new Set());
    await settled();
    expect(view.document.querySelector('.note-reader-body').textContent).toBe('Body');
  });

  test('the split reader follows a new revision saved in the same second, and its age', async () => {
    let content = 'First';
    let time = new Date('2026-01-01T10:00:00Z');
    const view = createDashboard({
      deviceState: {get: () => 'split', set: () => {}},
      now: () => time,
      loadNote: async (id) => ({...note, id, content}),
      renderNote: (markdown) => new JSDOM('').window.document.createTextNode(markdown),
    });
    const note = {id: 'a', title: 'A', tags: '', updated_at: '2026-01-01T10:00:00Z', revision: 1};
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    const body = view.document.querySelector('.note-reader-body');
    const age = view.document.querySelector('.note-reader-time');
    view.dashboard.render([note], new Set());
    await settled();
    expect(body.textContent).toBe('First');
    content = 'Second';
    view.dashboard.render([{...note, revision: 2}], new Set());
    await settled();
    expect(body.textContent).toBe('Second');

    const before = age.textContent;
    time = new Date(time.getTime() + 5 * 60_000);
    view.dashboard.refreshTimes();
    expect(age.textContent).not.toBe(before);
    expect(age.textContent).toContain('5');
  });
});

test('phones count the tags that do not fit and show them all in place', () => {
  // Three tags fit on a line, two while the count takes its room.
  const view = createDashboard({
    setup(page) {
      page.matchMedia = () => ({matches: true});
      page.requestAnimationFrame = (run) => run();
      page.HTMLElement.prototype.getBoundingClientRect = function () {
        const index = this.matches('.note-tags .tag')
          ? [...this.parentElement.children].indexOf(this)
          : 0;
        const fits = this.closest('.has-more-tags') ? 2 : 3;
        return {left: 0, right: 50 * ((index % fits) + 1), top: 20 * Math.floor(index / fits)};
      };
    },
  });
  const render = (tags) =>
    view.dashboard.render(
      [
        {id: 'a', title: 'Trip', tags, updated_at: '1'},
        {id: 'b', title: 'Plan', tags: 'home, work, garden', updated_at: '1'},
      ],
      new Set(),
    );
  render('one, two, three, four, five');
  const [row, fitting] = view.document.querySelectorAll('.note-item-row');
  const more = row.querySelector('.note-tags-more');
  expect(fitting.querySelector('.note-tags-more')).toBeNull();
  expect(more.textContent).toBe('+3');
  expect(more.getAttribute('aria-label')).toBe('Show 3 more tags');
  expect(more.closest('.note-item')).toBeNull();
  expect(more.style.left).toBe('100px');

  render('one, two, three, four');
  expect(more.textContent).toBe('+2');
  more.click();
  expect(view.opened).toEqual([]);
  expect(row.matches('.shows-all-tags:not(.has-more-tags)')).toBe(true);
  expect(view.document.activeElement).toBe(row.querySelector('.note-item'));
  render('one, two, three, four, five');
  expect(row.matches('.shows-all-tags:not(.has-more-tags)')).toBe(true);
});
