// The whole lines each suggestion replaces, for a view that draws a note line by line.

// Reads `hunks`, in order and with offsets in `text`, as `{ids, from, to, added}`: the lines
// `from` up to `to` give way to those in `added`. Hunks in one line count as one change.
export function lineChanges(text, hunks) {
  const lines = text.split('\n');
  let offset = 0;
  const starts = lines.map((line) => (offset += line.length + 1) - line.length - 1);
  const lineAt = (place) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= place) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const read = (group) => {
    let from = lineAt(group[0].start);
    let to = lineAt(group.at(-1).end) + 1;
    let cursor = starts[from];
    let next = '';
    for (const {start, end, after} of group) {
      next += text.slice(cursor, start) + after;
      cursor = end;
    }
    const added = (next + text.slice(cursor, starts[to - 1] + lines[to - 1].length)).split('\n');
    while (from < to && added.length && lines[from] === added[0]) {
      from++;
      added.shift();
    }
    while (from < to && added.length && lines[to - 1] === added.at(-1)) {
      to--;
      added.pop();
    }
    // A change always has a line, for its buttons.
    if (from === to && !added.length) added.push(lines[--from]);
    return {group, from, to, added};
  };
  const changes = [];
  for (const hunk of hunks) {
    const change = read([hunk]);
    const last = changes.at(-1);
    if (last && change.from < last.to) changes[changes.length - 1] = read([...last.group, hunk]);
    else changes.push(change);
  }
  return changes.map(({group, ...change}) => ({ids: group.map(({id}) => id), ...change}));
}

// Takes in the rest of every block that `blockOf` tells the lines of, for blocks that are
// drawn from all of their lines. It returns `[first, last]` for a line, or null.
export function widenChanges(changes, lines, blockOf) {
  const wide = [];
  for (const change of changes) {
    let {from, to, added} = change;
    const touched = [blockOf(from), blockOf(Math.max(from, to - 1))].filter(Boolean);
    // A line put in right before a block is not in it.
    const held = touched.filter(([first]) => from < to || first < from);
    const last = wide.at(-1);
    const first = Math.max(last?.to ?? 0, Math.min(from, ...held.map(([start]) => start)));
    const end = Math.max(to, ...held.map(([, close]) => close + 1));
    added = [...lines.slice(first, from), ...added, ...lines.slice(to, end)];
    if (last && held.length && from < last.to) {
      // Both are in the block that the change before this one took in.
      const tail = last.to - from;
      last.added.splice(last.added.length - tail, to - from, ...change.added);
      last.to = Math.max(last.to, to);
      last.ids.push(...change.ids);
      continue;
    }
    wide.push({ids: [...change.ids], from: first, to: end, added});
  }
  return wide;
}
