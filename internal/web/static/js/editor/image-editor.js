(function (root) {
  'use strict';

  const RATIOS = {free: null, '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9};
  // The stage draws at most this many pixels along the longest side.
  const STAGE_SIDE = 960;
  const KEY_STEP = 0.02;

  // Crops, turns, compresses and describes images: new ones before they are added, or one
  // already in the note. Saving an edit stores a new file and points this note at it; the
  // old file stays for other notes until nothing uses it.
  function create({
    document,
    window,
    assets,
    pipeline,
    prepareFile,
    applyEdit,
    removeImage,
    confirmLarge,
    openModal,
    closeModal,
    showToast,
  }) {
    const $ = (selector) => document.querySelector(selector);
    const {fitAspect, isWhole, move, pixels, resize} = root.VylkImageCrop;
    const links = root.VylkAssetLinks;
    const format = root.VylkAssets.formatBytes;
    // A GIF would lose its animation when drawn again.
    const editable = new Set(
      [...root.VylkImageCompress.IMAGE_TYPES].filter((type) => type !== 'image/gif'),
    );
    const modal = $('#image-edit-modal');
    const stage = $('#image-edit-stage');
    const box = $('#image-edit-crop');
    const shade = stage.querySelector('.image-edit-shade');
    const strip = $('#image-edit-strip');
    const altInput = $('#image-edit-alt');
    const saveButton = $('#image-edit-save');
    const radios = (name) => [...modal.querySelectorAll(`input[name="${name}"]`)];

    // What the dialog holds: new images to add, or the one stored image named by `from`.
    // An image's `quality` is null while it follows `session.quality`.
    let session = null;
    const current = () => session.items[session.index];
    const qualityOf = (item) => item.quality ?? session.quality;

    async function load(blob, name, alt) {
      const full = await window.createImageBitmap(blob);
      const {width, height} = full;
      // Only the stage draws it, so keep a copy at the stage's size: a phone photo decodes to 48 MB.
      const scale = Math.min(1, STAGE_SIDE / Math.max(width, height));
      let bitmap = full;
      if (scale < 1) {
        bitmap = await window.createImageBitmap(full, {
          resizeWidth: Math.max(1, Math.round(width * scale)),
          resizeHeight: Math.max(1, Math.round(height * scale)),
          resizeQuality: 'high',
        });
        full.close?.();
      }
      const item = {
        name,
        blob,
        alt,
        bitmap,
        width,
        height,
        turns: 0,
        ratio: 'free',
        quality: null,
        prepared: null,
        estimate: undefined,
        run: 0,
      };
      item.crop = fitAspect(null, ...turnedSize(item));
      return item;
    }

    function release(item) {
      item.run++;
      item.bitmap.close?.();
    }

    const turnedSize = (item) =>
      item.turns % 2 ? [item.height, item.width] : [item.width, item.height];
    const pixelsChanged = (item) =>
      item.turns % 4 !== 0 || !isWhole(item.crop, ...turnedSize(item));
    // Compressing makes a new file unless it already is one.
    const compresses = (item) => qualityOf(item) === 'compressed' && !session.from?.meta.compressed;

    function drawStage() {
      const item = current();
      const surface = pipeline.drawTurned(item.bitmap, {turns: item.turns});
      const canvas = stage.querySelector('canvas');
      canvas.width = surface.width;
      canvas.height = surface.height;
      canvas.getContext('2d').drawImage(surface, 0, 0);
      drawCrop();
    }

    function drawCrop() {
      const item = current();
      const [width, height] = turnedSize(item);
      const {x, y, w, h} = item.crop;
      for (const element of [box, shade])
        Object.assign(element.style, {
          left: `${(x / width) * 100}%`,
          top: `${(y / height) * 100}%`,
          width: `${(w / width) * 100}%`,
          height: `${(h / height) * 100}%`,
        });
      const area = pixels(item.crop, width, height);
      $('#image-edit-dimensions').textContent = `${area.w} × ${area.h} pixels`;
      renderState();
    }

    function renderState() {
      const item = current();
      const {from} = session;
      saveButton.disabled =
        Boolean(session.saving) ||
        Boolean(
          from && !(pixelsChanged(item) || compresses(item) || altInput.value.trim() !== from.alt),
        );
      const hint = $('#image-edit-compress-hint');
      if (from?.meta.compressed) hint.textContent = 'Already compressed.';
      else if (qualityOf(item) === 'original')
        hint.textContent = `Original quality, ${format(item.blob.size)}.`;
      else if (item.estimate === undefined) hint.textContent = 'Calculating size…';
      else if (item.estimate === null) hint.textContent = 'Already optimized.';
      else
        hint.textContent = `Saves ${format(item.blob.size - item.estimate)} (${format(item.blob.size)} to ${format(item.estimate)}).`;
    }

    async function edited(item) {
      const [width, height] = turnedSize(item);
      const blob = pixelsChanged(item)
        ? await pipeline.edit(item.blob, {
            turns: item.turns,
            crop: pixels(item.crop, width, height),
          })
        : item.blob;
      return new window.File([blob], item.name || 'image', {type: blob.type});
    }

    // The compressed file made for the size estimate, done or not, while it still shows these
    // pixels: every crop and turn makes a new crop.
    const prepared = (item) =>
      qualityOf(item) === 'compressed' && item.prepared?.crop === item.crop
        ? item.prepared.file
        : null;

    // What compressing would store, worked out for the image on show.
    async function estimateSaving(changed = false) {
      const item = current();
      if (changed) {
        item.run++;
        item.estimate = undefined;
      }
      if (!compresses(item) || item.estimate !== undefined) return renderState();
      const run = ++item.run;
      renderState();
      if (!prepared(item))
        item.prepared = {
          crop: item.crop,
          file: edited(item).then((file) => prepareFile(file, {compress: true})),
        };
      const file = await item.prepared.file;
      if (run !== item.run) return;
      item.estimate = file.compressed ? file.blob.size : null;
      if (session && current() === item) renderState();
    }

    // Shows the session: the strip and the quality for all when there are several images,
    // then the controls of the image on show.
    function show() {
      const {items, from} = session;
      const item = current();
      const several = items.length > 1;
      $('#image-edit-title').textContent = from
        ? 'Edit image'
        : several
          ? `Add ${items.length} images`
          : 'Add image';
      saveButton.textContent = from ? 'Save' : several ? `Insert ${items.length} images` : 'Insert';
      $('#image-edit-all').hidden = !several;
      for (const radio of radios('image-edit-all')) radio.checked = radio.value === session.quality;
      const name = $('#image-edit-name');
      name.hidden = !several;
      name.textContent = item.name;
      $('#image-edit-quality-all').hidden = !several;
      const quality = several && item.quality === null ? 'all' : qualityOf(item);
      for (const radio of radios('image-edit-quality')) {
        radio.checked = radio.value === quality;
        radio.disabled = Boolean(from?.meta.compressed) && radio.value !== 'compressed';
      }
      for (const radio of radios('image-edit-ratio')) radio.checked = radio.value === item.ratio;
      altInput.value = item.alt;
      renderStrip();
      drawStage();
      void estimateSaving();
    }

    function renderStrip() {
      const several = session.items.length > 1;
      strip.hidden = !several;
      const focused = strip.contains(document.activeElement);
      strip.replaceChildren(
        ...(several ? session.items : []).map((item, index) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.setAttribute('aria-label', item.name);
          if (index === session.index) button.setAttribute('aria-current', 'true');
          const thumb = document.createElement('canvas');
          thumb.className = 'thumb';
          const fit = Math.min(1, 96 / Math.max(item.bitmap.width, item.bitmap.height));
          thumb.width = Math.round(item.bitmap.width * fit);
          thumb.height = Math.round(item.bitmap.height * fit);
          thumb.getContext('2d').drawImage(item.bitmap, 0, 0, thumb.width, thumb.height);
          button.append(thumb);
          button.addEventListener('click', () => {
            session.index = index;
            show();
          });
          return button;
        }),
      );
      if (focused) strip.querySelector('[aria-current]')?.focus();
    }

    // `target` changes the image where it stands in its note.
    async function open(id, alt, target) {
      const info = assets.info(id);
      let item;
      try {
        const response = await window.fetch(`/assets/${id}`, {credentials: 'same-origin'});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let blob = await response.blob();
        if (!blob.type) blob = new window.Blob([blob], {type: info.meta.mime});
        item = await load(blob, info.meta.name, alt);
      } catch (_) {
        showToast('Could not open this image to edit.', 'warning');
        target.stop();
        return;
      }
      session = {
        from: {id, alt, target, meta: info.meta},
        quality: info.meta.compressed ? 'compressed' : 'original',
        items: [item],
        index: 0,
        done: target.stop,
      };
      show();
      openModal(modal);
    }

    // Adds files one at a time, stopping at the first that fails.
    async function store(entries) {
      const added = [];
      try {
        for (const {file, compress, alt, prepared} of entries) {
          const [link] = await assets.addFiles([file], {compress, prepared: await prepared});
          added.push(alt ? links.withCaption(link, alt) : link);
        }
        return {added};
      } catch (error) {
        return {added, error};
      }
    }

    function failed(error) {
      showToast(
        error instanceof root.VylkAssets.AssetError ? error.message : 'Could not add the file.',
        'warning',
      );
      if (!(error instanceof root.VylkAssets.AssetError)) console.error(error);
    }

    // Asks once about the large files among those added without the image editor. Adding stops
    // at the first file over the server's limit, so only those before it count.
    async function allowed(entries) {
      const limit = assets.limit();
      const over = limit ? entries.findIndex(({file}) => file.size > limit) : -1;
      const large = entries
        .slice(0, over < 0 ? undefined : over)
        .filter(({file}) => file.size > root.VylkAssets.LARGE_ADD_BYTES);
      return (
        !large.length ||
        confirmLarge(large.map(({file}) => ({name: file.name || 'file', size: file.size})))
      );
    }

    // Adds files to the note, in the order given: images open here to be edited first, and
    // other files, GIFs and images the browser cannot draw are added as they are. `insert`
    // gets the links, and `done` is called once no more will come.
    async function add(files, {compress, insert, done = () => {}}) {
      const queue = [];
      for (const file of files) {
        try {
          if (!editable.has(String(file.type).toLowerCase())) throw new Error('not editable');
          queue.push({item: await load(file, file.name || 'image', '')});
        } catch (_) {
          queue.push({file, compress});
        }
      }
      const items = queue.flatMap(({item}) => item || []);
      // Refusing adds nothing, the files that are not large included.
      if (!(await allowed(queue.filter(({file}) => file)))) {
        items.forEach(release);
        return done();
      }
      if (!items.length) return addPlain(queue, insert, done);
      session = {
        from: null,
        quality: compress ? 'compressed' : 'original',
        items,
        queue,
        index: 0,
        insert,
        done,
      };
      show();
      openModal(modal);
      saveButton.focus();
    }

    async function addPlain(entries, insert, done) {
      const {added, error} = await store(entries);
      if (added.length) insert(added);
      done();
      if (error) failed(error);
    }

    // Closing without the images still adds the files picked with them.
    function close() {
      const {items = [], queue = [], insert, done} = session || {};
      items.forEach(release);
      session = null;
      closeModal(modal);
      const rest = queue.filter(({file}) => file);
      if (rest.length) void addPlain(rest, insert, done);
      else done?.();
    }

    async function save() {
      session.saving = true;
      renderState();
      const {from} = session;
      const item = current();
      const alt = altInput.value.trim();
      try {
        let to = from.id;
        if (pixelsChanged(item) || compresses(item)) {
          const ready = prepared(item);
          const [markdown] = await assets.addFiles([ready ? item.blob : await edited(item)], {
            compress: qualityOf(item) === 'compressed',
            prepared: await ready,
          });
          to = links.assetIDsIn(markdown)[0];
        }
        await applyEdit({from: from.id, target: from.target, to, alt});
        close();
      } catch (error) {
        session.saving = false;
        renderState();
        showToast(
          error instanceof root.VylkAssets.AssetError ? error.message : 'Could not save the image.',
          'warning',
        );
      }
    }

    // Inserts everything. When one fails, those before it are inserted and the images after
    // it stay.
    async function insertAll() {
      session.saving = true;
      renderState();
      const {items, queue} = session;
      const entries = [];
      for (const {item, ...plain} of queue) {
        if (!item) {
          entries.push(plain);
          continue;
        }
        const ready = prepared(item);
        entries.push({
          file: ready ? item.blob : await edited(item),
          compress: qualityOf(item) === 'compressed',
          alt: item.alt.trim(),
          prepared: ready,
        });
      }
      const {added, error} = await store(entries);
      if (added.length) session.insert(added);
      for (const {item} of queue.splice(0, added.length))
        if (item) release(items.splice(items.indexOf(item), 1)[0]);
      if (!error) return close();
      failed(error);
      if (queue[0].file) queue.shift();
      if (!items.length) return close();
      session.index = 0;
      session.saving = false;
      show();
    }

    // Removing a stored image takes it out of the note; a new one is left out.
    function removeCurrent() {
      const {from} = session;
      if (from) {
        removeImage(from.target);
        return close();
      }
      const [removed] = session.items.splice(session.index, 1);
      session.queue = session.queue.filter(({item}) => item !== removed);
      release(removed);
      if (!session.items.length) return close();
      session.index = Math.min(session.index, session.items.length - 1);
      show();
    }

    // Dragging the box moves it; dragging a corner or an edge resizes it.
    let drag = null;
    let drawing = 0;
    box.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      box.setPointerCapture?.(event.pointerId);
      drag = {
        handle: event.target.dataset.handle || null,
        x: event.clientX,
        y: event.clientY,
        crop: current().crop,
      };
    });
    box.addEventListener('pointermove', (event) => {
      if (!drag) return;
      const item = current();
      const [width, height] = turnedSize(item);
      const bounds = stage.querySelector('canvas').getBoundingClientRect();
      const scale = width / bounds.width;
      item.crop = drag.handle
        ? resize(
            drag.crop,
            drag.handle,
            (event.clientX - bounds.left) * scale,
            (event.clientY - bounds.top) * scale,
            RATIOS[item.ratio],
            width,
            height,
          )
        : move(
            drag.crop,
            (event.clientX - drag.x) * scale,
            (event.clientY - drag.y) * scale,
            width,
            height,
          );
      // A mouse can report several moves before the screen is drawn again.
      drawing ||= window.requestAnimationFrame(() => {
        drawing = 0;
        if (session) drawCrop();
      });
    });
    const endDrag = () => {
      if (!drag) return;
      drag = null;
      window.cancelAnimationFrame(drawing);
      drawing = 0;
      drawCrop();
      void estimateSaving(true);
    };
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);

    // Arrow keys move the box; with Shift they resize it from its far corner.
    box.addEventListener('keydown', (event) => {
      const step = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[
        event.key
      ];
      if (!step) return;
      event.preventDefault();
      const item = current();
      const [width, height] = turnedSize(item);
      const [dx, dy] = [step[0] * width * KEY_STEP, step[1] * height * KEY_STEP];
      const {x, y, w, h} = item.crop;
      item.crop = event.shiftKey
        ? resize(item.crop, 'se', x + w + dx, y + h + dy, RATIOS[item.ratio], width, height)
        : move(item.crop, dx, dy, width, height);
      drawCrop();
      void estimateSaving(true);
    });

    for (const radio of radios('image-edit-ratio'))
      radio.addEventListener('change', () => {
        const item = current();
        item.ratio = radio.value;
        item.crop = fitAspect(RATIOS[item.ratio], ...turnedSize(item));
        drawCrop();
        void estimateSaving(true);
      });
    $('#image-edit-rotate').addEventListener('click', () => {
      const item = current();
      item.turns = (item.turns + 1) % 4;
      item.crop = fitAspect(RATIOS[item.ratio], ...turnedSize(item));
      drawStage();
      void estimateSaving(true);
    });
    for (const radio of radios('image-edit-all'))
      radio.addEventListener('change', () => {
        session.quality = radio.value;
        show();
      });
    for (const radio of radios('image-edit-quality'))
      radio.addEventListener('change', () => {
        current().quality = radio.value === 'all' ? null : radio.value;
        void estimateSaving();
      });
    altInput.addEventListener('input', () => {
      current().alt = altInput.value;
      renderState();
    });
    saveButton.addEventListener('click', () => void (session.from ? save() : insertAll()));
    altInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) saveButton.click();
    });
    $('#image-edit-remove').addEventListener('click', removeCurrent);
    for (const selector of ['#image-edit-close', '#image-edit-cancel'])
      $(selector).addEventListener('click', close);

    return {add, close, edits: (info) => editable.has(info?.meta?.mime), open};
  }

  root.VylkImageEditor = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
