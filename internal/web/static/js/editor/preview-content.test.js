import {describe, expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./preview-content.js');

function setup() {
  const dom = new JSDOM('', {url: 'https://notes.example/'});
  const policy = globalThis.VylkPreviewContent.create({
    document: dom.window.document,
    escapeHTML(value) {
      const element = dom.window.document.createElement('div');
      element.textContent = value;
      return element.innerHTML;
    },
    getMarked: () => null,
    location: dom.window.location,
  });
  return {document: dom.window.document, policy};
}

describe('preview content policy', () => {
  test('sizes table columns from stored widths', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML =
      '<table data-widths="20 40"><tr><td>a</td><td>b</td></tr></table><table data-widths="x"></table>';

    policy.sanitize(template.content);

    const [sized, plain] = template.content.children;
    expect([...sized.querySelectorAll('col')].map((col) => col.style.width)).toEqual([
      '33.3333%',
      '66.6667%',
    ]);
    expect(sized.style.getPropertyValue('--table-span')).toBe('60%');
    expect(sized.hasAttribute('data-widths')).toBe(false);
    expect(plain.querySelector('colgroup')).toBeNull();
  });

  test('turns an empty-line count into block spacing', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML =
      '<p data-empty-lines="2">a</p><h2 data-empty-lines="1" data-empty-flush="">b</h2><p data-empty-lines="x">c</p>';

    policy.sanitize(template.content);

    const [first, second, third] = template.content.children;
    expect(first.className).toBe('preview-empty-lines');
    expect(first.style.getPropertyValue('--empty-lines')).toBe('2');
    expect(first.hasAttribute('data-empty-lines')).toBe(false);
    expect(second.className).toBe('preview-empty-lines is-flush');
    expect(third.hasAttribute('class')).toBe(false);
    expect(third.hasAttribute('style')).toBe(false);
  });

  test('removes executable markup and unsafe resource URLs', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `
      <script>alert(1)</script>
      <a href="javascript:alert(1)" onclick="alert(1)">unsafe</a>
      <a href="mailto:person@example.com">mail</a>
      <img src="https://images.example/note.png" onerror="alert(1)">
      <input type="text"><input type="checkbox" checked>
    `;

    policy.sanitize(template.content);

    expect(template.content.querySelector('script')).toBeNull();
    expect(template.content.querySelector('a').hasAttribute('href')).toBe(false);
    expect(template.content.querySelector('a[href^="mailto:"]')).not.toBeNull();
    expect(template.content.querySelector('img').getAttribute('loading')).toBe('lazy');
    expect(template.content.querySelector('input[type="text"]')).toBeNull();
    expect(template.content.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  test('keeps collapsible details and summary while dropping other markup', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `
      <details open class="x" id="section-id">
        <summary onclick="alert(1)">Title</summary>
        <p>Body <a href="javascript:alert(1)">bad</a></p>
        <iframe src="https://example.com"></iframe>
      </details>
    `;

    policy.sanitize(template.content);

    const details = template.content.querySelector('details');
    expect(details).not.toBeNull();
    expect(details.hasAttribute('open')).toBe(true);
    expect(details.hasAttribute('class')).toBe(true);
    expect(details.hasAttribute('id')).toBe(false);
    const summary = details.querySelector('summary');
    expect(summary).not.toBeNull();
    expect(summary.hasAttribute('onclick')).toBe(false);
    expect(details.querySelector('iframe')).toBeNull();
    expect(details.querySelector('a').hasAttribute('href')).toBe(false);
  });

  test('keeps callout icons and refuses every other SVG shape', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `
      <blockquote class="preview-callout preview-callout-note">
        <p class="preview-callout-title">
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" onload="alert(1)">
            <use href="#icon-info-circle"></use>
          </svg>Note
        </p>
        <p>Body</p>
      </blockquote>
      <svg><use href="https://example.com/icons.svg#bad"></use></svg>
      <svg><script>alert(1)</script><image href="https://example.com/x.png"></image></svg>
      <svg><use xlink:href="#icon-check"></use></svg>
    `;

    policy.sanitize(template.content);

    const callout = template.content.querySelector('blockquote.preview-callout');
    expect(callout).not.toBeNull();
    const icon = callout.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.hasAttribute('onload')).toBe(false);
    expect(icon.querySelector('use').getAttribute('href')).toBe('#icon-info-circle');
    const uses = [...template.content.querySelectorAll('use')];
    expect(uses.map((use) => use.getAttribute('href'))).toEqual(['#icon-info-circle']);
    expect(template.content.querySelector('script')).toBeNull();
    expect(template.content.querySelector('image')).toBeNull();
  });

  test('linkifies wiki syntax except inside code and existing links', () => {
    const {document, policy} = setup();
    const container = document.createElement('div');
    container.innerHTML =
      '<p>See [[  Project   Plan ]]</p><code>[[literal]]</code><a>[[linked]]</a>';

    policy.linkifyWikiLinks(container);

    const wikiLink = container.querySelector('.wiki-link');
    expect(wikiLink.dataset.wikiTitle).toBe('Project Plan');
    expect(wikiLink.textContent).toBe('Project Plan');
    expect(container.querySelector('code').textContent).toBe('[[literal]]');
    expect(container.querySelector('a:not(.wiki-link)').textContent).toBe('[[linked]]');
  });

  test('keeps table alignment and breaks while dropping unsafe table markup', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `
      <table onclick="alert(1)" style="width: 999px">
        <caption>Caption</caption>
        <thead><tr><th align="center" colspan="2">Head</th></tr></thead>
        <tbody><tr><td align="right">a<br>b</td><td rowspan="2">c</td></tr></tbody>
      </table>
    `;

    policy.sanitize(template.content);

    const table = template.content.querySelector('table');
    expect(table).not.toBeNull();
    expect(table.hasAttribute('onclick')).toBe(false);
    expect(table.getAttribute('style')).not.toContain('width');
    expect(template.content.querySelector('caption')).toBeNull();
    expect(table.querySelector('th').getAttribute('align')).toBe('center');
    expect(table.querySelector('th').getAttribute('colspan')).toBe('2');
    expect(table.querySelector('br')).not.toBeNull();
    expect(table.querySelector('td[align="right"]')).not.toBeNull();
    expect(table.querySelector('td[rowspan]').getAttribute('rowspan')).toBe('2');
  });

  test('style-bearing HTML is sanitised before it is adopted into the live document', () => {
    const {document, policy} = setup();
    const Fragment = document.defaultView.DocumentFragment;
    const append = Fragment.prototype.append;
    const adopted = [];
    Fragment.prototype.append = function (...nodes) {
      for (const node of nodes) {
        if (node.nodeType !== 1) continue;
        adopted.push(node.outerHTML);
        for (const element of node.querySelectorAll('*')) adopted.push(element.outerHTML);
      }
      return append.apply(this, nodes);
    };
    try {
      const fragment = policy.parseHTML(
        '<span style="color: red">styled</span><img src="data:text/html,unsafe">',
      );
      expect(fragment.querySelector('img')).toBeNull();
      expect(adopted.join('')).not.toContain('data:text/html');
      expect(adopted.join('')).not.toContain('style=');
    } finally {
      Fragment.prototype.append = append;
    }
  });

  test('keeps what stands for an image when a block with styles is cleaned again', () => {
    const {document, policy} = setup();
    globalThis.VylkRemoteImages = {
      decorate: (img) => img.replaceWith(document.createElement('button')),
    };
    try {
      for (const formula of ['', '<math style="display:block"></math>']) {
        const fragment = policy.parseHTML(`<p><img src="https://a.test/a.png">${formula}</p>`);
        policy.sanitize(fragment);
        expect(fragment.querySelectorAll('button')).toHaveLength(1);
      }
    } finally {
      delete globalThis.VylkRemoteImages;
    }
  });

  test('raw DIV, SPAN and SVG cannot mimic app chrome', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `
      <div class="zen-toolbar"><span class="zen-md-strong">text</span></div>
      <p aria-hidden="true" viewbox="0 0 24 24">plain</p>
      <svg class="icon" aria-hidden="true" viewBox="0 0 24 24">
        <use href="#icon-check"></use>
      </svg>
      <div class="preview-math"><span class="zen-md-strong">fake</span></div>
      <span class="preview-math-inline preview-math-error" title="Why">$x$</span>
      <span class="preview-math-inline dialog">fake</span>
    `;

    policy.sanitize(template.content);

    expect(template.content.querySelector('div.zen-toolbar')).toBeNull();
    expect(template.content.querySelector('span.zen-md-strong')).toBeNull();
    expect(template.content.querySelector('p').hasAttribute('aria-hidden')).toBe(false);
    expect(template.content.querySelector('p').hasAttribute('viewbox')).toBe(false);
    expect(template.content.querySelector('svg')).toBeNull();
    expect(template.content.querySelector('.preview-math')).not.toBeNull();
    expect(template.content.querySelector('span.preview-math-error').title).toBe('Why');
    expect(template.content.querySelector('span.dialog')).toBeNull();
  });

  test('allows only web URLs and optional mail links', () => {
    const {document, policy} = setup();
    const kept = (html) => {
      const template = document.createElement('template');
      template.innerHTML = html;
      policy.sanitize(template.content);
      return Boolean(template.content.querySelector('[href], [src]'));
    };
    expect(kept('<img src="/image.png">')).toBe(true);
    expect(kept('<img src="data:text/html,unsafe">')).toBe(false);
    expect(kept('<img src="mailto:person@example.com">')).toBe(false);
    expect(kept('<a href="mailto:person@example.com">a</a>')).toBe(true);
    expect(kept('<a href="javascript:alert(1)">a</a>')).toBe(false);
  });
});

