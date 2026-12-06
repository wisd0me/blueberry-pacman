#!/usr/bin/env node
/*
 * Maze validation — the layout invariant gate for src/maze.ts.
 *
 *   node benchmark/validate-maze.mjs [workspace-dir]
 *
 * The pellet flood-fill in grade.sh cannot see the class of bug this gates:
 * MAZE_LAYOUT used ' ' for both corridors AND out-of-bounds voids, so Pac-Man
 * toured a dot-free ring around the ghost house (tunnel row -> col 9/18 ->
 * rows 11/18 bands) and walked INTO the sealed house, bypassing the gate.
 *
 * The checks are deliberately geometric, not a copy of one layout, so the
 * gate is fair to any sane maze an agent writes:
 *   1. layout shape (31 rows x 28 cols)
 *   2. every pellet reachable from Pac-Man's spawn
 *   3. the house is SEALED: the walkable region behind/below the gate is
 *      unreachable from the spawn when '-' is treated as a wall — any void
 *      ring connecting it to the tunnels lights this check up
 *   4. the house is still reachable THROUGH the gate (eaten eyes get home)
 *   5. if the workspace exports GHOST_HOUSE (reference-repo contract), its
 *      constants must agree with the layout itself
 *
 * Exit code 0 = PASS. Same headless esbuild pattern as validate-motion.mjs.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const src = (f) => path.join(root, 'src', f);

const WALL = '#';
const GATE = '-';

/* ------------------------------- bundling -------------------------------- */

function loadModules() {
  for (const f of ['maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f} — the maze gate validates src/maze.ts itself`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-maze-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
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
  return import(pathToFileURL(out).href);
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

/* --------------------------------- run ----------------------------------- */

const { M, T } = await loadModules();
const LAYOUT = M.MAZE_LAYOUT ?? M.LAYOUT;
const { COLS, ROWS } = T;
if (!Array.isArray(LAYOUT)) {
  console.log('FAIL  MAZE_LAYOUT export missing — the grader flood-fills THIS export');
  process.exit(1);
}

const grid = (c, r) => LAYOUT[r][c];
const key = (c, r) => `${c},${r}`;

/** Reachability BFS. `passable(tile)` decides traversal; tunnel columns wrap. */
function reachableFrom(starts, passable) {
  const seen = new Set();
  const q = [];
  for (const [c, r] of starts) {
    if (!seen.has(key(c, r))) {
      seen.add(key(c, r));
      q.push([c, r]);
    }
  }
  while (q.length) {
    const [c, r] = q.pop();
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let nc = c + dc;
      const nr = r + dr;
      if (nr < 0 || nr >= ROWS) continue;
      if (nc < 0) nc = COLS - 1; // tunnel wrap
      if (nc >= COLS) nc = 0;
      const k = key(nc, nr);
      if (seen.has(k) || !passable(grid(nc, nr))) continue;
      seen.add(k);
      q.push([nc, nr]);
    }
  }
  return seen;
}

// Pac-Man walkability: walls block; the gate is a wall to him.
const walkAll = (t) => t !== WALL && t !== GATE;

// Tiles of the ghost-house gate, and the walkable region behind it.
const gateTiles = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) if (grid(c, r) === GATE) gateTiles.push([c, r]);
}

// The house interior: everything reachable from just below the gate without
// ever re-crossing the gate. In a sealed maze this is exactly the interior;
// in a leaking maze it swallows the whole void ring, which is what check 3
// catches.
const belowGate = gateTiles
  .map(([c, r]) => [c, r + 1])
  .filter(([c, r]) => r < ROWS && walkAll(grid(c, r)));
const INTERIOR = belowGate.length ? reachableFrom(belowGate, walkAll) : new Set();

const pacSpawn = [12, 26]; // createPacman's spawn; validate-motion asserts that position

