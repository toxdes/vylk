(function (root) {
  'use strict';

  // Shows asset images, videos, audio and file links in every renderer. An image this device
  // does not hold shows its thumbnail, or its blurred preview, until its Download button is
  // chosen: opening a note downloads no files. Every image and video carries the button that
  // opens the file's menu.
  let service = null;
  const MAX_PREVIEWS = 200;
  // Narrower images have no room for their size beside the Download icon.
  const SMALL_IMAGE = 120;
  const previews = new Map();
  const requested = new Set();

  function preview(hash) {
    if (!hash) return '';
    if (!previews.has(hash)) {
      if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
      try {
        previews.set(hash, root.VylkThumbHash.toDataURL(root.VylkThumbHash.fromBase64(hash)));
      } catch (_) {
        previews.set(hash, '');
      }
    }
    return previews.get(hash);
  }

  // An image added on this page keeps showing once its local copy is gone.
  function isHeld(info, id) {
    if (info?.local) requested.add(id);
    return !requested.has(id) && (!info || info.state === 'ready');
  }

  function status(info) {
    if (!info) return '';
    if (info.local) {
      if (info.paused) return 'Upload paused';
      if (info.error) return info.error;
      return info.percent ? `Uploading ${info.percent}%` : 'Waiting to upload';
    }
    const device = info.uploaderName || 'another device';
    if (info.state === 'pending') return `Uploading from ${device}`;
    if (info.state === 'abandoned') return `Upload incomplete on ${device}`;
    if (info.state === 'gone') return 'Deleted';
    if (info.deleteAfter) return `Deleted. ${restorableUntil(info)}`;
    return '';
  }

  function restorableUntil(info) {
    const until = new Date(info.deleteAfter).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return `Restore available until ${until}.`;
  }

  // One formatter: toLocaleDateString builds its own for every row of a list.
  const dates = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
  const formatDate = (time) => dates.format(new Date(time));
  const addedOn = ({createdAt}) => (createdAt ? `Added ${formatDate(createdAt)}` : '');

  // A file's size and type, as far as they are known.
  function describe(info, name) {
    if (!info) return '';
    const type = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase();
    return [root.VylkAssets.formatBytes(info.size), type].filter(Boolean).join(', ');
  }

  // An unknown file may be deleted; the service finds out and refreshes this view.
  function lookUp(id) {
    const info = service?.info(id) || null;
    if (!info) service?.verify?.(id);
    return info;
  }

  // Stands in for a deleted image: a card while it can be restored, then just its name.
  // CSS draws the text from attributes, since the Rich editor maps every text node in a
  // line to editable text.
  function applyNotice(frame, img, info) {
    const gone = info?.state === 'gone';
    const deleted = Boolean(info?.deleteAfter);
    frame.classList.toggle('is-gone', gone);
    frame.classList.toggle('is-deleted', deleted);
    const name = info?.meta?.name || img.alt || 'Image';
    // A caption already names the image below it.
    const kind = {video: 'Video', audio: 'Audio'}[kindOf(info, img)] || 'Image';
    const label = root.VylkAssetLinks.captionOf(img.alt) ? `${kind} deleted` : `${name} (deleted)`;
    const texts = gone ? [label] : deleted ? [`${name} was deleted`, restorableUntil(info)] : [];
    const key = texts.join('\n');
    const current = frame.querySelector('.asset-notice');
    if ((current?.dataset.key || '') !== key) {
      current?.remove();
      if (key) frame.append(notice(frame.ownerDocument, key, texts, deleted));
    }
    if (gone) {
      frame.setAttribute('role', 'button');
      frame.setAttribute('aria-haspopup', 'menu');
      frame.setAttribute('aria-label', `${name} (deleted)`);
      frame.tabIndex = 0;
    } else
      for (const attribute of ['role', 'aria-haspopup', 'aria-label', 'tabindex'])
        frame.removeAttribute(attribute);
    return gone || deleted;
  }

  function notice(document, key, texts, restorable) {
    const element = document.createElement('span');
    element.className = 'asset-notice';
    element.dataset.key = key;
    element.innerHTML = root.VylkIcon.html(restorable ? 'alert-triangle' : 'image');
    for (const text of texts) {
      const line = document.createElement('span');
      line.dataset.text = text;
      element.append(line);
    }
    if (!restorable) return element;
    const actions = document.createElement('span');
    actions.className = 'asset-notice-actions';
    for (const [action, label, className] of [
      ['restore', 'Restore', 'btn-primary'],
      ['remove', 'Remove from note', 'btn-secondary'],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.dataset.assetAction = action;
      button.dataset.text = label;
      button.setAttribute('aria-label', label);
      actions.append(button);
    }
    element.append(actions);
    return element;
  }

  // The index says what a file is; until it has loaded, or once the file is gone, its name does.
  function kindOf(info, img) {
    const {kindOf: kind, mediaType} = root.VylkAssetResponsePolicy;
    if (info?.meta?.mime) return kind(info.meta.mime);
    const guessed = kind(mediaType(info?.meta?.name || img.alt));
    return guessed === 'file' ? 'image' : guessed;
  }

  // One of the frame's own buttons, made the first time it is needed. Editors must not see it
  // pressed: they would drag or select the picture. It sits right after the image, so two
  // drawings of one frame always match.
  function frameButton(img, className, html, shown) {
    const frame = img.parentElement;
    let button = frame.querySelector(`.${className}`);
    if (!shown) return void button?.remove();
    if (button) return button;
    button = frame.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = className;
    button.innerHTML = html;
    for (const type of ['pointerdown', 'mousedown'])
      button.addEventListener(type, (event) => event.stopPropagation());
    img.after(button);
    return button;
  }

  function menuButton(img, shown) {
    const button = frameButton(img, 'asset-more', root.VylkIcon.html('dots'), shown);
    if (!button) return;
    button.dataset.assetMenu = '';
    button.title = 'File actions';
    button.setAttribute('aria-label', 'File actions');
    button.setAttribute('aria-haspopup', 'menu');
  }

  function loadButton(img, held, info) {
    const button = frameButton(img, 'asset-load', root.VylkIcon.html('arrow-down'), held);
    if (!button) return;
    const size = info ? root.VylkAssets.formatBytes(info.size) : '';
    const label = size ? `Download image (${size})` : 'Download image';
    button.dataset.text = info?.meta?.w < SMALL_IMAGE ? '' : size;
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  // An image drawn in full can give the file the thumbnail it lacks.
  function reportShown({currentTarget: img}) {
    if (img.getAttribute('src')?.startsWith('/assets/')) service?.shown(img.dataset.assetId, img);
  }

  // The thumbnail takes the place of the blurred preview once it loads.
  function showThumbnail(img, id) {
    void service.thumbnail(id).then((url) => {
      if (!url || !service.info(id)?.thumb) return;
      if (img.dataset.assetId === id && img.parentElement?.matches('.is-held'))
        img.setAttribute('src', url);
    });
  }

  // The hidden <img> stays: it names the file for selection, removal and refreshes. The name
  // shows below the player as a caption does, unless the file has one.
  function applyMedia(frame, img, info, kind) {
    const id = img.dataset.assetId;
    const meta = info?.meta || {};
    const name = meta.name || img.alt || (kind === 'video' ? 'Video' : 'Audio');
    if (root.VylkAssetLinks.captionOf(img.alt)) delete frame.dataset.name;
    else frame.dataset.name = name;
    root.VylkMediaPlayer.mount(frame, {
      id,
      kind,
      meta,
      name,
      note: status(info),
      size: info ? root.VylkAssets.formatBytes(info.size) : '',
      playable: !info || info.local || info.state === 'ready',
      preview: preview(meta.thumbhash),
      thumbnail: info?.thumb ? () => service.thumbnail(id) : null,
      onPlaying: () => service?.shown(id),
    });
  }

  function applyImage(img, id) {
    const info = lookUp(id);
    const meta = info?.meta || {};
    const kind = kindOf(info, img);
    if (meta.w > 0 && meta.h > 0) {
      img.setAttribute('width', String(meta.w));
      img.setAttribute('height', String(meta.h));
    }
    img.classList.add('asset-image');
    const frame = frameOf(img);
    const missing = applyNotice(frame, img, info);
    const media = !missing && (kind === 'video' || kind === 'audio');
    frame.classList.toggle('is-media', media);
    if (!media) {
      root.VylkMediaPlayer.unmount(frame);
      delete frame.dataset.name;
    }
    // A deleted file brings its own actions, and an audio player has the button in its row.
    menuButton(img, !missing && kind !== 'audio');
    if (missing || media) {
      img.removeAttribute('src');
      delete frame.dataset.status;
      frame.classList.remove('is-held');
      loadButton(img, false);
      if (media) applyMedia(frame, img, info, kind);
      return;
    }
    const placeholder = preview(meta.thumbhash);
    // Behind a see-through picture the preview would show.
    if (placeholder && !root.VylkThumbHash.hasAlpha(meta.thumbhash))
      img.style.setProperty('--asset-preview', `url("${placeholder}")`);
    const held = isHeld(info, id);
    const waiting = held || (Boolean(info) && !info.local && info.state !== 'ready');
    const source = waiting ? placeholder || '' : `/assets/${id}`;
    const thumbnail = held && info?.thumb;
    if (!thumbnail || !img.src.startsWith('blob:')) {
      if (!source) img.removeAttribute('src');
      else if (img.getAttribute('src') !== source) img.setAttribute('src', source);
    }
    img.classList.toggle('is-waiting', waiting);
    // The status is an attribute shown by CSS: the Rich editor maps every text node in a
    // line to editable text, so the frame must hold none.
    const text = status(info);
    if (text) frame.dataset.status = text;
    else delete frame.dataset.status;
    frame.classList.toggle('is-held', held);
    loadButton(img, held, info);
    img.addEventListener('load', reportShown);
    if (!waiting && img.complete && img.naturalWidth) reportShown({currentTarget: img});
    if (thumbnail) showThumbnail(img, id);
  }

  // The whole picture works as its Download button.
  function download(event) {
    const frame = event.target.closest?.('.asset-frame.is-held');
    if (!frame) return;
    event.preventDefault();
    const id = frame.querySelector('img')?.dataset.assetId;
    if (!id) return;
    requested.add(id);
    refresh(frame.ownerDocument, [id]);
  }

  function frameOf(img) {
    if (img.parentElement?.classList.contains('asset-frame')) return img.parentElement;
    const frame = img.ownerDocument.createElement('span');
    frame.className = 'asset-frame';
    img.replaceWith(frame);
    frame.append(img);
    return frame;
  }

  // Called by renderers on each kept <img> and <a>; ignores anything not under /assets/. The
  // Rich editor passes a link's text and lays it out itself.
  function decorate(element, label) {
    const attribute = element.tagName === 'IMG' ? 'src' : 'href';
    const id =
      element.dataset.assetId ||
      root.VylkAssetLinks.assetIDFromURL(element.getAttribute(attribute) || '');
    if (!id) return;
    element.dataset.assetId = id;
    if (element.tagName === 'IMG') {
      applyImage(element, id);
      return;
    }
    element.classList.add('asset-file');
    element.target = '_blank';
    element.rel = 'noopener noreferrer';
    element.dataset.label ??= label ?? element.textContent;
    if (label === undefined) layOut(element);
    else element.toggleAttribute('data-in-rich', true);
    applyFile(element, id);
  }

  // Shows the caption of an image from this note's files. The Rich editor draws its own, which
  // is editable; an image from elsewhere is often a badge within text.
  function caption(img) {
    const text = img.dataset.assetId && root.VylkAssetLinks.captionOf(img.alt);
    if (!text) return;
    const element = img.ownerDocument.createElement('span');
    element.className = 'asset-caption';
    element.textContent = text;
    img.parentElement.after(element);
  }

  // A file alone on its line shows as a row; within text it stays a chip.
  function layOut(link) {
    const ends = (side) => {
      let node = link[side];
      while (node?.nodeType === 3 && !node.data.trim()) node = node[side];
      return !node || node.nodeName === 'BR';
    };
    const alone =
      Boolean(link.parentElement?.matches('p:not(li *)')) &&
      !link.querySelector('img') &&
      ends('previousSibling') &&
      ends('nextSibling');
    link.classList.toggle('is-row', alone);
  }

  // A link to a file shows as the file when it is alone on its line or its text is a file name.
  function showsName(href, label, alone) {
    const {assetIDFromURL, isFileName, isNameOf} = root.VylkAssetLinks;
    const id = assetIDFromURL(href);
    if (!id) return false;
    return alone || isFileName(label) || isNameOf(label, service?.info(id)?.meta);
  }

  // What brings a link's file back into the note, or '' for one that only links.
  const SHOW = {image: 'Show image', video: 'Show video', audio: 'Show player'};
  function showLabel(id) {
    const info = service?.info(id);
    if (!info || info.deleteAfter || (!info.local && ['gone', 'abandoned'].includes(info.state)))
      return '';
    return SHOW[root.VylkAssets.kindOf(info.meta)] || '';
  }

  const nameOf = (link) =>
    service?.info(link.dataset.assetId)?.meta?.name || link.dataset.label || 'File';

  // Words that link to a file are an ordinary link, unless the file was deleted.
  const hasMenu = (link) => link.matches('.asset-file:not(.is-words)');

  // The name the file has now, or the link's own words within text.
  function applyName(link) {
    const {assetId, label} = link.dataset;
    const own =
      !link.classList.contains('is-row') &&
      !root.VylkAssetLinks.isNameOf(label, service?.info(assetId)?.meta);
    const name = own ? label : nameOf(link);
    const held = link.querySelector('.asset-file-name');
    if (held) {
      // The Rich editor maps every text node in a line to editable text.
      held.dataset.text = name;
      link.setAttribute('aria-label', name);
    } else if (link.textContent !== name) link.textContent = name;
  }

  // A file that is not ready or was deleted looks so, with its status as the tooltip. A row
  // also shows the status, or else the size and type.
  function applyFile(link, id) {
    const info = lookUp(id);
    const text = status(info);
    const named =
      !link.querySelector('img') &&
      // Text that the Rich editor holds as text stays so until it draws the line again.
      (!link.hasAttribute('data-in-rich') || Boolean(link.querySelector('.asset-file-name'))) &&
      showsName(link.href, link.dataset.label, link.classList.contains('is-row'));
    if (named) applyName(link);
    link.classList.toggle('is-words', !named && info?.state !== 'gone' && !info?.deleteAfter);
    if (hasMenu(link)) link.setAttribute('aria-haspopup', 'menu');
    else link.removeAttribute('aria-haspopup');
    link.classList.toggle('is-gone', info?.state === 'gone');
    link.classList.toggle('is-deleted', Boolean(info?.deleteAfter));
    link.classList.toggle('is-waiting', Boolean(info) && !info.local && info.state !== 'ready');
    if (text) link.title = text;
    else link.removeAttribute('title');
    const detail = text || describe(info, nameOf(link));
    if (detail) link.dataset.detail = detail;
    else delete link.dataset.detail;
  }

  function refresh(document, ids) {
    const changed = ids?.length ? new Set(ids) : null;
    for (const img of document.querySelectorAll('img[data-asset-id]'))
      if (!changed || changed.has(img.dataset.assetId)) applyImage(img, img.dataset.assetId);
    for (const link of document.querySelectorAll('a.asset-file[data-asset-id]'))
      if (!changed || changed.has(link.dataset.assetId)) applyFile(link, link.dataset.assetId);
  }

  function open(id, window) {
    window.open(new URL(`/assets/${id}`, window.location).href, '_blank', 'noopener');
  }

  function connect(next, document = root.document) {
    service = next;
    service.subscribe((ids) => refresh(document, ids));
    document.addEventListener('click', download);
  }

  root.VylkAssetView = Object.freeze({
    addedOn,
    caption,
    connect,
    decorate,
    describe,
    formatDate,
    hasMenu,
    nameOf,
    open,
    refresh,
    showLabel,
    showsName,
    status,
  });
})(typeof window !== 'undefined' ? window : globalThis);