describe('MathML from Temml', () => {
  test('keeps the presentation elements and attributes Temml emits', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `<div class="preview-math"><math display="block" class="tml-display" style="display:block math;"><mrow scriptlevel="0" displaystyle="true"><mfrac linethickness="0"><mi mathvariant="double-struck">R</mi><mn>2</mn></mfrac><mo fence="true" form="prefix" stretchy="true">(</mo><mspace width="1em" height="0.5em" mathbackground="#FFFF00"></mspace><mpadded lspace="-0.5width" width="0.1px"><mtext><span class="tml-eqn"></span></mtext></mpadded></mrow></math></div>`;

    policy.sanitize(template.content);

    const math = template.content.querySelector('math');
    expect(math).not.toBeNull();
    expect(math.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
    expect(math.getAttribute('display')).toBe('block');
    expect(math.getAttribute('class')).toBe('tml-display');
    expect(math.getAttribute('style')).toBe('display:block math');
    expect(math.querySelector('mfrac').getAttribute('linethickness')).toBe('0');
    expect(math.querySelector('mi').getAttribute('mathvariant')).toBe('double-struck');
    expect(math.querySelector('mo').getAttribute('fence')).toBe('true');
    expect(math.querySelector('mspace').getAttribute('mathbackground')).toBe('#FFFF00');
    expect(math.querySelector('mpadded').getAttribute('lspace')).toBe('-0.5width');
    expect(math.querySelector('span').getAttribute('class')).toBe('tml-eqn');
  });

  test('drops scripts, handlers, unsafe style and unknown MathML', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `<div class="preview-math"><math display="block"><mrow onclick="alert(1)"><mi href="javascript:alert(1)" style="color:red;background:url(https://evil.example/x)">x</mi><annotation-xml encoding="text/html"><img src="https://evil.example/x"></annotation-xml><script>alert(1)</script></mrow></math></div>`;

    policy.sanitize(template.content);

    const math = template.content.querySelector('math');
    expect(math.querySelector('script')).toBeNull();
    expect(math.querySelector('annotation-xml')).toBeNull();
    expect(math.querySelector('img')).toBeNull();
    const row = math.querySelector('mrow');
    expect(row.hasAttribute('onclick')).toBe(false);
    const mi = row.querySelector('mi');
    expect(mi.hasAttribute('href')).toBe(false);
    expect(mi.getAttribute('style')).toBe('color:red');
  });

  test('keeps a fragment link and drops a script link', () => {
    const {document, policy} = setup();
    const template = document.createElement('template');
    template.innerHTML = `<div class="preview-math"><a href="#eqn" class="tml-ref"></a><a href="javascript:alert(1)">bad</a></div>`;

    policy.sanitize(template.content);

    const [safe, unsafe] = template.content.querySelectorAll('a');
    expect(safe.getAttribute('href')).toBe('#eqn');
    expect(unsafe.hasAttribute('href')).toBe(false);
  });
});
