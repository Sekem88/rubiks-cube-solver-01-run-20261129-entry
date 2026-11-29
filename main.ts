// Rubik's Cube solver — Kociemba two-phase, written from scratch.
//
// One program answers 10 scrambled 3x3x3 cubes (Kociemba facelet strings) with
// the shortest move strings it can find in the half-turn metric, inside one
// 60-second wall budget for the whole set. Deterministic: every budget is a
// fixed node count, never the wall clock, so two runs write identical bytes.
//
// Method (the textbook two-phase algorithm, implemented here from the
// published coordinate definitions):
//   Phase 1 searches the 18 face turns for a cube in the subgroup G1 where
//   every corner and edge is oriented and every middle-slice edge sits in the
//   middle slice. Three small pruning tables (corner twist, edge flip,
//   middle-slice placement) guide an iterative-deepening search.
//   Phase 2 searches only the 10 moves that stay inside G1 (quarter turns of
//   U/D, half turns everywhere) with three more pruning tables (corner
//   permutation, U/D-edge permutation, middle-slice permutation).
//   Several phase-1 solutions are collected and each is finished in phase 2;
//   the shortest total wins. A few deterministic restarts with rotated move
//   orders widen the search. No lookup data is shipped: every table is built
//   from the move definitions at startup by breadth-first search.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/cube.txt (54 facelet letters, Kociemba order)
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model: cubie form (Kociemba). cp/co: 8 corners; ep/eo: 12 edges.
// A move is stored as the permutation it applies: after move m, the cubie at
// position `to` is the one that was at m.cp[to] (same for edges), and its
// orientation grows by m.co[to] (mod 3) / m.eo[to] (mod 2).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
// Corner positions: URF UFL ULB UBR DFR DLF DBL DRB
// Edge positions:   UR UF UL UB DR DF DL DB FR FL BL BR
const N_CORNERS = 8;
const N_EDGES = 12;

// The six quarter turns, as cubie permutations and orientation deltas.
// (The standard published move definitions: U/R/F/D/L/B clockwise as seen
// looking at the face. Half turns and counter turns are composed from these.)
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply a, then b. (c.cp[to] = a.cp[b.cp[to]], etc.)
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: face * 3 + power, power 0 = quarter, 1 = half, 2 = counter.
const MOVE_NAMES = [];
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f];
  const h = composeMove(q, q);
  const c = composeMove(h, q);
  for (const [p, m] of [[0, q], [1, h], [2, c]]) {
    MOVES.push(m);
    MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
  }
}
// Phase-2 moves: quarter turns of U/D, half turns of every face.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

// Apply a move to a cubie state in place (arrays cp, co, ep, eo).
function applyMoveTo(cp, co, ep, eo, m) {
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + m.eo[to]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie state. Facelet order: U R F D L B, nine each.
// A corner's orientation is the index of its U/D-coloured sticker among the
// position's three facelets (listed U/D face first). An edge's orientation is
// 0 when the sticker on the position's primary face (U/D face for U/D slots,
// F/B face for middle-slice slots) carries the cubie's primary colour (its
// U/D colour for U/D edges, its F/B colour for middle-slice edges).
// ---------------------------------------------------------------------------

const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)],
  [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)],
  [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)],
  [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)],
  [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)],
  [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)],
  [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)],
  [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
// Primary colour of each cubie: the first colour listed for it — its U/D
// colour for U/D cubies, its F/B colour for middle-slice edges.
const CORNER_PRIMARY = CORNER_COLOR.map((c) => c[0]);
const EDGE_PRIMARY = EDGE_COLOR.map((c) => c[0]);

function faceletsToCubie(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i].map((k) => s[k]);
    const key = [...fl].sort().join('');
    let cubie = -1;
    for (let j = 0; j < 8; j++) {
      if ([...CORNER_COLOR[j]].sort().join('') === key) { cubie = j; break; }
    }
    if (cubie < 0) return null;
    cp[i] = cubie;
    const primary = CORNER_PRIMARY[cubie];
    co[i] = fl.indexOf(primary);
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i].map((k) => s[k]);
    const key = [...fl].sort().join('');
    let cubie = -1;
    for (let j = 0; j < 12; j++) {
      if ([...EDGE_COLOR[j]].sort().join('') === key) { cubie = j; break; }
    }
    if (cubie < 0) return null;
    ep[i] = cubie;
    const primary = EDGE_PRIMARY[cubie];
    eo[i] = fl[0] === primary ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// Cubie state -> facelet string (for self-checks in development).
