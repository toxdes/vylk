(function (global) {
  'use strict';

  const inline = global.VylkZenInline;
  const navigation = global.VylkZenNavigation;
  const {unitRange} = global.VylkZenUnits;

  // The rendered images in a line, with their Markdown's offsets in the document.
  function lineImages(editor, index) {
    const element = editor.lines[index]?.element;
    if (!element) return [];
    const base = editor.offsets.prefix(index);
    return [...element.querySelectorAll('.zen-image')].map((frame) => ({
      frame,
      line: index,
      start: base + Number(frame.dataset.zenStart),
      end: base + Number(frame.dataset.zenEnd),
      body: base + Number(frame.dataset.zenBody),
      // A file within text, which has a caret on both sides.
      chip: frame.classList.contains('is-chip'),
    }));
  }

  // The image that is the whole of a line, which removes like a block.
  function soleImage(editor, index) {
    const images = lineImages(editor, index);
    if (images.length !== 1) return null;
    const base = editor.offsets.prefix(index);
    const {text} = editor.lines[index];
    const [image] = images;
    const alone = !text.slice(0, image.start - base).trim() && !text.slice(image.end - base).trim();
    return alone ? image : null;
  }

  // Pictures and files in the text: selecting them, their captions, and the caret beside them.
  class Pictures {
    isPicture(index) {
      return Boolean(soleImage(this, index));
    }

    // An image selects like a block, so Delete or Backspace removes it. An image
    // inside text removes alone; one that is its whole line removes the line.
    selectImage(frame) {
      const line = this.lineAt(frame);
      const image = line && lineImages(this, line.index).find((entry) => entry.frame === frame);
      if (!image) return false;
      const whole = soleImage(this, line.index)?.frame === frame;
      const range = whole ? unitRange(this, {first: line.index, last: line.index}) : image;
      const label = frame.classList.contains('zen-file') ? 'File' : 'Image';
      this.clearNodeSelection();
      this.nodeSelection = {
        first: line.index,
        last: line.index,
        start: range.start,
        end: range.end,
        inline: !whole,
        image,
        label,
        elements: [frame],
      };
      frame.classList.add('is-node-selected');
      const place = frame.nextElementSibling;
      if (!place.closest('.zen-table-cell')) {
        this.lastSelection = {start: image.body, end: image.body, direction: 'forward'};
        global.getSelection?.()?.collapse(place.firstChild, 1);
      }
      this.announce(`${label} selected`);
      return true;
    }

    // Selects the whole caption that was pressed, without its image.
    selectCaption(target) {
      const caption = target.closest?.('.zen-md-image-alt');
      if (!caption) return false;
      this.clearNodeSelection();
      global.getSelection?.()?.selectAllChildren(caption);
      return true;
    }

    captionImage(frame, caption) {
      this.rewriteObject(frame, (raw, inTable) =>
        global.VylkAssetLinks.withCaption(raw, caption, inTable),
      );
    }

    // Where the Markdown of a picture or a file is, by its frame, or of a link.
    objectPlace(element) {
      const line = this.lineAt(element);
      const place =
        line &&
        (element.matches('.zen-image')
          ? lineImages(this, line.index).find((entry) => entry.frame === element)
          : this.linkPlace(line, element));
      if (!place) return null;
      return {start: place.start, end: place.end, inTable: line.block.type === 'table'};
    }

    rewriteObject(element, change) {
      const place = this.objectPlace(element);
      if (!place) return;
      const next = change(this.textBetween(place.start, place.end), place.inTable);
      this.replaceRange(place.start, place.end, next, {inputType: 'insertReplacementText'});
      this.setSelection(place.start);
    }

    // Where the block of a whole-line image starts, so dragging the image moves it. An image
    // sharing its line or block with other text doesn't drag.
    imageBlockStart(frame) {
      const line = this.lineAt(frame);
      if (!line || soleImage(this, line.index)?.frame !== frame) return null;
      const unit = this.blockUnitAt(line.index);
      return unit?.first === line.index && unit.last === line.index
        ? this.offsets.prefix(line.index)
        : null;
    }

    // The image right beside the caret.
    imageBeside(offset, direction) {
      const {line} = this.visibleLocation(offset);
      const edge = direction < 0 ? 'body' : 'start';
      return lineImages(this, line).find((image) => image[edge] === offset) || null;
    }

    // The image that is the whole of the nearest non-blank line on one side.
    imageLineBeside(index, direction) {
      let probe = index + direction;
      while (this.lines[probe]?.block.type === 'blank') probe += direction;
      return probe >= 0 && probe < this.lines.length ? soleImage(this, probe) : null;
    }

    // The image right above or below the caret's row, in its line or the next one.
    // It stands on a row of its own, where Up and Down stop.
    imageAcross(index, direction) {
      const images = [index, index + direction].flatMap((line) =>
        lineImages(this, line)
          .filter(({chip}) => !chip)
          .toSorted((a, b) => (a.start - b.start) * direction),
      );
      const caret = images.length && this.caretRect();
      if (!caret) return null;
      return images.find(({frame}) => {
        const {top, bottom} = frame.getBoundingClientRect();
        const gap = direction < 0 ? caret.top - bottom : top - caret.bottom;
        return Math.abs(gap) < caret.height;
      });
    }

    // An image at the start of a line, which arrow keys stop on.
    leadingImage(index) {
      const [image] = lineImages(this, index);
      return image &&
        !image.chip &&
        !this.lines[index].text.slice(0, image.start - this.offsets.prefix(index)).trim()
        ? image
        : null;
    }

    // No caret can show at a picture, so a caret there goes to the text after it, or
    // else selects the picture. Opening a note selects nothing until the person does
    // something.
    syncPicture() {
      const selection = global.getSelection?.();
      if (!this.element.contains(selection?.focusNode)) return;
      const {closest} = inline;
      // Firefox puts a click beside a picture into its frame, or between the line's elements.
      const node = selection.focusNode.childNodes[selection.focusOffset] || selection.focusNode;
      const selected = this.nodeSelection?.image;
      const place = closest(node, '.zen-image-place, .zen-file-place');
      const beside = place?.previousElementSibling;
      const frame =
        selection.isCollapsed &&
        !closest(node, '.zen-table-cell') &&
        (closest(node, '.zen-image') ||
          // The caret right after a file within text shows there.
          (place?.matches('.zen-image-place') || beside === selected?.frame ? beside : null));
      if (selected?.frame === frame || (!selected && !frame)) return;
      if (!frame) return this.clearNodeSelection();
      if (this.untouched) return;
      const image = lineImages(this, this.lineAt(frame).index).find((it) => it.frame === frame);
      if (!navigation.stepOffPicture(this, image, 1)) this.selectImage(frame);
    }
  }

  global.VylkZenEditor.add(Pictures);
})(typeof window !== 'undefined' ? window : globalThis);
