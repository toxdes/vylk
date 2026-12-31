// What a link's card and sheet offer, by where the link is and what it leads to.
import {expect, test, vi} from 'vitest';
import {JSDOM} from 'jsdom';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/note-links.js';
import '../internal/web/static/js/core/web-previews.js';
import '../internal/web/static/js/core/back-button.js';
import '../internal/web/static/js/editor/zen-menu.js';
import '../internal/web/static/js/ui/hover-card.js';
import '../internal/web/static/js/editor/link-card.js';
import {all, until} from './user.js';

vi.stubGlobal('location', {href: 'https://vylk.test/'});

function setup({
  found,
  editable = true,
  value = '',
  web = {enabled: () => false},
  embed = vi.fn(),
} = {}) {
  const {window} = new JSDOM(
    `<div id="preview" class="preview"><a href="/gone" data-note-id="gone">mine</a>
       <a href="https://site.example/page/">site</a> <a href="/style.css">here</a>
       <a href="mailto:a@site.example">mail</a></div>
     <div class="note-reader-body preview"><a href="/gone" data-note-id="gone">theirs</a></div>`,
    {url: 'https://vylk.test/'},
  );
  const {document} = window;
  const editor = {source: value, documentRevision: 1};
  const card = globalThis.VylkLinkCard.create({
    document,
    window,
    getEditor: () => editor,
    canEdit: () => editable,
    embed,
    web,
    notes: {find: async () => found, when: () => 'Yesterday'},
    place: vi.fn(),
  });
  const [mine, site, here, mail, theirs] = document.querySelectorAll('a');
  const panel = document.querySelector('.hover-card');
  const shown = () => (panel.hidden ? null : panel.textContent);
  const tap = async (href, labelStart) => {
    const event = new window.CustomEvent('zen-link-tap', {
      detail: {link: mine, href, start: 0, labelStart},
    });
    document.dispatchEvent(event);
    await until(() => expect(document.querySelector('.zen-menu:not([hidden])')).not.toBeNull());
    return all(document, 'menuitem').map((item) => item.textContent);
  };
  // Whether pointing at a link opens a card.
  let x = 0;
  const point = async (target) => {
    const move = (element) =>
      element.dispatchEvent(
        Object.assign(new window.Event('pointermove', {bubbles: true}), {
          clientX: ++x,
          clientY: 1,
          pointerType: 'mouse',
        }),
      );
    move(document.body);
    await new Promise((resolve) => setTimeout(resolve, 250));
    move(target);
    await new Promise((resolve) => setTimeout(resolve, 400));
    return shown();
  };
  return {card, mine, theirs, site, here, mail, shown, tap, panel, point, document};
}

test('a note that cannot be looked up yet shows no card', async () => {
  const {card, mine, shown} = setup({found: undefined});
  await card.offer(mine);
  expect(shown()).toBeNull();
});

test('only the open note can make a missing one', async () => {
  const {card, mine, theirs, shown} = setup({found: null});
  await card.offer(mine);
  expect(shown()).toBe('Note not foundCreate');
  await card.offer(theirs);
  expect(shown()).toBe('Note not found');
  const locked = setup({found: null, editable: false});
  await locked.card.offer(locked.mine);
  expect(locked.shown()).toBe('Note not found');
  expect(await locked.tap('/gone', 1)).toEqual([]);
});

test('an address that is its own text has nothing to remove', async () => {
  const web = 'https://a.example/';
  expect(await setup({value: web}).tap(web, 0)).toEqual(['Open', 'Edit link', 'Copy link']);
  expect(await setup({value: `[a](${web})`}).tap(web, 1)).toContain('Remove link');
});