function cubieToFacelets(cp, co, ep, eo) {
  const out = new Array(54).fill('?');
  // Centres never move.
  out[4] = 'U'; out[13] = 'R'; out[22] = 'F'; out[31] = 'D'; out[40] = 'L'; out[49] = 'B';
  for (let i = 0; i < 8; i++) {
    const cubie = cp[i];
    const colors = CORNER_COLOR[cubie];
    // The cubie's stickers sit on the position's faces in an order rotated by co.
    for (let k = 0; k < 3; k++) {
      out[CORNER_FACELET[i][k]] = colors[(k - co[i] + 3) % 3];
    }
  }
  for (let i = 0; i < 12; i++) {
    const cubie = ep[i];
    const colors = EDGE_COLOR[cubie];
    out[EDGE_FACELET[i][0]] = eo[i] === 0 ? colors[0] : colors[1];
    out[EDGE_FACELET[i][1]] = eo[i] === 0 ? colors[1] : colors[0];
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (corner orientation, 3^7), flip (edge
// orientation, 2^11), slice (which 4 of 12 slots hold middle-slice edges, and
// their order: C(12,4) * 4!). Phase 2: corner permutation (8!), U/D-edge
// permutation (8!), middle-slice permutation (4!).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// Lehmer code of a permutation (values 0..n-1) -> index 0..n!-1.
function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(idx / f);
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = Math.floor(t / 3);
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = Math.floor(f / 2);
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}
// Slice coordinate: combination of the 4 middle-edge slots (ascending) + order.
// The combination is flipped (494 - comb) so the SOLVED arrangement (middle
// edges in slots 8,9,10,11, comb 494) maps to 0, like every other coordinate.
const SLICE_COMB_MAX = 494; // C(8,1)+C(9,2)+C(10,3)+C(11,4)
function sliceOf(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  let comb = 0;
  for (let k = 0; k < 4; k++) comb += BINOM[slots[k]][k + 1];
  const order = slots.map((s) => ep[s] - 8);
  return (SLICE_COMB_MAX - comb) * 24 + permToIndex(order);
}
function sliceToEp(s) {
  const comb = SLICE_COMB_MAX - Math.floor(s / 24);
  const perm = indexToPerm(s % 24, 4);
  const slots = [];
  let c = comb;
  let need = 4;
  for (let i = 11; i >= 0; i--) {
    if (need === 0) break;
    if (c >= BINOM[i][need]) {
      c -= BINOM[i][need];
      slots.unshift(i);
      need--;
    }
  }
  const ep = new Array(12).fill(-1);
  for (let k = 0; k < 4; k++) ep[slots[k]] = perm[k] + 8;
  // The remaining 8 slots hold the U/D edges in ascending order (any fixed
  // arrangement works: the slice coordinate only tracks middle edges).
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}
function cpOf(cp) { return permToIndex(cp); }
function epUDOf(ep) {
  // U/D edges (0..7) in their slots, in slot order.
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) p.push(ep[i]);
  return permToIndex(p);
}
function slice2Of(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(ep[i] - 8);
  return permToIndex(p);
}

// ---------------------------------------------------------------------------
// Move tables: for each coordinate value and each move, the resulting value.
// Built once at startup by decoding to cubie form, applying the move, and
// re-encoding. Pruning tables: BFS depths from the solved coordinate.
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 11880;
const N_CP = 40320;
const N_EPUD = 40320;
const N_SLICE2 = 24;

function buildMoveTables() {
  const twistMove = new Uint16Array(N_TWIST * 18);
  const flipMove = new Uint16Array(N_FLIP * 18);
  const sliceMove = new Uint16Array(N_SLICE * 18);
  const cpMove = new Uint16Array(N_CP * 10);
  const epMove = new Uint16Array(N_EPUD * 10);
  const slice2Move = new Uint8Array(N_SLICE2 * 10);
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zeroCo = new Array(8).fill(0);
  const zeroEo = new Array(12).fill(0);
  for (let t = 0; t < N_TWIST; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice();
      const c2 = co.slice();
      const ep = idEp.slice();
      const eo = zeroEo.slice();
      applyMoveTo(cp, c2, ep, eo, MOVES[m]);
      twistMove[t * 18 + m] = twistOf(c2);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice();
      const co = zeroCo.slice();
      const ep = idEp.slice();
      const e2 = eo.slice();
      applyMoveTo(cp, co, ep, e2, MOVES[m]);
      flipMove[f * 18 + m] = flipOf(e2);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    const ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice();
      const co = zeroCo.slice();
      const e2 = ep.slice();
      const eo = zeroEo.slice();
      applyMoveTo(cp, co, e2, eo, MOVES[m]);
      sliceMove[s * 18 + m] = sliceOf(e2);
    }
  }
  for (let c = 0; c < N_CP; c++) {
    const cp = indexToPerm(c, 8);
    for (let k = 0; k < 10; k++) {
      const c2 = cp.slice();
      const co = zeroCo.slice();
      const ep = idEp.slice();
      const eo = zeroEo.slice();
      applyMoveTo(c2, co, ep, eo, MOVES[P2_MOVES[k]]);
      cpMove[c * 10 + k] = cpOf(c2);
    }
  }
  for (let e = 0; e < N_EPUD; e++) {
    const p = indexToPerm(e, 8);
    // Rebuild a full edge permutation: U/D edges in slot order per p, middle
    // edges fixed in their slots.
    const ep = new Array(12).fill(-1);
    let u = 0;
    for (let i = 0; i < 12; i++) {
      if (i < 8) ep[i] = p[u++];
    }
    for (let i = 8; i < 12; i++) ep[i] = i;
    for (let k = 0; k < 10; k++) {
      const cp = idCp.slice();
      const co = zeroCo.slice();
      const e2 = ep.slice();
      const eo = zeroEo.slice();
      applyMoveTo(cp, co, e2, eo, MOVES[P2_MOVES[k]]);
      epMove[e * 10 + k] = epUDOf(e2);
    }
  }
  for (let s = 0; s < N_SLICE2; s++) {
    const perm = indexToPerm(s, 4);
    const ep = new Array(12);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = perm[i] + 8;
    for (let k = 0; k < 10; k++) {
      const cp = idCp.slice();
      const co = zeroCo.slice();
      const e2 = ep.slice();
      const eo = zeroEo.slice();
      applyMoveTo(cp, co, e2, eo, MOVES[P2_MOVES[k]]);
      slice2Move[s * 10 + k] = slice2Of(e2);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, slice2Move };
}

function buildPruning(moveTable, nCoords, nMoves) {
  const prun = new Int8Array(nCoords).fill(-1);
  prun[0] = 0;
  const queue = [0];
  let head = 0;
  let depth = 0;
  while (head < queue.length) {
    const levelEnd = queue.length;
    depth++;
    for (; head < levelEnd; head++) {
      const cur = queue[head];
      const base = cur * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const nxt = moveTable[base + m];
        if (prun[nxt] < 0) {
          prun[nxt] = depth;
          queue.push(nxt);
        }
      }
    }
  }
  return prun;
}

