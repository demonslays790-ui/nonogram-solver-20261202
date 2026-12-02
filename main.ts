// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026"
// (nonogram-solver-01-run-20261202). Written from scratch for this bounty.
//
// Approach: exact DP line solving (every placement of a line's blocks that fits
// the known cells is weighed; cells every placement agrees on are forced),
// propagated to a fixed point over rows and columns, plus cell probing
// (try an unknown cell both ways; a value that contradicts is ruled out, cells
// both trials agree on are kept) and depth-first backtracking search over the
// most constrained line, with the branch value ordered by placement counts.
//
// Budgets are counted in work (line solves), never wall-clock time, so two
// runs on the same set write byte-identical output. No randomness, no clock,
// no network, no files outside /input and /output. Plain JavaScript in a
// .ts file (erasable-syntax safe) so Node 22 runs it as-is.
//
// Usage: node main.ts  (reads $MAKEFUN_INPUT_DIR or /input, writes
// $MAKEFUN_OUTPUT_DIR or /output)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Exact line solving
// ---------------------------------------------------------------------------
// Scratch buffers, reused by every line solve (single-threaded, calls never
// nest inside solveLine itself). Sized for lines up to 128 cells / 64 blocks.
const SW = 129;
const pref = new Uint8Array(65 * SW); // pref[j*SW+i]: first j blocks fit in [0,i)
const suff = new Uint8Array(65 * SW); // suff[j*SW+i]: blocks j..k-1 fit in [i,L)
const emptyCnt = new Int32Array(SW);
const filledCnt = new Int32Array(SW);
const mark = new Int32Array(SW);
const canEmpty = new Uint8Array(128);

/**
 * Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY cells, `clue` the
 * block lengths. Writes the forced value of every cell into `out` (UNKNOWN
 * where the placements disagree) and returns true, or false when no placement
 * of the blocks fits the known cells (a contradiction).
 */
