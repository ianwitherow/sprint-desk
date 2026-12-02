// Line diff (Myers, O(ND)) rendered as unified-diff hunks, for showing pull request changes to Claude.

const MAX_EDITS = 3000;

/** Each trace step keeps only the diagonals reachable at that depth, so memory grows with edits squared, not file size. */
function editScript(a, b) {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  for (let d = 0; d <= Math.min(max, MAX_EDITS); d++) {
    trace.push({ d, row: v.slice(Math.max(0, max - d), max + d + 1), off: Math.max(0, max - d) });
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) x++, y++;
      v[max + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, max);
    }
  }
  return null;
}

function backtrack(trace, a, b, max) {
  const ops = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const { row, off } = trace[d];
    const v = { at: (i) => row[i - off] };
    const k = x - y;
    const prevK = k === -d || (k !== d && v.at(max + k - 1) < v.at(max + k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : v.at(max + prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) ops.push({ t: ' ', a: --x, b: --y });
    if (d > 0) {
      if (x === prevX) ops.push({ t: '+', b: --y });
      else ops.push({ t: '-', a: --x });
    }
  }
  return ops.reverse();
}

/** Unified diff of two texts with `context` lines around each change. Returns '' when they are the same. */
export function unifiedDiff(before, after, { context = 3, maxLines = 6000 } = {}) {
  const a = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const b = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n');
  if (a.length + b.length > maxLines * 2) return `(file too large to diff here: ${a.length} -> ${b.length} lines)`;
  const ops = editScript(a, b);
  if (!ops) return `(too many changes to diff here: ${a.length} -> ${b.length} lines)`;
  const changed = ops.map((o, i) => (o.t !== ' ' ? i : -1)).filter((i) => i >= 0);
  if (!changed.length) return '';
  const hunks = [];
  let start = Math.max(0, changed[0] - context);
  let end = Math.min(ops.length, changed[0] + context + 1);
  for (const i of changed.slice(1)) {
    if (i - context <= end) end = Math.min(ops.length, i + context + 1);
    else {
      hunks.push([start, end]);
      start = Math.max(0, i - context);
      end = Math.min(ops.length, i + context + 1);
    }
  }
  hunks.push([start, end]);
  const out = [];
  for (const [s, e] of hunks) {
    const slice = ops.slice(s, e);
    const firstA = slice.find((o) => o.a !== undefined)?.a ?? 0;
    const firstB = slice.find((o) => o.b !== undefined)?.b ?? 0;
    const countA = slice.filter((o) => o.t !== '+').length;
    const countB = slice.filter((o) => o.t !== '-').length;
    out.push(`@@ -${firstA + 1},${countA} +${firstB + 1},${countB} @@`);
    for (const o of slice) out.push(`${o.t}${o.t === '+' ? b[o.b] : a[o.a]}`);
  }
  return out.join('\n');
}
