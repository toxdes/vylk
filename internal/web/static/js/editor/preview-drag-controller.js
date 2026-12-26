(function (global) {
  'use strict';

  // One pointer-drag implementation serves the interactive preview and the Rich
  // editor. The caller supplies the entries, the scroll surface and how a handle
  // maps to an entry; the preview keeps its ghost copy and placeholder, while the
  // Rich view lifts the source block and draws a drop line on the target.
  function create({
    applySource,
    autoScroll = null,
    captureElement = null,
    decoration = null,
    document,
    dropAttribute = 'previewDrop',
    draggingClass = 'preview-dragging',
    entryFromHandle = null,
    getEntries,
    getSource,
    getRevision = getSource,
    ghost = true,
    ghostHost = null,
    handleRoot = null,
    handleSelector = '.preview-drag-handle',
    // Handles only a mouse or pen drags, so a touch there still scrolls, taps and long-presses.
    mouseHandleSelector = null,
    interactive,
    isActive,
    isCurrent,
    layout,
    onDrop,
    onTap = null,
    placeholder = true,
    portalClass = 'preview preview-drag-portal interactive-preview-active',
    preview,
    setLocked,
    surface = null,
    window,
  }) {
    let activeDrag = null;
    const listeners = new window.AbortController();
    const {signal} = listeners;
    const invalidate = () => {
      if (activeDrag) activeDrag.geometry = null;
    };
    window.addEventListener('resize', invalidate, {signal});
    const root = handleRoot || preview;
    const scrollSurface = surface || preview;
    const capture = captureElement || root;

    function dragTarget(drag) {
      if (drag.revision !== getRevision()) return null;
      // A moving preview placeholder can animate its neighbours. Measure those
      // live, and cache stable Rich geometry relative to the scroll surface.
      if (!placeholder && !drag.geometry)
        drag.geometry = layout.snapshot(scrollSurface, getEntries(), drag.sourceStart, drag.scope);
      return layout.target(
        scrollSurface,
        drag.geometry ? null : getEntries(),
        drag.x,
        drag.y,
        drag.sourceStart,
        drag.scope,
        drag.geometry,
      );
    }

    function render(frameTime = window.performance.now()) {
      const drag = activeDrag;
      if (!drag) return;
      drag.frame = null;
      if (!drag.armed) return;
      if (drag.ghost)
        drag.ghost.style.transform = `translate3d(${drag.x - drag.startX}px,${drag.y - drag.startY}px,0)`;
      if (!drag.hasMoved) return;
      const surfaceRect = scrollSurface.getBoundingClientRect();
      const outside =
        drag.x < surfaceRect.left ||
        drag.x > surfaceRect.right ||
        drag.y < surfaceRect.top ||
        drag.y > surfaceRect.bottom;
      document.documentElement.classList.toggle('preview-drag-outside', outside);
      const elapsed = drag.lastFrameAt ? frameTime - drag.lastFrameAt : 16.67;
      drag.lastFrameAt = frameTime;
      const scrollDelta = outside
        ? 0
        : autoScroll
          ? autoScroll(scrollSurface, drag.y, elapsed)
          : layout.autoScrollDelta(scrollSurface, drag.y, elapsed);
      const previousScrollTop = scrollSurface.scrollTop;
      if (scrollDelta) scrollSurface.scrollTop += scrollDelta;
      const didScroll = Math.abs(scrollSurface.scrollTop - previousScrollTop) > 0.1;
      const nextTarget = dragTarget(drag);
      const previous = drag.target;
      if (
        previous?.element !== nextTarget?.element ||
        previous?.placement !== nextTarget?.placement
      ) {
        if (previous) delete previous.dropElement.dataset[dropAttribute];
        if (nextTarget) nextTarget.dropElement.dataset[dropAttribute] = nextTarget.placement;
        drag.target = nextTarget;
        if (nextTarget && placeholder) {
          const parent = nextTarget.element.parentNode;
          const slot = layout.placeholder(document, drag, parent);
          const insertionPoint =
            nextTarget.placement === 'before' ? nextTarget.element : nextTarget.element.nextSibling;
          if (insertionPoint !== slot) {
            const before = layout.capture(parent, drag.sourceElement);
            parent.insertBefore(slot, insertionPoint);
            layout.animate(window, before);
          }
        }
      }
      if (didScroll && drag.frame === null) drag.frame = window.requestAnimationFrame(render);
    }

    function cancel({animateReturn = true, restoreSource = true} = {}) {
      const drag = activeDrag;
      if (!drag) return;
      if (drag.holdTimer !== null) window.clearTimeout(drag.holdTimer);
      drag.observer?.disconnect();
      if (drag.frame !== null) window.cancelAnimationFrame(drag.frame);
      drag.pendingElement?.classList.remove('is-drag-pending');
      const returnLayout =
        drag.armed && animateReturn
          ? layout.capture(drag.placeholder?.parentNode, drag.sourceElement)
          : null;
      if (drag.armed) {
        for (const element of drag.dimmed || []) element.classList.remove(draggingClass);
        if (drag.sourceElement && restoreSource && placeholder)
          drag.sourceElement.style.display = drag.sourceDisplay;
      }
      if (drag.target?.dropElement) delete drag.target.dropElement.dataset[dropAttribute];
      drag.placeholder?.remove();
      if (returnLayout) layout.animate(window, returnLayout);
      drag.portal?.remove();
      drag.ghost?.remove();
      document.documentElement.classList.remove('preview-drag-active', 'preview-drag-outside');
      activeDrag = null;
      if (drag.armed) setLocked(false);
    }

    // One element copies itself; several go into a copy of their shared list
    // or a plain box, sized to cover them all.
    function ghostCopy(drag, parts, visualRect) {
      const entry = drag.entry;
      let element;
      let rect = visualRect;
      if (parts.length === 1 && !entry.shell) {
        element = parts[0].cloneNode(true);
        element.style.height = `${rect.height}px`;
      } else {
        const rects = parts.map((part) => part.getBoundingClientRect());
        const shell = entry.shell?.getBoundingClientRect();
        const top = Math.min(...rects.map((part) => part.top));
        const bottom = Math.max(...rects.map((part) => part.bottom));
        const left = shell?.left ?? Math.min(...rects.map((part) => part.left));
        const right = shell?.right ?? Math.max(...rects.map((part) => part.right));
        rect = {left, top, width: right - left, height: bottom - top};
        element = entry.shell ? entry.shell.cloneNode(false) : document.createElement('div');
        element.removeAttribute('id');
        for (const part of parts) element.append(part.cloneNode(true));
      }
      element.removeAttribute('data-interactive-start');
      element.removeAttribute('data-interactive-scope');
      element.classList.remove(draggingClass);
      for (const copy of element.querySelectorAll(`.${draggingClass}`))
        copy.classList.remove(draggingClass);
      element.classList.add('preview-drag-ghost');
      element.style.width = `${rect.width}px`;
      drag.ghostRect = rect;
      return element;
    }

    function arm(drag = activeDrag) {
      if (!drag || drag !== activeDrag || drag.armed) return false;
      if (!isCurrent() || !drag.sourceElement?.isConnected || !drag.visualElement?.isConnected) {
        cancel({animateReturn: false});
        return false;
      }
      if (drag.holdTimer !== null) window.clearTimeout(drag.holdTimer);
      drag.holdTimer = null;
      drag.pendingElement?.classList.remove('is-drag-pending');
      drag.armed = true;
      drag.revision = getRevision();
      if (!placeholder && window.ResizeObserver) {
        drag.observer = new window.ResizeObserver(invalidate);
        drag.observer.observe(scrollSurface);
      }
      window.getSelection()?.removeAllRanges();
      try {
        capture.setPointerCapture?.(drag.pointerID);
      } catch {
        // The pointer may have been cancelled between the hold timer and this frame.
      }
      const sourceRect = drag.sourceElement.getBoundingClientRect();
      const visualRect = drag.visualElement.getBoundingClientRect();
      drag.sourceDisplay = drag.sourceElement.style.display;
      drag.placeholderWidth = sourceRect.width;
      drag.placeholderHeight = sourceRect.height;
      drag.placeholder = null;
      if (placeholder) {
        drag.placeholder = layout.placeholder(document, drag, drag.sourceElement.parentNode);
        drag.sourceElement.style.display = 'none';
        drag.sourceElement.before(drag.placeholder);
      }
      // An entry may span several elements, such as a list item and its nested
      // items; all of them dim, and the ghost copies them together.
      const parts = drag.entry.dragElements?.length
        ? drag.entry.dragElements
        : [drag.visualElement];
      drag.dimmed = [...new Set([drag.sourceElement, drag.visualElement, ...parts])];
      if (ghost) {
        const ghostElement = ghostCopy(drag, parts, visualRect);
        drag.ghost = ghostElement;
        const portal = document.createElement('div');
        portal.className = portalClass;
        portal.setAttribute('aria-hidden', 'true');
        portal.append(ghostElement);
        drag.portal = portal;
        (ghostHost || document.body).append(portal);
        const portalRect = portal.getBoundingClientRect();
        ghostElement.style.left = `${drag.ghostRect.left - portalRect.left}px`;
        ghostElement.style.top = `${drag.ghostRect.top - portalRect.top}px`;
      }
      setLocked(true);
      for (const element of drag.dimmed) element.classList.add(draggingClass);
      document.documentElement.classList.add('preview-drag-active');
      if (drag.frame === null) drag.frame = window.requestAnimationFrame(render);
      return true;
    }

    root.addEventListener(
      'pointerdown',
      (event) => {
        if (!isActive() || !isCurrent() || event.button !== 0 || event.isPrimary === false) return;
        const handle =
          event.target.closest?.(handleSelector) ||
          (event.pointerType !== 'touch' &&
            mouseHandleSelector &&
            event.target.closest?.(mouseHandleSelector));
        if (!handle) return;
        let entry = null;
        if (entryFromHandle) {
          entry = entryFromHandle(handle, event);
        } else {
          const item = event.target.closest(
            '#preview > [data-interactive-start], #preview li[data-interactive-start]',
          );
          if (
            !item ||
            (event.target.closest?.('a,input,button,select,textarea') &&
              !event.target.closest?.(handleSelector))
          )
            return;
          entry = decoration?.entryForElement(item) || null;
        }
        if (!entry) return;
        if (activeDrag) cancel({animateReturn: false});
        const pointerType = event.pointerType || 'mouse';
        const pendingElement = entry.card || entry.visualElement || entry.element;
        const drag = {
          pointerID: event.pointerId,
          pointerType,
          entry,
          sourceStart: entry.start,
          scope: entry.scope,
          sourceElement: entry.element,
          visualElement: entry.visualElement || entry.element,
          pendingElement,
          startX: event.clientX,
          startY: event.clientY,
          x: event.clientX,
          y: event.clientY,
          hasMoved: false,
          armed: false,
          holdTimer: null,
          frame: null,
          lastFrameAt: null,
          target: null,
        };
        activeDrag = drag;
        if (pointerType === 'touch') {
          event.preventDefault();
          pendingElement.classList.add('is-drag-pending');
          try {
            capture.setPointerCapture?.(event.pointerId);
          } catch {
            // Synthetic and already-cancelled pointers cannot be captured.
          }
          drag.holdTimer = window.setTimeout(() => arm(drag), 220);
        }
      },
      {signal},
    );

    root.addEventListener(
      'touchstart',
      (event) => {
        if (event.target.closest?.(handleSelector)) event.preventDefault();
      },
      {passive: false, signal},
    );
    for (const type of ['selectstart', 'contextmenu', 'dragstart']) {
      root.addEventListener(
        type,
        (event) => {
          const mouseHandle =
            type !== 'contextmenu' &&
            mouseHandleSelector &&
            event.target.closest?.(mouseHandleSelector);
          if (event.target.closest?.(handleSelector) || mouseHandle) event.preventDefault();
        },
        {signal},
      );
    }
    document.addEventListener(
      'pointermove',
      (event) => {
        const drag = activeDrag;
        if (!drag || drag.pointerID !== event.pointerId) return;
        if (drag.pointerType === 'touch') event.preventDefault();
        drag.x = event.clientX;
        drag.y = event.clientY;
        const moved = Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 6;
        if (moved) drag.hasMoved = true;
        if (!drag.armed) {
          // A touch drag starts with a still hold; a finger that travels first is swiping.
          if (drag.pointerType === 'touch') {
            if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 10)
              cancel({animateReturn: false});
            return;
          }
          if (!moved) return;
          event.preventDefault();
          if (!arm(drag)) return;
        }
        if (drag.frame === null) drag.frame = window.requestAnimationFrame(render);
      },
      {signal},
    );

    // The preview re-renders asynchronously and patches blocks in their previous DOM order, so
    // the dragged element stays hidden in place while a static copy fills the drop slot. The
    // swap back happens when the render's mutations land, before the next paint.
    function settleUntilRender(drag) {
      const standIn = drag.sourceElement.cloneNode(true);
      standIn.classList.remove(draggingClass);
      standIn.style.display = drag.sourceDisplay;
      standIn.setAttribute('aria-hidden', 'true');
      drag.placeholder.replaceWith(standIn);
      drag.placeholder = null;
      const settle = () => {
        signal.removeEventListener('abort', settle);
        observer.disconnect();
        window.clearTimeout(timer);
        standIn.remove();
        drag.sourceElement.style.display = drag.sourceDisplay;
      };
      signal.addEventListener('abort', settle, {once: true});
      const observer = new window.MutationObserver(settle);
      observer.observe(scrollSurface, {childList: true, subtree: true, characterData: true});
      // Settles anyway if no render follows, such as when the preview is hidden.
      const timer = window.setTimeout(settle, 1000);
    }

    function finish(event) {
      const drag = activeDrag;
      if (!drag || drag.pointerID !== event.pointerId) return;
      if (event.type === 'pointerup' && !drag.armed && !drag.hasMoved) {
        const entry = drag.entry;
        cancel({animateReturn: false});
        onTap?.(entry, event);
        if (capture.hasPointerCapture?.(event.pointerId))
          capture.releasePointerCapture(event.pointerId);
        return;
      }
      if (event.type === 'pointerup' && drag.armed && drag.target && !placeholder) {
        drag.geometry = null;
        drag.target = dragTarget(drag);
      }
      if (event.type === 'pointerup' && drag.armed && drag.target) {
        if (!isCurrent()) {
          cancel({animateReturn: false});
          onDrop?.();
          if (capture.hasPointerCapture?.(event.pointerId))
            capture.releasePointerCapture(event.pointerId);
          return;
        }
        const source = getSource();
        const change = interactive.moveMarkdownUnit(
          source,
          getEntries(),
          drag.sourceStart,
          drag.scope,
          drag.target.start,
          drag.target.scope,
          drag.target.placement,
        );
        const settles = Boolean(placeholder && change && drag.placeholder?.isConnected);
        if (settles) settleUntilRender(drag);
        cancel({animateReturn: false, restoreSource: !settles});
        onDrop?.(drag);
        if (capture.hasPointerCapture?.(event.pointerId))
          capture.releasePointerCapture(event.pointerId);
        if (change) {
          applySource(change.source, {
            start: change.start,
            removed: source.slice(change.start, change.end),
            inserted: change.inserted,
            caret: change.destination,
            entry: drag.entry,
          });
        }
        return;
      }
      const wasArmed = drag.armed;
      cancel();
      if (wasArmed) onDrop?.();
      if (capture.hasPointerCapture?.(event.pointerId))
        capture.releasePointerCapture(event.pointerId);
    }

    document.addEventListener('pointerup', finish, {signal});
    document.addEventListener('pointercancel', finish, {signal});
    capture.addEventListener(
      'lostpointercapture',
      (event) => {
        if (activeDrag?.pointerID === event.pointerId) cancel();
      },
      {signal},
    );
    window.addEventListener('blur', () => cancel(), {signal});

    return {
      destroy() {
        cancel({animateReturn: false});
        listeners.abort();
      },
      active: () => activeDrag,
      cancel,
      isDraggingEntry: (entry) =>
        activeDrag?.sourceStart === entry.start && activeDrag?.scope === entry.scope,
    };
  }

  global.VylkPreviewDragController = {create};
})(typeof window !== 'undefined' ? window : globalThis);