// Combined corner-twist + edge-flip pruning table (2187 * 2048 states).
// The separate tables' max is a loose bound; the combined table gives the
// exact twist+flip distance and prunes phase 1 far harder. Built once by
// breadth-first search over the product graph.
const N_TWISTFLIP = N_TWIST * N_FLIP;
function buildTwistFlipPrun(twistMove, flipMove) {
  const prun = new Int8Array(N_TWISTFLIP).fill(-1);
  prun[0] = 0;
  const queue = new Int32Array(N_TWISTFLIP);
  let head = 0;
  let tail = 1;
  queue[0] = 0;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    for (; head < levelEnd; head++) {
      const cur = queue[head];
      const t = (cur / N_FLIP) | 0;
      const f = cur - t * N_FLIP;
      const tb = t * 18;
      const fb = f * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = twistMove[tb + m] * N_FLIP + flipMove[fb + m];
        if (prun[nxt] < 0) {
          prun[nxt] = depth;
          queue[tail++] = nxt;
        }
      }
    }
  }
  return prun;
}

// ---------------------------------------------------------------------------
// Iterative-deepening search. Budgets are fixed node counts, never the clock,
// so two runs produce identical output.
// ---------------------------------------------------------------------------

let TABLES = null;

function buildTables() {
  if (TABLES) return TABLES;
  const mt = buildMoveTables();
  const twistPrun = buildPruning(mt.twistMove, N_TWIST, 18);
  const flipPrun = buildPruning(mt.flipMove, N_FLIP, 18);
  const slicePrun = buildPruning(mt.sliceMove, N_SLICE, 18);
  const twistFlipPrun = buildTwistFlipPrun(mt.twistMove, mt.flipMove);
  const cpPrun = buildPruning(mt.cpMove, N_CP, 10);
  const epPrun = buildPruning(mt.epMove, N_EPUD, 10);
  const slice2Prun = buildPruning(mt.slice2Move, N_SLICE2, 10);
  TABLES = { ...mt, twistPrun, flipPrun, slicePrun, twistFlipPrun, cpPrun, epPrun, slice2Prun };
  return TABLES;
}

