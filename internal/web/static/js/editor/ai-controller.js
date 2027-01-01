// Only the chosen scope crosses the API boundary; highlights use the local note snapshot.
import {create as createContextHighlight} from './ai-context-highlight.js';
import {create as createPanelControls} from './ai-panel-controls.js';
import {create as createProviderPicker} from './ai-provider-picker.js';
import {create as createAgentMenu, markAgents, parseMention} from './ai-agent-menu.js';
import {selectShell} from '../ui/select-shell.js';
import {create as createMobileTabs} from './ai-mobile-tabs.js';
import {create as createRichReview} from './ai-rich-review.js';
import {create as createDiscardGuard} from './ai-discard-guard.js';
import {changedRanges} from './ai-word-diff.js';
import {changedSpan, mapOffset, mergeEdits} from './ai-rebase.js';

export function create({
  deviceState,
  document,
  api,
  snapshot,
  apply,
  onClose,
  showToast,
  modal,
  measureSelection,
  countWords,
  manageAgents,
  // The Rich editor, when the note is open in it.
  rich = null,
  online = true,
}) {
  const original = snapshot();
  const textarea = document.querySelector('#note-content');
  let source = rich?.element || textarea;
  const mount = document.querySelector('#editor-panels') || source.parentElement;
  const lifetime = new AbortController();
  const discardGuard = createDiscardGuard({document, modal});
  const wordDiffs = new Map();
  let request = null;
  let session = null;
  let closed = false;
  let busy = false;
  // A synced edit waits for the running request, then rebases the review. So does a switch to
  // an editor that holds the note in another form ('view').
  let remotePending = false;
  let savePending = false;
  // Where the caret goes back to in Rich, and whether the note has changed since.
  let caret = original.end;
  let edited = false;
  let recovery = null;
  let answeredJob = null;
  let activePlan = null;
  let contextDirty = false;
  let scope = original.start !== original.end ? 'selection' : 'none';
  let selectionCandidate =
    scope === 'selection'
      ? {start: original.start, end: original.end, direction: original.direction}
      : null;
  let entries = [];
  let historyBytes = 0;
  let oldScroll = source.scrollTop;
  const readonly = [
    textarea,
    document.querySelector('#note-title'),
    document.querySelector('#note-tags-entry'),
  ]
    .filter(Boolean)
    .map((node) => [node, node.readOnly]);
  readonly.forEach(([node]) => (node.readOnly = true));
  let editNoticeAt = -Infinity;
  function showEditNotice() {
    const now = performance.now();
    if (now - editNoticeAt < 3200) return;
    editNoticeAt = now;
    showToast('Close AI to edit the note.', 'warning');
  }
  const editEvents = {signal: lifetime.signal};
  const note = document.createElement('div');
  // The review is a copy of the note to read only, so every edit of it is one of these.
  const locked = readonly.filter(([, wasReadOnly]) => !wasReadOnly).map(([node]) => node);
  for (const node of [...locked, note]) {
    node.addEventListener(
      'keydown',
      (event) => {
        if (event.target.closest('button')) return;
        if (event.defaultPrevented || event.isComposing) return;
        const {key, ctrlKey, metaKey} = event;
        const typing =
          Array.from(key).length === 1 &&
          ((!ctrlKey && !metaKey) || event.getModifierState('AltGraph'));
        if (typing || key === 'Backspace' || key === 'Delete' || key === 'Enter') showEditNotice();
      },
      editEvents,
    );
    for (const type of ['beforeinput', 'cut', 'paste', 'drop'])
      node.addEventListener(type, showEditNotice, editEvents);
  }
  const surface = document.createElement('section');
  surface.className = 'ai-review';
  surface.setAttribute('aria-label', 'AI review');
  mount.append(surface);
  // A class, not `:has(.ai-review)`: that selector restyles the editor on every DOM insert.
  const editorRoot = surface.closest('#editor');
  editorRoot?.classList.add('has-ai-review');

  function text(tag, value, parent = surface) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }
  function icon(name, parent) {
    const svg = window.VylkIcon.element(document, name);
    parent.append(svg);
    return svg;
  }
  function button(label, run, parent = surface, iconName = null) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = iconName ? 'btn-text icon-btn' : 'btn-secondary';
    if (iconName) {
      node.setAttribute('aria-label', label);
      node.title = label;
      icon(iconName, node);
    } else node.textContent = label;
    if (run) node.addEventListener('click', () => void run());
    parent.append(node);
    return node;
  }
  const header = text('div', '');
  header.className = 'ai-review-header';
  const heading = text('strong', '', header);
  icon('sparkles', heading);
  text('span', 'AI', heading);
  const providerControls = document.createElement('div');
  providerControls.className = 'ai-composer-controls';
  let capabilityGeneration = 0;
  const providers = createProviderPicker({
    document,
    parent: providerControls,
    api,
    signal: lifetime.signal,
    onChanged: async () => {
      // Send waits for a provider, so it enables once one is chosen.
      render({content: false});
      const generation = ++capabilityGeneration;
      const capabilities = await api('/api/ai/capabilities', {signal: lifetime.signal});
      if (closed || generation !== capabilityGeneration) return;
      thinkingLabel.hidden = capabilities.thinking_controllable !== true;
      if (thinkingLabel.hidden) thinking.checked = false;
    },
    onError: (error) => {
      // The provider may have changed before the refresh failed.
      render({content: false});
      showToast(error.message || 'Could not load AI providers.', 'error');
    },
  });
  const closeButton = button('Close AI', requestClose, header, 'x');
  const contextBar = text('div', '');
  contextBar.className = 'ai-context-bar';
  const contextChip = text('div', '', contextBar);
  contextChip.className = 'tag ai-context-chip';
  const contextOpen = button('View shared text', openContext, contextChip);
  contextOpen.className = 'ai-context-open';
  contextOpen.replaceChildren();
  contextOpen.setAttribute('aria-haspopup', 'dialog');
  contextOpen.setAttribute('aria-controls', 'ai-context-dialog');
  // The name must contain the visible text (WCAG 2.5.3), so the action is a hidden prefix.
  text('span', 'View shared text: ', contextOpen).className = 'sr-only';
  icon('quote', contextOpen);
  const contextPrefix = text('span', '', contextOpen);
  contextPrefix.className = 'ai-context-prefix';
  const contextCount = text('span', '', contextOpen);
  contextCount.className = 'ai-context-count';
  let countedText = null;
  const contextInfo = button('How text is shared', null, contextChip, 'info-circle');
  contextInfo.removeAttribute('title');
  const warningId = 'ai-sharing-warning';
  const sharingTip = window.VylkTooltip.create({
    trigger: contextInfo,
    id: warningId,
    place: (panel, rect) => window.VylkZenToolbar.placeNearSelection(window, panel, rect),
  });
  const recipient = document.createElement('strong');
  let sharingSubject = '';
  const contextRemove = button(
    'Remove shared selection',
    async () => {
      await changeScope('none');
      if (!closed && scope === 'none') prompt.focus({preventScroll: true});
    },
    contextChip,
    'x',
  );
  const contextDialog = document.createElement('div');
  contextDialog.id = 'ai-context-dialog';
  contextDialog.className = 'modal hidden';
  contextDialog.setAttribute('aria-hidden', 'true');
  const contextBackdrop = text('div', '', contextDialog);
  contextBackdrop.className = 'modal-backdrop';
  const contextBody = text('div', '', contextDialog);
  contextBody.className = 'modal-body modal-body--standard ai-context-dialog';
  contextBody.setAttribute('role', 'dialog');
  contextBody.setAttribute('aria-modal', 'true');
  contextBody.setAttribute('aria-labelledby', 'ai-context-title');
  contextBody.tabIndex = -1;
  const contextHeading = text('div', '', contextBody);
  contextHeading.className = 'modal-heading';
  const contextTitle = text('h2', '', contextHeading);
  contextTitle.id = 'ai-context-title';
  const contextDismiss = button(
    'Close shared text',
    () => modal.close(contextDialog),
    contextHeading,
    'x',
  );
  contextDismiss.className = 'modal-close';
  contextDismiss.autofocus = true;
  const contextPreview = text('pre', '', contextBody);
  contextPreview.className = 'ai-context-preview';
  contextPreview.tabIndex = 0;
  contextPreview.setAttribute('role', 'region');
  contextPreview.setAttribute('aria-label', 'Shared text');
  document.body.append(contextDialog);
  contextBackdrop.addEventListener('click', () => modal.close(contextDialog), {
    signal: lifetime.signal,
  });

  // An agent that works on the whole note shares it, unless some text is shared already. The
  // conversation so far stays.
  function shareForAgent(agent) {
    if (!agent.share_note || scope !== 'none' || !original.value) return;
    if (!online || busy || recovery || savePending) return;
    scope = 'note';
    contextDirty = Boolean(session);
    render();
  }

  function drawConversation() {
    conversation.replaceChildren();
    for (const {role, value} of entries) {
      const row = text('div', '', conversation);
      row.className = `ai-message ai-message--${role}`;
      text('p', '', row).append(
        markAgents(document, value, agentMenu.agents(), {all: role === 'assistant'}),
      );
    }
  }

  // One press puts an agent in the message, also where a slash is far away on the keyboard.
  function renderAgents(agents) {
    drawPrompt();
    drawConversation();
    agentRows.hidden = !agents.length;
    agentRows.replaceChildren();
    if (!agents.length) return;
    text('p', 'Agents', agentRows).className = 'ai-empty-label';
    for (const agent of agents.slice(0, 5)) {
      const row = button(`/${agent.name}`, () => agentMenu.insert(agent), agentRows);
      row.className = 'ai-suggestion';
      row.prepend(icon('sparkles', row));
    }
    render({content: false});
  }

  function sharedText() {
    return scope === 'note'
      ? original.value
      : scope === 'selection'
        ? original.value.slice(original.start, original.end)
        : '';
  }

  function openContext() {
    if (closed || scope === 'none') return;
    contextPreview.textContent = sharedText();
    modal.open(contextDialog);
  }

  const body = text('div', '');
  body.className = 'ai-review-body';
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-label', 'AI conversation');
  const offlineNotice = text('p', 'AI is unavailable offline.', body);
  offlineNotice.className = 'ai-offline-notice';
  offlineNotice.setAttribute('role', 'status');
  const emptyState = text('div', '', body);
  emptyState.className = 'ai-empty-state';
  const agentRows = text('div', '', emptyState);
  agentRows.className = 'ai-empty-agents';
  agentRows.hidden = true;
  text('p', 'Suggestions', emptyState).className = 'ai-empty-label';
  for (const [label, query, iconName] of [
    ['Fix grammar and typos', 'Fix grammar and typos in the shared text.', 'check'],
    [
      'Break this task into actionable subtasks',
      'Break this task down into actionable subtasks.',
      'list',
    ],
    ['Insert a quote', 'Insert a quote.', 'quote'],
  ]) {
    const suggestion = button(
      label,
      () => {
        prompt.value = query;
        prompt.focus();
        prompt.setSelectionRange(query.length, query.length);
        prompt.dispatchEvent(new document.defaultView.Event('input', {bubbles: true}));
      },
      emptyState,
    );
    suggestion.className = 'ai-suggestion';
    suggestion.prepend(icon(iconName, document.createDocumentFragment()));
  }
  const conversation = text('div', '', body);
  conversation.className = 'ai-conversation';
  const status = text('div', '', body);
  status.className = 'ai-query-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const statusResize = new document.defaultView.ResizeObserver(() => {
    if (busy && !savePending) revealConversation();
  });
  statusResize.observe(body);
  source.parentElement.append(note);
  note.className = 'ai-note-review';
  note.hidden = true;
  note.tabIndex = 0;
  note.setAttribute('aria-label', 'Suggested changes');
  note.setAttribute('role', 'region');
  const noteHeader = text('div', '', note);
  noteHeader.className = 'ai-diff-header';
  text('strong', 'Review changes', noteHeader);
  const noteContent = text('div', '', note);
  const richHost = text('div', '', note);
  richHost.className = 'ai-rich-note';
  let richReview;
  let contextHighlight;
  // Shows the review in the look of the editor that the note is open in.
  function dressNote() {
    note.classList.toggle('ai-note-review--rich', Boolean(rich));
    const sourceStyle = !rich && document.defaultView.getComputedStyle(source);
    for (const name of ['fontFamily', 'fontSize', 'lineHeight'])
      note.style[name] = sourceStyle ? sourceStyle[name] : '';
    richReview = rich && createRichReview({document, host: richHost});
    contextHighlight =
      richReview || createContextHighlight({document, source, value: original.value});
  }
  dressNote();
  const composer = document.createElement('form');
  composer.className = 'ai-composer';
  surface.append(composer);
  composer.append(contextBar);
  const inputRow = text('div', '', composer);
  inputRow.className = 'ai-composer-input';
  const prompt = document.createElement('textarea');
  // Browsers keep typed text on disk to restore the page, unless told not to.
  prompt.autocomplete = 'off';
  prompt.id = 'ai-prompt';
  prompt.rows = 3;
  prompt.setAttribute('aria-label', 'Message');
  prompt.setAttribute('aria-describedby', warningId);
  prompt.maxLength = 16384;
  prompt.placeholder = 'Ask AI, or type / for agents…';
  // An agent's name is coloured in a copy of the message under the box's transparent text.
  const promptField = text('div', '', inputRow);
  promptField.className = 'ai-prompt-field';
  const promptCopy = text('div', '', promptField);
  promptCopy.className = 'ai-prompt-copy';
  promptCopy.setAttribute('aria-hidden', 'true');
  promptField.append(prompt);
  const agentMenu = createAgentMenu({
    document,
    input: prompt,
    api,
    signal: lifetime.signal,
    onAdd: manageAgents,
    onChoose: shareForAgent,
    onChanged: renderAgents,
    onError: (error) => showToast(error.message || 'Could not load agents.', 'error'),
  });
  inputRow.append(providerControls);
  const sharing = text('div', '', providerControls);
  sharing.className = 'ai-sharing';
  providerControls.prepend(sharing);
  const scopeLabel = text('label', '', sharing);
  scopeLabel.className = 'ai-scope-label';
  const scopePicker = document.createElement('select');
  scopePicker.className = 'ai-scope-picker';
  scopePicker.setAttribute('aria-label', 'Shared text');
  for (const [value, label] of [
    ['none', 'No note text'],
    ['note', 'Entire note'],
    ['selection', 'Selected text'],
  ])
    scopePicker.add(new document.defaultView.Option(label, value));
  const selectionOption = scopePicker.options[2];
  let refocusScope = false;
  scopeLabel.append(selectShell(document, scopePicker, {quiet: true}));
  scopePicker.addEventListener(
    'change',
    async () => {
      const next = scopePicker.value;
      const selection = selectionCandidate;
      scopePicker.value = scope;
      if (next === scope) return;
      if (!mobileTabs.mobile() && !(await confirmDiscard({queryRetained: true}))) return;
      if (closed || !online) return;
      if (next === 'selection' && selection) Object.assign(original, selection);
      // The picker is disabled while the scope changes, which drops focus to the page;
      // render() hands it back once the picker is enabled again.
      refocusScope = true;
      await changeScope(next, true);
    },
    {signal: lifetime.signal},
  );
  const thinkingLabel = document.createElement('label');
  thinkingLabel.className = 'checkbox-label ai-thinking';
  thinkingLabel.hidden = true;
  const thinking = document.createElement('input');
  thinking.type = 'checkbox';
  thinkingLabel.append(thinking, document.createTextNode(' Use thinking (slower)'));
  inputRow.insertBefore(thinkingLabel, providerControls);
  void providers.refresh();
  void agentMenu.refresh();
  const send = button('Send', null, providerControls, 'arrow-up');
  const sendIcon = send.querySelector('use');
  send.type = 'submit';
  send.className = 'btn-primary ai-send';
  send.addEventListener(
    'click',
    (event) => {
      if (busy || recovery) {
        event.preventDefault();
        void cancelRequest();
      }
    },
    {signal: lifetime.signal},
  );
  async function cancelRequest() {
    if (!online) {
      showToast('Reconnect to stop or check this request.', 'warning');
      return;
    }
    if (closed || savePending) return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    busy = true;
    let outcome = 'cancelled';
    const confirm = async (signal) => {
      let acknowledged = false;
      if (session) {
        try {
          await api(`/api/ai/sessions/${session.id}/cancel`, {method: 'POST', body: '{}', signal});
          acknowledged = true;
        } catch (error) {
          if (signal.aborted) throw error;
        }
        const next = await api(`/api/ai/sessions/${session.id}`, {signal});
        if (closed || signal.aborted) return;
        if (
          next.job?.status === 'running' ||
          (!acknowledged && (!activePlan || next.job?.snapshot_id !== activePlan))
        )
          throw new Error(
            'Cancellation could not be confirmed. Check status or try stopping again.',
          );
        session = next;
        if (activePlan && next.job?.snapshot_id === activePlan) {
          outcome = next.job.status;
          if (outcome === 'completed') recordAnswer(next.job, next);
        }
        await saveDraft();
      }
      recovery = null;
      activePlan = null;
    };
    recovery = confirm;
    status.textContent = 'Stopping…';
    render({content: false});
    try {
      await confirm(controller.signal);
      if (!closed && request === controller) {
        status.textContent = '';
        if (outcome === 'completed') showToast('Request completed.');
        else if (outcome === 'failed') showToast('Request failed.', 'error');
        else showToast('Request cancelled.');
      }
    } catch (error) {
      if (!closed && request === controller) showFailure(error);
    } finally {
      if (request === controller) {
        request = null;
        busy = false;
      }
      if (!closed) render();
    }
  }
  const reviewCount = text('span', '', noteHeader);
  reviewCount.className = 'ai-review-count';
  const rejectAll = button('Reject all', () => review('reject_all'), noteHeader);
  const acceptAll = button('Accept all', () => review('accept_all'), noteHeader);
  acceptAll.className = 'btn-primary';
  const retrySave = button('Retry save', () => operate(saveDraft), composer);
  retrySave.className = 'btn-primary';
  const selectButton = document.createElement('button');
  selectButton.type = 'button';
  selectButton.className = 'ai-selection-launch ai-select-text';
  icon('sparkles', selectButton);
  selectButton.append('Use AI');
  selectButton.hidden = true;
  const panelControls = createPanelControls({
    deviceState,
    document,
    source: () => source,
    mount,
    surface,
    selectButton,
    measureSelection,
    review: note,
    getSelection: reviewSelection,
    onSelectionChange: (selection) => {
      selectionCandidate = selection;
      selectionOption.disabled = !selection && original.start === original.end;
    },
    getState: () => ({
      scope,
      start: original.start,
      end: original.end,
      busy: !online || busy || Boolean(recovery) || savePending,
      pending: Boolean(session?.hunks.some((hunk) => !hunk.decision)),
    }),
    onSelect: async (selection) => {
      if (busy || Boolean(recovery) || savePending) return;
      if (mobileTabs.mobile() && session?.hunks.some((hunk) => !hunk.decision)) {
        showToast('Review pending changes before changing shared text.', 'warning');
        return;
      }
      if (!mobileTabs.mobile() && !(await confirmDiscard())) return;
      Object.assign(original, selection);
      if (!mobileTabs.mobile()) {
        prompt.value = '';
        fitPrompt();
      }
      changeScope('selection', true);
      mobileTabs.show('ai');
      prompt.focus({preventScroll: true});
    },
  });
  const mobileTabs = createMobileTabs({
    document,
    mount,
    surface,
    body,
    source: () => source,
    review: note,
    selectButton,
    closeButton,
  });

  function reviewSelection() {
    if (note.hidden) return null;
    const selection = document.defaultView.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    if (richReview) {
      const selected = richReview.selection();
      return selected && placeOf(selected.range, selected);
    }
    const range = selection.getRangeAt(0);
    const block = (node) =>
      (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-source-start]');
    const first = block(range.startContainer);
    if (!first || first !== block(range.endContainer) || !note.contains(first)) return null;
    const prefix = document.createRange();
    prefix.selectNodeContents(first);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = Number(first.dataset.sourceStart) + prefix.toString().length;
    return placeOf(range, {start, end: start + range.toString().length});
  }
  function placeOf(range, {start, end}) {
    const topBoundary = noteHeader.hidden
      ? note.getBoundingClientRect().top
      : noteHeader.getBoundingClientRect().bottom;
    const {bottom} = note.getBoundingClientRect();
    const rect = Array.from(range.getClientRects()).findLast(
      (line) => line.width && line.bottom > topBoundary && line.top < bottom,
    );
    return {
      start,
      end,
      direction: 'forward',
      rect,
      topBoundary,
    };
  }
  async function changeScope(nextScope, confirmed = false) {
    if (!online) return;
    if (!mobileTabs.mobile() && !confirmed && !(await confirmDiscard({queryRetained: true})))
      return;
    if (mobileTabs.mobile() && session?.hunks.some((hunk) => !hunk.decision)) {
      showToast('Review pending changes before changing shared text.', 'warning');
      return;
    }
    scope = nextScope;
    if (!mobileTabs.mobile()) {
      resetSession();
      entries = [];
      historyBytes = 0;
    } else contextDirty = Boolean(session);
    if (scope === 'none') {
      if (rich) document.defaultView.getSelection().removeAllRanges();
      else source.setSelectionRange(source.selectionEnd, source.selectionEnd);
    }
    render();
    status.textContent = '';
  }

  async function saveDraft() {
    const base = snapshot();
    if (base.noteId !== original.noteId || base.generation !== original.generation)
      throw new Error('The note changed. Close AI and start again.');
    const start = scope === 'note' ? 0 : original.start;
    const end = scope === 'note' ? original.value.length : original.end;
    const ours = original.value.slice(0, start) + session.draft + original.value.slice(end);
    // A synced edit can land while a change is accepted; keep both when they
    // touch different text.
    const next =
      base.value === original.value ? ours : mergeEdits(original.value, ours, base.value);
    if (next === null)
      throw new Error(
        'Another device changed the same text. Undo this change, then review the suggestions again.',
      );
    const moved = changedSpan(ours, next);
    const range = {
      start: mapOffset(start, moved),
      end: mapOffset(start + session.draft.length, moved, {end: true}),
    };
    if (next !== base.value) {
      savePending = true;
      render({content: false});
      if (!(await apply(next, base, range.end)))
        throw new Error('Could not save this change. Choose Retry save to try again.');
      edited = true;
      caret = mapOffset(caret, changedSpan(base.value, next));
      if (closed) return;
    }
    const current = snapshot();
    if (current.generation !== original.generation) {
      close();
      return;
    }
    Object.assign(original, {value: next, revision: current.revision, ...range});
    selectionCandidate = null;
    if (current.value !== next || next !== ours) remotePending = true;
    savePending = false;
  }
  function outdatedCount() {
    return (session?.hunks || []).filter((hunk) => hunk.decision === 'outdated').length;
  }
  // Moves the shared range with a synced edit, then rebases suggestions on the
  // server. Runs only between requests, so a running one finishes first.
  async function applyRemote() {
    if (closed || !remotePending || busy || savePending || recovery || !online) return;
    const reason =
      remotePending === 'view'
        ? 'This view writes the note in another form.'
        : 'The note changed on another device.';
    remotePending = false;
    const current = snapshot();
    if (current.noteId !== original.noteId || current.generation !== original.generation) {
      close();
      return;
    }
    if (current.value !== original.value) {
      const moves = document.defaultView.VylkZenText.moves(original.value, current.value);
      caret = moves.caret(caret);
      edited = true;
      Object.assign(original, {
        value: current.value,
        start: moves.caret(original.start, {before: true}),
        end: moves.caret(original.end),
      });
      selectionCandidate = null;
    }
    original.revision = current.revision;
    if (!session || scope === 'none' || session.draft === sharedText()) {
      render();
      return;
    }
    const before = outdatedCount();
    await operate(async (signal) => {
      session = await api(`/api/ai/sessions/${session.id}/rebase`, {
        method: 'POST',
        body: JSON.stringify({version: session.version, text: sharedText()}),
        signal,
      });
    });
    const outdated = outdatedCount() - before;
    if (outdated > 0 && !closed)
      showToast(
        `${reason} ${outdated} AI ${outdated === 1 ? 'suggestion is' : 'suggestions are'} outdated.`,
        'warning',
      );
  }
  // Keeps the suggestion in view, or else how far the note is scrolled, for another editor.
  // Called before the page takes the layout of that editor.
  let restorePlace = null;
  function keepPlace() {
    if (closed) return;
    const view = note.hidden ? source : note;
    const {top, bottom} = view.getBoundingClientRect();
    const ratio = view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight);
    const inView = [...note.querySelectorAll('[data-hunk-id]')]
      .map((row) => ({id: row.dataset.hunkId, top: row.getBoundingClientRect().top}))
      .find((row) => row.top >= top && row.top < bottom);
    const align = (next) => {
      const row = inView && next.querySelector(`[data-hunk-id="${inView.id}"]`);
      if (row) next.scrollTop += row.getBoundingClientRect().top - inView.top;
    };
    restorePlace = (next, frames = 3) => {
      next.scrollTop = ratio * (next.scrollHeight - next.clientHeight);
      align(next);
      // Rich learns the height of a line when it comes into view.
      const again = () => {
        if (closed || next.hidden || !frames--) return;
        align(next);
        document.defaultView.requestAnimationFrame(again);
      };
      if (inView) document.defaultView.requestAnimationFrame(again);
    };
  }
  // The note is now open in another editor: Rich, or Markdown without `next`. The
  // conversation, the suggestions and a running request go on.
  function changeEditor(next = null) {
    if (closed || next === rich) return;
    const active = document.activeElement;
    const inNote = active === source || note.contains(active);
    source.hidden = false;
    contextHighlight.destroy();
    rich = next;
    source = rich?.element || textarea;
    dressNote();
    drawn = '';
    panelControls.changeSource();
    restorePlace(source);
    oldScroll = source.scrollTop;
    render();
    if (!note.hidden) restorePlace(note);
    if (inNote) (note.hidden ? source : note).focus({preventScroll: true});
    if (snapshot().value !== original.value) {
      remotePending ||= 'view';
      void applyRemote();
    }
  }
  function isCurrent() {
    const current = snapshot();
    return (
      current.noteId === original.noteId &&
      current.generation === original.generation &&
      current.value === original.value &&
      current.revision === original.revision
    );
  }
  function resetSession() {
    wordDiffs.clear();
    request?.abort();
    request = null;
    busy = false;
    recovery = null;
    answeredJob = null;
    activePlan = null;
    if (session)
      void api(`/api/ai/sessions/${session.id}`, {method: 'DELETE', keepalive: true}).catch(
        () => {},
      );
    session = null;
  }
  function hasWork({queryRetained = false} = {}) {
    return Boolean(
      entries.length ||
      (!queryRetained && prompt.value.trim()) ||
      busy ||
      recovery ||
      savePending ||
      session?.hunks.some((hunk) => !hunk.decision),
    );
  }
  async function confirmDiscard({queryRetained = false} = {}) {
    if (closed || !hasWork({queryRetained})) return true;
    if (busy && savePending) {
      showToast('Wait for this change to finish saving before leaving AI.', 'warning');
      return false;
    }
    return discardGuard.ask({
      pending: session?.hunks.filter((hunk) => !hunk.decision).length || 0,
      busy: busy || Boolean(recovery),
      unsaved: savePending,
      online,
      queryRetained,
    });
  }
  async function requestClose() {
    if (await confirmDiscard()) close();
  }
  function close() {
    if (closed) return;
    closed = true;
    resetSession();
    discardGuard.destroy();
    lifetime.abort();
    statusResize.disconnect();
    sharingTip.destroy();
    contextHighlight.destroy();
    mobileTabs.destroy();
    panelControls.destroy();
    modal.close(contextDialog);
    contextDialog.remove();
    surface.remove();
    editorRoot?.classList.remove('has-ai-review');
    const {scrollTop} = note;
    note.remove();
    source.hidden = false;
    readonly.forEach(([node, value]) => (node.readOnly = value));
    entries = [];
    historyBytes = 0;
    // Accepted text is not left selected, where the next key would replace it.
    const {start, end, direction} =
      edited && (rich || scope === 'note') ? {start: caret, end: caret} : original;
    if (rich) rich.setSelection(start, end, direction);
    else source.setSelectionRange(start, end, direction);
    source.scrollTop = rich ? scrollTop : oldScroll;
    source.focus({preventScroll: true});
    onClose();
  }
  // The buttons that settle `hunks`, which are more than one where they share a line.
  function addDecisions(parent, hunks, describedBy) {
    for (const [label, action, iconName] of [
      ['Reject change', 'reject', 'x'],
      ['Accept change', 'accept', 'check'],
    ]) {
      const settle = async () => {
        for (const {id} of hunks) await review(action, id);
      };
      const control = button(label, settle, parent, iconName);
      control.classList.add(`ai-hunk-${action}`);
      control.disabled = busy || Boolean(recovery) || savePending;
      control.setAttribute('aria-describedby', describedBy);
    }
  }

  let drawn = '';
  let wasPending = false;
  function drawRich(pending, offset, draft) {
    const hunks = scope === 'none' ? [] : pending;
    const tail = scope === 'selection' ? original.end : original.value.length;
    const value =
      scope === 'none'
        ? original.value
        : original.value.slice(0, offset) + draft + original.value.slice(tail);
    const key = JSON.stringify([value, hunks.map(({id, start, after}) => [id, start, after])]);
    note.classList.toggle('has-changes', hunks.length > 0);
    if (key !== drawn) {
      drawn = key;
      const {scrollTop} = note;
      const moved = hunks.map((hunk) => ({
        ...hunk,
        start: hunk.start + offset,
        end: hunk.end + offset,
      }));
      richReview.draw(value, moved, (own) => {
        const row = document.createElement('div');
        row.className = 'ai-actions ai-hunk-actions';
        row.dataset.hunkId = own[0].id;
        const names = own.map(({ref}) => ref).join(', ');
        const wording = own.map(({before, after}) => after.trim() || before.trim()).join(' ');
        const reference = text('span', names, row);
        reference.className = 'ai-hunk-ref';
        reference.id = `ai-hunk-ref-${own[0].id}`;
        text('span', `: ${wording.slice(0, 80)}`, reference).className = 'sr-only';
        addDecisions(row, own, reference.id);
        for (const control of row.querySelectorAll('button')) control.title += ` (${names})`;
        return row;
      });
      note.scrollTop = scrollTop;
    }
    if (hunks.length && !wasPending) richReview.revealFirst();
    wasPending = hunks.length > 0;
  }

  function render({content = true} = {}) {
    offlineNotice.hidden = online;
    contextHighlight.setScope(scope, original.start, original.end, original.value);
    const shared = sharedText();
    contextBar.hidden = !shared;
    const provider = (shared && providers.name()) || '';
    contextInfo.hidden = !provider;
    const subject = scope === 'note' ? 'The entire note' : 'The selected text';
    if (sharingSubject !== subject || recipient.textContent !== provider) {
      sharingSubject = subject;
      recipient.textContent = provider;
      if (provider)
        sharingTip.setContent(`${subject} goes to your server first, then to `, recipient, '.');
      else sharingTip.setContent();
    }
    if (shared !== countedText) {
      const prefix = Array.from(shared.slice(0, 240).replace(/\s+/g, ' ').trim());
      contextPrefix.textContent =
        prefix.slice(0, 60).join('') + (prefix.length > 60 || shared.length > 240 ? '…' : '');
      const count = countWords(shared);
      contextCount.textContent = `${count} ${count === 1 ? 'word' : 'words'}`;
      countedText = shared;
    }
    contextTitle.textContent = scope === 'note' ? 'Shared note' : 'Shared selection';
    contextRemove.title = scope === 'note' ? 'Remove shared note' : 'Remove shared selection';
    contextRemove.setAttribute('aria-label', contextRemove.title);
    if (!contextDialog.classList.contains('hidden')) contextPreview.textContent = shared;
    panelControls.update();
    const pending = (session?.hunks || []).filter((hunk) => !hunk.decision);
    const outdated = (session?.hunks || []).filter((hunk) => hunk.decision === 'outdated');
    const reviewing = pending.length > 0 || outdated.length > 0;
    mobileTabs.update(pending.length);
    scopePicker.value = scope;
    selectionOption.disabled = !selectionCandidate && original.start === original.end;
    scopePicker.disabled =
      !online ||
      busy ||
      Boolean(recovery) ||
      savePending ||
      (mobileTabs.mobile() && pending.length > 0);
    contextRemove.disabled = scopePicker.disabled;
    if (refocusScope && !scopePicker.disabled) {
      refocusScope = false;
      if ([null, document.body].includes(document.activeElement))
        scopePicker.focus({preventScroll: true});
    }
    note.hidden = !rich && !reviewing;
    source.hidden = !note.hidden;
    noteHeader.hidden = !reviewing;
    emptyState.hidden = entries.length > 0;
    for (const suggestion of emptyState.querySelectorAll('.ai-suggestion'))
      suggestion.disabled = busy || Boolean(recovery) || savePending;

    if (content) {
      drawConversation();
      noteContent.replaceChildren();
      const pendingIDs = new Set(pending.map((hunk) => hunk.id));
      for (const id of wordDiffs.keys()) if (!pendingIDs.has(id)) wordDiffs.delete(id);
      const highlightBudget = {cells: 262144, marks: 2048};
      const offset = scope === 'note' ? 0 : original.start;
      const draft = session?.draft ?? shared;
      const sourceText = (value, start) => {
        if (!value) return;
        const span = text('span', value, noteContent);
        span.className = 'ai-source-text';
        span.dataset.sourceStart = String(start);
      };
      for (const hunk of outdated) {
        const row = text('div', '', noteContent);
        row.className = 'ai-hunk ai-hunk--outdated';
        row.dataset.hunkId = hunk.id;
        const controls = text('div', '', row);
        controls.className = 'ai-actions';
        const reference = text('span', `${hunk.ref}, outdated`, controls);
        reference.className = 'ai-hunk-ref';
        reference.id = `ai-hunk-ref-${hunk.id}`;
        const dismiss = button(
          'Dismiss outdated change',
          () => review('reject', hunk.id),
          controls,
          'x',
        );
        dismiss.disabled = busy || Boolean(recovery) || savePending;
        dismiss.setAttribute('aria-describedby', reference.id);
        text('del', hunk.before, row);
        text('ins', hunk.after, row);
      }
      if (rich) drawRich(pending, offset, draft);
      else if (reviewing) sourceText(original.value.slice(0, offset), 0);
      let cursor = 0;
      if (!rich && scope !== 'none' && pending.length) {
        for (const [index, hunk] of pending.entries()) {
          const lineStart = hunk.start === 0 ? 0 : draft.lastIndexOf('\n', hunk.start - 1) + 1;
          const nextLine = draft.indexOf('\n', hunk.end);
          const displayStart = Math.max(cursor, lineStart);
          const displayEnd = Math.min(
            nextLine < 0 ? draft.length : nextLine + 1,
            pending[index + 1]?.start ?? draft.length,
          );
          const leading = draft.slice(displayStart, hunk.start);
          const trailing = draft.slice(hunk.end, displayEnd);
          sourceText(draft.slice(cursor, displayStart), offset + cursor);
          const row = text('div', '', noteContent);
          row.className = 'ai-hunk';
          row.dataset.hunkId = hunk.id;
          const controls = text('div', '', row);
          controls.className = 'ai-actions';
          const reference = text('span', hunk.ref, controls);
          reference.className = 'ai-hunk-ref';
          reference.id = `ai-hunk-ref-${hunk.id}`;
          addDecisions(controls, [hunk], reference.id);
          let ranges = wordDiffs.get(hunk.id);
          if (!ranges) {
            ranges = changedRanges(hunk.before, hunk.after, highlightBudget);
            wordDiffs.set(hunk.id, ranges);
          }
          const line = (tag, value, changed) => {
            if (!leading && !value && !trailing) return null;
            const node = text(tag, '', row);
            node.append(document.createTextNode(leading));
            let cursor = 0;
            for (const [start, end] of changed) {
              node.append(document.createTextNode(value.slice(cursor, start)));
              text('span', value.slice(start, end), node).className = 'ai-diff-word';
              cursor = end;
            }
            node.append(document.createTextNode(value.slice(cursor) + trailing));
            return node;
          };
          const before = line('del', hunk.before, ranges.before);
          if (before) before.dataset.sourceStart = String(offset + displayStart);
          line('ins', hunk.after, ranges.after);
          cursor = displayEnd;
        }
      }
      if (!rich && reviewing) sourceText(draft.slice(cursor), offset + cursor);
      const tail = scope === 'note' ? original.value.length : original.end;
      if (!rich && reviewing) sourceText(original.value.slice(tail), offset + draft.length);
    }
    note.querySelectorAll('button').forEach((node) => {
      node.disabled = !online;
      node.setAttribute(
        'aria-disabled',
        String(!online || busy || Boolean(recovery) || savePending),
      );
    });
    thinking.disabled = !online || busy || Boolean(recovery) || savePending;
    providers.setDisabled(thinking.disabled);
    const stopping = (busy || Boolean(recovery)) && !savePending;
    send.type = stopping ? 'button' : 'submit';
    send.disabled = savePending || (!stopping && (!online || !providers.value()));
    send.setAttribute('aria-label', stopping ? 'Cancel request' : 'Send');
    send.title = stopping ? 'Stop request' : 'Send (Enter)';
    sendIcon.setAttribute('href', stopping ? '#icon-stop' : '#icon-arrow-up');
    closeButton.disabled = busy && savePending;
    acceptAll.hidden = !pending.length;
    acceptAll.disabled = !online || busy || Boolean(recovery) || savePending;
    rejectAll.hidden = acceptAll.hidden;
    rejectAll.disabled = acceptAll.disabled;
    reviewCount.textContent = `${pending.length} ${pending.length === 1 ? 'change' : 'changes'}`;
    retrySave.hidden = !savePending || busy;
    retrySave.disabled = !online || busy;
    surface.setAttribute('aria-busy', String(busy));
  }
  function revealConversation() {
    if (mobileTabs.mobile() && mobileTabs.active() !== 'ai') return;
    const target = status.textContent ? status : conversation.lastElementChild;
    if (!target) return;
    const bounds = body.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (rect.bottom > bounds.bottom || rect.top < bounds.top)
      body.scrollTop += rect.bottom - bounds.bottom;
  }
  function showFailure(error, retry) {
    status.replaceChildren();
    const message = text(
      'span',
      recovery
        ? 'Request status is unknown. Check status before continuing.'
        : error.message || 'AI request failed.',
      status,
    );
    if (recovery) {
      const resume = recovery;
      button('Check status', () => operate((signal) => resume(signal)), message).className =
        'btn-link';
    } else if (retry && isCurrent()) {
      message.append(document.createTextNode(' '));
      button('retry', retry, message).className = 'ai-request-retry';
    }
  }
  async function operate(run, {scroll = false, canRetry = false} = {}) {
    if (!online || busy || closed) return;
    const focused = document.activeElement;
    const retryFocus = focused?.classList.contains('ai-request-retry');
    const focusedHunk = focused?.closest('[data-hunk-id]');
    const reviewFocus = focusedHunk || focused === acceptAll || focused === retrySave;
    const index = Math.max(0, [...note.querySelectorAll('[data-hunk-id]')].indexOf(focusedHunk));
    const label = focused?.getAttribute('aria-label');
    const controller = new AbortController();
    const started = document.defaultView.performance.now();
    request = controller;
    busy = true;
    render({content: false});
    status.replaceChildren();
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    status.append(spinner);
    text('span', 'Working', status);
    const elapsed = text('span', '0s', status);
    // The live region announces Working once, rather than every clock tick.
    elapsed.setAttribute('aria-hidden', 'true');
    const clock = document.defaultView;
    const timer = clock.setInterval(() => {
      elapsed.textContent = formatElapsed(
        Math.floor((clock.performance.now() - started) / 1000) * 1000,
      );
    }, 1000);
    const stopTimer = () => clock.clearInterval(timer);
    controller.signal.addEventListener('abort', stopTimer, {once: true});
    try {
      await run(controller.signal);
      if (!closed && request === controller) {
        const remaining = (session?.hunks || []).filter((hunk) => !hunk.decision).length;
        // The review header counts what is left; finishing a review confirms as a toast.
        if (reviewFocus && !remaining)
          showToast(
            session?.changed ? 'Changes saved.' : 'Review complete.',
            session?.changed ? 'success' : '',
          );
        status.textContent =
          !reviewFocus && canRetry && document.defaultView.performance.now() - started >= 1000
            ? `Took ${formatElapsed(document.defaultView.performance.now() - started)}`
            : '';
      }
    } catch (error) {
      if (!closed && request === controller) {
        showFailure(error, canRetry ? () => operate(run, {scroll, canRetry}) : null);
      }
    } finally {
      stopTimer();
      controller.signal.removeEventListener('abort', stopTimer);
      if (request === controller) {
        request = null;
        busy = false;
      }
      if (!closed) {
        const restore =
          reviewFocus &&
          (document.activeElement === focused || document.activeElement === document.body);
        render();
        if (scroll) revealConversation();
        if (retryFocus && document.activeElement === document.body)
          (status.querySelector('.ai-request-retry') || prompt).focus({preventScroll: true});
        if (restore) {
          const rows = [...note.querySelectorAll('[data-hunk-id]')];
          const row =
            rows.find((node) => node.dataset.hunkId === focusedHunk?.dataset.hunkId) ||
            rows[Math.min(index, rows.length - 1)];
          const next = savePending
            ? retrySave
            : row
              ? [...row.querySelectorAll('button')].find(
                  (node) => node.getAttribute('aria-label') === label,
                ) || row.querySelector('button')
              : prompt;
          next.focus({preventScroll: true});
        }
      }
      if (remotePending && !closed) void applyRemote();
    }
  }
  async function review(action, hunkID) {
    if (savePending || recovery) return;
    await operate(async (signal) => {
      const version = session.version;
      const reconcile = async (signal) => {
        const next = await api(`/api/ai/sessions/${session.id}`, {signal});
        if (closed || signal.aborted) return false;
        session = next;
        recovery = null;
        if (next.version !== version) {
          await saveDraft();
          return true;
        }
        return false;
      };
      recovery = reconcile;
      let next;
      try {
        next = await api(`/api/ai/sessions/${session.id}/review`, {
          method: 'POST',
          body: JSON.stringify({action, hunk_id: hunkID, version}),
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        if (await reconcile(signal)) return;
        throw error;
      }
      if (closed || signal.aborted) return;
      session = next;
      recovery = null;
      if (action !== 'reject') await saveDraft();
    });
  }
  function recordAnswer(job, next) {
    if (answeredJob === job.id) return;
    answeredJob = job.id;
    entries.push({role: 'assistant', value: next.answer});
    historyBytes += next.answer.length;
  }
  async function finishJob(job, signal) {
    while (job.status === 'running') {
      job = await api(`/api/ai/sessions/${session.id}?job=1&wait=1`, {signal, timeoutMs: 30000});
    }
    if (job.status !== 'completed') {
      recovery = null;
      activePlan = null;
      throw new Error(job.error || 'AI request did not finish.');
    }
    const next = await api(`/api/ai/sessions/${session.id}`, {signal});
    if (closed || signal.aborted) return;
    session = next;
    recordAnswer(job, next);
    recovery = null;
    activePlan = null;
  }
  async function startJob(plan, signal) {
    activePlan = plan.id;
    const reconcile = async (signal) => {
      const next = await api(`/api/ai/sessions/${session.id}`, {signal});
      if (closed || signal.aborted) return;
      session = next;
      let job = next.job;
      if (job?.snapshot_id !== plan.id) {
        // Server start is idempotent for this exact frozen plan and version.
        job = await api(`/api/ai/sessions/${session.id}/start`, {
          method: 'POST',
          body: JSON.stringify({plan_id: plan.id, version: plan.version}),
          signal,
        });
      }
      await finishJob(job, signal);
    };
    recovery = reconcile;
    try {
      const job = await api(`/api/ai/sessions/${session.id}/start`, {
        method: 'POST',
        body: JSON.stringify({plan_id: plan.id, version: session.version}),
        signal,
      });
      await finishJob(job, signal);
    } catch (error) {
      if (signal.aborted || !recovery) throw error;
      await reconcile(signal);
    }
  }
  composer.addEventListener(
    'submit',
    async (event) => {
      event.preventDefault();
      if (
        busy ||
        recovery ||
        savePending ||
        providers.pending() ||
        !providers.value() ||
        !prompt.value.trim()
      )
        return;
      if (historyBytes + prompt.value.length > 1 << 20) {
        showToast('Conversation limit reached. Start a new conversation.', 'warning');
        return;
      }
      const query = prompt.value;
      const mention = parseMention(query);
      let agent = null;
      if (mention) {
        agent = await agentMenu.find(mention.name);
        if (closed || busy || prompt.value !== query) return;
        if (!agent) {
          showToast(`No agent is named ${mention.name}.`, 'warning');
          return;
        }
        shareForAgent(agent);
      }
      const providerID = providers.value();
      let recorded = false;
      void operate(
        async (signal) => {
          const useThinking = !thinkingLabel.hidden && thinking.checked;
          if (!isCurrent()) throw new Error('The note changed. Close AI and start again.');
          if (!recorded) {
            entries.push({role: 'user', value: query.trimEnd()});
            historyBytes += query.length;
            prompt.value = '';
            fitPrompt();
            recorded = true;
          }
          render();
          revealConversation();
          if (!session) {
            const created = await api('/api/ai/sessions', {
              method: 'POST',
              body: JSON.stringify({
                note_id: original.noteId,
                scope,
                text:
                  scope === 'none'
                    ? ''
                    : scope === 'note'
                      ? original.value
                      : original.value.slice(original.start, original.end),
              }),
              signal,
            });
            if (closed || signal.aborted) {
              void api(`/api/ai/sessions/${created.id}`, {method: 'DELETE'}).catch(() => {});
              return;
            }
            session = created;
            thinkingLabel.hidden = created.thinking_controllable !== true;
            if (thinkingLabel.hidden) thinking.checked = false;
          }
          if (contextDirty) {
            const next = await api(`/api/ai/sessions/${session.id}/context`, {
              method: 'POST',
              body: JSON.stringify({scope, text: sharedText(), version: session.version}),
              signal,
            });
            if (closed || signal.aborted) return;
            session = next;
            contextDirty = false;
          }
          if (session.configuration_id !== providerID) {
            const next = await api(`/api/ai/sessions/${session.id}/configuration`, {
              method: 'POST',
              body: JSON.stringify({configuration_id: providerID, version: session.version}),
              signal,
            });
            if (closed || signal.aborted) return;
            session = next;
          }
          const plan = await api(`/api/ai/sessions/${session.id}/plan`, {
            method: 'POST',
            body: JSON.stringify({
              prompt: agent ? mention.request : query,
              ...(agent && {agent_id: agent.id}),
              version: session.version,
              thinking: useThinking,
            }),
            signal,
          });
          if (closed || signal.aborted) return;
          await startJob(plan, signal);
        },
        {scroll: true, canRetry: true},
      );
    },
    {signal: lifetime.signal},
  );
  // The message box grows with its text up to its CSS max-height, then scrolls.
  function fitPrompt() {
    prompt.style.height = 'auto';
    prompt.style.height = `${prompt.scrollHeight}px`;
    drawPrompt();
  }
  function drawPrompt() {
    const copy = markAgents(document, prompt.value, agentMenu.agents());
    const marked = copy.childElementCount > 0;
    promptField.classList.toggle('has-agent', marked);
    // The last line break needs text after it to take up a line.
    promptCopy.replaceChildren(...(marked ? [copy, '\u200b'] : []));
    promptCopy.scrollTop = prompt.scrollTop;
  }
  prompt.addEventListener('scroll', () => (promptCopy.scrollTop = prompt.scrollTop), {
    passive: true,
    signal: lifetime.signal,
  });
  prompt.addEventListener('input', fitPrompt, {signal: lifetime.signal});
  prompt.addEventListener(
    'keydown',
    (event) => {
      if (!event.isComposing && agentMenu.onKey(event)) return;
      if (!event.isComposing && event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) {
          prompt.setRangeText('\n', prompt.selectionStart, prompt.selectionEnd, 'end');
          prompt.dispatchEvent(new Event('input', {bubbles: true}));
        } else composer.requestSubmit();
      }
    },
    {signal: lifetime.signal},
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        if (document.querySelector('.modal:not(.hidden)')) return;
        // The first Escape closes only the list of agents.
        if (agentMenu.isOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy || !savePending) void requestClose();
      }
    },
    {capture: true, signal: lifetime.signal},
  );
  document.defaultView.addEventListener('pagehide', () => close(), {signal: lifetime.signal});
  document.defaultView.addEventListener(
    'beforeunload',
    (event) => {
      if (!hasWork()) return;
      event.preventDefault();
      event.returnValue = '';
    },
    {signal: lifetime.signal},
  );
  render();
  if (rich) note.scrollTop = oldScroll;
  if (!mobileTabs.mobile()) prompt.focus();
  return {
    changeEditor,
    close,
    confirmDiscard,
    hasWork,
    keepPlace,
    configurationID: () => session?.configuration_id || providers.value(),
    setOnline(value) {
      if (online !== value) {
        online = value;
        render({content: false});
        if (online) void applyRemote();
      }
    },
    refresh: () => Promise.all([providers.refresh(), agentMenu.refresh()]),
    syncRevision(revision) {
      if (closed) return;
      const current = snapshot();
      // Acknowledging the same locked content changes its save revision, not
      // the text the model is editing. Keep the next-save fence current.
      if (
        current.noteId === original.noteId &&
        current.generation === original.generation &&
        current.value === original.value
      )
        original.revision = revision;
    },
    invalidate(message) {
      close();
      if (message) showToast(message, 'warning');
    },
    // The editor already shows the synced text; the review follows it.
    rebase() {
      if (closed) return;
      remotePending = true;
      void applyRemote();
    },
  };
}

// Working and completed attempts share the same monotonic duration formatter.
export function formatElapsed(milliseconds) {
  const tenths = Math.round(Math.max(0, milliseconds) / 100);
  if (tenths < 600) return `${tenths / 10}s`;
  const seconds = Math.round(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = seconds % 60;
  return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', remaining ? `${remaining}s` : '']
    .filter(Boolean)
    .join(' ');
}
