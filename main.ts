// Rubik's Cube solver — a fresh two-phase (Kociemba-style) solver in one file.
//
// Reads the 10 scrambled cubes of a set (Kociemba facelet strings) and writes
// a solving move string for each, in the half-turn metric. Node 22, standard
// library only. No network, no wall clock, no randomness: the search is
// budgeted by counted nodes only, so two runs write identical bytes.
//
// How it works:
// - Cubie model: corner/edge permutation plus orientation, parsed from the
//   54-letter facelet string. The 18 face turns are built from the six
//   clockwise face turns.
// - Coordinates. Phase 1 tracks corner orientation (2,187), edge orientation
//   (2,048) and the middle-slice edge positions (495). Phase 2 tracks corner
//   permutation (40,320), the eight non-slice edges (40,320) and the
//   slice-edge permutation (24). Every coordinate's move table is built at
//   start-up by applying the move to a cube carrying that coordinate.
// - Pruning tables. Four combined tables, built once by breadth-first search:
//   flip+slice (2,048 x 495), twist+slice (2,187 x 495),
//   corner-permutation+slice-permutation and edge-permutation+slice-permutation
//   (40,320 x 24 each). Each phase's heuristic is the max of its two tables.
// - Search. Both phases are depth-first IDA* searches. The first pass returns
//   any solution of at most 22 moves (phase-1 depth ascending, each G1 state
//   tried with a phase-2 completion that fits). The improvement pass then
//   spends the remaining node budget looking for a strictly shorter solution,
//   one total length at a time, working down from the best length found.
//   Phase 1 never needs more than 12 moves and phase 2 never more than 18,
//   so a solution is always found; the budget only decides how short it gets.
// - Determinism. The search is budgeted by counted nodes only (30,000,000 per
//   cube), never by the wall clock. Solution files are written mode 0644.

import { mkdirSync, readdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------

// Faces in Kociemba order. A move number is face * 3 + power (0 quarter turn,
// 1 half turn, 2 counter-quarter turn).
const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR. Facelet index = 9 * face + (n - 1).
// Corner facelets: [U9,R1,F3] [U7,F1,L3] [U1,L1,B3] [U3,B1,R3]
//                  [D3,F9,R7] [D1,L9,F7] [D7,B9,L7] [D9,R9,B7]
const CF = [
  8, 9, 20, 6, 18, 38, 0, 36, 47, 2, 45, 11,
  29, 26, 15, 27, 44, 24, 33, 53, 42, 35, 17, 51,
];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
// Edge facelets: [U6,R2] [U8,F2] [U4,L2] [U2,B2] [D6,R8] [D2,F8]
//                [D4,L8] [D8,B8] [F6,R4] [F4,L6] [B6,L4] [B4,R6]
const EF = [
  5, 10, 7, 19, 3, 37, 1, 46, 32, 16, 28, 25,
  30, 43, 34, 52, 23, 12, 21, 41, 50, 39, 48, 14,
];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise face turns, as cubie permutations and orientation changes
// (cp/co for corners, ep/eo for edges). Applying a turn to a cube c gives
// newCp[to] = c.cp[cp[to]], newCo[to] = (c.co[cp[to]] + co[to]) % 3, and the
// same pattern for edges with % 2.
const BCP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BCO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BEP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BEO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// G1 moves (the subgroup phase 2 stays inside): U U2 U' D D2 D' R2 F2 L2 B2.
const G1 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie form
// ---------------------------------------------------------------------------

function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Array(8).fill(false), seenE = new Array(12).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i * 3 + ori]] !== 'U' && s[CF[i * 3 + ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CF[i * 3 + ori]];
    const c1 = s[CF[i * 3 + ((ori + 1) % 3)]];
    const c2 = s[CF[i * 3 + ((ori + 2) % 3)]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CC[k][0] === c0 && CC[k][1] === c1 && CC[k][2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i * 2]], b = s[EF[i * 2 + 1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EC[k][0] === a && EC[k][1] === b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EC[k][0] === b && EC[k][1] === a) { j = k; break; }
      o = 1;
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    ep[i] = j; eo[i] = o;
  }
  return [cp, co, ep, eo];
}

