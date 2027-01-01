import {afterEach, expect, test, vi} from 'vitest';
import {JSDOM} from 'jsdom';
import '../internal/web/static/js/editor/zen-toolbar.js';
import '../internal/web/static/js/ui/tooltip.js';

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const {window} = new JSDOM('<button aria-label="Info"></button><input>');
  Object.assign(window, {setTimeout, clearTimeout, innerWidth: 320, innerHeight: 240});
  const {document} = window;
  const trigger = document.querySelector('button');
  const other = document.querySelector('input');
  const tooltip = globalThis.VylkTooltip.create({
    trigger,
    id: 'details',
    place: (panel, rect) => globalThis.VylkZenToolbar.placeNearSelection(window, panel, rect),
  });
  tooltip.setContent('Details');
  const panel = document.getElementById(trigger.getAttribute('aria-describedby'));
  const pointer = (node, type, pointerType = 'mouse') =>
    node.dispatchEvent(new window.PointerEvent(type, {pointerType, bubbles: true}));
  return {window, trigger, other, tooltip, panel, pointer};
}

test('hover stays open while crossing to the tooltip and ends on departure', () => {
  const {trigger, panel, pointer} = setup();
  pointer(trigger, 'pointerenter');
  expect(panel.hidden).toBe(false);
  pointer(trigger, 'pointerleave');
  vi.advanceTimersByTime(100);
  pointer(panel, 'pointerenter');
  vi.advanceTimersByTime(500);
  expect(panel.hidden).toBe(false);
  pointer(panel, 'pointerleave');
  vi.advanceTimersByTime(500);
  expect(panel.hidden).toBe(true);
});

test('tap toggles the tooltip and pressing outside dismisses it', () => {
  const {trigger, panel, pointer, other} = setup();
  pointer(trigger, 'pointerenter', 'touch');
  expect(panel.hidden).toBe(true);
  trigger.focus();
  trigger.click();
  expect(panel.hidden).toBe(false);
  trigger.click();
  expect(panel.hidden).toBe(true);
  trigger.click();
  pointer(other, 'pointerdown', 'touch');
  expect(panel.hidden).toBe(true);
});

test('focus describes the trigger, blur dismisses and teardown removes the description', () => {
  const {trigger, tooltip, panel, other} = setup();
  trigger.focus();
  expect(panel.hidden).toBe(false);
  expect(panel.textContent).toBe('Details');
  other.focus();
  expect(panel.hidden).toBe(true);
  trigger.focus();
  tooltip.setContent();
  expect(panel.hidden).toBe(true);
  tooltip.destroy();
  expect(panel.isConnected).toBe(false);
  expect(trigger.hasAttribute('aria-describedby')).toBe(false);
});

test('the callout flips near the top and follows the trigger along the viewport edges', () => {
  const {window, trigger, panel} = setup();
  Object.defineProperties(panel, {offsetWidth: {value: 180}, offsetHeight: {value: 54}});
  panel.getBoundingClientRect = () =>
    new window.DOMRect(parseFloat(panel.style.left), parseFloat(panel.style.top), 180, 54);
  trigger.getBoundingClientRect = () => new window.DOMRect(300, 10, 16, 16);
  trigger.focus();
  expect(parseFloat(panel.style.left) + panel.offsetWidth).toBeLessThanOrEqual(window.innerWidth);
  expect(parseFloat(panel.style.top)).toBeGreaterThan(26);
  expect(panel.dataset.side).toBe('below');
  trigger.getBoundingClientRect = () => new window.DOMRect(4, 180, 16, 16);
  window.dispatchEvent(new window.Event('resize'));
  expect(parseFloat(panel.style.left)).toBeGreaterThanOrEqual(0);
  expect(parseFloat(panel.style.top) + panel.offsetHeight).toBeLessThan(180);
  expect(panel.dataset.side).toBe('above');
});

test('the callout stays inside the visible area when the keyboard opens', () => {
  const {window, trigger, panel} = setup();
  window.visualViewport = Object.assign(new window.EventTarget(), {
    offsetLeft: 10,
    offsetTop: 20,
    width: 280,
    height: 220,
  });
  Object.defineProperties(panel, {offsetWidth: {value: 200}, offsetHeight: {value: 65}});
  trigger.getBoundingClientRect = () => new window.DOMRect(265, 72, 16, 16);
  trigger.focus();
  expect(parseFloat(panel.style.left) + panel.offsetWidth).toBeLessThanOrEqual(290);
  expect(parseFloat(panel.style.top)).toBeGreaterThan(88);
  window.visualViewport.height = 120;
  window.visualViewport.dispatchEvent(new window.Event('resize'));
  expect(parseFloat(panel.style.top) + panel.offsetHeight).toBeLessThanOrEqual(140);
});
