# rubiks-cube-solver-01-run-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lwyWei/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lwyWei/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A fresh two-phase (Kociemba-style) Rubik's Cube solver in a single `main.ts` (Node 22, standard library only). It reads the 10 scrambled cubes of a set and writes a solving move string for each, in the half-turn metric — 18 to 21 moves on the practice set, for a practice score of 663,744 (house baseline: 585,405).

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Outside the grader it reads `$MAKEFUN_INPUT_DIR` (default `/input`) and writes to `$MAKEFUN_OUTPUT_DIR` (default `/output`), one `solution.txt` per instance.

## How the program works

- **Cubie model.** The cube is held as corner/edge permutation plus orientation, parsed from the 54-letter Kociemba facelet string. All 18 face turns are built from the six clockwise face turns.
- **Coordinates.** Phase 1 tracks corner orientation (2,187), edge orientation (2,048) and the middle-slice edge positions (495, complemented so the solved cube is 0); phase 2 tracks corner permutation (40,320), the eight non-slice edges (40,320) and the slice-edge permutation (24). Every coordinate's move table is built at start-up by applying the move to a cube carrying that coordinate.
- **Pruning tables.** Four combined tables, built once by breadth-first search: flip+slice (2,048 × 495), twist+slice (2,187 × 495), corner-permutation+slice-permutation and edge-permutation+slice-permutation (40,320 × 24 each). The search heuristic is the max of the two tables of its phase.
- **Search.** Both phases are depth-first IDA* searches. The first pass returns any solution of at most 22 moves (phase-1 depth ascending, each G1 state tried with its shortest phase-2 completion, deepened one move at a time). The improvement pass then spends the remaining node budget looking for a strictly shorter solution, starting one move below the best length and working down, trying many phase-1 routes per depth. A single G1 state's phase-2 search is capped at 100,000 nodes so one bad state cannot eat the whole budget. Phase 1 never needs more than 12 moves and phase 2 never more than 18, so a solution is always found; the budget only decides how short it gets.
- **Determinism.** The search is budgeted by counted nodes only — 30,000,000 per cube, never by the wall clock — so two runs write identical bytes. No network, no randomness, no environment reads apart from the input/output directory overrides. Solution files are written mode 0644.

## Practice set results

| instance | par | moves | points |
| --- | --- | --- | --- |
| i001 | 16 | 20 | 712.0 |
| i002 | 14 | 20 | 592.0 |
| i003 | 15 | 20 | 650.0 |
| i004 | 14 | 21 | 555.6 |
| i005 | 16 | 19 | 767.3 |
| i006 | 14 | 20 | 592.0 |
| i007 | 16 | 21 | 664.4 |
| i008 | 15 | 18 | 755.6 |
| i009 | 15 | 19 | 698.6 |
| i010 | 15 | 20 | 650.0 |

Score 663,744 of 1,000,000; one run takes about 15 seconds on one CPU, inside the 60-second wall budget.

## Files

- `main.ts` — the entry program (the whole solver)
- `LICENSE` — MIT
- `README.md` — this file

## Known limitations

- Solutions are two-phase solutions, not optimal ones: the shortest two-phase answer is usually 18–21 moves for a 16–18-move scramble, where par is 14–16.
- The phase-2 heuristic (max of two combined coordinate tables) underestimates the true phase-2 distance, so the improvement pass spends most of its node budget enumerating phase-1 routes; a longer budget would find slightly shorter solutions on some cubes.

---

<sub>Entered on [make.fun](https://make.fun/?ref=08qhw512&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
