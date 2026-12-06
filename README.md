# Rubik's Cube Solver — make.fun bounty entry

A two-phase (Kociemba-style) Rubik's Cube solver, written from scratch in plain
JavaScript (Node 22, built-ins only). It reads each scrambled cube from
`/input/<id>/cube.txt` and writes a short solving move string to
`/output/<id>/solution.txt`, in the half-turn metric.

**Bounty:** [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) — $150 prize pool, top 50 share.

**Practice score: 697,298 / 1,000,000** (all 10 practice cubes solved, 16–20 moves
each), verified with the kit's local grader setup. Wall time ~16 s for the whole
set, well inside the 60 s budget. Two runs write byte-identical outputs.

> Built for [make.fun](https://make.fun) — if you enter a bounty there, use my
> referral link: **https://make.fun/r/wb8h7f8k** (referral code `wb8h7f8k`).

## How it works

Phase 1 drives the cube into the subgroup G1 (corners oriented, edges oriented,
middle-slice edges back in the middle slice) using any of the 18 moves. Phase 2
finishes it from inside G1 using only U/D quarter turns and half turns of
R, L, F, B. Both phases are iterative-deepening A* over small coordinates with
exact pruning tables built at startup by breadth-first search, so the repository
ships no lookup data at all:

- Phase 1 coordinates: corner twist (3^7), edge flip (2^11), slice choice
  (C(12,4)), plus a combined twist+flip table (3^7 × 2^11) that prunes the
  phase-1 tree far harder than the two tables apart.
- Phase 2 coordinates: corner permutation (8!), U/D edge permutation (8!),
  middle-slice permutation (4!).

The search runs from six views of each cube (the cube itself, its inverse, and
two whole-cube rotations, each also inverted — the move order is shuffled
deterministically per view and depth so the endpoints sampled are spread across
the tree) and keeps the shortest solution found. Work is budgeted by counted
search nodes only, never by the wall clock, so two runs on the same set write
byte-identical answers.

## Files

- `main.ts` — the whole solver (the entrypoint the grader runs).
- `LICENSE` — MIT.

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It writes `out/<id>/solution.txt` for every instance.
