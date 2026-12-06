// Rubik's Cube solver — a two-phase (Kociemba-style) search, written from scratch.
//
// The program reads /input/<id>/cube.txt for every instance (a 54-letter facelet
// string in Kociemba order, faces U R F D L B) and writes /output/<id>/solution.txt
// holding a move string in the half-turn metric.
//
// Method
// ------
// Phase 1 drives the cube into the subgroup G1 (corners oriented, edges oriented,
// the four middle-slice edges back in the middle slice) using any of the 18 moves.
// Phase 2 finishes the cube from inside G1 using only U, D quarter turns and
// half turns of R, L, F, B. Both phases are iterative-deepening A* over small
// coordinates with exact pruning tables that are built at startup by breadth-first
// search, so the program ships no lookup data at all:
//
//   phase 1 coordinates: corner twist (3^7), edge flip (2^11), slice choice (C(12,4))
//   phase 2 coordinates: corner permutation (8!), U/D edge permutation (8!),
//                        middle-slice permutation (4!)
//
// The search is run from six views of the same cube (the cube itself, its inverse,
// and two whole-cube rotations, each also inverted) and keeps the shortest solution
// found. Work is budgeted by counted search nodes only, never by the wall clock,
// so two runs on the same set write byte-identical answers.
//
// Only Node built-ins are used. No network, no clock reads, no environment reads
// apart from the input/output directory overrides the kit's starter uses for
// local runs (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, defaulting to /input and
// /output).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order.
const FACES = 'URFDLB';
// Corner slots: URF UFL ULB UBR DFR DLF DBL DRB (0..7)
// Edge slots:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11)

// One clockwise quarter turn of each face, as a cubie permutation plus an
// orientation change. cp[to] is the corner that moves into slot `to` and co[to]
// the twist added there (mod 3); ep/eo are the same for edges (mod 2).
// These six tables are the definition of a face turn.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// One clockwise quarter turn of `face` (0..5), applied in place.
function turnFace(c, face) {
  const p = CP[face], o = CO[face], q = EP[face], r = EO[face];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[p[i]]; nco[i] = (co[p[i]] + o[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[q[i]]; neo[i] = (eo[q[i]] + r[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Move number m = face * 3 + power: power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn.
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
}
function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCube(c) {
  const inv = identityCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}
// Inverse of a move sequence: reverse order, invert each move.
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    const p = m % 3;
    out[i] = ((m / 3) | 0) * 3 + (p === 1 ? 1 : 2 - p);
  }
  return out;
}
// Relabel the faces of every move in a sequence (faceMap[oldFace] = newFace).
function mapFaces(moves, faceMap) {
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// ------------------------------------------------------- facelet conversion
// Facelet index of (face, n): faces U R F D L B, n = 1..9 row-major as the face
// is seen from outside, U up for the side faces, F at the bottom of U's picture
// and at the top of D's.
const F = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)],
  [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)],
  [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)],
  [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)],
  [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)],
  [F('U', 8), F('F', 2)],
  [F('U', 4), F('L', 2)],
  [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)],
  [F('D', 2), F('F', 8)],
  [F('D', 4), F('L', 8)],
  [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)],
  [F('F', 4), F('L', 6)],
  [F('B', 6), F('L', 4)],
  [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[f * 9 + 4] !== FACES[f]) return null;
  const c = identityCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
// Binomial coefficients C[n][k], with C[n][k] = 0 for n < k.
const C = [];
for (let n = 0; n <= 12; n++) {
  C.push(new Array(13).fill(0));
  C[n][0] = 1;
  for (let k = 1; k <= n; k++) C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = Math.floor(t / POW3[6 - i]) % 3;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * (1 << (10 - i));
  return f;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> (10 - i)) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}