// Phase-1 search: collect up to maxSolutionsPerDepth distinct move sequences
// that reach G1 (all three coordinates 0) AT EACH depth, starting at the
// smallest depth that yields any and continuing for `extraDepths` more depths:
// a longer phase 1 can finish with a much shorter phase 2, so the best total
// often comes from a phase-1 solution above the minimal depth. Only solutions
// of exactly the current limit depth are recorded (shorter ones were already
// recorded at their own depth), so deeper depths are not crowded out by
// re-found short solutions.
// moveOrder: the 18 move indices in the order they are tried (rotated per
// restart for variety). Returns { solutions, nodes }.
function searchPhase1(t0, f0, s0, maxSolutionsPerDepth, nodeCap, moveOrder, extraDepths = 0) {
  const T = TABLES;
  const solutions = [];
  let nodes = 0;
  const path = [];
  let firstDepth = -1;
  let solutionsAtLimit = 0;
  const startBound = Math.max(T.twistFlipPrun[t0 * N_FLIP + f0], T.slicePrun[s0]);
  // Depth-first search with bound pruning, depth limit `limit`.
  function dfs(t, f, s, depth, limit, prevFace) {
    if (solutionsAtLimit >= maxSolutionsPerDepth || nodes >= nodeCap) return;
    nodes++;
    const h = Math.max(T.twistFlipPrun[t * N_FLIP + f], T.slicePrun[s]);
    if (depth + h > limit) return;
    if (h === 0) {
      // Record only solutions of exactly this limit's depth; a shorter one
      // was already recorded when its own depth was the limit.
      if (depth === limit) {
        solutions.push(path.slice());
        solutionsAtLimit++;
      }
      return;
    }
    if (depth === limit) return;
    for (let k = 0; k < 18; k++) {
      const m = moveOrder[k];
      const face = Math.floor(m / 3);
      if (face === prevFace) continue;
      path.push(m);
      dfs(T.twistMove[t * 18 + m], T.flipMove[f * 18 + m], T.sliceMove[s * 18 + m],
        depth + 1, limit, face);
      path.pop();
      if (solutionsAtLimit >= maxSolutionsPerDepth || nodes >= nodeCap) return;
    }
  }
  for (let limit = startBound; limit <= 12; limit++) {
    solutionsAtLimit = 0;
    dfs(t0, f0, s0, 0, limit, -1);
    if (solutions.length > 0) {
      if (firstDepth < 0) firstDepth = limit;
      if (limit >= firstDepth + extraDepths) break;
    }
    if (nodes >= nodeCap) break;
  }
  return { solutions, nodes };
}

