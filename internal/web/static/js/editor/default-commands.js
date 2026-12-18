(function (global) {
  'use strict';

  const directShortcut = (key, shift = false) => ({
    steps: [{key, modifiers: shift ? ['Mod', 'Shift'] : ['Mod']}],
  });

  const sequenceShortcut = (key) => ({
    steps: [
      {key: '/', modifiers: ['Mod']},
      {key, modifiers: []},
    ],
  });

  function create({
    createNote,
    editTags,
    editTitle,
    focusSource,
    format,
    openPreferences,
    saveNote,
    setView,
    toggleZen,
    switchEditorPreview,
  }) {
    const commands = [
      {
        id: 'note.new',
        group: 'General',
        label: 'New note',
        description: 'Create a new blank note.',
        defaultBinding: sequenceShortcut('n'),
        scope: 'global',
        intrusive: true,
        run: createNote,
      },
      {
        id: 'note.save',
        group: 'General',
        label: 'Sync note',
        description: 'Sync the current note now.',
        defaultBinding: directShortcut('s'),
        scope: 'editor',
        run: saveNote,
      },
      {
        id: 'preferences.open',
        group: 'General',
        label: 'Open preferences',
        description: 'Open application preferences.',
        defaultBinding: sequenceShortcut('p'),
        scope: 'global',
        run: openPreferences,
      },
      {
        id: 'editor.title',
        group: 'Editor',
        label: 'Rename note',
        description: 'Open Edit note with the title selected.',
        defaultBinding: sequenceShortcut('t'),
        scope: 'editor',
        run: editTitle,
      },
      {
        id: 'editor.tags',
        group: 'Editor',
        label: 'Edit tags',
        description: 'Open Edit note at the tags.',
        defaultBinding: sequenceShortcut('g'),
        scope: 'editor',
        run: editTags,
      },
      {
        id: 'editor.focus',
        group: 'Editor',
        label: 'Focus editor',
        description: 'Move focus to the Markdown editor.',
        defaultBinding: sequenceShortcut('e'),
        scope: 'editor',
        run: focusSource,
      },
      {
        id: 'view.rich',
        group: 'View',
        label: 'Rich view',
        description: 'Edit formatted text while the note stays Markdown.',
        defaultBinding: directShortcut('1'),
        scope: 'editor',
        run: () => setView('rich'),
      },
      {
        id: 'view.write',
        group: 'View',
        label: 'Markdown view',
        description: 'Show only the Markdown editor.',
        defaultBinding: directShortcut('2'),
        scope: 'editor',
        run: () => setView('editor'),
      },
      {
        id: 'view.preview',
        group: 'View',
        label: 'Preview view',
        description: 'Show only the rendered preview.',
        defaultBinding: directShortcut('3'),
        scope: 'editor',
        run: () => setView('preview'),
      },
      {
        id: 'view.split',
        group: 'View',
        label: 'Split view',
        description: 'Show editor and preview together.',
        defaultBinding: directShortcut('4'),
        scope: 'editor',
        run: () => setView('both'),
      },
      {
        id: 'view.zen',
        group: 'View',
        label: 'Toggle Zen',
        description: 'Hide the app around the current view. Press Escape to return.',
        defaultBinding: directShortcut('5'),
        scope: 'editor',
        run: toggleZen,
      },
      {
        id: 'view.switch',
        group: 'View',
        label: 'Switch editor and preview',
        description: 'Move to the other pane.',
        defaultBinding: sequenceShortcut('4'),
        scope: 'editor',
        run: switchEditorPreview,
      },
    ];
    const formatting = [
      ['format.bold', 'Bold', 'Make selected text bold.', 'bold', directShortcut('b')],
      ['format.italic', 'Italic', 'Make selected text italic.', 'italic', directShortcut('i')],
      ['format.strike', 'Strikethrough', 'Strike through selected text.', 'strike'],
      ['format.code', 'Inline code', 'Format selected text as code.', 'code'],
      ['format.link', 'Link', 'Insert or format a link.', 'link', directShortcut('k')],
      ['format.ul', 'Bulleted list', 'Turn text into a bulleted list.', 'ul'],
      ['format.ol', 'Numbered list', 'Turn text into a numbered list.', 'ol'],
      ['format.task', 'Task list', 'Turn text into a task list.', 'task'],
      ['format.blockquote', 'Blockquote', 'Turn text into a quote.', 'blockquote'],
    ].map(([id, label, description, formatID, defaultBinding = null]) => ({
      id,
      group: 'Formatting',
      label,
      description,
      defaultBinding,
      scope: 'source',
      run: () => format(formatID),
    }));
    return [...commands, ...formatting];
  }

  global.VylkDefaultCommands = {create, directShortcut, sequenceShortcut};
})(typeof window !== 'undefined' ? window : globalThis);