check('layout shape is 31 rows x 28 cols', () => {
  if (LAYOUT.length !== ROWS) throw new Error(`layout has ${LAYOUT.length} rows, expected ${ROWS}`);
  for (const [i, row] of LAYOUT.entries()) {
    if (row.length !== COLS) throw new Error(`row ${i} has length ${row.length}, expected ${COLS}`);
  }
  return `${ROWS}x${COLS}`;
});

check('every pellet is reachable from Pac-Man spawn', () => {
  const seen = reachableFrom([pacSpawn], walkAll);
  let pellets = 0;
  const stranded = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const t = grid(c, r);
      if (t === '.' || t === 'o') {
        pellets++;
        if (!seen.has(key(c, r))) stranded.push(key(c, r));
      }
    }
  }
  if (stranded.length) throw new Error(`${stranded.length}/${pellets} unreachable pellets, e.g. ${stranded.slice(0, 5).join(' ')}`);
  return `${pellets} pellets reachable`;
});

check('the house is SEALED — region behind the gate unreachable without "-"', () => {
  if (!gateTiles.length) throw new Error(`no '${GATE}' gate tiles in the layout at all`);
  if (!belowGate.length) throw new Error(`gate at (${gateTiles.map(([c, r]) => `${c},${r}`).join(' ')}), but nothing walkable below it`);
  const fromSpawn = reachableFrom([pacSpawn], walkAll);
  const reached = [...INTERIOR].filter((k) => fromSpawn.has(k));
  if (reached.length) {
    throw new Error(
      `ghost house leaks: ${reached.length} house-region tiles reachable without the gate, ` +
        `e.g. ${reached.slice(0, 8).join(' ')} — void padding must be '#'`,
    );
  }
  return `interior of ${INTERIOR.size} tiles, only '-' crosses it`;
});

check('the house is reachable THROUGH the gate (eaten eyes get home)', () => {
  const seen = reachableFrom([pacSpawn], (t) => t !== WALL); // gate passable
  const homes = belowGate.map(([c, r]) => key(c, r));
  if (!homes.some((k) => seen.has(k))) {
    throw new Error(`no tile below the gate (${homes.join(' ')}) reachable even through it`);
  }
  return `(${homes.join(' ')}) reachable`;
});

check('GHOST_HOUSE constants agree with the layout', () => {
  const H = M.GHOST_HOUSE;
  if (!H) return 'skipped — workspace does not export GHOST_HOUSE (optional, reference-repo contract)';
  const errs = [];
  if (!Array.isArray(H.gateCols)) throw new Error('GHOST_HOUSE must expose gateCols: [c1, c2]');
  for (const gc of H.gateCols) {
    if (grid(gc, H.gateRow) !== GATE) errs.push(`(${gc},${H.gateRow}) is '${grid(gc, H.gateRow)}', expected the gate '-'`);
  }
  if (grid(H.doorCol, H.gateRow - 1) !== ' ') errs.push(`shaft tile above the gate (${H.doorCol},${H.gateRow - 1}) is not open ' '`);
  if (grid(H.doorCol, H.gateRow + 1) !== ' ') errs.push(`interior tile below the gate (${H.doorCol},${H.gateRow + 1}) is not open ' '`);
  if (grid(H.doorCol, H.exitRow) !== ' ') errs.push(`exit tile (${H.doorCol},${H.exitRow}) is not open ' '`);
  if (grid(H.doorCol, H.insideRow) !== ' ') errs.push(`inside tile (${H.doorCol},${H.insideRow}) is not open ' '`);
  if (errs.length) throw new Error(errs.join('; '));
  return `gate @ (${H.gateCols.join('|')},${H.gateRow}), door col ${H.doorCol}, rows ${H.exitRow}..${H.insideRow}`;
});

/* -------------------------------- report --------------------------------- */

console.log(`\n== maze validation: ${root} ==`);
for (const line of results) console.log('  ' + line);
if (failed) {
  console.log(`\nMAZE VALIDATION FAIL (${failed} failed)`);
  process.exit(1);
}
console.log('\nMAZE VALIDATION PASS');
