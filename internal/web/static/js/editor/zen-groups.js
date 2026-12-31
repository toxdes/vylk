(function (global) {
  'use strict';

  // The boxes around lines: lists, quotes, callouts, code, formulas and tables, in pages.

  const {isList, sameItems} = global.VylkZenPlaces;
  const {depthOf, generated, setDepth} = global.VylkZenLine;

  // Makes the children of `parent` from index `from` equal `desired`. Nodes
  // already in place stay: inserting a node makes the browser restyle the
  // document, which is slow in long notes.
  function reconcile(parent, desired, from = 0) {
    const keep = new Set(desired);
    for (const child of [...parent.childNodes].slice(from)) if (!keep.has(child)) child.remove();
    desired.forEach((node, index) => {
      const current = parent.childNodes[from + index];
      if (current !== node) parent.insertBefore(node, current || null);
    });
  }

  // Reuses the container the run's first line is already in, if it fits. After
  // an outdent that container still holds the item the list now nests in, and a
  // node cannot go inside itself. Attributes are written only when they change:
  // a write restyles the node.
  function container(tag, className, first, used, owner = null) {
    const current = first.parentNode;
    const fits =
      current?.localName === tag &&
      current.className === className &&
      !used.has(current) &&
      !(owner && current.contains(owner));
    const element = fits ? current : document.createElement(tag);
    if (!fits) element.className = className;
    used.add(element);
    return element;
  }

  function setData(element, name, value) {
    if (element.dataset[name] !== value) element.dataset[name] = value;
  }

  const listStart = (prefix) => Number.parseInt(prefix, 10);

  function listContainer(type, block, nested, first, used, owner = null) {
    const list = container(
      type === 'ordered' ? 'ol' : 'ul',
      `zen-list zen-list-${type}${nested ? ' zen-list-nested' : ''}`,
      first,
      used,
      owner,
    );
    setData(list, 'indent', String(block.indent || 0));
    // After a blank line a nested item starts a box of its own, set in as deep.
    setDepth(list, nested ? 0 : block.indent);
    if (type === 'ordered') {
      const start = listStart(block.prefix);
      if (start === 1) list.removeAttribute('start');
      else if (list.start !== start) list.start = start;
    }
    if (type === 'todo') setData(list, 'type', 'todo_list');
    return list;
  }

  const inSameQuote = (a, b, level) =>
    a.callout?.anchor === b.callout?.anchor && sameItems(a, b, level);

  const continues = ({block}) =>
    block.type === 'continuation' || block.inner?.type === 'continuation';

  // The list block of a line: its own block, or a quoted item's inner one.
  function itemOf({block}, quoted) {
    const own = quoted ? block.inner : block;
    return isList(own?.type) ? own : null;
  }

  // As in Markdown, bullets and to-dos share a list and numbered items start their own, one for
  // `1.` and one for `1)`; a deeper item of any family nests in the item before it.
  const family = ({type, prefix}) =>
    type === 'ordered' ? /\d([.)])/.exec(prefix)?.[1] : 'unordered';

  // Groups line elements into containers. Each method takes the line a run starts at and
  // returns the container with the line after the run (`cursor`).
  class Grouping {
    constructor(lines) {
      this.lines = lines;
      // Containers that have their lines, which no other run can take.
      this.used = new Set();
      // What belongs in each container, and in each line after its own text.
      this.children = new Map();
      this.tails = new Map();
    }

    container(tag, className, first, depth) {
      const root = container(tag, className, first, this.used);
      setDepth(root, depth);
      const members = [];
      this.children.set(root, members);
      return {root, members};
    }

    tail(owner) {
      if (!this.tails.has(owner)) this.tails.set(owner, []);
      return this.tails.get(owner);
    }

    // A continuation joins the element of the line it continues.
    attach(owner, cursor) {
      const tail = this.tail(owner);
      while (cursor < this.lines.length && continues(this.lines[cursor]))
        tail.push(this.lines[cursor++].element);
      return cursor;
    }

    // The lines from `index` on that `holds` accepts.
    run({root, members}, index, holds) {
      let cursor = index;
      while (cursor < this.lines.length && (cursor === index || holds(this.lines[cursor].block)))
        members.push(this.lines[cursor++].element);
      return {root, cursor};
    }

    // A code fence keeps one pre; a fence inside a callout stays in that callout.
    code(index) {
      const {block, element} = this.lines[index];
      const group = this.container('pre', 'zen-code-group', element, depthOf(block));
      return this.run(
        group,
        index,
        ({type, opener, callout}) =>
          type === 'code' && !opener && callout?.anchor === block.callout?.anchor,
      );
    }

    math(index) {
      const {block, element} = this.lines[index];
      const group = this.container('div', 'zen-math', element, depthOf(block));
      return this.run(group, index, ({math}) => math?.anchor === block.math.anchor);
    }

    table(index) {
      const run = global.VylkZenTable.group(this.lines, index, this.used);
      this.children.set(run.body, run.members);
      return run;
    }

    list(index, quoted) {
      const {lines, used, children} = this;
      const first = lines[index];
      const {type, indent = 0} = itemOf(first, quoted);
      const root = listContainer(type, itemOf(first, quoted), false, first.element, used);
      children.set(root, []);
      const own = itemOf(first, quoted);
      const stack = [{indent, list: root, family: family(own), owner: null}];
      const nest = (block, element, owner) => {
        const nested = listContainer(block.type, block, true, element, used, owner);
        clearDetails(nested);
        children.set(nested, []);
        this.tail(owner).push(nested);
        stack.push({indent: block.indent || 0, list: nested, family: family(block), owner});
      };
      let previousItem = null;
      let cursor = index;
      while (cursor < lines.length) {
        const item = lines[cursor];
        const block = itemOf(item, quoted);
        if (!block || item.block.quotes !== first.block.quotes) break;
        if (quoted && !inSameQuote(item.block, first.block, first.block.quotes)) break;
        const depth = block.indent || 0;
        // An item further out than the first starts a list of its own.
        if (depth < indent) break;
        while (stack.length > 1 && stack.at(-1).indent > depth) stack.pop();
        const top = stack.at(-1);
        if (depth > top.indent && previousItem) nest(block, item.element, previousItem);
        else if (top.family !== family(block)) {
          if (!top.owner) break;
          stack.pop();
          nest(block, item.element, top.owner);
        }
        children.get(stack.at(-1).list).push(item.element);
        previousItem = item.element;
        cursor = this.attach(item.element, cursor + 1);
      }
      return {root, cursor};
    }

    // A quote or callout with its lists, code, formulas and the quotes in it.
    quote(index, level = 1) {
      const {block: first, element} = this.lines[index];
      const callout = level === 1 && first.type === 'callout';
      const kind = level > 1 ? ' zen-quote-nested' : callout ? ' zen-callout' : '';
      const className = `zen-quote-group${kind}`;
      // The group may hold its first line in a list or a quote of its own.
      let held = element;
      while (held.parentNode && held.parentNode.className !== className) held = held.parentNode;
      const {root, members} = this.container(
        'blockquote',
        className,
        held.parentNode ? held : element,
        depthOf(first, level - 1),
      );
      const member = ({block}) => (block.quotes || 0) >= level && inSameQuote(block, first, level);
      let cursor = index;
      while (cursor < this.lines.length && (cursor === index || member(this.lines[cursor]))) {
        const line = this.lines[cursor];
        const run =
          line.block.quotes > level ? this.quote(cursor, level + 1) : this.block(cursor, true);
        if (run) clearDetails(run.root);
        members.push(run ? run.root : line.element);
        cursor = run ? run.cursor : this.attach(line.element, cursor + 1);
      }
      return {root, cursor};
    }

    // The container that starts at a line of the note, or of a quote when `quoted`. Null for
    // a line that is a box by itself.
    block(index, quoted = false) {
      const line = this.lines[index];
      const {type, quotes} = line.block;
      if (itemOf(line, quoted)) return this.list(index, quoted);
      if (!quoted && (quotes || type === 'callout')) return this.quote(index);
      if (type === 'table') return this.table(index);
      if (type === 'math-open') return this.math(index);
      if (type === 'code') return this.code(index);
      return null;
    }

    // Puts every line in its place. Only misplaced nodes move.
    place() {
      for (const [owner, desired] of this.tails) {
        const own = [...owner.childNodes].findIndex((child) => child.matches?.(generated));
        reconcile(owner, desired, own < 0 ? owner.childNodes.length : own);
      }
      for (const [group, desired] of this.children) reconcile(group, desired);
    }
  }

  // Groups line elements into list, quote and code containers and returns
  // the top-level boxes. Existing containers are reused.
  function groupLines(lines) {
    const grouping = new Grouping(lines);
    const boxes = [];
    for (let index = 0; index < lines.length;) {
      const line = lines[index];
      const run = !continues(line) && grouping.block(index);
      boxes.push({box: run ? run.root : line.element, line});
      if (run) index = run.cursor;
      else index = continues(line) ? index + 1 : grouping.attach(line.element, index + 1);
    }
    grouping.place();
    for (const {box, line} of boxes) applyDetails(box, line);
    return boxes.map(({box}) => box);
  }

  // Regroups lines `from` to `to` of `root` with the boxes they can merge
  // with. Grouping before `from` is unchanged, so it starts at the box of line
  // `from - 1`. It ends before the first later line that started a box and
  // still does: from there on the lines and their grouping are unchanged.
  function regroup(root, allLines, from, to) {
    const box = (line) => {
      let node = line?.element || null;
      while (node && node.parentNode?.parentNode !== root) node = node.parentNode;
      return node;
    };
    // `node`, or the first box of a later page when `page` has no more.
    const orLater = (page, node) => {
      while (!node && page.nextSibling) {
        page = page.nextSibling;
        node = page.firstChild;
      }
      return node;
    };
    const following = (node) => orLater(node.parentNode, node.nextSibling);
    // Mirrors `groupLines`: a continuation joins its owner, and a list, quote,
    // code or callout line joins the run before it when the containers match.
    const startsBox = (index) => {
      const block = allLines[index].block;
      const type = block.type;
      if (type === 'continuation') return false;
      let owner = index - 1;
      while (owner >= 0 && allLines[owner].block.type === 'continuation') owner--;
      const previous = allLines[owner]?.block;
      const quote = (entry) => entry?.callout?.anchor ?? (entry?.quotes ? 'quote' : null);
      if (quote(block) !== null)
        return quote(previous) !== quote(block) || !sameItems(block, previous, 1);
      if (type === 'table') {
        if (previous?.type !== 'table') return true;
        return previous.table.anchor !== block.table.anchor;
      }
      if (type === 'math-open') return true;
      if (type === 'math' || type === 'math-close')
        return allLines[index - 1]?.block.math?.anchor !== block.math.anchor;
      if (type === 'code' && !block.opener)
        return !(previous?.type === 'code' && previous.callout?.anchor === block.callout?.anchor);
      // A nested list of another kind may come between two items of one list, so
      // only a line after something else surely starts a list.
      return !(isList(type) && isList(previous?.type));
    };
    // A box the line still starts: nothing, not even a container emptied by
    // the edit, comes before the line in it. A line nested in one the edit took
    // out has no box.
    const startedBox = (index) => {
      const node = box(allLines[index]);
      if (!node) return null;
      let leading = node;
      while (leading && !leading.matches('[data-zen-line]')) leading = leading.firstElementChild;
      const {type, prefix} = allLines[index].block;
      if (type === 'ordered' && node.start !== listStart(prefix)) return null;
      return leading === allLines[index].element ? node : null;
    };
    const first = box(allLines[from - 1]);
    let start = first ? from - 1 : 0;
    while (first && start > 0 && box(allLines[start - 1]) === first) start--;
    let end = to + 1;
    let after = null;
    while (end < allLines.length && !(startsBox(end) && (after = startedBox(end)))) end++;
    const before = first?.previousSibling || first?.parentNode.previousSibling?.lastChild;
    // Grouping moves lines into containers, so the window is read after it.
    const boxes = groupLines(allLines.slice(start, end));
    let current = before ? following(before) : root.firstChild.firstChild;
    for (const node of boxes) {
      if (current === node) current = following(current);
      else if (current) current.before(node);
      else root.lastChild.append(node);
    }
    while (current && current !== after) {
      const next = following(current);
      current.remove();
      current = next;
    }
    for (const entry of [...root.children]) {
      if (!entry.firstChild && root.children.length > 1) entry.remove();
      else if (entry.childElementCount > pageSize * 2)
        entry.after(...paginate([...entry.children].slice(pageSize)));
    }
  }

  // Boxes sit in pages, so the browser skips, lays out and observes a page at a
  // time instead of every block and blank line of a long note. The editor always
  // has a page, and only a lone one may be empty.
  const pageSize = 64;

  function newPage() {
    const page = document.createElement('div');
    page.className = 'zen-page';
    return page;
  }

  function paginate(boxes) {
    const pages = [];
    for (let index = 0; index < boxes.length; index += pageSize) {
      const page = newPage();
      page.append(...boxes.slice(index, index + pageSize));
      pages.push(page);
    }
    return pages.length ? pages : [newPage()];
  }

  // Nested containers inherit their parent box's section, so a node reused
  // from a top-level box must drop that box's layout state.
  function clearDetails(box) {
    applyDetails(box, null);
  }

  // Each box is laid out at its section's nesting depth and hidden with the
  // section. A line inside a group never changes section without changing group.
  function applyDetails(box, line) {
    const details = line?.block?.details;
    const callout = line?.block?.callout;
    // A line element that left its section is morphed to the new block, so only
    // shared containers can keep stale layout state. Skipping fresh plain line
    // boxes keeps the ordinary-note path cheap.
    if (!details && !callout && box.hasAttribute('data-zen-line')) return;
    const depth = String(details?.depth || 0);
    // A new box has no style attribute. Reading the CSSOM for every box in an
    // ordinary note is a measurable cost, so only touched boxes are inspected.
    if (depth !== '0') {
      if (box.style.getPropertyValue('--zen-details-depth') !== depth)
        box.style.setProperty('--zen-details-depth', depth);
    } else if (
      box.hasAttribute('style') &&
      box.style.getPropertyValue('--zen-details-depth') !== ''
    ) {
      box.style.removeProperty('--zen-details-depth');
      if (!box.style.cssText) box.removeAttribute('style');
    }
    const hidden = Boolean(details?.hidden);
    if (box.classList.contains('zen-details-hidden') !== hidden)
      box.classList.toggle('zen-details-hidden', hidden);
    const kind = callout ? callout.kind.toLowerCase() : '';
    if (kind) {
      if (box.dataset.callout !== kind) box.dataset.callout = kind;
    } else if (box.dataset.callout !== undefined) {
      delete box.dataset.callout;
    }
  }

  global.VylkZenGroups = {groupLines, paginate, regroup};
})(typeof window !== 'undefined' ? window : globalThis);
