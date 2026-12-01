// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from
// scratch for the make.fun "Build the best Rubik's Cube solver" bounty.
// One program answers 10 scrambled cubes (cube.txt, Kociemba facelet order) with
// the shortest move strings it can find inside a fixed, deterministic node
// budget. No clock, no randomness: two runs write the same bytes.
//
// Strategy: phase 1 drives the cube into the subgroup G1 = <U, D, R2, F2, L2, B2>
// (corners/edges oriented, middle-slice edges in the middle slice), phase 2
// solves inside G1. Phase 1 is searched by iterative deepening; at every G1
// state reached, phase 2 is searched for the shortest completion. The search
// keeps going after its first solution until the node budget is spent, keeping
// the shortest solution found. Pruning tables are built once by BFS.
//
// Coordinates (Kociemba's, standard): twist (corner orientation, 2187),
// flip (edge orientation, 2048), slice (middle-edge positions, 495),
// URFtoDLF (corners 0..5, 20160), URtoDF (edges 0..5, 20160),
// URtoUL (edges 0..2, 1320), UBtoDF (edges 3..5, 1320), corner parity.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). A quarter turn is a cubie permutation + orientation delta.

const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7;
const FR = 8, FL = 9, BL = 10, BR = 11;

// The six clockwise quarter turns. cp[i] = corner now at position i came from
// cp[i]; co[i] = orientation added there. Same for edges.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const FACES = 'URFDLB';
export const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + s);

export class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  // Apply one BASIC quarter turn to the corners only / edges only.
  cornerTurn(m) {
    const cp = new Array(8), co = new Array(8);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[m.cp[i]]; co[i] = (this.co[m.cp[i]] + m.co[i]) % 3; }
    this.cp = cp; this.co = co;
  }
  edgeTurn(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[m.ep[i]]; eo[i] = (this.eo[m.ep[i]] + m.eo[i]) % 2; }
    this.ep = ep; this.eo = eo;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet positions (0..53, faces U R F D L B, nine each row by row) of each
// cubie's facelets, from the net: U on top, F below U, D below F, L left of F,
// R right of F, B right of R. CORNER_FACELET[c] lists the facelets of corner c
// in the order U/D, then the two side faces; EDGE_FACELET likewise.
const fl = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function cubeFromFacelets(s) {
  const cube = new Cube();
  // Corners: identify the cubie by its three colours; orientation is 0 when
  // its U/D colour sits on the U/D facelet (always the first listed), else 1
  // or 2 by which facelet holds it.
  for (let pos = 0; pos < 8; pos++) {
    const f0 = s[CORNER_FACELET[pos][0]], f1 = s[CORNER_FACELET[pos][1]], f2 = s[CORNER_FACELET[pos][2]];
    let cubie = -1;
    for (let c = 0; c < 8; c++) {
      const col = CORNER_COLOR[c];
      if (col.includes(f0) && col.includes(f1) && col.includes(f2)) { cubie = c; break; }
    }
    if (cubie < 0) return null;
    cube.cp[pos] = cubie;
    const ud = CORNER_COLOR[cubie][0]; // 'U' or 'D'
    cube.co[pos] = f0 === ud ? 0 : f1 === ud ? 1 : 2;
  }
  // Edges: orientation follows the colour order on the position's two
  // facelets. The first listed facelet is the position's primary face; an
  // edge is oriented (0) when its two colours sit on the facelets in the
  // order its name lists them, flipped (1) when they are swapped.
  for (let pos = 0; pos < 12; pos++) {
    const a = s[EDGE_FACELET[pos][0]], b = s[EDGE_FACELET[pos][1]];
    let cubie = -1, o = 0;
    for (let e = 0; e < 12; e++) {
      if (EDGE_COLOR[e][0] === a && EDGE_COLOR[e][1] === b) { cubie = e; o = 0; break; }
    }
    if (cubie < 0) {
      for (let e = 0; e < 12; e++) {
        if (EDGE_COLOR[e][0] === b && EDGE_COLOR[e][1] === a) { cubie = e; o = 1; break; }
      }
    }
    if (cubie < 0) return null;
    cube.ep[pos] = cubie;
    cube.eo[pos] = o;
  }
  return cube;
}

// The facelet string of this cube (inverse of cubeFromFacelets).
export function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Apply a move (0..17, face*3 + power-1) to a cube.
export function applyMove(cube, m) {
  const face = (m / 3) | 0, power = (m % 3) + 1;
  for (let i = 0; i < power; i++) { cube.cornerTurn(BASIC[face]); cube.edgeTurn(BASIC[face]); }
}

// ------------------------------------------------------------------ coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Factorial ranking of a permutation of 0..n-1 given as an array (Lehmer code).
function permRank(p) {
  let r = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    r += c * FACT[p.length - 1 - i];
  }
  return r;
}
function permUnrank(n, r, out) {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (r / f) | 0;
    r -= k * f;
    out[i] = items.splice(k, 1)[0];
  }
}