test('a web page shows a card only when the reader wants one, and only for another site', async () => {
  let enabled = false;
  const read = vi.fn(async () => ({title: 'Site', image: ''}));
  const {site, here, mail, point} = setup({web: {enabled: () => enabled, read}});
  expect(await point(site)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  enabled = true;
  expect(await point(site)).toBe('Sitesite.example/page');
  expect(read).toHaveBeenCalledWith('https://site.example/page/');
  expect(await point(here)).toBeNull();
  expect(await point(mail)).toBeNull();
  expect(read).toHaveBeenCalledOnce();
});

test('a web card fills in when the page answers, and falls back to the address', async () => {
  const answers = [];
  const read = () => new Promise((resolve) => answers.push(resolve));
  const {card, site, panel, document} = setup({web: {enabled: () => true, read}});
  await card.offer(site);
  const content = () => panel.querySelector('.link-card');
  expect(content().getAttribute('aria-busy')).toBe('true');
  // A title is text, whatever the page put in it.
  answers[0]({title: '<img src=x>', image: 'data:image/png;base64,AA=='});
  await until(() => expect(content().hasAttribute('aria-busy')).toBe(false));
  const title = panel.querySelector('a');
  expect([title.textContent, title.target, title.rel]).toEqual([
    '<img src=x>',
    '_blank',
    'noopener noreferrer',
  ]);
  const image = panel.querySelector('img');
  expect(image.src).toBe('data:image/png;base64,AA==');
  image.dispatchEvent(new document.defaultView.Event('error'));
  expect(panel.querySelector('img')).toBeNull();

  await card.offer(site);
  answers[1](null);
  await until(() => expect(content().hasAttribute('aria-busy')).toBe(false));
  expect(panel.textContent).toBe('site.example/page');
  expect(panel.querySelector('.link-card-picture')).toBeNull();
});

test('a page is asked about once, unless the server could not be asked', async () => {
  const request = vi.fn(async () => ({title: 'Page'}));
  const previews = globalThis.VylkWebPreviews.create({request});
  const [first, second] = [
    previews.read('https://a.example/'),
    previews.read('https://a.example/'),
  ];
  expect(await first).toEqual({title: 'Page'});
  await second;
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]).toEqual([
    '/api/link-preview',
    {method: 'POST', body: '{"url":"https://a.example/"}'},
  ]);
  request.mockRejectedValueOnce(new Error('offline'));
  expect(await previews.read('https://b.example/')).toBeNull();
  expect(await previews.read('https://b.example/')).toEqual({title: 'Page'});
});

test('the card of the link at the caret names its address without asking for the page', async () => {
  const {card, site, mail, shown, panel, document} = setup();
  card.pin(site, {});
  await until(() => expect(shown()).toBe('site.example/page'));
  expect(panel.querySelector('a').target).toBe('_blank');
  card.pin(mail, {});
  await until(() => expect(shown()).toBe('a@site.example'));
  // A deleted file has its own menu.
  const file = document.createElement('a');
  Object.assign(file, {className: 'asset-file', href: '/assets/x'});
  Object.assign(file.dataset, {assetId: 'x', label: 'Q4 numbers'});
  globalThis.VylkAssetView = {
    hasMenu: (link) => !link.matches('.is-words'),
    nameOf: () => 'q4.pdf',
    showLabel: () => '',
  };
  file.classList.add('is-words');
  document.querySelector('#preview').append(file);
  card.pin(file, {});
  await until(() => expect(shown()).toBe('q4.pdf'));
  file.classList.remove('is-words');
  card.pin(file, {});
  expect(shown()).toBeNull();
});

test('a link in your own words to a picture, video or sound can show it in the note', async () => {
  const embed = vi.fn();
  const {document, mine, panel, point, shown, tap} = setup({embed, value: '[talk](x)'});
  const file = document.createElement('a');
  Object.assign(file, {className: 'asset-file is-words', href: '/assets/x'});
  file.dataset.assetId = 'x';
  document.querySelector('#preview').append(file);
  const view = {hasMenu: () => false, nameOf: () => 'talk.mp3', showLabel: () => 'Show player'};
  globalThis.VylkAssetView = view;
  expect(await point(file)).toBe('talk.mp3Show player');
  panel.querySelector('button').click();
  expect(embed).toHaveBeenCalledWith(file);
  expect(shown()).toBeNull();

  // The reader changes nothing, and any other file has no card of its own.
  document.querySelector('.note-reader-body').append(file);
  expect(await point(file)).toBeNull();
  document.querySelector('#preview').append(file);
  view.showLabel = () => '';
  expect(await point(file)).toBeNull();

  view.showLabel = () => 'Show player';
  mine.dataset.assetId = 'x';
  delete mine.dataset.noteId;
  expect(await tap('/assets/x', 1)).toEqual([
    'Open',
    'Show player',
    'Edit link',
    'Copy link',
    'Remove link',
  ]);
  all(document, 'menuitem', 'Show player')[0].click();
  expect(embed).toHaveBeenLastCalledWith(mine);
});
