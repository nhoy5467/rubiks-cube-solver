# Rubik's Cube solver — make.fun bounty entry

A from-scratch two-phase (Kociemba) 3x3 solver in plain JavaScript, written
for the make.fun "Build the best Rubik's Cube solver" bounty.

## How it works

- Own cubie model (corner/edge permutation + orientation) with facelet
  parsing in Kociemba's U,R,F,D,L,B order.
- Own coordinates: twist (2187), flip (2048), FR-to-BR (11880),
  URF-to-DLF (20160), UR-to-DF (20160); middle-slice combination 495.
- Move tables built by simulating turns; BFS pruning tables:
  slice/twist, slice/flip (phase 1), and slice/URF-to-DLF/parity,
  slice/UR-to-DF/parity (phase 2).
- IDA* search: phase 1 into the G1 subgroup, phase 2 to solved. Keeps
  searching after the first solution until a fixed node budget is spent,
  so it returns the shortest solution found within the budget.
- Fixed budget of 30,000,000 search nodes per cube; fully deterministic
  (no clock, no randomness, no environment reads) — two runs produce
  identical bytes.

## Measured on the practice set (kit scorer)

- Score **662,198** vs house baseline two-phase 1.0.0 at **564,967**.
- Solution lengths 16, 20, 20, 21, 19, 20, 20, 19, 20, 20 (avg 19.5).
- Runtime ~14 s for the full 10-cube set on this machine (limit 60 s).

## Run

`node main.ts` reads cubes from `MAKEFUN_INPUT_DIR` (default `/input`) and
writes `/output/<id>/solution.txt` (default `MAKEFUN_OUTPUT_DIR`).
No dependencies, Node 22+.