// Combination ranking (colex): positions p[0] < p[1] < ... < p[k-1] chosen from
// 0..n-1 -> rank = sum C(p[i], i+1).
function combRank(pos) {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += cnk(pos[i], i + 1);
  return r;
}
function combUnrank(n, k, r, out) {
  // Recover positions greedily from the largest.
  let x = n - 1;
  for (let i = k - 1; i >= 0; i--) {
    while (cnk(x, i + 1) > r) x--;
    out[i] = x;
    r -= cnk(x, i + 1);
    x--;
  }
}

export const coord = {
  twistGet(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
  twistSet(c, v) {
    let s = 0;
    for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; s += c.co[i]; v = (v / 3) | 0; }
    c.co[7] = (3 - (s % 3)) % 3;
  },
  flipGet(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
  flipSet(c, v) {
    let s = 0;
    for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; s += c.eo[i]; v = (v / 2) | 0; }
    c.eo[11] = (2 - (s % 2)) % 2;
  },
  // FRtoBR: positions of the 4 middle edges (8..11) among the 12 slots (colex
  // rank 0..494) times their order (0..23). slice = (FRtoBR / 24) | 0.
  frtobrGet(c) {
    const pos = [], order = [];
    for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) { pos.push(i); order.push(c.ep[i] - 8); }
    return combRank(pos) * 24 + permRank(order);
  },
  frtobrSet(c, v) {
    const comb = (v / 24) | 0, perm = v % 24;
    const pos = [0, 0, 0, 0];
    combUnrank(12, 4, comb, pos);
    const order = [0, 0, 0, 0];
    permUnrank(4, perm, order);
    for (let i = 0; i < 12; i++) c.ep[i] = -1;
    for (let i = 0; i < 4; i++) c.ep[pos[i]] = 8 + order[i];
    for (let i = 0; i < 12; i++) c.eo[i] = 0;
    for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  },
  // URFtoDLF: positions of corners 0..5 among the 8 slots (0..27) times their
  // order (0..719). Only meaningful for phase 2; built the same way.
  urftodlfGet(c) {
    const pos = [], order = [];
    for (let i = 0; i < 8; i++) if (c.cp[i] >= 0 && c.cp[i] <= 5) { pos.push(i); order.push(c.cp[i]); }
    return combRank(pos) * 720 + permRank(order);
  },
  urftodlfSet(c, v) {
    const comb = (v / 720) | 0, perm = v % 720;
    const pos = [0, 0, 0, 0, 0, 0];
    combUnrank(8, 6, comb, pos);
    const order = [0, 0, 0, 0, 0, 0];
    permUnrank(6, perm, order);
    for (let i = 0; i < 8; i++) c.cp[i] = -1;
    for (let i = 0; i < 6; i++) c.cp[pos[i]] = order[i];
    for (let i = 0; i < 8; i++) c.co[i] = 0;
    for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
  },
  // URtoDF: positions of edges 0..5 among the 8 U/D slots (0..27) times their
  // order (0..719). Only meaningful inside G1 (middle edges in the middle).
  urtodfGet(c) {
    const pos = [], order = [];
    for (let i = 0; i < 8; i++) if (c.ep[i] >= 0 && c.ep[i] <= 5) { pos.push(i); order.push(c.ep[i]); }
    return combRank(pos) * 720 + permRank(order);
  },
  urtodfSet(c, v) {
    const comb = (v / 720) | 0, perm = v % 720;
    const pos = [0, 0, 0, 0, 0, 0];
    combUnrank(8, 6, comb, pos);
    const order = [0, 0, 0, 0, 0, 0];
    permUnrank(6, perm, order);
    for (let i = 0; i < 12; i++) c.ep[i] = -1;
    for (let i = 0; i < 6; i++) c.ep[pos[i]] = order[i];
    for (let i = 0; i < 12; i++) c.eo[i] = 0;
    for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  },
};

export function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

function cloneCube(c) {
  const d = new Cube();
  d.cp = c.cp.slice(); d.co = c.co.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
  return d;
}

// ------------------------------------------------------------------ tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495;
const N_URFTODLF = 20160, N_URTODF = 20160, N_SLICE2 = 24;
// Inside G1 the four middle edges sit in the middle slots (8..11); that
// combination ranks 494 in the colex order used here.
const SLICE_G1 = 494;

// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 = none yet): never the same
// face twice running, and opposite faces only in the order U D, R L, F B.
function nextList(last, onlyG1) {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) {
      const m = face * 3 + p;
      if (!onlyG1 || IN_MOVES2[m]) out.push(m);
    }
  }
  return Int8Array.from(out);
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextList(last, false));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextList(last, true));

const T = {};

// A coordinate's move table: table[i * 18 + m] is the coordinate after move m.
// Built by setting a cube to the coordinate, turning, and reading it back.
function buildMoveTable(size, setFn, getFn, corners) {
  const table = new Int32Array(size * 18);
  const c = new Cube();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        if (corners) c.cornerTurn(BASIC[f]); else c.edgeTurn(BASIC[f]);
        table[i * 18 + f * 3 + k] = getFn(c);
      }
      if (corners) c.cornerTurn(BASIC[f]); else c.edgeTurn(BASIC[f]);
    }
  }
  return table;
}