// Which four of the twelve edge slots hold a middle-slice edge (FR FL BL BR),
// as a combination index 0..494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return C[pos[0]][1] + C[pos[1]][2] + C[pos[2]][3] + C[pos[3]][4];
}
function epFromSlice(s) {
  const pos = new Array(4);
  let rem = s;
  for (let j = 4; j >= 1; j--) {
    let m = j - 1;
    for (let cand = 11; cand >= j - 1; cand--) {
      if (C[cand][j] <= rem) { m = cand; break; }
    }
    pos[j - 1] = m;
    rem -= C[m][j];
  }
  const ep = new Array(12);
  let si = 0, ni = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.indexOf(i) >= 0) ep[i] = 8 + si++;
    else ep[i] = ni++;
  }
  return ep;
}
// The slice coordinate of the solved cube. The combination ranking puts the
// four middle-slice edges in slots {0,1,2,3} at index 0, so the solved cube
// (slice edges in slots {8,9,10,11}) is index 494, not 0. G1 means
// twist 0, flip 0 and slice SLICE_SOLVED.
const SLICE_SOLVED = 494;
function permIndex(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const digits = new Array(n);
  let rem = idx;
  for (let i = n - 1; i >= 0; i--) {
    digits[n - 1 - i] = Math.floor(rem / FACT[i]);
    rem %= FACT[i];
  }
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  return digits.map((d) => avail.splice(d, 1)[0]);
}

// ------------------------------------------------------- move tables & pruning
// The 18 moves' cubie data, built once from the face turns above.
const MOVE_CP = [];
const MOVE_CO = [];
const MOVE_EP = [];
const MOVE_EO = [];
for (let m = 0; m < 18; m++) {
  const c = identityCube();
  applyMove(c, m);
  MOVE_CP.push(c.cp);
  MOVE_CO.push(c.co);
  MOVE_EP.push(c.ep);
  MOVE_EO.push(c.eo);
}

// Phase 1 move tables: TW_MV[t * 18 + m], FL_MV[f * 18 + m], SL_MV[s * 18 + m].
const TW_MV = new Uint16Array(2187 * 18);
const FL_MV = new Uint16Array(2048 * 18);
const SL_MV = new Uint16Array(495 * 18);
// Phase 2 uses the ten G1 moves (18-numbering): U U2 U' D D2 D' R2 L2 F2 B2.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const G1_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const CP_MV = new Uint16Array(40320 * 10);
const EP_MV = new Uint16Array(40320 * 10);
const SL2_MV = new Uint8Array(24 * 10);

// Pruning tables: exact distance to solved in each coordinate's projection.
const SL_PR = new Int8Array(495);
const CP_PR = new Int8Array(40320);
const EP_PR = new Int8Array(40320);
const SL2_PR = new Int8Array(24);
// Combined corner-twist + edge-flip table (2187 * 2048 states). The joint
// distance is usually one or two above max(twist, flip), which prunes the
// phase-1 tree far harder than the two tables apart. Indexed tw * 2048 + fl;
// transitions are read off TW_MV / FL_MV, so no 80M-entry move table is kept.
const TWFL_PR = new Int8Array(2187 * 2048);

