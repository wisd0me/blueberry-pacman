#!/usr/bin/env node
/*
 * Motion validation — the S3 gate for src/entities.ts + src/ghostAI.ts.
 *
 *   node benchmark/validate-motion.mjs [workspace-dir]
 *
 * Runs the real stepping/AI code headless (no canvas, no DOM, no test framework)
 * and asserts the invariants a human would otherwise have to discover by playing.
 * Exit code 0 = PASS. Bundles the TS with esbuild (a Vite dependency already in
 * node_modules; falls back to `npx -y esbuild` if node_modules is missing).
 *
 * Why this exists: tsc proves the types line up, the maze validator proves the
 * layout is sane, and neither of them can see that an entity moves 0 px/frame.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const src = (f) => path.join(root, 'src', f);

const TILE = 18;
const COLS = 28;
const WALL = '#';
const GATE = '-';

/* ------------------------------- bundling -------------------------------- */

function loadModules(transform) {
  for (const f of ['entities.ts', 'ghostAI.ts', 'maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f} — run this gate right after writing entities.ts + ghostAI.ts`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-motion-'));
  // With a transform, bundle a patched copy of src/ (used to prove that
  // zeroing the corner windows restores strict centre-only turning).
  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir);
  for (const f of ['entities.ts', 'ghostAI.ts', 'maze.ts', 'types.ts']) {
    const text = fs.readFileSync(src(f), 'utf8');
    fs.writeFileSync(path.join(srcDir, f), transform ? transform(text, f) : text);
  }
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as E from ${JSON.stringify(path.join(srcDir, 'entities.ts'))};`,
      `export * as A from ${JSON.stringify(path.join(srcDir, 'ghostAI.ts'))};`,
      `export * as M from ${JSON.stringify(path.join(srcDir, 'maze.ts'))};`,
      `export * as T from ${JSON.stringify(path.join(srcDir, 'types.ts'))};`,
    ].join('\n'),
  );
  const out = path.join(dir, 'bundle.mjs');
  const local = path.join(root, 'node_modules', '.bin', 'esbuild');
  const cmd = fs.existsSync(local) ? local : 'npx';
  const args = fs.existsSync(local) ? [] : ['-y', 'esbuild'];
  execFileSync(cmd, [...args, entry, '--bundle', `--outfile=${out}`, '--format=esm', '--platform=node', '--log-level=warning'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return import(out);
}

/* ----------------------------- check plumbing ---------------------------- */

const results = [];
let failed = 0;
function check(name, fn) {
  try {
    const detail = fn();
    results.push(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed++;
    results.push(`FAIL  ${name} — ${err.message}`);
  }
}
function assertNear(actual, expected, tol, what) {
  if (!(Math.abs(actual - expected) <= tol)) {
    throw new Error(`${what}: got ${actual.toFixed(2)}, expected ${expected.toFixed(2)} ±${tol}`);
  }
}
async function checkAsync(name, fn) {
  try {
    const detail = await fn();
    results.push(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed++;
    results.push(`FAIL  ${name} — ${err.message}`);
  }
}

/* --------------------------------- checks -------------------------------- */

const { E, A, M, T } = await loadModules();
const { createPacman, createGhost, stepPacman, stepGhost, queueInput, canGo } = E;
const Maze = M.default ?? M.Maze; // maze.ts default-exports the class
const { GhostAI } = A;
const { pixelToCol, pixelToRow, CORNER_PRE_WINDOW, CORNER_POST_WINDOW, INPUT_BUFFER_TTL } = T;

const center = (c) => c * TILE + TILE / 2;
const step = 1 / 60;
const run = (pac, maze, frames) => { for (let i = 0; i < frames; i++) stepPacman(pac, maze, step); };
const inWall = (maze, e) => maze.tileAt(pixelToCol(e.x), pixelToRow(e.y)) === WALL;

// 1. The regression this gate was written for: net forward progress every frame.
check('steady travel, no backwards snapping', () => {
  const maze = new Maze();
  const pac = createPacman(1);
  const x0 = pac.x;
  const perFrame = pac.speed * step;
  for (let i = 1; i <= 20; i++) {
    const prev = pac.x;
    stepPacman(pac, maze, step);
    const gained = prev - pac.x; // travelling left => x decreases
    if (gained < perFrame * 0.9) {
      throw new Error(`frame ${i}: moved ${gained.toFixed(2)}px of ${perFrame.toFixed(2)}px `
        + `(x=${pac.x.toFixed(2)}) — entity is being snapped back to the tile centre`);
    }
    assertNear(pac.y, center(26), 0.01, `frame ${i}: y drifted off the spawn row`);
  }
  assertNear(pac.x, x0 - 20 * perFrame, 0.5, 'net displacement after 20 frames');
  return `20 frames @ ${perFrame.toFixed(2)}px/frame, x=${pac.x.toFixed(1)}`;
});

// 2. A buffered turn is applied at the tile centre and then actually drives.
check('turn down applies and drives', () => {
  const maze = new Maze();
  const pac = createPacman(1);
  queueInput(pac, 'down');
  run(pac, maze, 20);
  if (pac.dir !== 'down') throw new Error(`dir=${pac.dir}, expected down`);
  const moved = pac.y - center(26);
  assertNear(moved, 20 * pac.speed * step, 0.5, 'distance travelled down after 20 frames');
  assertNear(pac.x, center(12), 0.01, 'x must hold the spawn column while travelling down');
  return `dir=down y=${pac.y.toFixed(1)}`;
});

// 3. Blocked ahead => stop exactly on the last open tile centre, never inside a wall.
check('wall stop lands on last open centre', () => {
  const maze = new Maze();
  const pac = createPacman(1);
  run(pac, maze, 120);
  const expected = center(9); // cols 9..12 are open on row 26, col 8 is wall
  assertNear(pac.x, expected, 0.01, `stop x (col ${pixelToCol(pac.x)})`);
  if (inWall(maze, pac)) throw new Error('pacman stopped inside a wall');
  // Soft reference check (the field is optional for graded workspaces): after
  // stopping at the LEFT wall the wedge must keep facing left, not snap to
  // DIR_ANGLE.none (right) just because dir became 'none'.
  if ('facing' in pac && pac.facing !== 'left') {
    throw new Error(`facing=${pac.facing} after a left-wall stop — sprite snaps around`);
  }
  return `x=${pac.x.toFixed(1)} dir=${pac.dir} facing=${'facing' in pac ? pac.facing : 'n/a'}`;
});

// 4. Stopped at a wall, a fresh keypress must restart motion (dir was 'none').
check('resumes from a dead end', () => {
  const maze = new Maze();
  const pac = createPacman(1);
  run(pac, maze, 120);
  queueInput(pac, 'right');
  run(pac, maze, 10);
  if (pac.dir !== 'right') throw new Error(`dir=${pac.dir} after pressing right, expected right`);
  assertNear(pac.x, center(9) + 10 * pac.speed * step, 0.5, 'x after resuming right');
  return `resumed to x=${pac.x.toFixed(1)}`;
});

// 5. Tunnel: pixel x wraps, and the entity stays on the tunnel row.
check('tunnel wrap', () => {
  const maze = new Maze();
  const pac = createPacman(1);
  pac.x = center(6); pac.y = center(14); pac.dir = 'left';
  for (let i = 0; i < 600; i++) {
    stepPacman(pac, maze, step);
    if (pac.x < -TILE || pac.x > COLS * TILE + TILE) throw new Error(`x escaped the wrap margins: ${pac.x.toFixed(2)}`);
    if (pixelToRow(pac.y) !== 14) throw new Error(`left the tunnel row at x=${pac.x.toFixed(2)}`);
    if (!Number.isFinite(pac.x)) throw new Error('x is not finite');
  }
  if (!(pac.x > (COLS * TILE) / 2)) throw new Error(`never re-entered from the right edge, x=${pac.x.toFixed(2)}`);
  return `wrapped, x=${pac.x.toFixed(1)} row=14`;
});

// 6. Soak: 60 s with the real AI. Ghosts must roam, nobody may freeze or clip.
check('60s soak: ghosts roam, nobody stalls or clips', () => {
  const maze = new Maze();
  const ai = new GhostAI();
  ai.reset(1);
  const pac = createPacman(1);
  const ghosts = ['blinky', 'pinky', 'inky', 'clyde'].map((n) => createGhost(n, n === 'blinky' ? ai.globalMode : 'house'));
  const dirs = ['up', 'down', 'left', 'right'];
  let stalls = 0, samples = 0, eaten = 0;
  for (let f = 0; f < 3600; f++) {
    const c = pixelToCol(pac.x), r = pixelToRow(pac.y);
    const atCenter = Math.abs(pac.x - center(c)) < 0.01 && Math.abs(pac.y - center(r)) < 0.01;
    if (atCenter) {
      const opts = dirs.filter((d) => canGo(maze, c, r, d, false));
      if (opts.length) queueInput(pac, opts[Math.floor(Math.random() * opts.length)]);
    }
    stepPacman(pac, maze, step);
    if (maze.eatPellet(pixelToCol(pac.x), pixelToRow(pac.y))) eaten++;
    ai.update(step);
    for (const g of ghosts) {
      if (g.mode === 'house') { g.houseTimer -= step; if (g.houseTimer <= 0) g.mode = 'leaving'; continue; }
      if (g.mode === 'leaving') { g.x = center(13); g.y = center(11); g.mode = ai.globalMode; continue; }
      const before = { x: g.x, y: g.y };
      stepGhost(g, maze, step, g.mode === 'eaten', (cc, rr) => ai.decide(g, maze, pac, ghosts[0], cc, rr));
      if (!Number.isFinite(g.x) || !Number.isFinite(g.y)) throw new Error(`${g.name} position is not finite`);
      if (maze.tileAt(pixelToCol(g.x), pixelToRow(g.y)) === WALL) {
        throw new Error(`${g.name} inside a wall at (${g.x.toFixed(1)},${g.y.toFixed(1)})`);
      }
      if (maze.tileAt(pixelToCol(g.x), pixelToRow(g.y)) === GATE && g.mode !== 'eaten') {
        throw new Error(`${g.name} crossed the gate while ${g.mode}`);
      }
      samples++;
      if (Math.hypot(g.x - before.x, g.y - before.y) < 0.01 && g.mode !== 'eaten') stalls++;
    }
  }
  if (stalls > 0) throw new Error(`${stalls}/${samples} ghost frames with zero movement`);
  if (eaten < 20) throw new Error(`only ${eaten} blueberries eaten in 60s — pacman is not traversing the maze`);
  return `eaten=${eaten}, ghost samples=${samples}, stalls=0`;
});

// 7. Eaten eyes route home: the classic wobble spots (under/around the house,
// tunnel ends, far corners) must reach the revive tile in a few seconds and
// re-enter through the GATE — never ghost-walking through the house shell,
// never orbiting. Greedy step-toward used to trap eyes under the house here.
check('eaten eyes reach the house through the gate', () => {
  const maze = new Maze();
  const H = M.GHOST_HOUSE;
  const pac = createPacman(1);
  const EYES_SPEED = 240 * T.SPEED_SCALE;
  const starts = [
    [13, 18], [16, 18], [10, 14], [0, 14], [1, 1], [26, 5], [9, 16], [18, 13],
  ];
  const outsideHouse = (c, r) =>
    !(r >= H.insideRow - 2 && r <= H.insideRow + 1 && c >= H.doorCol - 3 && c <= H.doorCol + 3);
  for (const [sc, sr] of starts) {
    const ai = new GhostAI();
    ai.reset(1);
    const g = createGhost('pinky', 'eaten');
    g.x = center(sc);
    g.y = center(sr);
    g.dir = 'left';
    let crossedGate = false;
    let homeFrame = -1;
    for (let f = 0; f < 60 * 8; f++) {
      g.speed = EYES_SPEED;
      stepGhost(g, maze, step, true, (cc, rr) => ai.decide(g, maze, pac, g, cc, rr));
      const gc = pixelToCol(g.x);
      const gr = pixelToRow(g.y);
      if (gr === H.gateRow && maze.tileAt(gc, gr) === GATE) crossedGate = true;
      if (gc === H.doorCol && gr === H.insideRow) { homeFrame = f; break; }
    }
    if (homeFrame < 0) throw new Error(`eyes from (${sc},${sr}) never reached the house in 8s — wobble is back`);
    if (outsideHouse(sc, sr) && !crossedGate) {
      throw new Error(`eyes from (${sc},${sr}) reached home without crossing the gate row`);
    }
  }
  return `${starts.length} nasty starts, all home via the gate in <8s`;
});

/* ------------------------------- cornering ------------------------------- */
// Row 29 is open cols 1..26; row 28 above it is wall except cols 1, 12, 15, 26.
// So a rightward trip along row 29 can only turn up at col 12, then col 15.
const ROW = 29;
const JUNCTION = 12;
const NEXT_JUNCTION = 15;

/** Open tiles directly above (col, row) — bounded, never walks off the grid. */
const openUp = (m, col, row) => {
  let n = 0;
  while (n < row && m.tileAt(col, row - 1 - n) !== WALL) n++;
  return n;
};

/**
 * Step Pac-Man while policing the invariants that must hold while he corners:
 * never inside a wall, never teleported, and never more than one frame of
 * travel per axis (a corner cut moves on both axes, so the Euclidean cap is
 * speed*dt*sqrt2 — anything more means a tile was skipped).
 */
const travel = (pac, m, frames, perFrame, what, onFrame, stepFn = stepPacman) => {
  const cap = perFrame * Math.SQRT2 + 1e-6;
  for (let i = 0; i < frames; i++) {
    const before = { x: pac.x, y: pac.y };
    stepFn(pac, m, step);
    if (inWall(m, pac)) {
      throw new Error(`${what}: inside a wall at (${pac.x.toFixed(2)},${pac.y.toFixed(2)})`);
    }
    const jumped = Math.hypot(pac.x - before.x, pac.y - before.y);
    if (jumped > cap) {
      throw new Error(`${what}: moved ${jumped.toFixed(2)}px in one frame (cap ${cap.toFixed(2)}) — skipped a tile`);
    }
    if (onFrame) onFrame(i);
  }
};

// 7. Pre-window cornering: the buffered turn fires CORNER_PRE_WINDOW px before
//    the junction centre, cuts the corner, and lands dead centre of the exit.
check('cornering: pre-window turn fires early and cuts the corner', () => {
  const m = new Maze();
  const pac = createPacman(1);
  pac.x = center(JUNCTION) - TILE; pac.y = center(ROW); pac.dir = 'right';
  queueInput(pac, 'up');
  const perFrame = pac.speed * step;
  // The window is sampled at frame boundaries, so the turn lands on the first
  // frame that *starts* inside it.
  const fireFrame = (() => { let k = 0; while (center(JUNCTION) - (pac.x + k * perFrame) > CORNER_PRE_WINDOW) k++; return k + 1; })();
  const strictFrame = Math.ceil(TILE / perFrame);
  if (fireFrame >= strictFrame) throw new Error('pre window is too small to observe at this frame rate');

  let firedAt = -1;
  travel(pac, m, strictFrame + 30, perFrame, 'pac cornering', (i) => {
    if (firedAt < 0 && pac.dir === 'up') firedAt = i + 1;
  });
  if (firedAt === -1) throw new Error('buffered turn never executed');
  if (firedAt > fireFrame) {
    throw new Error(`turn fired on frame ${firedAt}, expected ${fireFrame} `
      + `(pre window ${CORNER_PRE_WINDOW}px; frame ${strictFrame} is the strict centre) — cornering is off`);
  }
  assertNear(pac.x, center(JUNCTION), 0.01, 'x after the cut — must be dead centre of the exit corridor');
  return `turned frame ${firedAt} (strict centre = ${strictFrame}), x=${pac.x.toFixed(1)}`;
});

// 8. Spec test (a): same speed, same start — the corner cutter must beat a
//    ghost that is forced to turn on the strict centre, by a sane margin.
check('cornering: the cut gains ground on strict centre turning (no free speed)', () => {
  const m = new Maze();
  const perFrame = createPacman(1).speed * step;
  const frames = Math.floor((openUp(m, JUNCTION, ROW) * TILE - 4) / perFrame);
  if (frames < 10) throw new Error('test corridor above the junction is too short');

  const pac = createPacman(1);
  const ghost = createGhost('blinky', 'chase');
  ghost.speed = pac.speed; // level the playing field: only the cornering may differ
  for (const e of [pac, ghost]) { e.x = center(JUNCTION) - TILE; e.y = center(ROW); e.dir = 'right'; }
  queueInput(pac, 'up'); // one tile out is inside the buffer TTL

  travel(pac, m, frames, perFrame, 'pac race');
  for (let i = 0; i < frames; i++) {
    const before = { x: ghost.x, y: ghost.y };
    stepGhost(ghost, m, step, false, () => 'up'); // ghosts turn on the centre only
    if (inWall(m, ghost)) throw new Error(`ghost inside a wall at (${ghost.x.toFixed(2)},${ghost.y.toFixed(2)})`);
    if (Math.hypot(ghost.x - before.x, ghost.y - before.y) > perFrame + 1e-6) {
      throw new Error('ghost moved diagonally — cornering must stay Pac-Man-only');
    }
  }
  assertNear(pac.x, center(JUNCTION), 0.01, 'pac x');
  assertNear(ghost.x, center(JUNCTION), 0.01, 'ghost x');
  const gain = ghost.y - pac.y;
  if (gain < 3) throw new Error(`corner cut gained only ${gain.toFixed(2)}px — it is not really cutting`);
  if (gain > 14) throw new Error(`corner cut gained ${gain.toFixed(2)}px — that is free speed, not cornering`);
  return `${frames} frames, gain ${gain.toFixed(2)}px (pac y=${pac.y.toFixed(1)} vs ghost y=${ghost.y.toFixed(1)})`;
});

// 9. Spec test (b): a turn pressed just AFTER the junction still snaps back onto
//    the centre; pressed beyond the post window, the junction is legitimately missed.
check('cornering: late input snaps back, beyond the post window it is a miss', () => {
  const m = new Maze();
  const perFrame = createPacman(1).speed * step;

  const early = createPacman(1);
  early.x = center(JUNCTION) + 2; early.y = center(ROW); early.dir = 'right';
  queueInput(early, 'up');
  stepPacman(early, m, step);
  if (early.dir !== 'up') {
    throw new Error(`dir=${early.dir}: a turn 2px past the centre (post window ${CORNER_POST_WINDOW}px) was dropped`);
  }
  assertNear(early.x, center(JUNCTION), 1e-9, 'x after snapping back into the side corridor');
  if (early.y >= center(ROW)) throw new Error('snapped the direction but never moved up');

  const late = createPacman(1);
  late.x = center(JUNCTION) + CORNER_POST_WINDOW + 3; late.y = center(ROW); late.dir = 'right';
  queueInput(late, 'up');
  travel(late, m, 4, perFrame, 'pac past the post window');
  if (late.dir !== 'right') throw new Error('turned at a junction it should have missed');

  // Ask again in time for the next junction (inside the buffer TTL).
  let guard = 0;
  while (late.x < center(NEXT_JUNCTION) - TILE && guard++ < 60) stepPacman(late, m, step);
  if (guard >= 60) throw new Error('never reached the next junction');
  queueInput(late, 'up');
  travel(late, m, 15, perFrame, 'pac to the next junction');
  if (late.dir !== 'up') throw new Error(`never turned at col ${NEXT_JUNCTION} (dir=${late.dir})`);
  assertNear(late.x, center(NEXT_JUNCTION), 0.01, `x — must hold col ${NEXT_JUNCTION}`);
  return `snap ok, miss ok, next junction col=${NEXT_JUNCTION}`;
});

// 10. Ghosts stay strictly orthogonal: no turn before the centre, exact snap.
check('cornering: ghosts stay strictly orthogonal (no pre-window turn)', () => {
  const m = new Maze();
  const g = createGhost('blinky', 'chase');
  g.x = center(5); g.y = center(ROW); g.dir = 'right';
  const perFrame = g.speed * step;
  const strictFrame = Math.ceil((center(JUNCTION) - center(5)) / perFrame);
  let firedAt = -1;
  for (let i = 0; i < strictFrame + 20; i++) {
    const before = { x: g.x, y: g.y };
    stepGhost(g, m, step, false, () => 'up');
    if (inWall(m, g)) throw new Error(`ghost inside a wall at (${g.x.toFixed(2)},${g.y.toFixed(2)})`);
    if (Math.hypot(g.x - before.x, g.y - before.y) > perFrame + 1e-6) {
      throw new Error(`frame ${i}: ghost moved diagonally — cornering leaked into ghost movement`);
    }
    if (firedAt < 0 && g.dir === 'up') firedAt = i + 1;
  }
  if (firedAt !== strictFrame) throw new Error(`ghost turned on frame ${firedAt}, expected ${strictFrame}`);
  assertNear(g.x, center(JUNCTION), 1e-9, 'ghost x after turning — must be exactly on the centre');
  return `ghost turned on frame ${firedAt}, exactly on the centre`;
});

// 11. Input buffer TTL: a blocked turn survives the corridor (it must not be
//     cleared just because it is blocked *here*), but never hijacks a much
//     later junction once it has expired.
check('input buffer: blocked turn is kept briefly, then expires', () => {
  const m = new Maze();
  const pac = createPacman(1);
  pac.x = center(5); pac.y = center(ROW); pac.dir = 'right';
  const perFrame = pac.speed * step;
  if (!(INPUT_BUFFER_TTL > 0.1 && INPUT_BUFFER_TTL < 0.4)) {
    throw new Error(`INPUT_BUFFER_TTL=${INPUT_BUFFER_TTL}s is outside the ~220ms envelope`);
  }
  queueInput(pac, 'up'); // row 28 is wall from col 2..11, so this is blocked for a while

  travel(pac, m, 6, perFrame, 'pac early corridor');
  if (pac.inputQueue.length !== 1) {
    throw new Error(`buffered turn was dropped after ${(6 * step * 1000).toFixed(0)}ms — TTL is too short to reach the corner windows`);
  }
  travel(pac, m, 14, perFrame, 'pac mid corridor'); // ~333ms total
  if (pac.inputQueue.length !== 0) {
    throw new Error(`stale turn still buffered after ${(20 * step * 1000).toFixed(0)}ms — TTL is not expiring`);
  }
  travel(pac, m, 130, perFrame, 'pac past both junctions'); // well past cols 12 and 15
  if (pac.dir !== 'right') {
    throw new Error(`expired input hijacked a later junction (dir=${pac.dir} at col ${pixelToCol(pac.x)})`);
  }
  return `kept at ${(6 * step * 1000).toFixed(0)}ms, gone by ${(20 * step * 1000).toFixed(0)}ms, no hijack`;
});

// 12. Regression guard: with both windows zeroed, turning is frame-for-frame
//     identical to strict centre-only turning.
await checkAsync('cornering: PRE/POST = 0 restores strict centre turning', async () => {
  const zero = (s) => s
    .replace(/CORNER_PRE_WINDOW\s*=\s*[^;]+/, 'CORNER_PRE_WINDOW = 0')
    .replace(/CORNER_POST_WINDOW\s*=\s*[^;]+/, 'CORNER_POST_WINDOW = 0');
  const mods = await loadModules(zero);
  if (mods.T.CORNER_PRE_WINDOW !== 0 || mods.T.CORNER_POST_WINDOW !== 0) {
    throw new Error('failed to patch the bundle — corner windows are not zeroed');
  }
  const m = new (mods.M.default ?? mods.M.Maze)();
  const pac = mods.E.createPacman(1);
  pac.x = center(JUNCTION) - TILE; pac.y = center(ROW); pac.dir = 'right';
  mods.E.queueInput(pac, 'up');
  const perFrame = pac.speed * step;
  const strictFrame = Math.ceil(TILE / perFrame);
  let firedAt = -1;
  travel(pac, m, strictFrame + 25, perFrame, 'pac strict', (i) => {
    if (firedAt < 0 && pac.dir === 'up') firedAt = i + 1;
  }, mods.E.stepPacman); // the patched bundle's own stepper — its windows are the point
  if (firedAt !== strictFrame) {
    throw new Error(`with windows zeroed the turn fired on frame ${firedAt}, expected exactly ${strictFrame}`);
  }
  return `strict turning restored (frame ${strictFrame})`;
});

// 13. Junction ties: distance ties at symmetric junctions must break with
//     seeded noise (arcade jitter), never fixed order — yet a level's tie
//     choreography must replay identically for the same seed.
check('junction tiebreak: seeded noise, reproducible per level', () => {
  const m = new Maze();
  let spot = null;
  outer: for (let r = 1; r < 30; r++) {
    for (let c = 1; c < 27; c++) {
      if (canGo(m, c, r, 'up', false) && canGo(m, c, r, 'down', false) && canGo(m, c, r, 'left', false)) {
        spot = { c, r };
        break outer;
      }
    }
  }
  if (!spot) throw new Error('no 3-way junction to test ties on');
  const { c, r } = spot;
  // Pac sits at (c-1, r+1): from the junction BOTH down (c,r+1) and left
  // (c-1,r) are exactly 1 tile away — a guaranteed tie. Up is 5.
  const seq = (level) => {
    const ai = new GhostAI();
    ai.reset(level);
    const g = createGhost('blinky', 'chase');
    g.x = center(c); g.y = center(r); g.dir = 'left';
    const p = createPacman(1);
    p.x = center(c - 1); p.y = center(r + 1);
    const out = [];
    for (let i = 0; i < 24; i++) out.push(ai.decide(g, m, p, g, c, r));
    return out;
  };
  const a = seq(1), b = seq(1), d = seq(2);
  for (const pick of [...a, ...b, ...d]) {
    if (pick !== 'down' && pick !== 'left') throw new Error(`tie pick '${pick}' is not a tied option`);
  }
  if (a.join(',') !== b.join(',')) throw new Error('same level produced different tie sequences — jitter is not seeded');
  const seen = new Set([...a, ...b, ...d]);
  if (!(seen.has('down') && seen.has('left'))) throw new Error(`ties only ever broke one way (${[...seen]}) — fixed-order pick is back`);
  if (a.join(',') === d.join(',')) throw new Error('levels 1 and 2 share a tie sequence — seed ignores level');
  return `24 tie rolls per level, both ways chosen, level-deterministic`;
});

if (failed === 0) {
  console.log('validate-motion: PASS');
  for (const line of results) console.log('  ' + line);
} else {
  console.log(`validate-motion: FAIL (${failed} failing of ${results.length})`);
  for (const line of results) console.log('  ' + line);
  process.exit(1);
}
