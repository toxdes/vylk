// What a link's card and sheet offer, by where the link is and what it leads to.
import {expect, test, vi} from 'vitest';
import {JSDOM} from 'jsdom';
import '../internal/web/static/js/core/asset-links.js';
import '../internal/web/static/js/core/note-links.js';
import '../internal/web/static/js/editor/zen-menu.js';
import '../internal/web/static/js/ui/hover-card.js';
import '../internal/web/static/js/editor/link-card.js';
import {all, until} from './user.js';

vi.stubGlobal('location', {href: 'https://vylk.test/'});

function setup({found, editable = true, value = ''} = {}) {
  const {window} = new JSDOM(
    `<div id="preview" class="preview"><a href="/gone" data-note-id="gone">mine</a></div>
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
    notes: {find: async () => found, when: () => 'Yesterday'},
    place: vi.fn(),
  });
  const [mine, theirs] = document.querySelectorAll('a');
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
  return {card, mine, theirs, shown, tap};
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