function toFacelets(cp, co, ep, eo) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CF[i * 3 + ((n + co[i]) % 3)]] = CC[cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EF[i * 2 + ((n + eo[i]) % 2)]] = EC[ep[i]][n];
  }
  return out.join('');
}

// Applies move number m to the cubie arrays in place.
function applyMove(cp, co, ep, eo, m) {
  const f = (m / 3) | 0, pw = m % 3;
  for (let k = 0; k <= pw; k++) {
    const ocp = cp.slice(), oco = co.slice();
    for (let to = 0; to < 8; to++) {
      cp[to] = ocp[BCP[f][to]];
      co[to] = (oco[BCP[f][to]] + BCO[f][to]) % 3;
    }
    const oep = ep.slice(), oeo = eo.slice();
    for (let to = 0; to < 12; to++) {
      ep[to] = oep[BEP[f][to]];
      eo[to] = (oeo[BEP[f][to]] + BEO[f][to]) % 2;
    }
  }
}

// ---------------------------------------------------------------------------
// Coordinates: encode / decode
// ---------------------------------------------------------------------------

function twistDecode(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function twistEncode(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipDecode(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f & 1; s += eo[i]; f >>= 1; }
  eo[11] = s & 1;
}
function flipEncode(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
// Slice coordinate: rank of the combination of the 4 positions (of 12) that
// hold a middle-slice edge, complemented so the solved cube (slice edges at
// positions 8, 9, 10, 11) has coordinate 0: phase 1 reaches G1 exactly when
// twist, flip and slice are all 0. Rank = sum of C(p, k) over the positions
// in ascending order, k = 1..4.
function sliceDecode(s, pos) {
  for (let i = 0; i < 12; i++) pos[i] = 0;
  let rem = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let c = k - 1;
    while (cnk(c + 1, k) <= rem) c++;
    pos[c] = 1;
    rem -= cnk(c, k);
  }
}
function sliceEncode(pos) {
  let r = 0, k = 1;
  for (let p = 0; p < 12; p++) if (pos[p]) { r += cnk(p, k); k++; }
  return 494 - r;
}
function sliceCoord(ep) {
  const pos = new Array(12).fill(0);
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) pos[p] = 1;
  return sliceEncode(pos);
}
// Lehmer code (factorial number system) for a permutation of 0..n-1.
function permDecode(code, n, out) {
  const rem = [0, 1, 2, 3, 4, 5, 6, 7];
  let r = n;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (code / f) | 0;
    code -= d * f;
    out[i] = rem[d];
    for (let j = d; j < r - 1; j++) rem[j] = rem[j + 1];
    r--;
  }
}
function permEncode(p, n) {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}

// ---------------------------------------------------------------------------
// Move tables (built once at start-up)
// ---------------------------------------------------------------------------

let TWM, FLM, SLM, CPM, EPM, SPM; // move tables
let PTT, PTF, PCP, PEP; // pruning tables

