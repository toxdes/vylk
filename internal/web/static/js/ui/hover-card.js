(function (root) {
  'use strict';

  // A small panel about the thing the pointer rests on, or that the keyboard has reached. The
  // pointer can move into it, so it may hold links and buttons. Touch has no hover: whoever
  // creates a card gives touch its own way to the same content.
  const OPEN_DELAY = 350;
  // Long enough to cross the gap, or another target, on the way to the card.
  const LEAVE_DELAY = 200;

  // `find(element)` returns the target the element belongs to, or null. `draw(target)` returns
  // what the card shows, as an element or a promise of one; null shows no card.
  function create({document, window, label, find, draw, place}) {
    const card = document.createElement('div');
    card.id = 'hover-card';
    card.className = 'popover hover-card';
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', label);
    card.hidden = true;
    document.body.append(card);

    // The target of the card that is open, and of the one about to open.
    let shown = null;
    // Where the keyboard returns to when the page has drawn the target again.
    let home = null;
    let next = null;
    let rect = null;
    let timer = null;
    let last = {x: null, y: null, element: null};
    // After a press or Escape the target stays quiet until the pointer has left it.
    let quiet = false;
    // The target whose card stays open, with its place, until its owner lets go of it. Pointing
    // at another target shows that one's card meanwhile.
    let pinned = null;

    function cancel() {
      window.clearTimeout(timer);
      timer = null;
      next = null;
    }

    function hide() {
      cancel();
      if (!shown) return;
      if (shown.getAttribute('aria-describedby') === card.id)
        shown.removeAttribute('aria-describedby');
      shown = null;
      card.hidden = true;
      card.replaceChildren();
    }

    function reposition() {
      if (shown) place(card, rect);
    }

    // Back to the pinned card, or to none.
    function rest() {
      if (pinned) void open(pinned.target);
      else hide();
    }

    function leave() {
      cancel();
      if (shown && shown !== pinned?.target) timer = window.setTimeout(rest, LEAVE_DELAY);
    }

    // The line of a wrapped target that the pointer is on.
    function lineOf(target, point) {
      const lines = [...target.getClientRects()];
      return (
        (point &&
          lines.find(
            ({left, right, top, bottom}) =>
              point.x >= left && point.x <= right && point.y >= top && point.y <= bottom,
          )) ||
        lines[0] ||
        target.getBoundingClientRect()
      );
    }

    async function open(target, point = null) {
      const line = lineOf(target, point);
      next = target;
      let content = null;
      try {
        content = await draw(target);
      } catch (_) {
        content = null;
      }
      if (next !== target) return false;
      next = null;
      if (!content || !target.isConnected) {
        hide();
        return false;
      }
      hide();
      shown = target;
      home = target.closest('[tabindex], [contenteditable="true"]');
      rect = target === pinned?.target ? pinned.rect : line;
      card.replaceChildren(content);
      card.hidden = false;
      place(card, rect);
      if (target === document.activeElement) target.setAttribute('aria-describedby', card.id);
      return true;
    }

    function openSoon(target, point) {
      cancel();
      next = target;
      timer = window.setTimeout(() => open(target, point), shown ? LEAVE_DELAY : OPEN_DELAY);
    }

    // Moves only: text that shifts under a resting pointer asks for nothing.
    function onMove(event) {
      const {clientX: x, clientY: y, target} = event;
      if (x === last.x && y === last.y) return;
      const same = target === last.element;
      last = {x, y, element: target};
      if (same || event.pointerType === 'touch') return;
      if (card.contains(target)) return cancel();
      const found = find(target);
      if (!found) {
        quiet = false;
        if (next || shown) leave();
      } else if (!quiet && !event.buttons) {
        if (found === shown) cancel();
        else if (found !== next) openSoon(found, {x, y});
      }
    }

    function onPress(event) {
      if (card.contains(event.target) || (shown && shown === pinned?.target)) return;
      quiet = Boolean(find(event.target));
      hide();
    }

    function onKey(event) {
      if (['Control', 'Shift', 'Alt', 'Meta', 'Tab'].includes(event.key)) return;
      // Its owner decides, Escape included.
      if (shown && shown === pinned?.target) return;
      const inside = card.contains(document.activeElement);
      if (event.key === 'Escape' && shown) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const target = shown;
        quiet = true;
        hide();
        if (inside) (target.isConnected ? target : home)?.focus();
      } else if (!inside) {
        last.element = null;
        hide();
      }
    }

    const listeners = new window.AbortController();
    const listen = (target, type, handle, options) =>
      target.addEventListener(type, handle, {...options, signal: listeners.signal});
    // The card takes the focus only from the keyboard, so a click in it leaves the caret alone.
    listen(card, 'mousedown', (event) => event.preventDefault());
    listen(document, 'pointermove', onMove, {passive: true});
    listen(document.documentElement, 'pointerleave', () => {
      last.element = null;
      leave();
    });
    listen(document, 'pointerdown', onPress, {capture: true});
    listen(document, 'keydown', onKey, {capture: true});
    listen(document, 'focusin', ({target}) => {
      if (card.contains(target)) return cancel();
      const found = target.matches?.(':focus-visible') && find(target);
      if (found && found === target && found !== shown) openSoon(found, null);
    });
    listen(document, 'focusout', ({target, relatedTarget}) => {
      if ((target === shown || target === next) && !card.contains(relatedTarget)) leave();
      else if (card.contains(target) && !card.contains(relatedTarget)) leave();
    });
    listen(
      document,
      'scroll',
      ({target}) => {
        if (!card.contains(target) && shown !== pinned?.target) hide();
      },
      {capture: true, passive: true},
    );
    listen(window, 'resize', hide);

    return {
      hide,
      // For a target that the keyboard activates: opens now, with the focus on its first control.
      async openAndFocus(target) {
        cancel();
        if (await open(target)) card.querySelector('button, a[href]')?.focus();
      },
      // Keeps a target's card open at a place, or lets go of it.
      pin(target, at = null) {
        const before = pinned?.target;
        if (!before && !target) return;
        pinned = target ? {target, rect: at} : null;
        if (target && target !== before) return void open(target);
        if (!target && [shown, next].includes(before)) return hide();
        if (shown !== target) return;
        rect = at;
        reposition();
      },
      // The content changed its size.
      reposition,
      destroy() {
        hide();
        listeners.abort();
        card.remove();
      },
    };
  }

  root.VylkHoverCard = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