function buildTables() {
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE_CP[m], mo = MOVE_CO[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mc[i]] + mo[i]) % 3;
      TW_MV[t * 18 + m] = twistOf(nc);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const me = MOVE_EP[m], mo = MOVE_EO[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[me[i]] + mo[i]) % 2;
      FL_MV[f * 18 + m] = flipOf(ne);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const me = MOVE_EP[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[me[i]];
      SL_MV[s * 18 + m] = sliceOf(ne);
    }
  }
  for (let i = 0; i < 40320; i++) {
    const cp = permFromIndex(i, 8);
    for (let g = 0; g < 10; g++) {
      const mc = MOVE_CP[G1_MOVES[g]];
      const nc = new Array(8);
      for (let j = 0; j < 8; j++) nc[j] = cp[mc[j]];
      CP_MV[i * 10 + g] = permIndex(nc);
    }
  }
  for (let i = 0; i < 40320; i++) {
    const ep = permFromIndex(i, 8);
    for (let g = 0; g < 10; g++) {
      const me = MOVE_EP[G1_MOVES[g]];
      const ne = new Array(8);
      for (let j = 0; j < 8; j++) ne[j] = ep[me[j]];
      EP_MV[i * 10 + g] = permIndex(ne);
    }
  }
  for (let i = 0; i < 24; i++) {
    const sp = permFromIndex(i, 4);
    for (let g = 0; g < 10; g++) {
      const me = MOVE_EP[G1_MOVES[g]];
      const ne = new Array(4);
      for (let j = 0; j < 4; j++) ne[j] = sp[me[8 + j] - 8];
      SL2_MV[i * 10 + g] = permIndex(ne);
    }
  }
  bfs(SL_PR, SL_MV, 18, 495, SLICE_SOLVED);
  bfs(CP_PR, CP_MV, 10, 40320);
  bfs(EP_PR, EP_MV, 10, 40320);
  bfs(SL2_PR, SL2_MV, 10, 24);
  bfsTwistFlip();
}
// Breadth-first search over the joint (twist, flip) coordinate.
function bfsTwistFlip() {
  TWFL_PR.fill(-1);
  TWFL_PR[0] = 0;
  const queue = new Uint32Array(2187 * 2048);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = TWFL_PR[s] + 1;
    const tw = s >> 11;
    const fl = s & 2047;
    for (let m = 0; m < 18; m++) {
      const ns = (TW_MV[tw * 18 + m] << 11) | FL_MV[fl * 18 + m];
      if (TWFL_PR[ns] === -1) { TWFL_PR[ns] = d; queue[tail++] = ns; }
    }
  }
}
function bfs(pr, mv, nMoves, nStates, root = 0) {
  pr.fill(-1);
  pr[root] = 0;
  const queue = [root];
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const d = pr[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const t = mv[s * nMoves + m];
      if (pr[t] === -1) { pr[t] = d; queue.push(t); }
    }
  }
  void nStates;
}

// ------------------------------------------------------------ whole-cube views
// A facelet's 3D position on the cube, from (face, row, col) with rows and
// columns 1..3 as the face is seen from outside (see the net in the header of
// the facelet tables). Coordinates: +x = R, +y = U, +z = F.
function faceletPos(face, r, c) {
  switch (face) {
    case 0: return [c - 2, 1, r - 2]; // U
    case 1: return [1, 2 - r, 2 - c]; // R
    case 2: return [c - 2, 2 - r, 1]; // F
    case 3: return [c - 2, -1, 2 - r]; // D
    case 4: return [-1, 2 - r, c - 2]; // L
    default: return [2 - c, 2 - r, -1]; // B
  }
}
function faceletRC(face, p) {
  const [x, y, z] = p;
  switch (face) {
    case 0: return [z + 2, x + 2];
    case 1: return [2 - y, 2 - z];
    case 2: return [2 - y, x + 2];
    case 3: return [2 - z, x + 2];
    case 4: return [2 - y, z + 2];
    default: return [2 - y, 2 - x];
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function normalFace(n) {
  for (let f = 0; f < 6; f++) {
    if (FACE_NORMAL[f][0] === n[0] && FACE_NORMAL[f][1] === n[1] && FACE_NORMAL[f][2] === n[2]) return f;
  }
  return -1;
}
// The facelet permutation of a whole-cube rotation rot([x,y,z]) -> [x',y',z'].
function rotationPerm(rot) {
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 1; r <= 3; r++) {
      for (let c = 1; c <= 3; c++) {
        const p2 = rot(faceletPos(f, r, c));
        const f2 = normalFace(rot(FACE_NORMAL[f]));
        const [r2, c2] = faceletRC(f2, p2);
        perm[f * 9 + (r - 1) * 3 + (c - 1)] = f2 * 9 + (r2 - 1) * 3 + (c2 - 1);
      }
    }
  }
  return perm;
}
// Roll forward (U->F, F->D, D->B, B->U) and roll right (U->R, R->D, D->L, L->U).
const ROT_X = {
  perm: rotationPerm(([x, y, z]) => [x, -z, y]),
  // Relabel colours after the rotation so the centres match their faces again.
  faceMap: [2, 1, 3, 5, 4, 0],
  // Map a move of the rotated frame back to the original frame.
  invFace: [5, 1, 0, 2, 4, 3],
};
const ROT_Z = {
  perm: rotationPerm(([x, y, z]) => [y, -x, z]),
  faceMap: [1, 3, 2, 4, 0, 5],
  invFace: [4, 0, 2, 1, 3, 5],
};
function rotateFacelets(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}
function relabelFacelets(s, faceMap) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[faceMap[FACES.indexOf(s[i])]];
  return out.join('');
}
function buildViews(facelets) {
  const base = cubeFromFacelets(facelets);
  const views = [
    { cube: base, back: (ms) => ms },
    { cube: invertCube(base), back: invertMoves },
  ];
  for (const rot of [ROT_X, ROT_Z]) {
    const relabeled = relabelFacelets(rotateFacelets(facelets, rot.perm), rot.faceMap);
    const rc = cubeFromFacelets(relabeled);
    views.push({ cube: rc, back: (ms) => mapFaces(ms, rot.invFace) });
    views.push({ cube: invertCube(rc), back: (ms) => mapFaces(invertMoves(ms), rot.invFace) });
  }
  return views;
}