function solveLine(line, L, clue, out) {
  const k = clue.length;
  const W = L + 1;
  emptyCnt[0] = 0;
  filledCnt[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyCnt[i + 1] = emptyCnt[i] + (line[i] === EMPTY ? 1 : 0);
    filledCnt[i + 1] = filledCnt[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyCnt[b] - emptyCnt[a] === 0;
  const noFilled = (a, b) => filledCnt[b] - filledCnt[a] === 0;

  // pref[0][i]: no filled cell in [0,i).
  for (let i = 0; i <= L; i++) pref[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    pref[base] = 0;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      // Cell i-1 left empty: first j blocks already fit in [0,i-1).
      if (line[i - 1] !== FILLED && pref[base + i - 1]) ok = 1;
      else {
        // Block j-1 ends at i, occupying [s,i).
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = pref[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && pref[prev + s - 1]) ok = 1;
        }
      }
      pref[base + i] = ok;
    }
  }
  if (!pref[k * W + L]) return false;

  // suff[k][i]: no filled cell in [i,L).
  for (let i = 0; i <= L; i++) suff[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      // Cell i left empty: blocks j.. fit in [i+1,L).
      if (i < L && line[i] !== FILLED && suff[base + i + 1]) ok = 1;
      else {
        // Block j starts at i, occupying [i,e).
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = suff[k * W + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && suff[next + e + 1]) ok = 1;
        }
      }
      suff[base + i] = ok;
    }
  }

  // A cell can be empty when some split of the blocks leaves it out.
  for (let c = 0; c < L; c++) {
    let e = 0;
    if (line[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (pref[j * W + c] && suff[j * W + c + 1]) { e = 1; break; }
      }
    }
    canEmpty[c] = e;
  }
  // A cell can be filled when some feasible placement of some block covers it.
  for (let i = 0; i <= L; i++) mark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? pref[s] === 1 : s >= 1 && line[s - 1] !== FILLED && pref[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? suff[k * W + e] === 1 : e < L && line[e] !== FILLED && suff[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      mark[s]++;
      mark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += mark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/** The block lengths of one fully-known line of cells. */
function clueOfLine(cells, n) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Propagation
// ---------------------------------------------------------------------------
// Status codes: 0 solved, 1 stuck, 2 contradiction.
const SOLVED = 0;
const STUCK = 1;
const CONTRADICTION = 2;

const lineBuf = new Int8Array(128);
const lineOut = new Int8Array(128);

/**
 * Line solving to a fixed point on `g` (changed in place). Only lines flagged
 * in `dirtyR`/`dirtyC` are (re)processed; pass null for both to start from
 * every line. `work` counts line solves against `work.limit`. A fully-known
 * line is checked directly against its clue, so a grid that only looks solved
 * is never accepted.
 */
function propagate(p, g, work, dirtyR, dirtyC) {
  const W = p.w;
  const H = p.h;
  const rowDirty = dirtyR || new Uint8Array(H).fill(1);
  const colDirty = dirtyC || new Uint8Array(W).fill(1);
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        lineBuf[x] = g[y * W + x];
        if (lineBuf[x] === UNKNOWN) unk++;
      }
      if (unk === 0) {
        if (!sameClue(clueOfLine(lineBuf, W), p.rows[y])) return CONTRADICTION;
        continue;
      }
      if (++work.n > work.limit) return STUCK;
      if (!solveLine(lineBuf, W, p.rows[y], lineOut)) return CONTRADICTION;
      for (let x = 0; x < W; x++) {
        if (lineOut[x] !== lineBuf[x]) {
          g[y * W + x] = lineOut[x];
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        lineBuf[y] = g[y * W + x];
        if (lineBuf[y] === UNKNOWN) unk++;
      }
      if (unk === 0) {
        if (!sameClue(clueOfLine(lineBuf, H), p.cols[x])) return CONTRADICTION;
        continue;
      }
      if (++work.n > work.limit) return STUCK;
      if (!solveLine(lineBuf, H, p.cols[x], lineOut)) return CONTRADICTION;
      for (let y = 0; y < H; y++) {
        if (lineOut[y] !== lineBuf[y]) {
          g[y * W + x] = lineOut[y];
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) return STUCK;
  return SOLVED;
}

/** One trial: `g` copied, `cell` set to `v`, propagated from that cell only. */
function trial(p, g, cell, v, work) {
  const W = p.w;
  const H = p.h;
  const t = g.slice();
  t[cell] = v;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  return { status: propagate(p, t, work, dr, dc), grid: t };
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------
/**
 * Probe unknown cells: each cell tried both ways with propagation only. A
 * value that contradicts is ruled out; cells both trials agree on are kept.
 * `full` tries every unknown cell (most constrained first); otherwise only
 * the cells of the most constrained line. Repeats while a round moves
 * anything. Returns SOLVED (grid solved in place), STUCK or CONTRADICTION.
 */
function probe(p, g, work, full) {
  const W = p.w;
  const H = p.h;
  const maxRounds = full ? 4 : 6;
  const maxTrials = full ? 4000 : 120;
  for (let round = 0; round < maxRounds; round++) {
    const st = propagate(p, g, work);
    if (st !== STUCK) return st;
    if (work.n > work.limit) return STUCK;
    // Candidate cells, most constrained first: fewest unknowns on the
    // cell's row or column. In limited mode only the most constrained
    // line's cells are tried at all.
    const rowUnk = new Int32Array(H);
    const colUnk = new Int32Array(W);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (g[y * W + x] === UNKNOWN) { rowUnk[y]++; colUnk[x]++; }
    let bestCount = Infinity;
    let bestLineCells = null;
    for (let y = 0; y < H; y++)
      if (rowUnk[y] > 0 && rowUnk[y] < bestCount) {
        bestCount = rowUnk[y];
        bestLineCells = [];
        for (let x = 0; x < W; x++) if (g[y * W + x] === UNKNOWN) bestLineCells.push(y * W + x);
      }
    for (let x = 0; x < W; x++)
      if (colUnk[x] > 0 && colUnk[x] < bestCount) {
        bestCount = colUnk[x];
        bestLineCells = [];
        for (let y = 0; y < H; y++) if (g[y * W + x] === UNKNOWN) bestLineCells.push(y * W + x);
      }
    if (!bestLineCells) return STUCK;
    let cells;
    if (full) {
      cells = [];
      for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) cells.push(i);
      cells.sort((a, b) => {
        const ka = rowUnk[(a / W) | 0] < colUnk[a % W] ? rowUnk[(a / W) | 0] : colUnk[a % W];
        const kb = rowUnk[(b / W) | 0] < colUnk[b % W] ? rowUnk[(b / W) | 0] : colUnk[b % W];
        return ka - kb || a - b;
      });
    } else {
      cells = bestLineCells;
    }
    let moved = false;
    let trials = 0;
    for (const cell of cells) {
      if (g[cell] !== UNKNOWN) continue;
      if (++trials > maxTrials || work.n > work.limit) return STUCK;
      const a = trial(p, g, cell, FILLED, work);
      if (work.n > work.limit) return STUCK;
      if (a.status === SOLVED) { g.set(a.grid); return SOLVED; }
      const b = trial(p, g, cell, EMPTY, work);
      if (work.n > work.limit) return STUCK;
      if (b.status === SOLVED && a.status === CONTRADICTION) { g.set(b.grid); return SOLVED; }
      if (a.status === CONTRADICTION && b.status === CONTRADICTION) return CONTRADICTION;
      if (a.status === CONTRADICTION) { g.set(b.grid); moved = true; }
      else if (b.status === CONTRADICTION) { g.set(a.grid); moved = true; }
      else {
        for (let i = 0; i < g.length; i++) {
          if (g[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            g[i] = a.grid[i];
            moved = true;
          }
        }
      }
    }
    if (!moved) return STUCK;
  }
  return STUCK;
}

// ---------------------------------------------------------------------------
// Branch choice: placement counts on the most constrained line
// ---------------------------------------------------------------------------
// Counting DP scratch (counts capped, used only to order branch values).
const CAP = 1000000000;
const cntF = new Float64Array(65 * SW);
const cntB = new Float64Array(65 * SW);

/**
 * For one line, capped counts of feasible placements with each cell filled
 * and with each cell empty. Returns {fill: Float64Array, empty: Float64Array}.
 */
function linePlacementCounts(line, L, clue) {
  const k = clue.length;
  const W = L + 1;
  emptyCnt[0] = 0;
  filledCnt[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyCnt[i + 1] = emptyCnt[i] + (line[i] === EMPTY ? 1 : 0);
    filledCnt[i + 1] = filledCnt[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyCnt[b] - emptyCnt[a] === 0;
  const noFilled = (a, b) => filledCnt[b] - filledCnt[a] === 0;
  const cap = (v) => (v > CAP ? CAP : v);

  for (let i = 0; i <= L; i++) cntF[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    cntF[base] = 0;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (line[i - 1] !== FILLED) v += cntF[base + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v += cntF[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += cntF[prev + s - 1];
      }
      cntF[base + i] = cap(v);
    }
  }
  for (let i = 0; i <= L; i++) cntB[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = L; i >= 0; i--) {
      let v = 0;
      if (i < L && line[i] !== FILLED) v += cntB[base + i + 1];
      const e = i + len;
      if (e <= L && noEmpty(i, e)) {
        if (j === k - 1) v += cntB[k * W + e];
        else if (e < L && line[e] !== FILLED) v += cntB[next + e + 1];
      }
      cntB[base + i] = cap(v);
    }
  }
  const fill = new Float64Array(L);
  const empty = new Float64Array(L);
  for (let c = 0; c < L; c++) {
    if (line[c] !== FILLED) {
      let e = 0;
      for (let j = 0; j <= k; j++) e += cntF[j * W + c] * cntB[j * W + c + 1];
      empty[c] = e > CAP ? CAP : e;
    }
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (c < s || c >= s + len || !noEmpty(s, s + len)) continue;
        const left = j === 0 ? cntF[s] : s >= 1 && line[s - 1] !== FILLED ? cntF[j * W + s - 1] : 0;
        if (!left) continue;
        const e2 = s + len;
        const right = j === k - 1 ? cntB[k * W + e2] : e2 < L && line[e2] !== FILLED ? cntB[(j + 1) * W + e2 + 1] : 0;
        if (!right) continue;
        fill[c] = cap(fill[c] + left * right);
      }
    }
  }
  return { fill, empty };
}

/**
 * Pick the branch cell: the most skewed unknown cell of the most constrained
 * line (fewest unknowns). Returns {cell, values} with the likelier value
 * first (ties: FILLED first). Deterministic throughout.
 */
function pickBranch(p, g) {
  const W = p.w;
  const H = p.h;
  let bestLine = null; // {isRow, idx, cells}
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (g[y * W + x] === UNKNOWN) n++;
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestLine = { isRow: true, idx: y };
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (g[y * W + x] === UNKNOWN) n++;
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestLine = { isRow: false, idx: x };
    }
  }
  if (!bestLine) return null;
  const L = bestLine.isRow ? W : H;
  const line = new Int8Array(L);
  const cells = [];
  if (bestLine.isRow) {
    for (let x = 0; x < W; x++) {
      line[x] = g[bestLine.idx * W + x];
      if (line[x] === UNKNOWN) cells.push(bestLine.idx * W + x);
    }
  } else {
    for (let y = 0; y < H; y++) {
      line[y] = g[y * W + bestLine.idx];
      if (line[y] === UNKNOWN) cells.push(y * W + bestLine.idx);
    }
  }
  const clue = bestLine.isRow ? p.rows[bestLine.idx] : p.cols[bestLine.idx];
  const { fill, empty } = linePlacementCounts(line, L, clue);
  let cell = cells[0];
  let skew = -1;
  let firstVal = FILLED;
  for (const c of cells) {
    const pos = bestLine.isRow ? c % W : (c / W) | 0;
    const f = fill[pos];
    const e = empty[pos];
    const tot = f + e;
    const sk = tot > 0 ? Math.abs(f - e) / tot : 0;
    if (sk > skew || (sk === skew && c < cell)) {
      skew = sk;
      cell = c;
      firstVal = f >= e ? FILLED : EMPTY;
    }
  }
  return { cell, values: firstVal === FILLED ? [FILLED, EMPTY] : [EMPTY, FILLED] };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
function dfs(p, g, work, depth) {
  // Probe (which propagates first). Full probing at the root, where it can
  // collapse a puzzle, and whenever few cells are left; limited probing
  // deeper, where a full pass would cost more than it saves.
  let unk = 0;
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) unk++;
  const pr = probe(p, g, work, depth === 0 || unk <= 500);
  if (pr === SOLVED) return g;
  if (pr === CONTRADICTION || work.n > work.limit || depth > 4000) return null;
  const branch = pickBranch(p, g);
  if (!branch) return null;
  for (const v of branch.values) {
    const g2 = g.slice();
    g2[branch.cell] = v;
    const sol = dfs(p, g2, work, depth + 1);
    if (sol) return sol;
    if (work.n > work.limit) return null;
  }
  return null;
}

/** Solve one puzzle within this run's work budget object. Returns a grid. */
function solvePuzzle(p, work) {
  const g = new Int8Array(p.w * p.h);
  const sol = dfs(p, g, work, 0);
  return sol || g; // unsolved: best partial grid (unknowns written as '.')
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { w: width, h: height, rows, cols };
}

function gridText(p, g) {
  const out = [];
  for (let y = 0; y < p.h; y++) {
    let row = '';
    for (let x = 0; x < p.w; x++) row += g[y * p.w + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Total work budget for the whole set, in line solves. Tuned so a full run
// stays far inside the 60 s wall on one CPU; work-counted, so deterministic.
// The 60-70 tier never solves with this approach (probing leaves ~4000
// unknowns; the reference search burns 800k work on it unsolved), so big
// puzzles are capped hard and the freed work goes to the 40-50 tier, where
// a puzzle sometimes needs ~100k work to fall.
const TOTAL_WORK = 550000;
const BIG_PUZZLE_CAP = 60000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();

// Smallest puzzles first: they solve cheaply, leaving more work for the big ones.
const jobs = ids.map((id) => {
  const p = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  return { id, p, cells: p.w * p.h };
});
jobs.sort((a, b) => a.cells - b.cells);

const work = { n: 0, limit: 0 };
let remaining = TOTAL_WORK;
for (let i = 0; i < jobs.length; i++) {
  const left = jobs.length - i;
  // This puzzle's share of what is left; later (bigger) puzzles inherit
  // whatever earlier ones did not spend. Big puzzles are capped hard (see
  // TOTAL_WORK note above).
  const cap = jobs[i].cells > 3000 ? BIG_PUZZLE_CAP : Infinity;
  work.limit = work.n + Math.min(Math.floor(remaining / left), cap);
  const before = work.n;
  const grid = solvePuzzle(jobs[i].p, work);
  remaining -= work.n - before;
  mkdirSync(join(O, jobs[i].id), { recursive: true });
  writeFileSync(join(O, jobs[i].id, 'solution.txt'), gridText(jobs[i].p, grid));
}
