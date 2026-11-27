// A faster drop-in for makefun-diff 1.0.0.
//
// Written from scratch for the "Diff two texts faster" bounty. It returns
// exactly the patch makefun-diff 1.0.0 returns for the same input, but
// spends far less CPU getting there.
//
// How it works, in brief:
//   1. Each text is cut into lines once (split after every "\n"; a last line
//      with no "\n" counts too), and every distinct line is given a small
//      integer id. All later comparisons are integer compares.
//   2. The lines both texts share at the start, then at the end, are kept.
//   3. Between them, Myers's greedy search runs over the integer ids: for
//      each edit count d and each diagonal k it keeps the furthest old-line
//      count reached, taking the deletion when a deletion and an insertion
//      reach the same point, and following every run of equal lines as far
//      as it goes. The furthest counts of every d are kept in typed arrays,
//      so the winning path is walked back from the end without ever
//      building the path objects the reference builds at every step.
//   4. The runs are turned into the patch: one header line, then hunks of
//      at most 3 kept lines of context around each change run, with runs at
//      most 6 kept lines apart sharing a hunk, deletions before insertions,
//      and a "%" line after any line the text ends without a newline.
//
// Nothing is cached from one case to the next, nothing reads a clock, and
// the output depends only on the input, so two runs print byte for byte
// the same answers.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Line spans of a text: starts[i], ends[i] bound line i, end including its "\n" when it has one. */
function lineSpans(text) {
  const starts = [];
  const ends = [];
  let s = 0;
  for (;;) {
    const i = text.indexOf('\n', s);
    if (i === -1) break;
    starts.push(s);
    ends.push(i + 1);
    s = i + 1;
  }
  if (s < text.length) {
    starts.push(s);
    ends.push(text.length);
  }
  return { starts, ends };
}

/** The integer id of every line of a text, sharing one id table for both texts of a case. */
function internIds(text, spans, table) {
  const ids = new Int32Array(spans.starts.length);
  for (let i = 0; i < spans.starts.length; i++) {
    const line = text.slice(spans.starts[i], spans.ends[i]);
    let id = table.get(line);
    if (id === undefined) {
      id = table.size;
      table.set(line, id);
    }
    ids[i] = id;
  }
  return ids;
}

/**
 * The edit runs of the middle slices a[0..n) into b[0..m), as { kind, count }
 * in order. Runs the forward search keeping every d's furthest counts, then
 * walks the winning path back. kind is KEEP, DELETE or INSERT.
 */
function middleRuns(a, n, b, m) {
  if (n === 0 && m === 0) return [];
  // Vs[d] is the furthest old-line count reached on each diagonal k of d
  // edits, at index k + d; -1 means that diagonal was never reached.
  const Vs = [];
  // d = 0: the opening run of equal lines.
  let row = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  row[0] = x;
  Vs.push(row);
  let winD = 0;
  let winK = 0;
  if (x !== n || y !== m) {
    let found = false;
    for (let d = 1; d <= n + m && !found; d++) {
      const prev = Vs[d - 1];
      const off = d - 1;
      const cur = new Int32Array(2 * d + 1);
      // k = -d: only an insertion can start this diagonal.
      let px = -1;
      let py = 0;
      {
        const fromIns = prev[0];
        if (fromIns >= 0 && fromIns - (-d + 1) < m) {
          px = fromIns;
          py = px + d;
          while (px < n && py < m && a[px] === b[py]) {
            px++;
            py++;
          }
          cur[0] = px;
          if (px === n && py === m) {
            winD = d;
            winK = -d;
            found = true;
          }
        } else {
          cur[0] = -1;
        }
      }
      // Middle diagonals: both a deletion and an insertion are in range.
      // iDel/iIns walk the previous row in step with k.
      let iDel = 0;
      let iIns = 2;
      let iCur = 2;
      for (let k = -d + 2; k <= d - 2; k += 2) {
        const fromDel = prev[iDel];
        const fromIns = prev[iIns];
        iDel += 2;
        iIns += 2;
        const canDel = fromDel >= 0 && fromDel < n;
        const canIns = fromIns >= 0 && fromIns - (k + 1) < m;
        if (!canDel && !canIns) {
          cur[iCur] = -1;
          iCur += 2;
          continue;
        }
        // Further into the old text wins; the deletion wins a tie.
        px = canDel && (!canIns || fromDel + 1 >= fromIns) ? fromDel + 1 : fromIns;
        py = px - k;
        while (px < n && py < m && a[px] === b[py]) {
          px++;
          py++;
        }
        cur[iCur] = px;
        iCur += 2;
        if (px === n && py === m) {
          winD = d;
          winK = k;
          found = true;
          break;
        }
      }
      // k = d: only a deletion can start this diagonal.
      if (!found) {
        const fromDel = prev[2 * d - 2];
        if (fromDel >= 0 && fromDel < n) {
          px = fromDel + 1;
          py = px - d;
          while (px < n && py < m && a[px] === b[py]) {
            px++;
            py++;
          }
          cur[2 * d] = px;
          if (px === n && py === m) {
            winD = d;
            winK = d;
            found = true;
          }
        } else {
          cur[2 * d] = -1;
        }
      }
      Vs.push(cur);
    }
    if (!found) throw new Error('diff: the search ended without reaching both ends');
  }
  // Walk the winning path back, collecting single moves and kept runs.
  const rev = [];
  let kx = Vs[winD][winK + winD];
  let ky = kx - winK;
  let k = winK;
  for (let d = winD; d >= 1; d--) {
    const prev = Vs[d - 1];
    const off = d - 1;
    const fromDel = k >= 2 - d ? prev[k - 1 + off] : -1;
    const fromIns = k <= d - 2 ? prev[k + 1 + off] : -1;
    const canDel = fromDel >= 0 && fromDel < n;
    const canIns = fromIns >= 0 && fromIns - (k + 1) < m;
    const del = canDel && (!canIns || fromDel + 1 >= fromIns);
    const xPrev = del ? fromDel : fromIns;
    const mx = del ? xPrev + 1 : xPrev;
    const my = mx - k;
    let kept = 0;
    while (kx > mx && ky > my && a[kx - 1] === b[ky - 1]) {
      kx--;
      ky--;
      kept++;
    }
    kx = mx;
    ky = my;
    if (kept > 0) rev.push({ kind: KEEP, count: kept });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    kx = xPrev;
    ky = xPrev - (del ? k - 1 : k + 1);
    k = del ? k - 1 : k + 1;
  }
  if (kx > 0) rev.push({ kind: KEEP, count: kx });
  // Reverse and merge neighbours of one kind into runs.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** One line as the patch writes it: its op, the line, and "%" on a line of its own when it had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  const oldSpans = lineSpans(oldText);
  const newSpans = lineSpans(newText);
  const table = new Map();
  const a = internIds(oldText, oldSpans, table);
  const b = internIds(newText, newSpans, table);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = middleRuns(a.subarray(prefix, n - suffix), n - prefix - suffix, b.subarray(prefix, m - suffix), m - prefix - suffix);
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldText.slice(oldSpans.starts[at], oldSpans.ends[at])));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldText.slice(oldSpans.starts[c.o + i], oldSpans.ends[c.o + i])));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newText.slice(newSpans.starts[c.p + i], newSpans.ends[c.p + i])));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldText.slice(oldSpans.starts[at], oldSpans.ends[at])));
  }
  return out.join('');
}