// Phase-2 search: the shortest move sequence (over the 10 G1 moves) that
// solves the cube. Returns { solution, nodes } (solution null if none found
// within maxDepth / nodeCap).
function searchPhase2(c0, e0, s0, maxDepth, nodeCap, moveOrder) {
  const T = TABLES;
  let nodes = 0;
  const path = [];
  let found = null;
  const startBound = Math.max(T.cpPrun[c0], T.epPrun[e0], T.slice2Prun[s0]);
  function dfs(c, e, s, depth, limit, prevFace) {
    if (found !== null || nodes >= nodeCap) return;
    nodes++;
    const h = Math.max(T.cpPrun[c], T.epPrun[e], T.slice2Prun[s]);
    if (depth + h > limit) return;
    if (h === 0) {
      found = path.slice();
      return;
    }
    if (depth === limit) return;
    for (let k = 0; k < 10; k++) {
      const mk = moveOrder[k];
      const m = P2_MOVES[mk];
      const face = Math.floor(m / 3);
      if (face === prevFace) continue;
      path.push(m);
      dfs(T.cpMove[c * 10 + mk], T.epMove[e * 10 + mk], T.slice2Move[s * 10 + mk],
        depth + 1, limit, face);
      path.pop();
      if (found !== null || nodes >= nodeCap) return;
    }
  }
  for (let limit = startBound; limit <= maxDepth; limit++) {
    dfs(c0, e0, s0, 0, limit, -1);
    if (found !== null || nodes >= nodeCap) break;
  }
  return { solution: found, nodes };
}

// Phase-2 "find any" search: the FIRST move sequence (over the 10 G1 moves)
// that solves the cube within maxDepth, without proving minimality. At each
// node the children are tried in order of increasing resulting heuristic, so
// the search dives toward a solution instead of proving a depth empty. This
// is much faster than the minimal search when only a solution better than the
// current best total is needed. Returns { solution, nodes }.
function searchPhase2Any(c0, e0, s0, maxDepth, nodeCap, moveOrder) {
  const T = TABLES;
  let nodes = 0;
  const path = [];
  let found = null;
  const startBound = Math.max(T.cpPrun[c0], T.epPrun[e0], T.slice2Prun[s0]);
  if (startBound > maxDepth) return { solution: null, nodes: 0 };
  function dfs(c, e, s, depth, prevFace) {
    if (found !== null || nodes >= nodeCap) return;
    nodes++;
    const h = Math.max(T.cpPrun[c], T.epPrun[e], T.slice2Prun[s]);
    if (depth + h > maxDepth) return;
    if (h === 0) {
      found = path.slice();
      return;
    }
    if (depth === maxDepth) return;
    // Order children by resulting heuristic (ascending), best first.
    const scored = [];
    for (let k = 0; k < 10; k++) {
      const mk = moveOrder[k];
      const m = P2_MOVES[mk];
      const face = Math.floor(m / 3);
      if (face === prevFace) continue;
      const nc = T.cpMove[c * 10 + mk];
      const ne = T.epMove[e * 10 + mk];
      const ns = T.slice2Move[s * 10 + mk];
      const nh = Math.max(T.cpPrun[nc], T.epPrun[ne], T.slice2Prun[ns]);
      if (depth + 1 + nh > maxDepth) continue;
      scored.push({ mk, m, nc, ne, ns, nh });
    }
    scored.sort((a, b) => a.nh - b.nh);
    for (const ch of scored) {
      path.push(ch.m);
      dfs(ch.nc, ch.ne, ch.ns, depth + 1, Math.floor(ch.m / 3));
      path.pop();
      if (found !== null || nodes >= nodeCap) return;
    }
  }
  dfs(c0, e0, s0, 0, -1);
  return { solution: found, nodes };
}

// Rotate an array of move indices by r positions (deterministic restarts).
function rotatedOrder(n, r) {
  const order = [];
  for (let i = 0; i < n; i++) order.push((i + r) % n);
  return order;
}

// Node budgets (fixed counts: deterministic across runs).
const P1_NODE_CAP = 12000000; // per cube, shared across restarts
const P2_NODE_CAP = 10000000; // per phase-1 solution
const P1_SOLUTIONS_PER_DEPTH = 6; // phase-1 solutions collected per depth level
const P1_EXTRA_DEPTHS = 3; // also collect phase-1 solutions above minimal depth
const MAX_RESTARTS = 4;
const MAX_P2_TRIES = 60; // phase-2 searches per cube at most