// BFS distances from the solved coordinate over the given moves. The move
// graph is undirected (every move's inverse is in the set), so the distance
// from the solved state is also the distance to it: an admissible heuristic.
// `start` is the solved state's index (0 except where the solved coordinate
// is not 0, e.g. phase 1's slice, whose solved value is SLICE_G1 = 494).
function bfsDistances(size, moves, nextFn, start = 0) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const nxt = nextFn(cur, moves[k]);
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}

export function initTables() {
  if (T.ready) return T;
  T.twist = buildMoveTable(N_TWIST, (c, v) => coord.twistSet(c, v), (c) => coord.twistGet(c), true);
  T.flip = buildMoveTable(N_FLIP, (c, v) => coord.flipSet(c, v), (c) => coord.flipGet(c), false);
  T.frtobr = buildMoveTable(N_FRTOBR, (c, v) => coord.frtobrSet(c, v), (c) => coord.frtobrGet(c), false);
  T.urftodlf = buildMoveTable(N_URFTODLF, (c, v) => coord.urftodlfSet(c, v), (c) => coord.urftodlfGet(c), true);
  T.urtodf = buildMoveTable(N_URTODF, (c, v) => coord.urtodfSet(c, v), (c) => coord.urtodfGet(c), false);
  // Slice transitions use the FRtoBR table at permutation 0 (positions move
  // independently of which edge sits where).
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1's solved state is twist 0, flip 0, slice SLICE_G1 (the middle
  // edges in the middle slots rank 494 in this combination order), so the
  // combined tables' BFS starts at index SLICE_G1.
  T.sliceTwist = bfsDistances(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
  }, SLICE_G1);
  T.sliceFlip = bfsDistances(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
  }, SLICE_G1);
  // Phase-2 pruning: (coordinate, middle-edge permutation, corner parity).
  // Inside G1 the slice combination is fixed at SLICE_G1, so the FRtoBR row
  // for a middle permutation p is SLICE_G1 * 24 + p.
  T.sliceURFtoDLFParity = bfsDistances(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    const np = parity ^ ((m % 3 === 1) ? 0 : 1);
    return (T.urftodlf[c * 18 + m] * N_SLICE2 + (T.frtobr[(SLICE_G1 * 24 + slicePerm) * 18 + m] % 24)) * 2 + np;
  });
  T.sliceURtoDFParity = bfsDistances(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    const np = parity ^ ((m % 3 === 1) ? 0 : 1);
    return (T.urtodf[c * 18 + m] * N_SLICE2 + (T.frtobr[(SLICE_G1 * 24 + slicePerm) * 18 + m] % 24)) * 2 + np;
  });
  T.ready = true;
  return T;
}

// ------------------------------------------------------------------ search
// Fixed node budget per cube: deterministic (no clock, no randomness), so two
// runs write the same bytes. 20M nodes runs ~1s a cube on this machine.
const NODES_PER_CUBE = 30_000_000;
const MAX_LENGTH = 22;

export function solveCube(startCube, nodeBudget = NODES_PER_CUBE) {
  initTables();
  const flip0 = coord.flipGet(startCube);
  const twist0 = coord.twistGet(startCube);
  const slice0 = (coord.frtobrGet(startCube) / 24) | 0;
  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;
  let first = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf, urftodlf, slicePerm, parity) =>
    Math.max(
      T.sliceURtoDFParity[(urtodf * N_SLICE2 + slicePerm) * 2 + parity],
      T.sliceURFtoDLFParity[(urftodlf * N_SLICE2 + slicePerm) * 2 + parity],
    );

  function phase2(depth, togo, urtodf, urftodlf, slicePerm, parity, lastFace) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, slicePerm, parity) === 0;
    if (dist2(urtodf, urftodlf, slicePerm, parity) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const np = parity ^ ((m % 3 === 1) ? 0 : 1);
      if (phase2(depth + 1, togo - 1,
        T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m],
        T.frtobr[(SLICE_G1 * 24 + slicePerm) * 18 + m] % 24, np, (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path on a clone to get exact phase-2 coordinates.
    const c = cloneCube(startCube);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const urftodlf = coord.urftodlfGet(c);
    const urtodf = coord.urtodfGet(c);
    const slicePerm = coord.frtobrGet(c) % 24;
    const parity = cornerParity(c);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, slicePerm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slicePerm, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first || bestLen <= 16) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, lastFace) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.frtobr[(slice * 24) * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  function run(firstOnly) {
    first = firstOnly;
    stop = false;
    spent = 0;
    for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
    return spent;
  }

  // Main pass: keep searching for shorter solutions until the budget is spent.
  let nodes = run(false);
  // Fallback: if nothing was found (budget ran out before any solution), take
  // the first solution within 22 moves on a fresh budget.
  if (best === null) {
    bestLen = MAX_LENGTH + 1;
    nodes += run(true);
  }
  return { moves: best, nodes };
}

// ------------------------------------------------------------------ driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main() {
  initTables();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const cube = cubeFromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const { moves } = solveCube(cube);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

// Only run as a program (not when imported for tests).
if (process.argv[1] && (process.argv[1].endsWith('solver.mjs') || process.argv[1].endsWith('main.ts'))) main();
