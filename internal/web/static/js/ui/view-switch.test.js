import {expect, test} from 'bun:test';
import {JSDOM} from 'jsdom';

await import('./view-switch.js');

function setup() {
  const dom = new JSDOM('<div id="views" role="group" aria-label="View"></div>');
  const {document} = dom.window;
  const chosen = [];
  const views = globalThis.VylkViewSwitch.create({
    anchor: document.querySelector('#views'),
    onChoose: (panel) => chosen.push(panel),
  });
  views.update('editor');
  const option = (panel) => document.querySelector(`[data-panel="${panel}"]`);
  return {chosen, option, views};
}

test('names every view and marks the current one pressed', () => {
  const {option} = setup();
  expect(['rich', 'editor', 'preview', 'both'].map((panel) => option(panel).ariaLabel)).toEqual([
    'Rich',
    'Markdown',
    'Preview',
    'Split',
  ]);
  expect(option('editor').getAttribute('aria-pressed')).toBe('true');
  expect(option('rich').getAttribute('aria-pressed')).toBe('false');
  expect(option('editor').textContent.trim()).toBe('Markdown');
});

test('choosing another view reports it; the current one is ignored', () => {
  const {chosen, option, views} = setup();
  option('editor').click();
  option('rich').click();
  expect(chosen).toEqual(['rich']);
  views.update('rich');
  expect(option('rich').getAttribute('aria-pressed')).toBe('true');
  expect(option('editor').getAttribute('aria-pressed')).toBe('false');
});
