import {describe, expect, test, vi} from 'vitest';
import {createApp} from './app-harness.js';
import {installAppLifecycle} from './frontend-test-context.js';

const track = installAppLifecycle();

function mockGoogleFonts(window, event) {
  const {head, fonts} = window.document;
  const append = head.append.bind(head);
  head.append = (...nodes) => {
    append(...nodes);
    for (const node of nodes)
      if (node.rel === 'stylesheet' && node.dataset.vylkFont)
        setTimeout(() => node.dispatchEvent(new window.Event(event)), 0);
  };
  fonts.load = async () => [{}];
}

describe('keyboard shortcuts', () => {
  test('only choosing a different view invokes the callback', async () => {
    const {window} = track(await createApp());
    const anchor = window.document.createElement('div');
    const onChoose = vi.fn();
    const views = window.VylkViewSwitch.create({anchor, onChoose});
    const [rich, editor] = anchor.children;
    views.update('editor');
    expect([editor.ariaPressed, rich.ariaPressed]).toEqual(['true', 'false']);
    editor.click();
    rich.click();
    expect(onChoose.mock.calls).toEqual([['rich']]);
    views.update('rich');
    expect([editor.ariaPressed, rich.ariaPressed]).toEqual(['false', 'true']);
  });

  test('maps direct view shortcuts to the editor button order without intercepting the dashboard', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    await app.hooks.restoreRoute({fetchRemote: false});
    const dashboardKey = new app.window.KeyboardEvent('keydown', {
      key: '1',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(dashboardKey);
    expect(dashboardKey.defaultPrevented).toBe(false);
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'body'});
    const buttons = [...document.querySelectorAll('#view-controls [data-panel]')];
    expect(buttons.map((button) => button.dataset.panel)).toEqual([
      'rich',
      'editor',
      'preview',
      'both',
    ]);
    expect(buttons.map((button) => button.ariaLabel)).toEqual([
      'Rich',
      'Markdown',
      'Preview',
      'Split',
    ]);
    expect(buttons[1].textContent.trim()).toBe('');
    for (const [key, command, button, state] of [
      ['1', 'view.rich', '#view-controls [data-panel="rich"]', 'aria-pressed'],
      ['2', 'view.write', '#view-controls [data-panel="editor"]', 'aria-pressed'],
      ['3', 'view.preview', '#view-controls [data-panel="preview"]', 'aria-pressed'],
      ['4', 'view.split', '#view-controls [data-panel="both"]', 'aria-pressed'],
      ['5', 'view.zen', '.zen-toggle', 'aria-pressed'],
    ]) {
      expect(app.hooks.getShortcutBinding(command).steps).toEqual([{key, modifiers: ['Mod']}]);
      const event = new app.window.KeyboardEvent('keydown', {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(document.querySelector(button).getAttribute(state)).toBe('true');
      expect(document.querySelector(button).getAttribute('aria-keyshortcuts')).toBe(
        `Control+${key}`,
      );
    }
  });

  test('registers the curated commands with portable defaults', async () => {
    const app = track(await createApp());
    expect(app.hooks.shortcutCommands()).toEqual(
      expect.arrayContaining([
        'note.new',
        'note.save',
        'preferences.open',
        'editor.title',
        'editor.tags',
        'editor.focus',
        'view.rich',
        'view.write',
        'view.preview',
        'view.split',
        'view.zen',
        'view.switch',
        'format.bold',
        'format.italic',
      ]),
    );
    expect(app.hooks.shortcutCommands()).not.toContain('editor.details');
    expect(app.hooks.getShortcutBinding('note.save').steps).toEqual([
      {key: 's', modifiers: ['Mod']},
    ]);
    expect(app.hooks.getShortcutPrefix().steps).toEqual([{key: 'e', modifiers: ['Mod']}]);
    expect(app.hooks.getShortcutBinding('editor.title').steps).toEqual([
      {key: 'e', modifiers: ['Mod']},
      {key: 't', modifiers: []},
    ]);
    expect(app.hooks.getShortcutBinding('format.link')).toEqual({
      steps: [{key: 'k', modifiers: ['Mod']}],
    });
  });

  test('uses the configurable Mod+E sequence to open Edit note and rename the note', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Rename me', tags: 'work', content: 'body'});
    document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: 'e',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 't', bubbles: true, cancelable: true}),
    );
    const input = document.querySelector('#note-options-title');
    expect(document.querySelector('#note-options-modal').classList.contains('hidden')).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Rename me');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);

    input.value = 'Renamed';
    input.dispatchEvent(new app.window.Event('input'));
    expect(document.querySelector('#note-title').value).toBe('Rename me');
    document.querySelector('#note-options-form').requestSubmit();
    expect(document.querySelector('#note-title').value).toBe('Renamed');
    expect(document.querySelector('#editor-crumb-title').textContent).toBe('Renamed');
    expect(document.querySelector('#note-options-modal').matches('.hidden, .is-closing')).toBe(
      true,
    );
  });

  test('Edit note discards title and tag edits unless saved', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Keep me', tags: 'work, books', content: ''});
    document.querySelector('#note-options-btn').click();
    const input = document.querySelector('#note-options-title');
    input.value = 'Oops';
    input.dispatchEvent(new app.window.Event('input'));
    document.querySelector('.tag-input-chips .tag-remove').click();
    document.querySelector('#note-options-cancel').click();
    expect(document.querySelector('#note-title').value).toBe('Keep me');
    expect(document.querySelector('#note-tags').value).toBe('work, books');

    document.querySelector('#note-options-btn').click();
    expect(input.value).toBe('Keep me');
    const chips = [...document.querySelectorAll('.tag-input-chips .tag-name')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['work', 'books']);
  });

  test('Edit note counts unsaved changes and saves only when there are some', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Keep me', tags: 'work, books', content: ''});
    document.querySelector('#note-options-btn').click();
    const save = document.querySelector('#note-options-save');
    const changes = document.querySelector('#note-options-changes');
    expect(save.disabled).toBe(true);

    const input = document.querySelector('#note-options-title');
    input.value = 'Renamed';
    input.dispatchEvent(new app.window.Event('input'));
    document.querySelector('.tag-input-chips .tag-remove').click();
    expect(changes.textContent).toBe('2 unsaved changes');
    expect(save.disabled).toBe(false);

    input.value = 'Keep me';
    input.dispatchEvent(new app.window.Event('input'));
    expect(changes.textContent).toBe('1 unsaved change');

    document.querySelector('#note-options-cancel').click();
    document.querySelector('#note-options-btn').click();
    expect(changes.textContent).toBe('');
    expect(save.disabled).toBe(true);
  });

  test('Show tags lists the tags above the note, and its + opens Edit note at the tags', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Tagged', tags: 'work, books', content: ''});
    const line = document.querySelector('.note-tags-line');
    expect(line.hidden).toBe(true);
    await app.hooks.savePref('showTags', true);
    expect(line.hidden).toBe(false);
    const names = () => [...line.querySelectorAll('.tag-name')].map((name) => name.textContent);
    expect(names()).toEqual(['work', 'books']);

    line.querySelector('.note-tags-add').click();
    expect(document.querySelector('#note-options-modal').classList.contains('hidden')).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('#note-tags-entry'));
    document.querySelector('.tag-input-chips .tag-remove').click();
    expect(names()).toEqual(['work', 'books']);
    document.querySelector('#note-options-form').requestSubmit();
    expect(names()).toEqual(['books']);
  });

  test('Switcher position moves the view controls', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: ''});
    const home = () =>
      document.querySelector('#view-controls').closest('.editor-toolbar').parentElement;
    expect(home()).toBe(document.querySelector('#editor .header-right'));
    await app.hooks.savePref('viewControlsPosition', 'editor-corner');
    expect(home()).toBe(document.querySelector('#editor-panels'));
    await app.hooks.savePref('viewControlsPosition', 'above-editor');
    expect(home()).toBe(document.querySelector('#editor .note-strip'));
    expect(document.querySelector('#editor').classList.contains('shows-note-strip')).toBe(true);
  });

  test('phones dock the view controls below the note whatever the position', async () => {
    const app = track(await createApp({media: (query) => query === '(max-width: 40em)'}));
    const document = app.window.document;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: ''});
    await app.hooks.savePref('viewControlsPosition', 'editor-corner');
    const toolbar = document.querySelector('#editor .editor-toolbar');
    expect(toolbar.parentElement).toBe(document.querySelector('#editor .editor-body'));
  });

  test('starts global sequences from the dashboard', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#login-screen').classList.add('hidden');
    app.window.document.querySelector('#dashboard').classList.remove('hidden');
    app.window.document.querySelector('#editor').classList.add('hidden');
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: 'e',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(
      app.window.document.querySelector('#shortcut-sequence-hint').classList.contains('hidden'),
    ).toBe(false);
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 'p', bubbles: true, cancelable: true}),
    );
    expect(app.window.document.querySelector('#prefs-modal').classList.contains('hidden')).toBe(
      false,
    );
  });

  test('moves the view through the registry and exposes a shortcut recorder', async () => {
    const app = track(await createApp());
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'body'});
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: '3',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(
      app.window.document.querySelector('#editor-panel').classList.contains('panel-hidden'),
    ).toBe(true);
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(false);
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-shortcuts').click();
    expect(app.window.document.querySelectorAll('[data-shortcut-command]')).not.toHaveLength(0);
    expect(
      app.window.document.querySelector('[data-shortcut-command="editor.title"]').textContent,
    ).toBe('Prefix, T');
    expect(
      app.window.document.querySelector('[data-shortcut-command="format.link"]').textContent,
    ).toBe('Ctrl + K');
    const viewGroup = [...app.window.document.querySelectorAll('.shortcut-group')].find(
      (group) => group.querySelector('h3').textContent === 'View',
    );
    expect(
      [...viewGroup.querySelectorAll('.shortcut-copy strong')].map(
        (element) => element.textContent,
      ),
    ).toEqual([
      'Rich view',
      'Markdown view',
      'Preview view',
      'Split view',
      'Toggle Zen',
      'Switch editor and preview',
    ]);
  });

  test('Rich works without Zen, Zen wraps any view, and Preview returns to the last editor', async () => {
    const app = track(await createApp());
    const {document} = app.window;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'one two'});
    const editor = document.querySelector('#editor');
    const hidden = (selector) =>
      document.querySelector(selector).classList.contains('panel-hidden');

    await app.hooks.executeShortcutCommand('view.rich');
    expect([editor.classList.contains('is-rich'), editor.classList.contains('zen-mode')]).toEqual([
      true,
      false,
    ]);
    expect(editor.classList.contains('header-hidden')).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('#zen-source-editor'));

    // Switching to Preview and back lands in Rich, the editor last used.
    await app.hooks.executeShortcutCommand('view.switch');
    expect([hidden('#editor-panel'), hidden('#preview-panel')]).toEqual([true, false]);
    await app.hooks.executeShortcutCommand('view.switch');
    expect(editor.classList.contains('is-rich')).toBe(true);

    await app.hooks.executeShortcutCommand('view.split');
    await app.hooks.executeShortcutCommand('view.zen');
    expect(editor.classList.contains('zen-mode')).toBe(true);
    expect(editor.classList.contains('is-rich')).toBe(false);
    expect([hidden('#editor-panel'), hidden('#preview-panel')]).toEqual([false, false]);
    await app.hooks.executeShortcutCommand('view.zen');
    expect(editor.classList.contains('zen-mode')).toBe(false);
    expect([hidden('#editor-panel'), hidden('#preview-panel')]).toEqual([false, false]);
  });

  test('Zen chrome fades while typing and returns when the pointer moves', async () => {
    const app = track(await createApp());
    const {document} = app.window;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'one'});
    app.hooks.setPanelState({view: 'editor', zen: true});
    const editor = document.querySelector('#editor');
    expect(document.documentElement.classList.contains('is-zen')).toBe(true);

    document
      .querySelector('#note-content')
      .dispatchEvent(new app.window.Event('input', {bubbles: true}));
    expect(editor.classList.contains('is-quiet')).toBe(true);
    // A pointermove without movement, as a scroll or layout change sends, keeps it quiet.
    document.dispatchEvent(new app.window.MouseEvent('pointermove', {bubbles: true}));
    expect(editor.classList.contains('is-quiet')).toBe(true);
    document.dispatchEvent(new app.window.MouseEvent('pointermove', {bubbles: true, movementX: 3}));
    expect(editor.classList.contains('is-quiet')).toBe(false);

    app.hooks.setPanelState({zen: false});
    expect(document.documentElement.classList.contains('is-zen')).toBe(false);
  });

  test('Zen hides the app around the view, and Escape leaves it', async () => {
    const app = track(await createApp());
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'one two'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    const editor = app.window.document.querySelector('#editor');
    expect(editor.classList.contains('zen-mode')).toBe(true);
    expect(editor.classList.contains('header-hidden')).toBe(true);
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(true);
    expect(app.window.document.querySelector('.zen-toggle').getAttribute('aria-pressed')).toBe(
      'true',
    );
    // Zen's controls are the view switch and Exit.
    expect(
      [...app.window.document.querySelector('.zen-controls').children].map(
        (child) => child.className,
      ),
    ).toEqual(['view-switch', '']);
    expect(app.window.document.querySelector('#zen-note-title').textContent).toBe('Note');
    expect(app.window.document.querySelector('#zen-note-title').hidden).toBe(false);
    expect(
      app.window.document.querySelector('.zen-controls').classList.contains('is-minimal'),
    ).toBe(false);
    expect(app.window.document.querySelector('#zen-word-count').hidden).toBe(true);
    await app.hooks.savePref('zenWordCount', true);
    expect(app.window.document.querySelector('#zen-word-count').textContent).toBe('2 words');
    expect(app.window.document.querySelector('#zen-word-count').hidden).toBe(false);
    for (const [content, label] of [
      ['', '0 words'],
      ['word', '1 word'],
      ['one two\nthree', '3 words'],
    ]) {
      app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content});
      app.hooks.setPanelState({view: 'rich', zen: true});
      expect(app.window.document.querySelector('#zen-word-count').textContent).toBe(label);
    }
    await app.hooks.savePref('zenShowTitle', false);
    expect(app.window.document.querySelector('#zen-note-title').hidden).toBe(true);
    await app.hooks.savePref('zenShowControls', false);
    expect(
      app.window.document.querySelector('.zen-controls').classList.contains('is-minimal'),
    ).toBe(true);
    expect(app.window.document.querySelector('[data-zen-action="exit"]').hidden).toBe(false);
    expect(app.window.document.querySelector('#zen-exit-icon').getAttribute('href')).toBe(
      '#icon-x',
    );
    app.window.document.querySelector('.zen-controls [data-panel="preview"]').click();
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(false);
    expect(
      app.window.document.querySelector('#editor-panel').classList.contains('panel-hidden'),
    ).toBe(true);
    expect(editor.classList.contains('zen-mode')).toBe(true);
    app.window.document.querySelector('.zen-controls [data-panel="rich"]').click();
    expect(
      app.window.document.querySelector('#editor-panel').classList.contains('panel-hidden'),
    ).toBe(false);
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(true);
    expect(editor.classList.contains('zen-mode')).toBe(true);
    app.hooks.setPanelState({view: 'both', zen: false});
    app.hooks.setPanelState({view: 'rich', zen: true});
    app.window.document.querySelector('[data-zen-action="exit"]').click();
    expect(editor.classList.contains('zen-mode')).toBe(false);
    app.hooks.setPanelState({view: 'rich', zen: true});
    const composingEscape = new app.window.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    app.window.document.dispatchEvent(composingEscape);
    expect(composingEscape.defaultPrevented).toBe(false);
    expect(editor.classList.contains('zen-mode')).toBe(true);
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}),
    );
    expect(editor.classList.contains('zen-mode')).toBe(false);
    expect(editor.classList.contains('header-hidden')).toBe(false);
    // Escape leaves Zen but keeps the Rich view it wrapped.
    expect(editor.classList.contains('is-rich')).toBe(true);
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(true);
  });

  test('Zen link edits save Markdown through the existing note lifecycle', async () => {
    const app = track(await createApp({realMarked: true}));
    const {window} = app;
    const {document} = window;
    window.Range.prototype.getClientRects = () => [
      {top: 0, bottom: 20, left: 0, width: 50, height: 20},
    ];
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'Hello world'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    const editor = document.querySelector('#zen-source-editor');
    const range = document.createRange();
    range.setStart(editor.querySelector('[data-zen-line]').firstChild, 0);
    range.setEnd(editor.querySelector('[data-zen-line]').firstChild, 5);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    await app.hooks.executeShortcutCommand('format.link');
    expect(document.querySelector('#zen-link-popup').hidden).toBe(false);
    document.querySelector('#zen-link-url').value = 'https://example.com';
    document
      .querySelector('#zen-link-popup')
      .dispatchEvent(new window.Event('submit', {cancelable: true}));
    expect(app.hooks.getState().isDirty).toBe(true);
    app.hooks.setPanelState({view: 'editor', zen: false});
    expect(document.querySelector('#note-content').value).toBe(
      '[Hello](https://example.com) world',
    );
    await app.hooks.saveCurrentNote(false);
    expect((await app.hooks.getLocalNote('note-a')).content).toBe(
      '[Hello](https://example.com) world',
    );
  });

  test('locking the vault and opening another note clears Zen drafts and undo history', async () => {
    const app = track(await createApp({realMarked: true}));
    const {window} = app;
    const {document} = window;
    window.Range.prototype.getClientRects = () => [
      {top: 0, bottom: 20, left: 0, width: 50, height: 20},
    ];
    app.hooks.showNoteInEditor({id: 'note-a', title: 'First', content: 'Hello world'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    const editor = document.querySelector('#zen-source-editor');
    editor.focus();
    editor.dispatchEvent(
      new window.InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'A',
        bubbles: true,
        cancelable: true,
      }),
    );
    const node = editor.querySelector('[data-zen-line]').firstChild;
    window.getSelection().setBaseAndExtent(node, 6, node, 1);
    await app.hooks.executeShortcutCommand('format.link');
    const popup = document.querySelector('#zen-link-popup');
    expect(popup.hidden).toBe(false);
    app.hooks.lockVault();
    expect(popup.hidden).toBe(true);
    const undo = () =>
      editor.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'z',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    undo();
    expect(editor.textContent).toBe('AHello world');
    app.hooks.showNoteInEditor({id: 'note-b', title: 'Second', content: 'Other note'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    undo();
    expect(editor.textContent).toBe('Other note');
  });

  test('Zen shortcuts toggle nested formatting uniformly through the app controller', async () => {
    const app = track(await createApp({realMarked: true}));
    const {window} = app;
    const {document} = window;
    window.Range.prototype.getClientRects = () => [
      {top: 0, bottom: 20, left: 0, width: 50, height: 20},
    ];
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'foo bar'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    const editor = document.querySelector('#zen-source-editor');
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(editor.querySelector('[data-zen-line]').firstChild, 4);
    range.setEnd(editor.querySelector('[data-zen-line]').firstChild, 7);
    selection.removeAllRanges();
    selection.addRange(range);
    const press = (key, shiftKey = false) =>
      editor.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key,
          ctrlKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    press('b');
    selection.selectAllChildren(editor);
    press('i');
    press('b');
    expect(editor.querySelectorAll('.zen-md-strong').length).toBe(1);
    press('b');
    expect(editor.querySelectorAll('.zen-md-strong').length).toBe(0);
    press('z');
    expect(editor.querySelectorAll('.zen-md-strong').length).toBe(1);
    press('z', true);
    expect(editor.querySelectorAll('.zen-md-strong').length).toBe(0);
    app.hooks.setPanelState({view: 'editor', zen: false});
    expect(document.querySelector('#note-content').value).toBe('*foo bar*');
    expect(app.hooks.getState().isDirty).toBe(true);
  });

  test('unsupported Zen formatting explains the Markdown limitation without changing the note', async () => {
    const app = track(await createApp({realMarked: true}));
    const {window} = app;
    const {document} = window;
    app.hooks.showNoteInEditor({id: 'note-a', title: 'Note', tags: '', content: 'a!b'});
    app.hooks.setPanelState({view: 'rich', zen: true});
    const editor = document.querySelector('#zen-source-editor');
    editor.focus();
    const text = editor.querySelector('[data-zen-line]').firstChild;
    window.getSelection().setBaseAndExtent(text, 1, text, 2);
    editor.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'b',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.querySelector('#toast-region').textContent).toContain(
      'Markdown cannot represent this formatting exactly. Select complete words or spans.',
    );
    expect(document.querySelector('#toast-region .toast.warning')).not.toBeNull();
    expect(editor.textContent).toBe('a!b');
    expect(app.hooks.getState().isDirty).toBe(false);
    app.hooks.setPanelState({view: 'editor', zen: false});
    expect(document.querySelector('#note-content').value).toBe('a!b');
  });

  test('keeps Zen settings in their own preference tab', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-zen').click();

    expect(app.window.document.querySelector('#prefs-title').textContent.trim()).toBe('Zen mode');
    expect(app.window.document.querySelector('#prefs-panel-zen').hidden).toBe(false);
    expect(app.window.document.querySelector('#prefs-panel-editor').hidden).toBe(true);
    expect(app.window.document.querySelector('#pref-zen-interactive-preview')).toBeNull();
    expect(
      [...app.window.document.querySelectorAll('#pref-zen-page-width option')].map(
        (option) => option.value,
      ),
    ).toEqual(['compact', 'medium', 'standard', 'wide', 'extra-wide', 'full']);
  });

  test('clears a shortcut from its recorder with Delete and keeps Escape as cancel', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-shortcuts').click();
    let titleShortcut = app.window.document.querySelector('[data-shortcut-command="editor.title"]');
    titleShortcut.click();
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}),
    );
    titleShortcut = app.window.document.querySelector('[data-shortcut-command="editor.title"]');
    expect(titleShortcut.textContent).toBe('Prefix, T');
    titleShortcut.click();
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 'Delete', bubbles: true, cancelable: true}),
    );
    await vi.waitFor(() => expect(app.hooks.getShortcutBinding('editor.title')).toBeNull());
    await vi.waitFor(() =>
      expect(
        app.window.document.querySelector('[data-shortcut-command="editor.title"]').textContent,
      ).toBe('Not set'),
    );
  });

  test('records direct shortcuts or Prefix sequences for every command', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-shortcuts').click();
    const linkShortcut = app.window.document.querySelector('[data-shortcut-command="format.link"]');
    linkShortcut.click();
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: 'y',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() =>
      expect(app.hooks.getShortcutBinding('format.link').steps).toEqual([
        {key: 'y', modifiers: ['Mod']},
      ]),
    );
    expect(
      app.window.document.querySelector('[data-shortcut-command="format.link"]').textContent,
    ).toBe('Ctrl + Y');

    let titleShortcut = app.window.document.querySelector('[data-shortcut-command="editor.title"]');
    titleShortcut.click();
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: 'e',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(
      app.window.document.querySelector('[data-shortcut-command="editor.title"]').textContent,
    ).toBe('Prefix,');
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {key: 't', bubbles: true, cancelable: true}),
    );
    await vi.waitFor(() =>
      expect(app.hooks.getShortcutBinding('editor.title').steps).toEqual([
        {key: 'e', modifiers: ['Mod']},
        {key: 't', modifiers: []},
      ]),
    );
  });

  test('updates every sequence command when the prefix changes', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-shortcuts').click();
    app.window.document.querySelector('#shortcut-prefix').click();
    app.window.document.dispatchEvent(
      new app.window.KeyboardEvent('keydown', {
        key: '/',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() =>
      expect(app.hooks.getShortcutPrefix().steps).toEqual([{key: '/', modifiers: ['Mod']}]),
    );
    expect(app.hooks.getShortcutBinding('editor.title').steps).toEqual([
      {key: '/', modifiers: ['Mod']},
      {key: 't', modifiers: []},
    ]);
    app.window.document.querySelector('#shortcut-reset').click();
    expect(
      app.window.document.querySelector('#shortcut-reset-modal').classList.contains('hidden'),
    ).toBe(false);
    expect(app.hooks.getShortcutPrefix().steps).toEqual([{key: '/', modifiers: ['Mod']}]);
    app.window.document.querySelector('#shortcut-reset-cancel').click();
    expect(app.hooks.getShortcutPrefix().steps).toEqual([{key: '/', modifiers: ['Mod']}]);
    app.window.document.querySelector('#shortcut-reset').click();
    app.window.document.querySelector('#shortcut-reset-confirm').click();
    await vi.waitFor(() =>
      expect(app.hooks.getShortcutPrefix().steps).toEqual([{key: 'e', modifiers: ['Mod']}]),
    );
    expect(app.hooks.getShortcutBinding('editor.title').steps).toEqual([
      {key: 'e', modifiers: ['Mod']},
      {key: 't', modifiers: []},
    ]);
  });
});

