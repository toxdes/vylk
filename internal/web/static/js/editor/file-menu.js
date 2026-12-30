(function (root) {
  'use strict';

  // The one menu for every file, in every view: its details and what can be done with it. An
  // image, video or audio file opens it from its button. Any other file opens it when clicked;
  // Ctrl or Cmd with the click opens the file instead. A deleted file opens it too:
  // `restoreAsset`, `replaceAsset` and `removeAsset` are the ways out of a link to one.
  // A larger download can take a moment, so a message says it began.
  const SLOW_BYTES = 2 * 1024 * 1024;

  function create({
    document,
    window,
    assets,
    getEditor,
    canEdit,
    canEditImage,
    editImage,
    captionAsset,
    embedAsset,
    renameAsset,
    replaceAsset,
    removeAsset,
    showToast,
  }) {
    const menu = root.VylkZenMenu.create({document, window});
    const captions = root.VylkCaptionPopup.create({document, window});

    // A file the server doesn't have yet can't open from anywhere but the note. One whose
    // bytes will never come can be replaced. Open shows a file, so one the browser would only
    // save offers just Download. `caption` is null for a link.
    function items(info, {editable, caption = null}) {
      const show = root.VylkAssetView.showLabel(info?.id);
      const reachable = Boolean(info?.local || info?.state === 'ready');
      const shows = root.VylkAssetResponsePolicy.opensInline(info?.meta?.mime);
      const lost = !info?.local && ['gone', 'abandoned'].includes(info?.state);
      return [
        info?.deleteAfter && {label: 'Restore', action: 'restore', icon: 'refresh'},
        lost && editable && {label: 'Replace with a file…', action: 'replace', icon: 'refresh'},
        !lost &&
          shows && {label: 'Open', action: 'open', icon: 'external-link', disabled: !reachable},
        !lost && {label: 'Download', action: 'download', icon: 'arrow-down', disabled: !reachable},
        editable &&
          reachable &&
          canEditImage(info) && {label: 'Edit image…', action: 'edit', icon: 'edit'},
        editable &&
          !lost &&
          caption !== null && {
            label: caption ? 'Edit caption' : 'Add caption',
            action: 'caption',
            icon: 'caption',
          },
        editable &&
          show &&
          (caption === null
            ? {label: show, action: 'embed', icon: root.VylkLinkTargets.iconOf(info.meta)}
            : {label: 'Show as link', action: 'link', icon: 'link'}),
        editable && !lost && info?.meta?.name && {label: 'Rename', action: 'rename', icon: 'edit'},
        !lost && {label: 'Copy link', action: 'copy', icon: 'copy', disabled: !reachable},
        editable && {label: 'Remove from note', action: 'remove', icon: 'trash', danger: true},
      ].filter(Boolean);
    }

    // Size and type, then the date, for a file the server has, or why it isn't there yet.
    function details(info, name) {
      const waiting = root.VylkAssetView.status(info);
      if (waiting) return [waiting];
      if (!info) return [];
      const {addedOn, describe} = root.VylkAssetView;
      return [describe(info, name), addedOn(info)].filter(Boolean);
    }

    // Not a link to the file: Chromium sends a download link past the service worker, which
    // is what decrypts a vault's files.
    async function download(id, name) {
      if (assets.info(id)?.size > SLOW_BYTES) showToast(`Downloading ${name}…`);
      try {
        const url = window.URL.createObjectURL(await assets.read(id));
        const save = document.createElement('a');
        save.href = url;
        save.download = name;
        document.body.append(save);
        save.click();
        save.remove();
        window.setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
      } catch (_) {
        showToast(`Could not download ${name}.`, 'warning');
      }
    }

    async function copy(id) {
      try {
        await window.navigator.clipboard.writeText(
          new window.URL(`/assets/${id}`, window.location).href,
        );
        showToast('Link copied.', 'success');
      } catch (_) {
        showToast('Could not copy the link.', 'warning');
      }
    }

    async function restoreAsset(id) {
      try {
        await assets.restore(id);
      } catch (error) {
        showToast(
          error?.code === 'asset_not_found'
            ? 'This file can no longer be restored.'
            : 'Could not restore the file.',
          'warning',
        );
      }
    }

    function choose(action, editor, file, name) {
      if (action === 'restore') void restoreAsset(file.link.dataset.assetId);
      else if (action === 'replace')
        replaceAsset({id: file.link.dataset.assetId, element: file.link});
      else if (action === 'open') root.VylkAssetView.open(file.link.dataset.assetId, window);
      else if (action === 'download') void download(file.link.dataset.assetId, name);
      else if (['embed', 'link'].includes(action))
        embedAsset({
          id: file.link.dataset.assetId,
          element: file.link,
          embed: action === 'embed',
          name,
        });
      else if (action === 'rename') {
        // The dialog gives the focus back to what had it.
        (editor || file.trigger).focus();
        renameAsset(file.link.dataset.assetId);
      } else if (action === 'copy') void copy(file.link.dataset.assetId);
      else if (action === 'remove') {
        if (file.link.closest('.zen-file'))
          return removeAsset({id: file.link.dataset.assetId, element: file.link});
        // Words that link to a deleted file stay, without the link.
        const words = editor.source.slice(file.labelStart, file.labelEnd);
        editor.replaceRange(file.start, file.end, words, {inputType: 'insertReplacementText'});
        editor.setSelection(file.start + words.length);
        editor.settle();
        editor.announce('File removed from the note');
      }
    }

    // A row's menu opens under its dots, at the row's end.
    const placeOf = (link) =>
      link.classList.contains('is-row')
        ? {
            getBoundingClientRect() {
              const {top, bottom, right, height} = link.getBoundingClientRect();
              return {top, bottom, right, height, left: right - height, width: height};
            },
          }
        : link;

    document.addEventListener('zen-file-click', (event) => {
      const editor = getEditor();
      const file = event.detail;
      if (!editor) return;
      const info = assets.info(file.link.dataset.assetId);
      if (file.open && info?.state !== 'gone') {
        root.VylkAssetView.open(file.link.dataset.assetId, window);
        return;
      }
      const name = root.VylkAssetView.nameOf(file.link);
      menu.open({
        anchor: placeOf(file.link),
        editor,
        focusOnClose: 'editor',
        header: {title: name, lines: details(info, name)},
        items: items(info, {editable: true}),
        label: `${name} actions`,
        onChoose: (action) => choose(action, editor, file, name),
        revision: editor.documentRevision,
        trigger: file.link,
      });
    });

    // The reader also shows other notes, which nothing here may change.
    const editableAt = (element) =>
      canEdit() && Boolean(element.closest('#preview, #zen-source-editor'));

    // Outside Rich's file chips the element itself says which file it stands for.
    function openFor(element, id, trigger = element) {
      const editable = editableAt(element);
      const info = assets.info(id);
      const name = element.matches('a')
        ? root.VylkAssetView.nameOf(element)
        : info?.meta?.name || imageName(element);
      const image = imageOf(element);
      const caption = image && root.VylkAssetLinks.captionOf(image.getAttribute('alt'));
      const options = items(info, {editable, caption});
      if (!options.length) return;
      menu.open({
        anchor: placeOf(trigger),
        editor: null,
        header: {title: name, lines: details(info, name)},
        items: options,
        label: `${name} actions`,
        onChoose: (action) => {
          const image = imageOf(element);
          if (action === 'remove') removeAsset({id, element});
          else if (action === 'edit') editImage(id, caption, image);
          else if (action === 'caption')
            captions.open({
              anchor: element,
              caption,
              onSave: (text) => captionAsset({id, element, caption: text}),
              onClose: () => trigger.focus(),
            });
          else choose(action, null, {link: element.matches('a') ? element : image, trigger}, name);
        },
        trigger,
      });
    }

    const imageOf = (frame) => frame.querySelector('img[data-asset-id]');
    const imageName = (frame) => imageOf(frame)?.alt || 'Image';

    // Before the editors see it: they would select the image, follow the link or type.
    function onFile(event) {
      if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
      const button = event.target.closest?.('.asset-frame button');
      if (button && event.type === 'keydown') return void event.stopPropagation();
      if (button && !button.matches('[data-asset-menu], [data-asset-action]')) return;
      const frame = event.target.closest?.('.asset-frame.is-gone');
      const link = event.target.closest?.('a.asset-file:not(.is-words, #zen-source-editor *)');
      if (!button && !frame && !link) return;
      const missing = link?.matches('.is-gone, .is-deleted');
      if (link && !missing && (event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!button) return openFor(frame || link, (frame ? imageOf(frame) : link).dataset.assetId);
      const holder = button.closest('.asset-frame');
      const element = imageOf(holder);
      const id = element.dataset.assetId;
      if (button.dataset.assetMenu !== undefined) openFor(holder, id, button);
      else if (button.dataset.assetAction === 'restore') void restoreAsset(id);
      else if (editableAt(element)) removeAsset({id, element});
      else showToast('This note cannot be edited here.', 'warning');
    }
    document.addEventListener('click', onFile, true);
    document.addEventListener('keydown', onFile, true);

    return {close: () => menu.close()};
  }

  root.VylkFileMenu = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
