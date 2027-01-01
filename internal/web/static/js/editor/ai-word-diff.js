// Highlighting is presentation only. Never use these ranges to apply edits.
// A shared budget bounds quadratic work across the entire review, not per row.
export function changedRanges(before, after, budget, {joined = true} = {}) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  const low = (value, offset) =>
    offset < value.length &&
    value.charCodeAt(offset) >= 0xdc00 &&
    value.charCodeAt(offset) <= 0xdfff;
  if (start && (low(before, start) || low(after, start))) start--;
  let leftEnd = before.length,
    rightEnd = after.length;
  while (leftEnd > start && rightEnd > start && before[leftEnd - 1] === after[rightEnd - 1]) {
    leftEnd--;
    rightEnd--;
  }
  if (low(before, leftEnd) || low(after, rightEnd)) {
    leftEnd++;
    rightEnd++;
  }
  const fallback = {
    before: leftEnd > start ? [[start, leftEnd]] : [],
    after: rightEnd > start ? [[start, rightEnd]] : [],
  };
  if (
    !fallback.before.length ||
    !fallback.after.length ||
    leftEnd - start > 16384 ||
    rightEnd - start > 16384 ||
    budget.cells <= 0 ||
    budget.marks <= 0
  )
    return fallback;
  const tokenize = (value, end) => {
    const tokens = [];
    for (const match of value.slice(start, end).matchAll(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu)) {
      if (tokens.length >= 512) return null;
      tokens.push({
        value: match[0],
        start: start + match.index,
        end: start + match.index + match[0].length,
      });
    }
    return tokens;
  };
  const left = tokenize(before, leftEnd),
    right = tokenize(after, rightEnd);
  if (!left || !right) return fallback;
  const width = right.length + 1,
    cells = (left.length + 1) * width;
  if (cells > Math.min(65536, budget.cells)) return fallback;
  budget.cells -= cells;
  const table = new Uint16Array(cells);
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      table[i * width + j] =
        left[i].value === right[j].value
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
  const result = {before: [], after: []};
  const add = (ranges, token) => {
    const last = ranges.at(-1);
    if (last && last[1] === token.start) last[1] = token.end;
    else ranges.push([token.start, token.end]);
  };
  let i = 0,
    j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i].value === right[j].value) {
      i++;
      j++;
    } else if (
      j < right.length &&
      (i === left.length || table[i * width + j + 1] > table[(i + 1) * width + j])
    )
      add(result.after, right[j++]);
    else add(result.before, left[i++]);
  }
  // Changed words separated only by spaces read as one change, so they highlight as one run.
  const join = (value, ranges) =>
    ranges.reduce((joined, range) => {
      const last = joined.at(-1);
      if (last && !value.slice(last[1], range[0]).trim()) last[1] = range[1];
      else joined.push([...range]);
      return joined;
    }, []);
  if (joined) {
    result.before = join(before, result.before);
    result.after = join(after, result.after);
  }
  const marks = result.before.length + result.after.length;
  if (marks > budget.marks) return fallback;
  budget.marks -= marks;
  return result;
}

const isWord = (value, index) => /[\p{L}\p{N}_]/u.test(value[index] ?? '');

// The same changes in order, each with its range in both texts, so that one line can show
// both. A change covers whole words.
export function wordChanges(before, after, budget) {
  const ranges = changedRanges(before, after, budget, {joined: false});
  const changes = [];
  let [left, right, i, j] = [0, 0, 0, 0];
  while (i < ranges.before.length || j < ranges.after.length) {
    const removed = ranges.before[i];
    const added = ranges.after[j];
    const kept = Math.min((removed?.[0] ?? Infinity) - left, (added?.[0] ?? Infinity) - right);
    let [start, end] = [left + kept, left + kept];
    let [nextStart, nextEnd] = [right + kept, right + kept];
    if (removed?.[0] === start) [, end] = ranges.before[i++];
    if (added?.[0] === nextStart) [, nextEnd] = ranges.after[j++];
    [left, right] = [end, nextEnd];
    const opens = (end > start && isWord(before, start)) || isWord(after, nextStart);
    const closes =
      (end > start && isWord(before, end - 1)) ||
      (nextEnd > nextStart && isWord(after, nextEnd - 1));
    if (opens && (end > start || nextEnd > nextStart))
      while (start && nextStart && isWord(before, start - 1)) {
        start--;
        nextStart--;
      }
    if (closes)
      while (isWord(before, end) && before[end] === after[nextEnd]) {
        end++;
        nextEnd++;
      }
    const last = changes.at(-1);
    const gap = last && before.slice(last.before[1], start);
    const replaces = ({before: [from, to]}) => to > from;
    const near =
      last && (start <= last.before[1] || (!gap.trim() && (replaces(last) || end > start)));
    if (near) {
      last.before[1] = Math.max(last.before[1], end);
      last.after[1] = Math.max(last.after[1], nextEnd);
    } else changes.push({before: [start, end], after: [nextStart, nextEnd]});
  }
  return changes;
}
