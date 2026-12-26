(function (root) {
  'use strict';

  // Vendored from https://registry.npmjs.org/temml/-/temml-0.14.1.tgz
  // (package/dist/temml.min.js, MIT). It renders LaTeX to MathML Core, so it
  // needs no font files. Loaded on the first formula, in the page or the
  // preview worker; notes without math never fetch it.
  const VENDOR = '/vendor/temml.min.js';

  let loading = null;
  let failed = false;

  const engine = () => (typeof root.temml?.renderToString === 'function' ? root.temml : null);

  const inWorker = () =>
    typeof root.importScripts === 'function' && typeof root.document === 'undefined';

  function isFence(language) {
    return /^math$/i.test(String(language ?? '').trim());
  }

  // `$x^2$` within text. The dollars touch the formula and no letter or digit outside it,
  // so `$5 and $10` and `$HOME/$USER` stay text.
  const formula = /^\$(?!\s)((?:\\[^\n]|[^\\$\n])*(?:\\\S|[^\s\\$]))\$(?![A-Za-z0-9$])/;

  function tokenizeInline(source, tokens) {
    if (/[A-Za-z0-9$\\]$/.test(tokens?.at(-1)?.raw ?? '')) return undefined;
    const match = formula.exec(source);
    return match ? {type: 'math', raw: match[0], text: match[1]} : undefined;
  }

  function startInline(source) {
    const index = source.search(/\$(?=[^\s$])/);
    return index < 0 ? undefined : index;
  }

  function announce() {
    if (
      typeof root.CustomEvent !== 'function' ||
      typeof root.document?.dispatchEvent !== 'function'
    )
      return;
    root.document.dispatchEvent(new root.CustomEvent('vylkmathready'));
  }

  function load() {
    if (engine()) return Promise.resolve(true);
    if (failed) return Promise.resolve(false);
    if (loading) return loading;
    if (inWorker()) {
      try {
        root.importScripts(VENDOR);
      } catch (_) {
        failed = true;
      }
      const ready = Boolean(engine());
      if (ready) announce();
      else failed = true;
      return Promise.resolve(ready);
    }
    if (typeof root.document?.createElement !== 'function') {
      failed = true;
      return Promise.resolve(false);
    }
    loading = new Promise((resolve) => {
      const script = root.document.createElement('script');
      const finish = (ready) => {
        loading = null;
        failed = !ready;
        resolve(ready);
        // Listeners repaint pending formulas; a failed load then renders the
        // readable error instead of leaving a permanent "Rendering…".
        announce();
      };
      script.src = VENDOR;
      script.async = true;
      script.addEventListener('load', () => finish(Boolean(engine())), {once: true});
      script.addEventListener('error', () => finish(false), {once: true});
      root.document.head.append(script);
    });
    return loading;
  }

  // Temml's message starts with the reason and, when it knows it, the position;
  // the following lines underline the source. The first line is the readable part.
  function describeError(error) {
    const text = String(error?.message || error || 'Invalid LaTeX');
    return text.split('\n')[0].trim() || 'Invalid LaTeX';
  }

  function render(source, {inline = false} = {}) {
    const tex = String(source ?? '');
    if (!tex.trim()) return {empty: true};
    let renderer = engine();
    if (!renderer) {
      // A worker imports synchronously, so the first formula still renders now.
      if (inWorker()) load();
      else void load();
      renderer = engine();
      if (!renderer)
        return inWorker() || failed
          ? {error: 'The math renderer could not be loaded.'}
          : {pending: true};
    }
    try {
      return {
        html: renderer.renderToString(tex, {
          annotate: false,
          displayMode: !inline,
          throwOnError: true,
          trust: false,
        }),
      };
    } catch (error) {
      return {error: describeError(error)};
    }
  }

  // Inline `style` attributes are parsed and then silently blocked by a CSP
  // without 'unsafe-inline'. A DOMParser document has no policy, and moving
  // each declaration through the CSSOM before the nodes are adopted applies it
  // without a violation, keeping Temml's matrix spacing and colours. DOMs
  // without a CSSOM on MathML (jsdom) keep the attribute, where no policy applies.
  function mount(document, container, html) {
    const parsed = new document.defaultView.DOMParser().parseFromString(
      String(html ?? ''),
      'text/html',
    );
    for (const element of parsed.querySelectorAll('[style]')) {
      const value = element.getAttribute('style');
      element.removeAttribute('style');
      if (element.style) element.style.cssText = value;
      else element.setAttribute('style', value);
    }
    container.replaceChildren(...parsed.body.childNodes);
  }

  root.VylkMath = Object.freeze({
    isFence,
    load,
    mount,
    ready: () => Boolean(engine()),
    render,
    startInline,
    tokenizeInline,
  });
})(typeof window !== 'undefined' ? window : globalThis);
