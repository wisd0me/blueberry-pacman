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

function loadModules() {
  for (const f of ['entities.ts', 'ghostAI.ts', 'maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f} — run this gate right after writing entities.ts + ghostAI.ts`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-motion-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as E from ${JSON.stringify(src('entities.ts'))};`,
      `export * as A from ${JSON.stringify(src('ghostAI.ts'))};`,
      `export * as M from ${JSON.stringify(src('maze.ts'))};`,
      `export * as T from ${JSON.stringify(src('types.ts'))};`,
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

/* --------------------------------- checks -------------------------------- */

const { E, A, M, T } = await loadModules();
const { createPacman, createGhost, stepPacman, stepGhost, queueInput, canGo } = E;
const Maze = M.default ?? M.Maze; // maze.ts default-exports the class
const { GhostAI } = A;
const { pixelToCol, pixelToRow } = T;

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
  return `x=${pac.x.toFixed(1)} dir=${pac.dir}`;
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

/* --------------------------------- report -------------------------------- */

console.log(`== motion validation: ${root} ==`);
for (const r of results) console.log(r);
console.log(failed ? `\nMOTION VALIDATION FAILED (${failed} check${failed > 1 ? 's' : ''})` : '\nMOTION VALIDATION PASS');
process.exit(failed ? 1 : 0);
