import {agentName} from '../editor/ai-agent-menu.js';

// The Agents dialog: saved prompts that a message runs with "/name".
export function create({document, api, errors, showToast, modal, onChanged}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('ai-agents-modal');
  const list = $('ai-agents-list');
  const form = $('ai-agent-form');
  const [name, prompt, share] = ['name', 'prompt', 'share'].map((id) => $(`ai-agent-${id}`));
  const save = $('ai-agent-save');
  const add = $('ai-agents-add');
  const path = '/api/ai/agents';
  let agents = [];
  // The agent in the form: null for the list, an empty object for a new one. An open form
  // stays when the dialog closes, so a stray Escape loses no text.
  let editing = null;
  let saving = false;
  let generation = 0;

  function iconButton(icon, label, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(window.VylkIcon.element(document, icon));
    button.addEventListener('click', run);
    return button;
  }

  function row(agent) {
    const item = document.createElement('li');
    item.className = 'ai-configuration';
    const info = document.createElement('div');
    info.className = 'ai-configuration-info';
    const title = document.createElement('strong');
    title.textContent = `/${agent.name}`;
    const summary = document.createElement('span');
    summary.className = 'ai-agent-summary';
    summary.textContent = agent.prompt.trim().slice(0, 200);
    info.append(title, summary);
    const actions = document.createElement('div');
    actions.className = 'ai-configuration-actions';
    actions.append(
      iconButton('edit', `Edit ${agent.name}`, () => edit(agent)),
      iconButton('trash', `Delete ${agent.name}`, () => void remove(agent)),
    );
    item.append(info, actions);
    return item;
  }

  function render() {
    $('ai-agents-title').textContent = !editing
      ? 'Agents'
      : editing.id
        ? 'Edit agent'
        : 'Add agent';
    form.hidden = !editing;
    $('ai-agents-view').hidden = Boolean(editing);
    list.replaceChildren(...agents.map(row));
    list.hidden = !agents.length;
  }

  function update() {
    save.disabled = saving || !agentName(name.value) || !prompt.value.trim();
  }

  function edit(agent = {}) {
    editing = agent;
    errors.clear(form);
    name.value = agent.name || '';
    prompt.value = agent.prompt || '';
    share.checked = Boolean(agent.share_note);
    render();
    update();
    name.focus();
  }

  function showList() {
    editing = null;
    errors.clear(form);
    render();
    add.focus();
  }

  async function refresh() {
    const current = ++generation;
    const next = await api(path);
    if (current !== generation) return;
    agents = next;
    // Rebuilding the rows would drop the focus; the form does not show them.
    if (!editing) render();
  }

  async function changed() {
    await refresh();
    onChanged();
  }

  const post = ({name, prompt, share_note}) =>
    api(path, {method: 'POST', body: JSON.stringify({name, prompt, share_note})});

  async function remove(agent) {
    try {
      await api(`${path}/${agent.id}`, {method: 'DELETE'});
      await changed();
      add.focus();
      showToast(`Deleted ${agent.name}.`, 'success', {
        label: 'Undo',
        run: () =>
          void post(agent)
            .then(changed)
            .catch((error) => showToast(error.message || 'Could not restore the agent.', 'error')),
      });
    } catch (error) {
      showToast(error.message || 'Could not delete the agent.', 'error');
    }
  }

  // Names are typed freely and shown as they will be used: "Daily time" becomes "daily-time".
  name.addEventListener('input', update);
  name.addEventListener('change', () => {
    name.value = agentName(name.value);
    update();
  });
  prompt.addEventListener('input', update);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    name.value = agentName(name.value);
    update();
    if (save.disabled) return;
    saving = true;
    update();
    const {id, revision} = editing;
    const next = {name: name.value, prompt: prompt.value, share_note: share.checked};
    try {
      if (id)
        await api(`${path}/${id}`, {method: 'PUT', body: JSON.stringify({...next, revision})});
      else await post(next);
      showList();
      await changed();
    } catch (error) {
      if (error.code === 'ai_agent_name_taken') {
        errors.field(name, 'Another agent has this name.');
        name.focus();
      } else showToast(error.message || 'Could not save the agent.', 'error');
    } finally {
      saving = false;
      update();
    }
  });
  add.addEventListener('click', () => edit());
  $('ai-agent-cancel').addEventListener('click', showList);
  const close = () => modal.close(dialog);
  $('ai-agents-close').addEventListener('click', close);
  dialog.querySelector('.modal-backdrop').addEventListener('click', close);
  render();

  return {
    async open() {
      await refresh();
      modal.open(dialog);
      if (!agents.length && !editing) edit();
      else if (editing) name.focus();
    },
    refresh,
    // Turning AI off leaves nothing of it in front.
    close,
  };
}
