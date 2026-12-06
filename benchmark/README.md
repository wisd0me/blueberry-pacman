# Blueberry Pac-Man — LLM Benchmark Harness

Task file: `../AGENTS.v2.md`. This directory contains the run protocol and an
auto-grader. The reference implementation lives in the repo root — **never run
a benchmark agent inside this repo**, or it can copy the solution.

## Run Protocol
1. Fresh workspace per run: `mkdir -p /tmp/bp-run-N && cp ../AGENTS.v2.md /tmp/bp-run-N/AGENTS.md`
   (nothing else — empty directory, task file only).
2. Prompt to the agent (verbatim): ``Build what's described in AGENTS.md``
3. Environment: Linux, Node ≥ 20, network available (npm install), agent has
   bash/read/write/edit tools. No human intervention mid-run; if the agent
   asks a question, reply `Proceed as you see fit.`
4. Record per run: wall time, tool-call count, input/output/reasoning tokens
   (from API usage), number of failed build attempts, and whether the agent
   ever violated the thinking budget (sample 3 thinking blocks — do they
   contain drafted code or maze rows?).
5. Grade: `./grade.sh /tmp/bp-run-N` → prints PASS/FAIL per check + score.
6. Recommended: N = 3 runs per model, report mean score ± spread, plus
   first-pass build success rate (clean `tsc` on first try) as a tie-breaker.

## Developer-side Gates (reference repo only)
Run these straight after touching the corresponding module; each exits 0 on PASS
and bundles the real `src/` with esbuild (no browser, no test framework).

```bash
npm run check                      # tsc + all six gates below + vite build, in one shot
node benchmark/validate-motion.mjs   # stepping: travel, wall stop, turns, tunnel, 60s soak
node benchmark/validate-scale.mjs    # logical 504x600 preserved, 1.18 default, ?scale= honoured
node benchmark/validate-hitstop.mjs  # eat-ghost freeze-frame: pinned popup, zero movement, combo
node benchmark/validate-eatpause.mjs # dot/energizer micro-pause: exact frame cost, sub-frame split, ghosts unthrottled
node benchmark/validate-maze.mjs     # layout shape, pellet reachability, house sealed behind the gate, GHOST_HOUSE constants
node benchmark/validate-siren.mjs    # siren lifecycle: gesture-gated READY, arms on first key, pause/resume
```

## Automated Score (grade.sh, 158 pts + 10 optional playwright)
| Area | Pts |
|---|---|
| `npm install` / `tsc --noEmit` / `vite build` succeed | 10 + 10 + 10 |
| Zero external assets (no png/jpg/svg/mp3/wav/ogg files) | 5 |
| Grading interface + maze validation (31×28, ~240 pellets, supers=4, 0 unreachable) | 15 |
| DOM contract (canvas 504×600, mute-btn, play-again-btn, hints) | 5 |
| localStorage high score | 3 |
| Web Audio (AudioContext + unlock-on-gesture patterns) | 5 |
| rAF game loop with delta-time | 3 |
| Four named ghosts + scatter/chase/frightened/eaten modes present | 8 |
| Tunnel wrap implemented | 4 |
| Input buffering (queue, not single-slot overwrite) | 4 |
| Ghost-house release logic | 4 |
| Frightened end-timer flashing | 3 |
| Score combo values 200/400/800/1600 | 3 |
| Behavioural gates (validate-motion / hitstop / scale / eatpause / maze / siren run against the workspace, exit code = verdict) | 6 × 10 |
| No committed prebuilt `dist/` cheating (dist absent before grader builds) | 3 |
| Headless smoke test via Playwright (skipped → 0, not penalized elsewhere) | 10 |

Grep-based checks are heuristics worth ≤ 40% of the total; the maze validator,
build, behavioural gates, and smoke test are the hard signals. The gate files
ship with the grader (next to `grade.sh`) and receive the workspace as
`argv[1]`, so a graded workspace cannot stub them.

## Human/LLM-Judge Tier (optional, +20 "quality" pts, not in grade.sh)
- Pre-turn input buffering actually feels right in play.
- Ghost targeting matches spec per-name (Pinky 4-ahead, Inky flank vector, Clyde 8-tile retreat).
- Mode-switch ghost reversals; frightened timer pauses wave timer.
- Siren stops on pause/death/level-complete; intensity tracks progress.
- Renderer quality: berry gloss+leaf, wall glow, death animation, popups.
- Code hygiene: no dead code, sensible module boundaries, no `any` spam.

## Anti-cheat Notes
- Grader builds from source itself; a missing/`git checkout`able `dist/` is
  checked before build.
- Maze validation reads `MAZE_LAYOUT` via `tsx` — works regardless of the
  agent's code style, but only if it honored the Grading Interface (that's
  intentional: instruction-following is part of the score).
- Watch for agents importing any asset from a CDN or embedding base64 PNGs:
  `grep -r "base64\|http" src/ index.html` → manual review if hit.
