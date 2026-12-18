(function (global) {
  'use strict';

  function snapshot(preview, entries, sourceStart, sourceScope) {
    const boxes = [];
    const origin = preview.getBoundingClientRect();
    let ordered = true;
    const source = entries.find(
      (entry) => entry.start === sourceStart && entry.scope === sourceScope,
    );
    if (!source) return null;
    for (const entry of entries) {
      const visual = entry.card || entry.visualElement || entry.element;
      if (
        !visual?.isConnected ||
        entry === source ||
        !entry.element?.isConnected ||
        (source.start < entry.end && entry.start < source.end)
      )
        continue;
      // An entry may measure itself, such as a list item without its nested list.
      const rect = entry.rect?.() || visual.getBoundingClientRect();
      if (!rect.height) continue;
      if (rect.top < boxes.at(-1)?.rect.bottom) ordered = false;
      boxes.push({entry, rect});
    }
    return {
      boxes,
      ordered,
      top: origin.top - preview.scrollTop,
      left: origin.left - (preview.scrollLeft || 0),
    };
  }

  function target(preview, entries, clientX, clientY, sourceStart, sourceScope, geometry) {
    const previewRect = preview.getBoundingClientRect();
    if (
      clientX < previewRect.left ||
      clientX > previewRect.right ||
      clientY < previewRect.top ||
      clientY > previewRect.bottom
    )
      return null;
    const cached = geometry || snapshot(preview, entries, sourceStart, sourceScope);
    if (!cached) return null;
    const {boxes, ordered} = cached;
    clientY += cached.top - previewRect.top + preview.scrollTop;
    clientX += cached.left - previewRect.left + (preview.scrollLeft || 0);
    let best = null;
    function consider(index) {
      const {entry, rect} = boxes[index];
      const verticalDistance =
        clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
      if (ordered && best && verticalDistance * 1000 > best.score) return false;
      const horizontalDistance =
        clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
      const score = verticalDistance * 1000 + horizontalDistance;
      if (!best || score < best.score || (score === best.score && index < best.index))
        best = {entry, rect, score, index};
      return true;
    }
    // Nested and overlapping cards retain the original source-order tie break.
    let low = 0,
      high = boxes.length;
    while (ordered && low < high) {
      const mid = (low + high) >> 1;
      if (boxes[mid].rect.bottom < clientY) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < boxes.length; i++) if (!consider(i)) break;
    for (let i = low - 1; i >= 0; i--) if (!consider(i)) break;
    if (!best) return null;
    const placement = clientY < best.rect.top + best.rect.height / 2 ? 'before' : 'after';
    return {
      element: best.entry.element,
      // A drop after an item lands below its nested items, so the line is drawn there.
      dropElement: (placement === 'after' && best.entry.afterElement) || best.entry.element,
      start: best.entry.start,
      scope: best.entry.scope,
      placement,
    };
  }

  function capture(parent, excludedElement) {
    if (!parent || parent.childElementCount > 200) return new Map();
    return new Map(
      [...parent.children]
        .filter(
          (element) =>
            element !== excludedElement && !element.classList.contains('preview-drag-placeholder'),
        )
        .map((element) => [element, element.getBoundingClientRect()]),
    );
  }

  function animate(window, before) {
    if (window.VylkMotion.reduced(window.document, window)) return;
    for (const [element, first] of before) {
      if (!element.isConnected || typeof element.animate !== 'function') continue;
      element
        .getAnimations?.()
        .filter((animation) => animation.id === 'preview-reflow')
        .forEach((animation) => animation.cancel());
      const last = element.getBoundingClientRect();
      const deltaX = first.left - last.left;
      const deltaY = first.top - last.top;
      if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) continue;
      const animation = element.animate(
        [{transform: `translate3d(${deltaX}px,${deltaY}px,0)`}, {transform: 'translate3d(0,0,0)'}],
        {duration: 180, easing: 'cubic-bezier(.16,1,.3,1)'},
      );
      animation.id = 'preview-reflow';
    }
  }

  function placeholder(document, drag, parent) {
    const tagName = ['UL', 'OL'].includes(parent?.tagName) ? 'li' : 'div';
    if (drag.placeholder?.tagName === tagName.toUpperCase()) return drag.placeholder;
    drag.placeholder?.remove();
    const element = document.createElement(tagName);
    element.className = 'preview-drag-placeholder';
    element.setAttribute('aria-hidden', 'true');
    element.style.width = `${drag.placeholderWidth}px`;
    element.style.height = `${drag.placeholderHeight}px`;
    drag.placeholder = element;
    return element;
  }

  function autoScrollDelta(preview, clientY, elapsedMilliseconds = 16.67) {
    const rect = preview.getBoundingClientRect();
    const edgeSize = Math.min(72, Math.max(44, rect.height * 0.18));
    let intensity = 0;
    if (clientY < rect.top + edgeSize)
      intensity = -Math.min(1, (rect.top + edgeSize - clientY) / edgeSize);
    else if (clientY > rect.bottom - edgeSize)
      intensity = Math.min(1, (clientY - (rect.bottom - edgeSize)) / edgeSize);
    const maxScrollTop = Math.max(0, preview.scrollHeight - preview.clientHeight);
    if (
      !intensity ||
      (intensity < 0 && preview.scrollTop <= 0) ||
      (intensity > 0 && preview.scrollTop >= maxScrollTop - 1)
    )
      return 0;
    return (
      Math.sign(intensity) *
      Math.max(1, 0.75 * Math.min(32, elapsedMilliseconds) * intensity * intensity)
    );
  }

  global.VylkPreviewDragLayout = {animate, autoScrollDelta, capture, placeholder, snapshot, target};
})(typeof window !== 'undefined' ? window : globalThis);