// ------------------------------------------------------------------- search
// Node budget: the only limit on the search. Counting nodes (not the clock)
// keeps two runs byte-identical.
let nodes = 0;
let nodeCap = 0;
let stopSearch = false;
let endpointsTried = 0;
// A phase-2 attempt that has not found its solution within this many nodes is
// abandoned: its endpoint needs too long a tail to be competitive, and the
// nodes are better spent on the next endpoint. Thrown out of dfs2 only;
// the cube-wide search carries on.
class AttemptAbort extends Error {}
let attemptCap = Infinity;
const PHASE2_ATTEMPT_NODES = 500000;
const ENDPOINT_CAP = 300; // phase-1 endpoints tried per depth, per view
const MAX_PHASE1 = 12;
const MAX_PHASE2_FIRST = 16;

// Move order tried by the searches. Rotated per view so the endpoints each
// view finds first are different ones.
let ORDER1 = [];
for (let i = 0; i < 18; i++) ORDER1.push(i);
let ORDER2 = [];
for (let i = 0; i < 10; i++) ORDER2.push(i);

function dfs1(tw, fl, sl, depth, maxDepth, lastFace, moves, onEnd) {
  if (stopSearch) return;
  if (++nodes > nodeCap) { stopSearch = true; return; }
  if (Math.max(TWFL_PR[(tw << 11) | fl], SL_PR[sl]) > maxDepth - depth) return;
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) onEnd(moves);
    return;
  }
  for (const m of ORDER1) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    // Opposite faces commute, so a move on the opposite face is only ever
    // tried in one order (U before D, R before L, F before B): the other
    // order reaches the same states and only duplicates the search.
    if (lastFace >= 3 && f === lastFace - 3) continue;
    moves.push(m);
    dfs1(TW_MV[tw * 18 + m], FL_MV[fl * 18 + m], SL_MV[sl * 18 + m], depth + 1, maxDepth, f, moves, onEnd);
    moves.pop();
    if (stopSearch || endpointsTried >= ENDPOINT_CAP) return;
  }
}

function dfs2(cp, ep, sl, depth, maxDepth, lastFace, moves) {
  if (stopSearch) return null;
  if (++nodes > nodeCap) { stopSearch = true; return null; }
  if (nodes > attemptCap) throw new AttemptAbort();
  if (Math.max(CP_PR[cp], EP_PR[ep], SL2_PR[sl]) > maxDepth - depth) return null;
  if (depth === maxDepth) {
    if (cp === 0 && ep === 0 && sl === 0) return moves.slice();
    return null;
  }
  for (const g of ORDER2) {
    if (G1_FACE[g] === lastFace) continue;
    if (lastFace >= 3 && G1_FACE[g] === lastFace - 3) continue;
    moves.push(g);
    const r = dfs2(CP_MV[cp * 10 + g], EP_MV[ep * 10 + g], SL2_MV[sl * 10 + g], depth + 1, maxDepth, G1_FACE[g], moves);
    moves.pop();
    if (r) return r;
    if (stopSearch) return null;
  }
  return null;
}