function buildMoveTables() {
  // Twist: 2187 x 18.
  TWM = new Uint16Array(2187 * 18);
  {
    const co = new Array(8), co2 = new Array(8), tmp = new Array(8);
    for (let t = 0; t < 2187; t++) {
      twistDecode(t, co);
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 8; i++) co2[i] = co[i];
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 8; i++) tmp[i] = co2[i];
          for (let to = 0; to < 8; to++) co2[to] = (tmp[BCP[f][to]] + BCO[f][to]) % 3;
        }
        TWM[t * 18 + m] = twistEncode(co2);
      }
    }
  }
  // Flip: 2048 x 18.
  FLM = new Uint16Array(2048 * 18);
  {
    const eo = new Array(12), eo2 = new Array(12), tmp = new Array(12);
    for (let f0 = 0; f0 < 2048; f0++) {
      flipDecode(f0, eo);
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 12; i++) eo2[i] = eo[i];
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 12; i++) tmp[i] = eo2[i];
          for (let to = 0; to < 12; to++) eo2[to] = (tmp[BEP[f][to]] + BEO[f][to]) % 2;
        }
        FLM[f0 * 18 + m] = flipEncode(eo2);
      }
    }
  }
  // Slice positions: 495 x 18.
  SLM = new Uint16Array(495 * 18);
  {
    const pos = new Array(12), pos2 = new Array(12), tmp = new Array(12);
    for (let s = 0; s < 495; s++) {
      sliceDecode(s, pos);
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 12; i++) pos2[i] = pos[i];
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 12; i++) tmp[i] = pos2[i];
          for (let to = 0; to < 12; to++) pos2[to] = tmp[BEP[f][to]];
        }
        SLM[s * 18 + m] = sliceEncode(pos2);
      }
    }
  }
  // Corner permutation (G1 moves only): 40320 x 10.
  CPM = new Uint16Array(40320 * 10);
  {
    const cp = new Array(8), cp2 = new Array(8), tmp = new Array(8);
    for (let c = 0; c < 40320; c++) {
      permDecode(c, 8, cp);
      for (let g = 0; g < 10; g++) {
        const m = G1[g], f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 8; i++) cp2[i] = cp[i];
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 8; i++) tmp[i] = cp2[i];
          for (let to = 0; to < 8; to++) cp2[to] = tmp[BCP[f][to]];
        }
        CPM[c * 10 + g] = permEncode(cp2, 8);
      }
    }
  }
  // U/D edge permutation (G1 moves only): 40320 x 10. A quarter turn of
  // R/F/L/B mixes slice and non-slice edges, so the reduced coordinate can
  // only be updated by the composed move, not turn by turn: first compose
  // the move's position permutation Q (newEp[to] = ep[Q[to]]), then apply it.
  EPM = new Uint16Array(40320 * 10);
  {
    const ep = new Array(8), ep2 = new Array(8);
    const Q = new Array(12), tmpQ = new Array(12);
    for (let e = 0; e < 40320; e++) {
      permDecode(e, 8, ep);
      for (let g = 0; g < 10; g++) {
        const m = G1[g], f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 12; i++) Q[i] = i;
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 12; i++) tmpQ[i] = Q[i];
          for (let to = 0; to < 12; to++) Q[to] = tmpQ[BEP[f][to]];
        }
        for (let to = 0; to < 8; to++) ep2[to] = ep[Q[to]];
        EPM[e * 10 + g] = permEncode(ep2, 8);
      }
    }
  }
  // Slice-edge permutation (G1 moves only): 24 x 10. Same composed-move
  // update as the U/D edges above.
  SPM = new Uint16Array(24 * 10);
  {
    const sp = new Array(4), sp2 = new Array(4);
    const Q = new Array(12), tmpQ = new Array(12);
    for (let s = 0; s < 24; s++) {
      permDecode(s, 4, sp);
      for (let g = 0; g < 10; g++) {
        const m = G1[g], f = (m / 3) | 0, pw = m % 3;
        for (let i = 0; i < 12; i++) Q[i] = i;
        for (let k = 0; k <= pw; k++) {
          for (let i = 0; i < 12; i++) tmpQ[i] = Q[i];
          for (let to = 0; to < 12; to++) Q[to] = tmpQ[BEP[f][to]];
        }
        for (let to = 0; to < 4; to++) sp2[to] = sp[Q[8 + to] - 8];
        SPM[s * 10 + g] = permEncode(sp2, 4);
      }
    }
  }
}

// Breadth-first search over a combined coordinate (a, b): state a * sizeB + b.
// mvA / mvB are the two coordinates' move tables (nMoves columns). Returns an
// Int8Array of exact distances from (0, 0).
function bfsCombined(sizeA, sizeB, mvA, mvB, nMoves) {
  const N = sizeA * sizeB;
  const dist = new Int8Array(N).fill(-1);
  const q = new Uint32Array(N);
  dist[0] = 0;
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    const a = (s / sizeB) | 0, b = s % sizeB;
    const ba = a * nMoves, bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = mvA[ba + m] * sizeB + mvB[bb + m];
      if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
    }
  }
  return dist;
}