describe('font preferences', () => {
  test('Google Fonts copy is separate from each checkbox and links to the font catalogue', async () => {
    const app = track(await createApp());
    const {document} = app.window;
    for (const id of [
      'pref-font-google',
      'pref-editor-font-google',
      'pref-preview-font-google',
      'pref-zen-font-google',
    ]) {
      const checkbox = document.getElementById(id);
      const row = checkbox.closest('.font-fetch-toggle');
      expect(checkbox.closest('label')).toBeNull();
      const text = row.querySelector('span');
      expect(checkbox.getAttribute('aria-labelledby')).toBe(text.id);
      expect(text.textContent.replace(/\s+/g, ' ').trim()).toBe('Use Google Fonts to fetch');
      text.click();
      expect(checkbox.checked).toBe(false);
      const link = row.querySelector('a');
      expect(link.href).toBe('https://fonts.google.com/?sort=popularity');
      expect(link.target).toBe('_blank');
      expect(link.rel).toContain('noopener');
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
      expect(checkbox.checked).toBe(false);
      checkbox.click();
      expect(checkbox.checked).toBe(true);
    }
  });

  test('uses font controls and preserves local-only font preferences', async () => {
    const app = track(await createApp());

    expect(app.window.document.querySelector('#pref-font').tagName).toBe('INPUT');
    expect(app.window.document.querySelector('#pref-editor-font').tagName).toBe('INPUT');
    expect(app.window.document.querySelector('#pref-preview-font').tagName).toBe('INPUT');
    expect(app.window.document.querySelector('#pref-zen-font').tagName).toBe('INPUT');
    for (const selector of [
      '#pref-font-size',
      '#pref-editor-font-size',
      '#pref-preview-font-size',
      '#pref-zen-font-size',
    ]) {
      const sizeSelect = app.window.document.querySelector(selector);
      expect(sizeSelect.tagName).toBe('SELECT');
      expect([...sizeSelect.options].map((option) => option.value)).toEqual([
        '0.8rem',
        '0.9rem',
        '1rem',
        '1.1rem',
        '1.25rem',
        '1.5rem',
      ]);
      expect(sizeSelect.value).toBe('1rem');
    }
    expect(app.window.document.querySelector('#pref-font-google').checked).toBe(false);
    expect(app.window.document.querySelector('#pref-editor-font-google').checked).toBe(false);
    expect(app.window.document.querySelector('#pref-preview-font-google').checked).toBe(false);
    expect(app.window.document.querySelector('#pref-zen-font-google').checked).toBe(false);
    expect(
      app.window.document.querySelector('#pref-font-google').closest('.font-input-wrap'),
    ).not.toBeNull();
    expect(
      app.window.document.querySelector('#pref-editor-font-google').closest('.font-input-wrap'),
    ).not.toBeNull();
    expect(
      app.window.document.querySelector('#pref-preview-font-google').closest('.font-input-wrap'),
    ).not.toBeNull();
    expect(
      app.window.document.querySelector('#pref-zen-font-google').closest('.font-input-wrap'),
    ).not.toBeNull();
  });

  test('gives each font size select an accessible name without a visible size label', async () => {
    const app = track(await createApp());
    const labels = [
      ['#pref-font-size', 'Interface font size'],
      ['#pref-editor-font-size', 'Markdown font size'],
      ['#pref-preview-font-size', 'Rich and Preview font size'],
      ['#pref-zen-font-size', 'Zen font size'],
    ];

    expect(app.window.document.querySelectorAll('.font-size-label')).toHaveLength(0);
    for (const [selector, accessibleName] of labels) {
      const sizeSelect = app.window.document.querySelector(selector);
      expect(sizeSelect.tagName).toBe('SELECT');
      expect(sizeSelect.getAttribute('aria-label')).toBe(accessibleName);
    }
  });

  test('keeps arbitrary local font names and applies slot-specific system fallbacks', async () => {
    const app = track(await createApp());

    await app.hooks.savePref('fontFamily', 'Aptos');
    await app.hooks.savePref('editorFontFamily', 'Fira Code');
    await app.hooks.savePref('previewFontFamily', 'Source Serif 4');
    await app.hooks.applyFonts();

    const root = app.window.document.documentElement;
    expect(root.style.getPropertyValue('--font')).toContain('"Aptos"');
    expect(root.style.getPropertyValue('--font')).toContain('ui-sans-serif');
    expect(root.style.getPropertyValue('--editor-font')).toContain('"Fira Code"');
    expect(root.style.getPropertyValue('--editor-font')).toContain('ui-monospace');
    expect(root.style.getPropertyValue('--preview-font')).toContain('"Source Serif 4"');
    expect(root.style.getPropertyValue('--preview-font')).toContain('ui-sans-serif');
    await app.hooks.savePref('previewFontFamily', 'system-serif');
    await app.hooks.applyFonts();
    expect(root.style.getPropertyValue('--preview-font')).toContain('ui-serif');
    expect(app.window.document.querySelectorAll('[data-vylk-font]')).toHaveLength(0);
    expect(app.window.document.querySelector('#pref-font-error').hidden).toBe(true);
  });

  test('keeps an invalid font name visible and does not save it', async () => {
    const app = track(await createApp());
    const input = app.window.document.querySelector('#pref-font');
    const error = app.window.document.querySelector('#pref-font-error');

    input.value = 'Bad"Font';
    input.dispatchEvent(new app.window.Event('change'));

    await vi.waitFor(() => expect(error.hidden).toBe(false));
    expect(input.value).toBe('Bad"Font');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(error.textContent).toContain('valid font name');
    expect(
      (await app.hooks.pendingOperations()).filter((operation) => operation.type === 'prefs.save'),
    ).toHaveLength(0);
    expect(JSON.parse(app.window.localStorage.getItem('vylk-prefs') || '{}').fontFamily).not.toBe(
      'Bad"Font',
    );

    await app.hooks.applyFonts();
    expect(input.value).toBe('Bad"Font');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(error.hidden).toBe(false);
  });

  test('offers common preset sizes and applies them per font slot', async () => {
    const app = track(await createApp());
    const sizes = [
      ['#pref-font-size', '0.9rem', '--font-size'],
      ['#pref-editor-font-size', '1.25rem', '--editor-font-size'],
      ['#pref-preview-font-size', '1.5rem', '--preview-font-size'],
    ];

    for (const [selector, value] of sizes) {
      const input = app.window.document.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new app.window.Event('change'));
    }

    await vi.waitFor(async () => {
      const pending = await app.hooks.pendingOperations();
      expect(pending).toHaveLength(1);
      expect(pending[0].prefs._sync_patch).toEqual({
        fontSize: '0.9rem',
        editorFontSize: '1.25rem',
        previewFontSize: '1.5rem',
      });
    });

    const root = app.window.document.documentElement;
    expect(root.style.getPropertyValue('--font-size')).toBe('0.9rem');
    expect(root.style.getPropertyValue('--editor-font-size')).toBe('1.25rem');
    expect(root.style.getPropertyValue('--preview-font-size')).toBe('1.5rem');
  });

  test('does not probe Google Fonts for local-only custom preferences', async () => {
    const app = track(await createApp());
    await app.hooks.savePref('fontFamily', 'Aptos');
    const head = app.window.document.head;
    const append = head.append.bind(head);
    let probeCount = 0;
    head.append = (...nodes) => {
      append(...nodes);
      nodes
        .filter((node) => node.rel === 'stylesheet' && !node.dataset.vylkFont)
        .forEach((node) => {
          probeCount++;
          setTimeout(() => node.dispatchEvent(new app.window.Event('error')), 0);
        });
    };

    await app.hooks.loadPrefs();

    expect(probeCount).toBe(0);
    expect(app.window.document.querySelectorAll('[data-vylk-font]')).toHaveLength(0);
    expect(app.window.document.querySelector('#pref-font-error').hidden).toBe(true);
  });

  test('shows a font error when opt-in Google loading fails', async () => {
    const app = track(await createApp());
    app.window.console.warn = () => {};
    mockGoogleFonts(app.window, 'error');

    const fetchFonts = app.window.document.querySelector('#pref-font-google');
    fetchFonts.checked = true;
    fetchFonts.dispatchEvent(new app.window.Event('change'));
    await app.hooks.savePref('fontFamily', 'Definitely Not A Google Font');
    await app.hooks.applyFonts();

    const error = app.window.document.querySelector('#pref-font-error');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('Font not available');
    expect(app.window.document.documentElement.style.getPropertyValue('--font')).toContain(
      'ui-sans-serif',
    );
  });

  test('requests every UI weight in upright and italic from Google', async () => {
    const app = track(await createApp());
    mockGoogleFonts(app.window, 'load');

    const fetchFonts = app.window.document.querySelector('#pref-font-google');
    fetchFonts.checked = true;
    fetchFonts.dispatchEvent(new app.window.Event('change'));
    await app.hooks.savePref('fontFamily', 'Crimson Pro');
    await app.hooks.applyFonts();

    expect(app.window.document.head.querySelector('[data-vylk-font]').href).toBe(
      'https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500;1,600;1,700&display=swap',
    );
  });

  test('keeps Google fetching independent for each font slot', async () => {
    const app = track(await createApp());
    mockGoogleFonts(app.window, 'load');

    await app.hooks.savePref('editorFontFamily', 'Fira Code');
    const editorFetch = app.window.document.querySelector('#pref-editor-font-google');
    editorFetch.checked = true;
    editorFetch.dispatchEvent(new app.window.Event('change'));
    await app.hooks.pendingOperations();
    await app.hooks.applyFonts();

    const requested = [...app.window.document.querySelectorAll('[data-vylk-font]')];
    expect(requested).toHaveLength(1);
    await app.hooks.applyFonts();
    expect(app.window.document.head.querySelector('[data-vylk-font]')).toBe(requested[0]);
    expect(requested[0].href).toContain('family=Fira+Code:');
    expect(app.window.document.querySelector('#pref-font-google').checked).toBe(false);
    expect(app.window.document.querySelector('#pref-preview-font-google').checked).toBe(false);
  });
});