// Solve one cube (cubie state). Returns the move-index array.
function solveCube(cubie, cubeIndex) {
  const T = TABLES;
  const { cp, co, ep, eo } = cubie;
  const t0 = twistOf(co);
  const f0 = flipOf(eo);
  const s0 = sliceOf(ep);
  if (t0 === 0 && f0 === 0 && s0 === 0 && cpOf(cp) === 0 && epUDOf(ep) === 0 && slice2Of(ep) === 0) {
    return [];
  }
  let best = null; // { moves, total }
  let p1NodesLeft = P1_NODE_CAP;
  const seenP1 = new Set();
  // Collect phase-1 candidates across restarts and depths first, then rank
  // them by their optimistic total (phase-1 length + phase-2 lower bound) so
  // the most promising phase-2 searches run first and tighten the bound.
  const candidates = []; // { p1, lb2, optimistic }
  for (let r = 0; r < MAX_RESTARTS; r++) {
    if (p1NodesLeft <= 0) break;
    const order18 = rotatedOrder(18, (cubeIndex * 7 + r * 5) % 18);
    const { solutions, nodes } = searchPhase1(t0, f0, s0, P1_SOLUTIONS_PER_DEPTH,
      p1NodesLeft, order18, P1_EXTRA_DEPTHS);
    p1NodesLeft -= nodes;
    for (const p1 of solutions) {
      const key = p1.join(',');
      if (seenP1.has(key)) continue;
      seenP1.add(key);
      const c2 = cp.slice();
      const o2 = co.slice();
      const e2 = ep.slice();
      const w2 = eo.slice();
      for (const m of p1) applyMoveTo(c2, o2, e2, w2, MOVES[m]);
      const lb2 = Math.max(T.cpPrun[cpOf(c2)], T.epPrun[epUDOf(e2)], T.slice2Prun[slice2Of(e2)]);
      candidates.push({ p1, lb2, optimistic: p1.length + lb2, cp: cpOf(c2), ep: epUDOf(e2), s2: slice2Of(e2) });
    }
    if (solutions.length === 0) break;
  }
  candidates.sort((a, b) => a.optimistic - b.optimistic);
  let p2Tries = 0;
  for (const cand of candidates) {
    if (best !== null && best.total <= 19) break;
    if (p2Tries >= MAX_P2_TRIES) break;
    // Only a phase 2 strictly better than the current best is worth finding.
    const maxP2 = best === null ? 18 : best.total - cand.p1.length - 1;
    if (maxP2 < cand.lb2) continue;
    p2Tries++;
    const order10 = rotatedOrder(10, (cubeIndex * 3 + p2Tries * 2) % 10);
    const { solution: p2 } = searchPhase2(cand.cp, cand.ep, cand.s2,
      maxP2, P2_NODE_CAP, order10);
    if (p2 === null) continue;
    const total = cand.p1.length + p2.length;
    if (best === null || total < best.total) {
      best = { moves: cand.p1.concat(p2), total };
      if (total <= 18) return best.moves;
    }
  }
  if (best !== null) return best.moves;
  // Last resort: one phase-1 solution with a much larger phase-2 budget.
  // (A non-solving answer scores 0 for the cube, so this must not fail.)
  const { solutions } = searchPhase1(t0, f0, s0, 1, 1000000, rotatedOrder(18, 0));
  if (solutions.length === 0) return [];
  const p1 = solutions[0];
  const c2 = cp.slice();
  const o2 = co.slice();
  const e2 = ep.slice();
  const w2 = eo.slice();
  for (const m of p1) applyMoveTo(c2, o2, e2, w2, MOVES[m]);
  const { solution: p2 } = searchPhase2(cpOf(c2), epUDOf(e2), slice2Of(e2),
    18, P2_NODE_CAP * 3, rotatedOrder(10, 0));
  return p1.concat(p2 === null ? [] : p2);
}

// ---------------------------------------------------------------------------
// Entry point: read every cube.txt, solve, write solution.txt.
// ---------------------------------------------------------------------------

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  const ids = readdirSync(inputDir).sort();
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cubie = faceletsToCubie(facelets);
    if (cubie === null) throw new Error(id + ': cube.txt names no cube');
    const moves = solveCube(cubie, k);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'),
      moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

import { fileURLToPath } from 'node:url';

export { BASIC, MOVES, MOVE_NAMES, P2_MOVES, N_FLIP, applyMoveTo, faceletsToCubie,
  cubieToFacelets, twistOf, twistToCo, flipOf, flipToEo, sliceOf, sliceToEp,
  cpOf, epUDOf, slice2Of, permToIndex, indexToPerm, buildTables, searchPhase1,
  searchPhase2, searchPhase2Any, solveCube };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