function buildPruningTables() {
  PTF = bfsCombined(2048, 495, FLM, SLM, 18); // flip + slice
  PTT = bfsCombined(2187, 495, TWM, SLM, 18); // twist + slice
  PCP = bfsCombined(40320, 24, CPM, SPM, 10); // corner perm + slice perm
  PEP = bfsCombined(40320, 24, EPM, SPM, 10); // edge perm + slice perm
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const NODE_BUDGET = 30000000; // per cube, counted nodes only
const FIRST_PASS_BUDGET = 3000000;
const FIRST_PASS_CAP = 22; // first pass: any solution of at most 22 moves
const MAX_PHASE1 = 12, MAX_PHASE2 = 18;
// Nodes one phase-2 search may spend on a single G1 state before giving up
// on that state and moving to the next one: a state whose completion needs
// a long search is usually a bad state, and one search must not eat the
// whole budget that other states could use.
const PER_STATE_NODES = 100000;

const CUT = {}; // thrown when the node budget runs out
const STATE_CUT = {}; // thrown when one G1 state's phase-2 budget runs out
const FOUND = {}; // thrown when a solution is found

let NODES = 0, NODE_LIMIT = 0, STATE_LIMIT = 0;
let TOTAL = 0; // current total-length cap for the phase-2 limit
let CUR_D1 = 0; // phase-1 depth of the search in progress
let bestSol = null;
let TW0 = 0, FL0 = 0, SL0 = 0, H1INIT = 0;
let CP0, CO0, EP0, EO0; // initial cubie state of the cube being solved
const PATH1 = new Array(13);
const PATH2 = new Array(19);

function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// Phase 2: depth-first search inside G1 from (cp, ep, sp). On reaching the
// solved state, records the full solution (phase 1 + phase 2) and throws FOUND.
function dfs2(cp, ep, sp, depth, limit, prevF, prevPrevF) {
  if (++NODES > NODE_LIMIT) throw CUT;
  if (NODES > STATE_LIMIT) throw STATE_CUT;
  const h = Math.max(PCP[cp * 24 + sp], PEP[ep * 24 + sp]);
  if (h === 0) {
    const sol = [];
    for (let i = 0; i < CUR_D1; i++) sol.push(PATH1[i]);
    for (let i = 0; i < depth; i++) sol.push(PATH2[i]);
    bestSol = sol;
    throw FOUND;
  }
  if (depth + h > limit) return;
  if (depth === limit) return;
  for (let g = 0; g < 10; g++) {
    const m = G1[g];
    const f = (m / 3) | 0;
    if (f === prevF) continue;
    if (f === prevPrevF && OPP[prevF] === f) continue;
    PATH2[depth] = m;
    dfs2(CPM[cp * 10 + g], EPM[ep * 10 + g], SPM[sp * 10 + g], depth + 1, limit, f, prevF);
  }
}

// Runs the phase-2 search from the G1 state reached by PATH1[0..d1).
// The phase-2 depth is deepened one move at a time from its lower bound, so
// the first completion found is the shortest one for this G1 state (a single
// depth-first dive to the full limit would waste the budget in one subtree).
function tryPhase2(d1) {
  const cp = CP0.slice(), co = CO0.slice(), ep = EP0.slice(), eo = EO0.slice();
  for (let i = 0; i < d1; i++) applyMove(cp, co, ep, eo, PATH1[i]);
  const c = permEncode(cp, 8);
  const e = permEncode(ep.slice(0, 8), 8);
  const s = permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
  const h2 = Math.max(PCP[c * 24 + s], PEP[e * 24 + s]);
  const maxD2 = TOTAL - d1;
  if (h2 > maxD2) return;
  STATE_LIMIT = NODES + PER_STATE_NODES;
  try {
    for (let d2 = h2; d2 <= maxD2; d2++) {
      dfs2(c, e, s, 0, d2, -1, -1);
    }
  } catch (e) {
    if (e === STATE_CUT) return; // this G1 state is too expensive; try the next
    throw e;
  }
}

// Phase 1: depth-first search for G1 states at exactly `target` depth.
// A path that reaches G1 early is not extended: the same G1 state is tried
// with a shorter phase-1 depth elsewhere in the search.
function dfs1(tw, fl, sl, depth, target, prevF, prevPrevF) {
  if (++NODES > NODE_LIMIT) throw CUT;
  const h = Math.max(PTT[tw * 495 + sl], PTF[fl * 495 + sl]);
  if (h === 0) {
    if (depth === target) tryPhase2(depth);
    return;
  }
  if (depth + h > target) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevF) continue;
    if (f === prevPrevF && OPP[prevF] === f) continue;
    PATH1[depth] = m;
    dfs1(TWM[tw * 18 + m], FLM[fl * 18 + m], SLM[sl * 18 + m], depth + 1, target, f, prevF);
  }
}

