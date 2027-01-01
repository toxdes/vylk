// Agents in the message box: a message that starts with "/name" runs that agent.
const NAME = '[\\p{L}\\p{M}\\p{Nd}-]';
const typing = new RegExp(`^/(${NAME}*)$`, 'u');
const mention = new RegExp(`^/(${NAME}+)(?:\\s+([^]*))?$`, 'u');
const leading = new RegExp(`^(\\s*)(/${NAME}+)(?=\\s|$)`, 'u');
// Not a part of a path, such as /usr/time or /time.md.
const anywhere = new RegExp(`(?<![\\p{L}\\p{M}\\p{Nd}/._~:-])(/${NAME}+)(?!/|\\.\\p{L})`, 'gu');
const MAX_NAME = 32;

// A name is one word, so the rest of the message needs no quoting. The server checks it too.
export function agentName(value) {
  const words = value.normalize('NFC').toLowerCase().trim().replace(/^\//, '');
  const name = words.replace(/[\s_-]+/g, '-').replace(new RegExp(`(?!${NAME})[^]`, 'gu'), '');
  return Array.from(name)
    .slice(0, MAX_NAME)
    .join('')
    .replace(/^-+|-+$/g, '');
}

// "/time check today" → {name: 'time', request: 'check today'}; null for any other message.
export function parseMention(message) {
  const match = mention.exec(message.trim());
  return match && {name: match[1].normalize('NFC').toLowerCase(), request: match[2] || ''};
}

// The text as nodes, with the names of agents marked. A sent message runs only the one it starts
// with; an answer can name any.
export function markAgents(document, text, agents, {all = false} = {}) {
  const nodes = document.createDocumentFragment();
  const names = new Set(agents.map(({name}) => name));
  const found = all
    ? [...text.matchAll(anywhere)].map((match) => [match.index, match[1]])
    : [leading.exec(text)].filter(Boolean).map((match) => [match[1].length, match[2]]);
  let end = 0;
  for (const [start, mention] of found) {
    if (!names.has(mention.slice(1).normalize('NFC').toLowerCase())) continue;
    const mark = document.createElement('span');
    mark.className = 'ai-agent-mention';
    mark.textContent = mention;
    nodes.append(text.slice(end, start), mark);
    end = start + mention.length;
  }
  nodes.append(text.slice(end));
  return nodes;
}

// Agents whose name starts with the query come first.
export function matchAgents(agents, query) {
  const wanted = query.normalize('NFC').toLowerCase();
  const starts = agents.filter(({name}) => name.startsWith(wanted));
  return [...starts, ...agents.filter((one) => !starts.includes(one) && one.name.includes(wanted))];
}

export function create({document, input, api, signal, onAdd, onChoose, onChanged, onError}) {
  const window = document.defaultView;
  let agents = [];
  let loaded = false;
  let dismissed = false;
  let generation = 0;
  const addRow = {add: true, name: 'Add agent…'};

  // The list positions itself by an editor's caret; here it sits at the message box.
  const box = {
    element: input,
    domPoint: () => ({}),
    rectAt: () => input.getBoundingClientRect(),
    focus: () => input.focus({preventScroll: true}),
  };
  const menu = window.VylkZenSuggest.create({
    document,
    window,
    getEditor: () => box,
    label: 'Agents',
    emptyText: 'No agent found',
    draw(row, item) {
      const [icon, label] = window.VylkZenSuggest.lead(document, item.add ? 'plus' : 'sparkles');
      label.textContent = item.add ? item.name : `/${item.name}`;
      row.append(icon, label);
    },
    onChoose(item) {
      menu.close();
      if (item.add) onAdd();
      else insert(item);
    },
    onDismiss: () => (dismissed = true),
  });

  function sync() {
    const {selectionStart: caret, selectionEnd: end, value} = input;
    const query = caret === end && !input.disabled ? typing.exec(value.slice(0, caret))?.[1] : null;
    if (query == null) {
      dismissed = false;
      return menu.close();
    }
    if (dismissed || !loaded || document.activeElement !== input) return menu.close();
    const items = agents.length ? matchAgents(agents, query) : query ? [] : [addRow];
    // A new query highlights its best match; the same query keeps the row the arrows chose.
    const shown = menu.state();
    const index = shown?.query === query ? Math.min(shown.index, items.length - 1) : 0;
    menu.show({items, index: items.length ? Math.max(0, index) : -1, query, start: 0, caret});
  }

  // Puts "/name " at the start of the message, in place of a mention that is there.
  function insert(agent) {
    const rest = input.value.replace(new RegExp(`^/${NAME}*\\s*`, 'u'), '');
    const lead = `/${agent.name} `;
    input.value = lead + rest;
    input.focus({preventScroll: true});
    input.setSelectionRange(lead.length, lead.length);
    input.dispatchEvent(new window.Event('input', {bubbles: true}));
    onChoose(agent);
  }

  async function refresh() {
    const current = ++generation;
    try {
      const next = await api('/api/ai/agents', {signal});
      if (signal.aborted || current !== generation) return;
      agents = next;
      loaded = true;
      sync();
      onChanged(agents);
    } catch (error) {
      if (!signal.aborted && current === generation) onError(error);
    }
  }

  input.addEventListener('input', sync, {signal});
  document.addEventListener('selectionchange', () => menu.state() && sync(), {signal});
  input.addEventListener('blur', () => menu.close(), {signal});
  signal.addEventListener('abort', () => menu.destroy(), {once: true});

  return {
    agents: () => agents,
    insert,
    isOpen: () => Boolean(menu.state()),
    onKey: menu.onKey,
    refresh,
    // The agent of that name, also when the list is still on its way.
    async find(name) {
      if (!loaded) await refresh();
      return agents.find((agent) => agent.name === name);
    },
  };
}
