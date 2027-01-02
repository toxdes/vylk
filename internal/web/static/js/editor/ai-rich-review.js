// The note as Rich draws it, to read only, with the AI's suggestions in its text: what goes is
// struck, what comes is marked. The editor itself stays as it is until a change is accepted.
import {lineChanges, widenChanges} from './ai-line-changes.js';
import {wordChanges} from './ai-word-diff.js';

// Lines of running text, where old and new words can share a line.
const TEXT = new Set([
  'paragraph',
  'continuation',
  'heading',
  'bullet',
  'ordered',
  'todo',
  'quote',
]);
// Lines that show none of their source.
const HIDDEN = new Set(['details-open', 'details-close', 'callout', 'math-open', 'math-close']);
const OBJECTS = '.zen-image, .zen-md-math, .media-player';
// Stand for a picture, a file and a caret in the text of a line.
const PLACEHOLDERS = new Set(['\ufffc', '\u2060', '\u200b']);
const HIGHLIGHT = 'ai-context';

export function create({document, host}) {
  const window = document.defaultView;
  const {VylkZenDocument: doc, VylkZenEditor, VylkZenInline: inline} = window;
  const note = document.createElement('div');
  note.className = 'zen-source-editor';
  const controls = document.createElement('div');
  controls.className = 'ai-rich-controls';
  host.append(note, controls);
  const drawing = VylkZenEditor.drawing(note);
  let rows = [];
  let placed = [];
  let shared = {start: 0, end: 0};
  drawing.offsets = {
    prefix: (index) => rows[index]?.offset ?? rows.end,
    locate(offset) {
      let found = 0;
      rows.forEach((row, index) => {
        if (row.side !== 'new' && row.offset <= offset) found = index;
      });
      return {line: found, offset: offset - rows[found].offset};
    },
  };

  const source = (text) => (text?.endsWith('\r') ? text.slice(0, -1) : text);

  // What each row of one side is: the note as it is, or as it would be with every change.
  function read(list, side) {
    const own = list.filter((row) => row.side === side || row.side === 'same');
    let previous = null;
    own.forEach((row, at) => {
      const text = source(row.text);
      const state = doc.readState(text, previous, row.index, source(own[at + 1]?.text));
      const block = doc.describe(text, state.fence, previous?.block, state);
      previous = {text: row.text, index: row.index, ...state, block};
      // An unchanged row is drawn as it is now.
      if (row.side === side || side === 'old') row.line = previous;
      else row.next = previous;
    });
    own.forEach((row, at) => (row.below = own[at + 1]?.line));
  }

  function number(list) {
    list.forEach((row, index) => (row.index = index));
    read(list, 'old');
    if (list.some(({side}) => side === 'new')) read(list, 'new');
    return list;
  }

  const build = (row) => Object.assign(row.line, inline.build(row.text, row.line.block));

  function layout(lines, changes, arrange) {
    const list = [];
    let cursor = 0;
    let offset = 0;
    const unchanged = (until) => {
      for (; cursor < until; cursor++) list.push({side: 'same', text: lines[cursor]});
    };
    for (const change of changes) {
      unchanged(change.from);
      const old = lines.slice(change.from, change.to).map((text) => ({side: 'old', text}));
      const added = change.added.map((text) => ({side: 'new', text}));
      change.rows = arrange(change, old, added);
      list.push(...change.rows);
      cursor = change.to;
    }
    unchanged(lines.length);
    for (const row of list) {
      row.offset = offset;
      if (row.side !== 'new') offset += row.text.length + 1;
    }
    list.end = offset;
    return number(list);
  }

  // The visible characters of a line's own text, each with the marks around it.
  function characters({element}) {
    const list = [];
    const walker = document.createTreeWalker(element, window.NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.data === '\u200b' || text.parentElement.closest('[data-zen-line]') !== element)
        continue;
      if (text.parentElement.closest('button')) continue;
      let style = '';
      for (let at = text.parentElement; at !== element; at = at.parentElement)
        if (!['INS', 'DEL'].includes(at.nodeName)) style += `${at.localName} `;
      for (let offset = 0; offset < text.length; offset++) list.push({text, offset, style});
    }
    return list;
  }

  const kindOf = ({block}) =>
    [block, block.inner]
      .map((own) => own && `${own.type} ${own.prefix} ${own.level ?? ''} ${own.checked ?? ''}`)
      .join('/');
  const lookOf = ({line}) =>
    `${kindOf(line)}\n${characters(line)
      .map(({style, text, offset}) => style + text.data[offset])
      .join('')}`;
  const count = (text) => text.replace(/\s/g, '').length;
  const addresses = (list) =>
    list.flatMap(({line}) => [...line.element.querySelectorAll('a')].map(({href}) => href));

  // Whether a line leads to another site at an address that is not in the note and not in the
  // line's own words. It can hold anything the AI read, and following it sends that away.
  function addsAddress({line}, note) {
    const {element} = line;
    const links = [...element.querySelectorAll('a[href]')].map((link) => {
      const address = link.getAttribute('href');
      const text = link.textContent.replaceAll('\u200b', '');
      return [text, `http://${text}`, `mailto:${text}`].includes(address) ? '' : address;
    });
    const images = [...element.querySelectorAll('img:not([data-asset-id])')].map(
      (img) => img.dataset.remote ?? img.getAttribute('src') ?? '',
    );
    const away = (address) => {
      try {
        return new URL(address, window.location.href).origin !== window.location.origin;
      } catch (_) {
        return false;
      }
    };
    return [...links, ...images].some(
      (address) => address && !note.includes(address) && away(address),
    );
  }

  // The words that differ between two lines, or null when one line cannot show both: they are
  // other kinds of block, have little in common, or differ in more than their words.
  function sameLine(old, added, budget) {
    const [before, after] = [old.line, added.line];
    if (!TEXT.has(before.block.type) || kindOf(before) !== kindOf(after)) return null;
    if (before.block.callout?.anchor !== after.block.callout?.anchor) return null;
    if (before.block.inner && !TEXT.has(before.block.inner.type)) return null;
    if ([before, after].some(({element}) => element.querySelector(OBJECTS))) return null;
    const [text, next] = [before.state.text, after.state.text];
    if (!text.trim() || !next.trim() || text === next) return null;
    const changes = wordChanges(text, next, budget);
    const [left, right] = [characters(before), characters(after)];
    if (left.length !== text.length || right.length !== next.length) return null;
    let kept = count(text);
    for (const {before: range} of changes) kept -= count(text.slice(...range));
    if (kept * 3 < Math.min(count(text), count(next))) return null;
    let [from, to] = [0, 0];
    for (const change of [...changes, {before: [text.length], after: [next.length]}]) {
      for (; from < change.before[0]; from++, to++)
        if (left[from].style !== right[to].style) return null;
      [, from] = change.before;
      [, to] = change.after;
    }
    return changes;
  }

  // Whether a change has to show its Markdown: what it does to the note would not be seen, or
  // it changes what the lines around it are.
  function needsSource(change, list, note) {
    const side = (name) => change.rows.filter((row) => row.side === name);
    const [old, added] = [side('old'), side('new')];
    if (added.some((row) => addsAddress(row, note))) return true;
    const hidden = ({line, below}) => {
      const {type, opener, closer, table} = line.block;
      if (HIDDEN.has(type) || ['delimiter', 'widths'].includes(table?.row)) return true;
      return type === 'code' && ((opener && below?.fence.kind === 'inside') || closer);
    };
    const shows = (row) => row.text.trim() && !hidden(row);
    if (!change.rows.some(shows)) return true;
    const box = ({fence, block}) =>
      [
        fence.kind === 'none' ? '' : fence.kind,
        block.details?.depth || 0,
        block.callout?.kind || '',
        block.table?.row || '',
      ].join();
    const around = [list[change.rows[0].index - 1], list[change.rows.at(-1).index + 1]];
    for (const row of around)
      if (row?.side === 'same' && row.next && box(row.line) !== box(row.next)) return true;
    if (!old.length || !added.length) return false;
    const unseen = (part) =>
      part
        .filter((row) => hidden(row) && !row.line.block.table)
        .map(({text}) => text)
        .join('\n');
    if (unseen(old) && unseen(added) && unseen(old) !== unseen(added)) return true;
    if (old.map(lookOf).join('\n') === added.map(lookOf).join('\n')) return true;
    const [from, to] = [addresses(old), addresses(added)];
    return from.some((href) => !to.includes(href)) && to.some((href) => !from.includes(href));
  }

  // Old and new versions of one line go together; the rest of the old lines are above the new.
  function pair(change, budget) {
    const old = change.rows.filter(({side}) => side === 'old');
    const added = change.rows.filter(({side}) => side === 'new');
    const order = [];
    let [from, to] = [0, 0];
    old.forEach((row, at) => {
      for (let next = to; next < Math.min(added.length, to + 8); next++) {
        const words = sameLine(row, added[next], budget);
        if (!words) continue;
        order.push(...old.slice(from, at), ...added.slice(to, next));
        order.push(Object.assign(row, {merged: true}));
        order.push(Object.assign(added[next], {words, old: row}));
        [from, to] = [at + 1, next + 1];
        return;
      }
    });
    return [...order, ...old.slice(from), ...added.slice(to)];
  }

  function plain(row) {
    const block = {type: 'paragraph', tag: 'p', prefix: '', body: '', levels: [[]]};
    const built = inline.build('', block);
    built.element.textContent = row.text || '\u200b';
    built.element.classList.add('ai-line-source');
    Object.assign(row.line, {block, ...built});
  }

  // A closed section opens when something in it changes.
  function openSections(list) {
    const open = ({line}) => {
      const details = {...line.block.details, hidden: false};
      Object.assign(line, {details});
      line.block.details = details;
      line.element.classList.remove('zen-details-hidden');
    };
    const closed = (index) => list[index]?.line.block.details?.hidden;
    list.forEach((row, index) => {
      if (row.side === 'same' || !closed(index)) return;
      let first = index;
      while (closed(first - 1)) first--;
      for (let at = first; closed(at); at++) open(list[at]);
      const title = list[first - 1]?.line;
      if (title?.block.type !== 'details-summary') return;
      title.element.dataset.open = 'true';
      title.element.querySelector('.zen-details-toggle')?.setAttribute('aria-expanded', 'true');
    });
  }

  // Puts the characters `start` to `end` of a line in elements named `tag`.
  function mark(line, [start, end], tag) {
    const parts = [];
    for (const {text, offset} of characters(line).slice(start, end)) {
      const last = parts.at(-1);
      if (last?.text === text) last.to = offset + 1;
      else parts.push({text, from: offset, to: offset + 1});
    }
    return parts
      .filter(({text}) => !PLACEHOLDERS.has(text.data))
      .map(({text, from, to}) => {
        if (to < text.length) text.splitText(to);
        const part = from ? text.splitText(from) : text;
        const element = document.createElement(tag);
        part.replaceWith(element);
        element.append(part);
        return element;
      });
  }

  // The words of the old line that go, with their own marks.
  function removed(line, range) {
    const element = document.createElement('del');
    let last = null;
    for (const {text, offset} of characters(line).slice(...range)) {
      if (last?.text !== text) {
        last = {text, copy: document.createTextNode('')};
        let part = last.copy;
        for (let at = text.parentElement; at !== line.element; at = at.parentElement) {
          const around = at.cloneNode(false);
          around.append(part);
          part = around;
        }
        element.append(part);
      }
      last.copy.data += text.data[offset];
    }
    return element;
  }

  function insertAt(line, place, element) {
    const list = characters(line);
    const next = list[place];
    if (next) {
      let at = next.offset ? next.text.splitText(next.offset) : next.text;
      while (at.parentNode !== line.element && !at.previousSibling) at = at.parentNode;
      at.before(element);
      return;
    }
    let at = list.at(-1).text;
    while (at.parentNode !== line.element && !at.nextSibling) at = at.parentNode;
    at.after(element);
  }

  function markRow(row) {
    const {line, side, words, old, merged} = row;
    const {element} = line;
    if (side === 'same') return;
    if (merged) {
      element.classList.add('ai-line-merged');
      return;
    }
    if (words) {
      for (const change of words.toReversed()) {
        mark(line, change.after, 'ins');
        if (change.before[1] > change.before[0])
          insertAt(line, change.after[0], removed(old.line, change.before));
      }
      return;
    }
    mark(line, [0, Infinity], side === 'new' ? 'ins' : 'del');
    element.classList.add(side === 'new' ? 'is-new' : 'is-old');
    // The box of a line also holds the lines that go on with it and the lists in it.
    const held = [...element.querySelectorAll('[data-zen-line]')];
    const own = held.every((other) => rows[drawing.lineOf.get(other)?.index]?.side === side);
    if (own && element.localName !== 'li') element.classList.add('ai-line-row');
  }

  // A line that goes and the one in its place have the same number.
  function numberItems() {
    const changed = '.is-old, .is-new, .ai-line-merged';
    for (const list of note.querySelectorAll('ol')) {
      if (![...list.children].some((item) => item.matches(changed))) continue;
      let value = list.start;
      for (const item of list.children) {
        item.value = value;
        if (!item.matches('.is-old, .ai-line-merged')) value++;
      }
    }
  }

  // Each change has its buttons beside its first line.
  function place() {
    const {top} = host.getBoundingClientRect();
    let free = 0;
    for (const {element, rows: own} of placed) {
      const box = own.map(({line}) => line.element.getBoundingClientRect()).find((r) => r.height);
      const at = Math.max(free, (box?.top ?? top) - top);
      element.style.top = `${at}px`;
      free = at + element.offsetHeight;
    }
  }
  const resize = new window.ResizeObserver(place);
  resize.observe(note);

  function paint() {
    const {highlights} = window.CSS || {};
    highlights?.delete(HIGHLIGHT);
    // The colours of the changes stand alone.
    if (!highlights || !window.Highlight || placed.length || !rows.length) return;
    if (shared.start === shared.end) return;
    const [from, to] = [drawing.domPoint(shared.start), drawing.domPoint(shared.end)];
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    highlights.set(HIGHLIGHT, new window.Highlight(range));
  }

  return {
    element: note,
    // Draws `text` with `hunks` in it. `controlsFor` makes the buttons of a change, from its
    // suggestions.
    draw(text, hunks, controlsFor) {
      const lines = text.split('\n');
      const budget = {cells: 262144, marks: 2048};
      let changes = lineChanges(text, hunks);
      if (changes.length) {
        const now = number(lines.map((line) => ({side: 'same', text: line})));
        const formula = (index) => {
          const anchor = now[index]?.line.math?.anchor;
          if (anchor === undefined) return null;
          let last = index;
          while (now[last + 1]?.line.math?.anchor === anchor) last++;
          return [anchor, last];
        };
        changes = widenChanges(changes, lines, formula);
        const first = layout(lines, changes, (_, old, added) => [...old, ...added]);
        for (const change of changes) {
          window.VylkRemoteImages.withhold(() => change.rows.forEach(build));
          change.source = needsSource(change, first, text);
          change.order = change.source ? change.rows : pair(change, budget);
        }
      }
      rows = layout(lines, changes, ({order}) => order);
      const asSource = new Set(changes.flatMap((change) => (change.source ? change.rows : [])));
      for (const row of rows) (asSource.has(row) ? plain : build)(row);
      openSections(rows);
      drawing.lines = rows.map(({line}) => line);
      for (const line of drawing.lines) drawing.lineOf.set(line.element, line);
      drawing.draw();
      rows.forEach(markRow);
      numberItems();
      for (const own of note.querySelectorAll(
        '.zen-todo-hit, .zen-callout-picker, .zen-details-toggle, .zen-math-edit, .zen-table-frame button',
      ))
        own.inert = true;
      placed = changes.map(({ids, rows: own}) => {
        const element = controlsFor(hunks.filter(({id}) => ids.includes(id)));
        return {element, rows: own};
      });
      controls.replaceChildren(...placed.map(({element}) => element));
      place();
      paint();
    },
    // The shared text stays marked while the focus is in the message.
    setScope(scope, start, end, value) {
      const range = {note: [0, value.length], selection: [start, end]}[scope] || [0, 0];
      shared = {start: range[0], end: range[1]};
      paint();
    },
    // The selected text, when none of it is part of a change.
    selection() {
      const selected = window.getSelection();
      if (!selected?.rangeCount || selected.isCollapsed) return null;
      const range = selected.getRangeAt(0);
      if (!note.contains(range.startContainer) || !note.contains(range.endContainer)) return null;
      const start = drawing.pointOffset(range.startContainer, range.startOffset);
      const end = drawing.pointOffset(range.endContainer, range.endOffset);
      const changed = rows.some(
        ({side, line}) => side !== 'same' && range.intersectsNode(line.element),
      );
      return changed || end <= start ? null : {...drawing.wholeSourceRange(start, end), range};
    },
    revealFirst() {
      const first = placed[0]?.element;
      if (!first) return;
      const view = host.parentElement.getBoundingClientRect();
      const box = first.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) first.scrollIntoView({block: 'center'});
    },
    destroy() {
      resize.disconnect();
      window.CSS?.highlights?.delete(HIGHLIGHT);
      drawing.math.destroy();
      note.remove();
      controls.remove();
    },
  };
}