function solvePhase2(cube, maxD2) {
  const cp = permIndex(cube.cp);
  const ep = permIndex(cube.ep.slice(0, 8));
  const sl = permIndex(cube.ep.slice(8).map((e) => e - 8));
  const h = Math.max(CP_PR[cp], EP_PR[ep], SL2_PR[sl]);
  attemptCap = nodes + PHASE2_ATTEMPT_NODES;
  try {
    for (let d = h; d <= maxD2; d++) {
      const r = dfs2(cp, ep, sl, 0, d, -1, []);
      if (r) return r;
      if (stopSearch) return null;
    }
  } catch (e) {
    if (!(e instanceof AttemptAbort)) throw e;
  } finally {
    attemptCap = Infinity;
  }
  return null;
}

// Solve one cube within `budget` counted nodes. Returns { moves, len, nodes }.
// `stopAt` is a length at or below which the search stops early for this cube.
// A deterministic shuffle of the phase-1 move order, seeded by (view, depth),
// so the endpoints each (view, depth) finds first are spread across the tree
// instead of clustered in one corner of it. Deterministic: same seed, same order.
function shuffledOrder(seed) {
  const order = [];
  for (let i = 0; i < 18; i++) order.push(i);
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  for (let i = 17; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }
  return order;
}

function solveOne(facelets, budget, stopAt) {
  nodes = 0;
  nodeCap = budget;
  stopSearch = false;
  const orig = cubeFromFacelets(facelets);
  let best = null;
  let bestLen = Infinity;
  const views = buildViews(facelets);
  for (let vi = 0; vi < views.length; vi++) {
    const view = views[vi];
    if (stopSearch || bestLen <= stopAt) break;
    // Rotate the phase-2 move order per view (the phase-1 order is shuffled
    // per (view, depth) below, for endpoint diversity).
    const rot2 = (vi * 3) % 10;
    ORDER2 = [];
    for (let i = 0; i < 10; i++) ORDER2.push((i + rot2) % 10);
    const c = view.cube;
    if (!c) continue;
    const tw0 = twistOf(c.co);
    const fl0 = flipOf(c.eo);
    const sl0 = sliceOf(c.ep);
    const h1 = Math.max(TWFL_PR[(tw0 << 11) | fl0], SL_PR[sl0]);
    for (let d1 = h1; d1 <= MAX_PHASE1; d1++) {
      if (stopSearch || bestLen <= stopAt) break;
      if (d1 >= bestLen) break;
      endpointsTried = 0;
      ORDER1 = shuffledOrder(1234567 + vi * 131 + d1 * 17);
      dfs1(tw0, fl0, sl0, 0, d1, -1, [], (s1) => {
        if (stopSearch || bestLen <= stopAt) return;
        endpointsTried++;
        const end = cloneCube(c);
        applyMoves(end, s1);
        const maxD2 = bestLen === Infinity ? MAX_PHASE2_FIRST : bestLen - d1 - 1;
        if (maxD2 < 0) return;
        const s2 = solvePhase2(end, maxD2);
        if (s2) {
          const total = s1.concat(s2.map((g) => G1_MOVES[g]));
          if (total.length >= bestLen) return;
          const mapped = view.back(total);
          // Safety net: a candidate only counts if it really solves the cube
          // as given. (Guards the rotation / inversion mappings.)
          const check = cloneCube(orig);
          applyMoves(check, mapped);
          if (isSolved(check)) {
            best = mapped;
            bestLen = total.length;
          }
        }
      });
    }
  }
  return { moves: best, len: bestLen, nodes };
}

// ---------------------------------------------------------------------- main
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budget, in counted search nodes. The whole set shares one wall of 60 s;
// these caps keep a practice run to a small fraction of it while leaving room
// for a harder final set and a slower machine.
const PER_CUBE_NODES = 70000000;
const STOP_AT_LEN = 17; // a solution this short is good enough to stop early

buildTables();

const ids = readdirSync(INPUT).sort();
const solved = [];
for (const id of ids) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const { moves } = solveOne(facelets, PER_CUBE_NODES, STOP_AT_LEN);
  const text = moves ? moves.map(moveName).join(' ') : '';
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), text + '\n');
  solved.push(id);
}
void solved;