describe('editor display preferences', () => {
  test('restores every preference in one confirmed sync operation', async () => {
    const app = track(await createApp());
    await app.hooks.savePref('contentWidth', 'wide');
    await app.hooks.savePref('fontFamily', 'Aptos');
    await app.hooks.savePref('showTags', true);

    app.window.document.querySelector('#prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-account').click();
    expect(app.window.document.querySelector('#prefs-restore-defaults').textContent).toContain(
      'Restore default settings',
    );
    app.window.document.querySelector('#prefs-restore-defaults').click();
    expect(
      app.window.document.querySelector('#restore-defaults-modal').classList.contains('hidden'),
    ).toBe(false);
    expect(JSON.parse(app.window.localStorage.getItem('vylk-prefs')).contentWidth).toBe('wide');
    app.window.document.querySelector('#restore-defaults-confirm').click();
    await app.hooks.waitForPreferenceIdle();

    const saved = JSON.parse(app.window.localStorage.getItem('vylk-prefs'));
    expect(saved).toMatchObject({
      contentWidth: 'standard',
      fontFamily: 'system-sans',
      theme: 'default-light',
      startView: 'rich',
      hideSaveButton: true,
      interactivePreview: true,
      zenFontFamily: 'Inter',
      zenFontFamilyGoogle: true,
      zenFontSize: '1.25rem',
      zenWordCount: true,
      zenShowTitle: true,
      zenShowControls: true,
      shortcutPrefix: {steps: [{key: 'e', modifiers: ['Mod']}]},
    });
    expect(app.window.document.querySelector('#pref-content-width').value).toBe('standard');
    expect(app.window.document.querySelector('#pref-font').value).toBe('system-sans');
    expect(app.window.document.querySelector('#pref-show-tags').checked).toBe(false);

    app.hooks.cancelScheduledSync();
    const pending = await app.hooks.pendingOperations();
    expect(pending).toHaveLength(1);
    expect(pending[0].prefs._sync_patch).toMatchObject({
      contentWidth: 'standard',
      fontFamily: 'system-sans',
    });
    expect(pending[0].prefs._sync_patch).not.toHaveProperty('revision');
  });

  test('asks before switching to manual sync the first time on a device', async () => {
    const app = track(await createApp());
    const document = app.window.document;
    document.querySelector('#editor-prefs-btn').click();
    document.querySelector('#prefs-tab-editor').click();
    const mode = document.querySelector('#pref-sync-mode');
    const modal = document.querySelector('#manual-sync-modal');
    // Sync mode belongs to this device, in its device state.
    const syncMode = () =>
      JSON.parse(app.window.localStorage.getItem('vylk-device-state') || '{}').state?.syncMode ??
      'automatic';
    const choose = (value) => {
      mode.value = value;
      mode.dispatchEvent(new app.window.Event('change', {bubbles: true}));
    };
    const settle = () => new Promise((resolve) => app.window.setTimeout(resolve, 400));

    choose('manual');
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(mode.value).toBe('automatic');
    document.querySelector('#manual-sync-cancel').click();
    await settle();
    expect(mode.value).toBe('automatic');
    expect(syncMode()).toBe('automatic');

    choose('manual');
    document.querySelector('#manual-sync-confirm').click();
    await settle();
    expect(mode.value).toBe('manual');
    expect(syncMode()).toBe('manual');

    // Once confirmed on this device, switching to manual again does not ask.
    choose('automatic');
    await settle();
    expect(syncMode()).toBe('automatic');
    choose('manual');
    expect(modal.classList.contains('hidden') || modal.classList.contains('is-closing')).toBe(true);
    await settle();
    expect(syncMode()).toBe('manual');
  });

  test('applies status display modes and save button visibility', async () => {
    const app = track(await createApp());
    const root = app.window.document.documentElement;
    const statusLabel = app.window.document.querySelector('#editor-status .sync-indicator-label');
    expect(app.window.document.querySelector('#pref-status')).not.toBeNull();
    expect(app.window.document.querySelector('#pref-start-view')).not.toBeNull();
    expect(app.window.document.querySelector('#pref-sync-mode')).not.toBeNull();
    expect(app.window.document.querySelector('#pref-content-width')).not.toBeNull();
    expect(app.window.document.querySelectorAll('.panel-width')).toHaveLength(0);
    // Syncing happens from the Pending pill or Ctrl+S; there is no separate Sync button.
    expect(app.window.document.querySelector('#save-btn')).toBeNull();

    await app.hooks.savePref('statusDisplay', 'compact');
    expect(root.dataset.statusDisplay).toBe('compact');
    expect(statusLabel).not.toBeNull();

    await app.hooks.savePref('statusDisplay', 'off');
    expect(root.dataset.statusDisplay).toBe('off');
  });

  test('Appearance groups the header settings under Header', async () => {
    const app = track(await createApp());
    const {document} = app.window;
    expect(
      ['#pref-status', '#pref-show-encryption-status', '#pref-show-app-version'].map(
        (id) =>
          document.querySelector(id)?.closest('.pref-subsection')?.querySelector('h3')?.textContent,
      ),
    ).toEqual(['Header', 'Header', 'Header']);
    expect(document.querySelector('#prefs-panel-appearance #pref-status')).not.toBeNull();
  });

  test('uses outcome-based editor settings and keeps manual Save available without automatic sync', async () => {
    const app = track(await createApp());
    app.window.document.querySelector('#editor-prefs-btn').click();
    app.window.document.querySelector('#prefs-tab-editor').click();

    expect(
      [...app.window.document.querySelectorAll('#pref-start-view option')].map(
        (option) => option.value,
      ),
    ).toEqual(['rich', 'editor', 'preview', 'split']);
    expect(app.window.document.querySelector('#pref-start-zen')).not.toBeNull();
    expect(app.window.document.querySelector('#pref-hidepreview')).toBeNull();
    expect(app.window.document.querySelector('#pref-hideheader')).toBeNull();
    expect(
      [...app.window.document.querySelectorAll('#prefs-panel-editor .pref-subsection h3')].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(['Writing', 'Saving and sync']);

    await app.hooks.savePref('autoSave', false);
    expect(app.window.document.querySelector('#pref-sync-mode').value).toBe('manual');
    expect(app.window.document.querySelector('#pref-sync-copy').textContent).toContain(
      'until you sync them',
    );
    await app.hooks.savePref('autoSave', true);
    expect(app.window.document.querySelector('#pref-sync-mode').value).toBe('automatic');

    await app.hooks.savePref('accentColor', '#123456');
    app.window.history.replaceState({}, '', '/');
    app.window.document.querySelector('#prefs-close').click();
    app.window.document.querySelector('#editor-prefs-btn').click();
    expect(app.window.document.querySelector('#pref-accent-mode').value).toBe('custom');
    expect(app.window.document.querySelector('#pref-accent').hidden).toBe(false);
    await app.hooks.savePref('accentColor', '');
    app.window.history.replaceState({}, '', '/');
    app.window.document.querySelector('#prefs-close').click();
    app.window.document.querySelector('#editor-prefs-btn').click();
    expect(app.window.document.querySelector('#pref-accent-mode').value).toBe('theme');
    expect(app.window.document.querySelector('#pref-accent').hidden).toBe(true);
    app.hooks.cancelScheduledSync();
  });

  test('opens notes in the selected starting view', async () => {
    const app = track(await createApp());
    const editor = app.window.document.querySelector('#editor');
    // Zen was a start view; it now opens Rich in Zen.
    await app.hooks.savePref('startView', 'zen');
    app.hooks.showNoteInEditor({id: 'note-a', title: 'A note', tags: '', content: 'Text'});
    expect([editor.classList.contains('is-rich'), editor.classList.contains('zen-mode')]).toEqual([
      true,
      true,
    ]);

    await app.hooks.savePref('startZen', false);
    await app.hooks.savePref('startView', 'preview');
    app.hooks.showNoteInEditor({id: 'note-b', title: 'Another note', tags: '', content: 'Text'});
    expect(
      app.window.document.querySelector('#preview-panel').classList.contains('panel-hidden'),
    ).toBe(false);
    expect(
      app.window.document.querySelector('#editor-panel').classList.contains('panel-hidden'),
    ).toBe(true);
    app.hooks.cancelScheduledSync();
  });

  test('applies the global content width preference to the shared layout', async () => {
    const app = track(await createApp());
    const root = app.window.document.documentElement;

    expect(root.dataset.contentWidth).toBe('standard');
    await app.hooks.savePref('contentWidth', 'wide');
    expect(root.dataset.contentWidth).toBe('wide');

    app.hooks.cancelScheduledSync();
    const pending = await app.hooks.pendingOperations();
    expect(pending).toHaveLength(1);
    expect(pending[0].prefs._sync_patch).toEqual({contentWidth: 'wide'});
  });

  test('applies and syncs Zen page width independently from the app content width', async () => {
    const app = track(await createApp());
    const root = app.window.document.documentElement;

    expect(root.dataset.contentWidth).toBe('standard');
    expect(root.dataset.zenPageWidth).toBe('standard');
    await app.hooks.savePref('contentWidth', 'full');
    await app.hooks.savePref('zenPageWidth', 'compact');
    expect(root.dataset.contentWidth).toBe('full');
    expect(root.dataset.zenPageWidth).toBe('compact');

    app.hooks.cancelScheduledSync();
    const pending = await app.hooks.pendingOperations();
    expect(pending).toHaveLength(1);
    expect(pending[0].prefs._sync_patch).toEqual({contentWidth: 'full', zenPageWidth: 'compact'});
  });
});