// Searches for any solution of total length at most D (phase-1 depth d1 from
// max(H1INIT, D - 18) to min(12, D), phase 2 completing the rest). Returns
// true when one was found (bestSol updated); false when the search completed
// with none. Throws CUT when the node budget runs out.
function searchTotal(D) {
  TOTAL = D;
  const d1min = Math.max(H1INIT, D - MAX_PHASE2);
  const d1max = Math.min(MAX_PHASE1, D);
  for (let d1 = d1min; d1 <= d1max; d1++) {
    CUR_D1 = d1;
    try {
      dfs1(TW0, FL0, SL0, 0, d1, -1, -1);
    } catch (e) {
      if (e === FOUND) return true;
      throw e;
    }
  }
  return false;
}

// First pass: any solution of at most `cap` moves, phase-1 depth ascending.
// Returns true when one was found.
function firstPass(cap) {
  TOTAL = cap;
  for (let d1 = H1INIT; d1 <= MAX_PHASE1; d1++) {
    CUR_D1 = d1;
    try {
      dfs1(TW0, FL0, SL0, 0, d1, -1, -1);
    } catch (e) {
      if (e === FOUND) return true;
      throw e;
    }
  }
  return false;
}

function solveCube(facelets) {
  const parsed = parseCube(facelets);
  if (parsed === null) return null;
  const [cp, co, ep, eo] = parsed;
  if (toFacelets(cp, co, ep, eo) !== facelets) return null;
  CP0 = cp; CO0 = co; EP0 = ep; EO0 = eo;
  TW0 = twistEncode(co);
  FL0 = flipEncode(eo);
  SL0 = sliceCoord(ep);
  H1INIT = Math.max(PTT[TW0 * 495 + SL0], PTF[FL0 * 495 + SL0]);
  NODES = 0;
  bestSol = null;

  // Pass 1: a first solution, quickly.
  let found = false;
  NODE_LIMIT = FIRST_PASS_BUDGET;
  try {
    found = firstPass(FIRST_PASS_CAP);
  } catch (e) {
    if (e !== CUT) throw e;
  }
  if (!found) {
    // Retry the first pass with the full budget.
    NODES = 0;
    NODE_LIMIT = NODE_BUDGET;
    try {
      found = firstPass(FIRST_PASS_CAP);
    } catch (e) {
      if (e !== CUT) throw e;
    }
  }
  if (!found) {
    // Last resort: allow up to 12 + 18 moves (always solvable in two phases).
    NODES = 0;
    NODE_LIMIT = NODE_BUDGET;
    try {
      found = firstPass(MAX_PHASE1 + MAX_PHASE2);
    } catch (e) {
      if (e !== CUT) throw e;
    }
  }
  if (!found) return null;

  // Pass 2: improve, one total length at a time, with the remaining budget.
  NODE_LIMIT = NODE_BUDGET;
  try {
    while (bestSol && bestSol.length > H1INIT) {
      const D = bestSol.length - 1;
      if (!searchTotal(D)) break;
    }
  } catch (e) {
    if (e !== CUT) throw e;
  }
  return bestSol;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(IN).sort()) {
  const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  let text = '';
  try {
    const moves = solveCube(facelets);
    if (moves) text = moves.map(moveName).join(' ');
  } catch {
    text = '';
  }
  mkdirSync(join(OUT, id), { recursive: true });
  const p = join(OUT, id, 'solution.txt');
  writeFileSync(p, text + '\n', 'utf8');
  chmodSync(p, 0o644);
}
