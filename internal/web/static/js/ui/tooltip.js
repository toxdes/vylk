(function (root) {
  'use strict';

  function create({trigger, id, place}) {
    const document = trigger.ownerDocument;
    const window = document.defaultView;
    const lifetime = new window.AbortController();
    const {signal} = lifetime;
    const panel = document.createElement('div');
    panel.id = id;
    panel.className = 'popover tooltip';
    panel.setAttribute('role', 'tooltip');
    panel.hidden = true;
    const content = document.createElement('div');
    panel.append(content);
    document.body.append(panel);
    const description = trigger.getAttribute('aria-describedby');
    trigger.setAttribute('aria-describedby', description ? `${description} ${id}` : id);

    let active = null;
    let pinned = false;
    let timer;
    const resize = window.ResizeObserver && new window.ResizeObserver(position);

    function position() {
      if (panel.hidden) return;
      if (!trigger.isConnected || trigger.closest('[hidden], [inert], .hidden')) return hide();
      const rect = trigger.getBoundingClientRect();
      place(panel, rect);
      const box = panel.getBoundingClientRect();
      panel.dataset.side = box.top >= rect.bottom ? 'below' : 'above';
      panel.style.setProperty('--tooltip-anchor', `${rect.left + rect.width / 2 - box.left}px`);
    }

    function hide() {
      window.clearTimeout(timer);
      pinned = false;
      panel.hidden = true;
      resize?.disconnect();
      active?.abort();
      active = null;
    }

    function show() {
      window.clearTimeout(timer);
      if (active || !content.hasChildNodes()) return;
      active = new window.AbortController();
      const options = {signal: active.signal, capture: true};
      // Dismiss before Escape reaches a surrounding dialog or panel.
      window.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          hide();
        },
        options,
      );
      window.addEventListener(
        'pointerdown',
        (event) => {
          if (!trigger.contains(event.target) && !panel.contains(event.target)) hide();
        },
        options,
      );
      for (const target of [window, window.visualViewport]) {
        target?.addEventListener('resize', position, options);
        target?.addEventListener('scroll', position, options);
      }
      panel.hidden = false;
      resize?.observe(trigger);
      resize?.observe(panel);
      position();
    }

    for (const node of [trigger, panel]) {
      node.addEventListener(
        'pointerenter',
        (event) => {
          if (event.pointerType !== 'touch') show();
        },
        {signal},
      );
      node.addEventListener(
        'pointerleave',
        () => {
          if (active && !pinned && document.activeElement !== trigger)
            timer = window.setTimeout(hide, 200);
        },
        {signal},
      );
    }
    trigger.addEventListener('focus', show, {signal});
    trigger.addEventListener('blur', hide, {signal});
    trigger.addEventListener(
      'click',
      () => {
        if (pinned) return hide();
        show();
        pinned = Boolean(active);
      },
      {signal},
    );

    return {
      setContent(...nodes) {
        content.replaceChildren(...nodes);
        if (!nodes.length) hide();
        else position();
      },
      destroy() {
        hide();
        lifetime.abort();
        panel.remove();
        if (description) trigger.setAttribute('aria-describedby', description);
        else trigger.removeAttribute('aria-describedby');
      },
    };
  }

  root.VylkTooltip = Object.freeze({create});
})(typeof window !== 'undefined' ? window : globalThis);
