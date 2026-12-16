#!/usr/bin/env node
/*
 * Render-cache validation — the gate for the Landing-A performance work
 * (static dot layer, pre-baked Pac-Man / ghost bodies; see
 * ../blueberry-pacman-notes/performance_analysis.txt).
 *
 *   node benchmark/validate-renderperf.mjs [workspace-dir]
 *
 * Drives the real Game headless (esbuild bundle, same canvas Proxy stub the
 * other gates use) and asserts the caches do their job:
 *   - Maze.reset() bumps `revision` so layer caches invalidate;
 *   - the static dot layer's destination-out erases mirror dot-eat events
 *     through Game.handlePellets exactly 1:1;
 *   - the pellet layer never rebuilds per frame (one build per level/scale);
 *   - sprite bakes stay bounded by the bucket space and plateau after warm-up
 *     (zero new bakes in a second, equally long window);
 *   - forcing maze.reset() mid-run triggers exactly one layer rebuild.
 * Exit code 0 = PASS.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const src = (f) => path.join(root, 'src', f);

/* ------------------------------- bundling -------------------------------- */

async function loadModules() {
  for (const f of ['entities.ts', 'ghostAI.ts', 'maze.ts', 'types.ts', 'game.ts', 'audio.ts', 'renderer.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f}`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-renderperf-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as M from ${JSON.stringify(src('maze.ts'))};`,
      `export * as T from ${JSON.stringify(src('types.ts'))};`,
      `export * as R from ${JSON.stringify(src('renderer.ts'))};`,
      `export { Game } from ${JSON.stringify(src('game.ts'))};`,
      `export { AudioEngine } from ${JSON.stringify(src('audio.ts'))};`,
    ].join('\n'),
  );
  const out = path.join(dir, 'bundle.mjs');
  const local = path.join(root, 'node_modules', '.bin', 'esbuild');
  const cmd = fs.existsSync(local) ? local : 'npx';
  const args = fs.existsSync(local) ? [] : ['-y', 'esbuild'];
  execFileSync(cmd, [...args, entry, '--bundle', `--outfile=${out}`, '--format=esm', '--platform=node', '--log-level=warning'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const mod = await import(out);
  fs.rmSync(dir, { recursive: true, force: true });
  return mod;
}

/* ------------------------------ canvas stub ------------------------------ */

function makeCanvas() {
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return () => ({ width: 42 });
        if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => gradient;
        if (typeof prop !== 'string') return undefined;
        return () => {};
      },
      set() {
        return true;
      },
    },
  );
  // Layer/sprite caches reach for createElement('canvas') like the maze and
  // berry rasters do — hand them the shared stub.
  globalThis.document = globalThis.document ?? {
    createElement: () => ({ width: 0, height: 0, dataset: {}, getContext: () => ctx }),
  };
  return { getContext: () => ctx, width: 504, height: 600, dataset: {} };
}

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  AudioContext: undefined,
  webkitAudioContext: undefined,
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, v),
};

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
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/* --------------------------------- run ----------------------------------- */

const { M, T, R, Game, AudioEngine } = await loadModules();
const Maze = M.default ?? M.Maze;
const { TILE } = T;
const STEP = 1 / 60;
const ROW = 29; // open cols 1..26, every tile a blueberry
const center = (c) => c * TILE + TILE / 2;

// 1. Maze.reset() bumps the revision counter the render caches key on.
check('Maze.reset bumps revision', () => {
  const m = new Maze();
  const before = m.revision;
  m.reset();
  assert(m.revision === before + 1, `revision ${before} -> ${m.revision}`);
  return `revision=${m.revision}`;
});

const game = new Game(makeCanvas(), new AudioEngine(), { onStateChange() {}, onMuteChange() {} });
game.startGame();
const snap = () => game.debugSnapshot();
const frame = (n = 1) => {
  for (let i = 0; i < n; i++) game.frame(STEP);
};

for (let i = 0; i < 1500 && snap().state !== 'playing'; i++) frame();
assert(snap().state === 'playing', `still ${snap().state} after READY`);
// Park the cast so the run window is deterministic: Pac-Man sweeps row 29
// left until he hits the wall, nobody dies, no frightened skins appear.
for (const g of snap().ghosts) {
  g.mode = 'house';
  g.houseTimer = 999;
}
const p = snap().pac;
p.x = center(26);
p.y = center(ROW);
p.dir = 'left';
p.facing = 'left';

// Bucket-space ceilings from renderer.ts (kept as literals so a widened
// bucket space silently failing this gate is itself a finding).
const PAC_BAKE_CEILING = 4 * 12; // facings × mouth buckets
const GHOST_BAKE_CEILING = 4 * 3 * 8; // personalities × skins × wiggle buckets

// 2. Window A: eats, erases 1:1, no layer rebuilds, bounded bakes.
const stats0 = R.rendererCacheStats();
const dots0 = snap().dotsEaten;
frame(600);
const stats1 = R.rendererCacheStats();
const dots1 = snap().dotsEaten;

check('the corridor sweep actually eats pellets', () => {
  assert(dots1 - dots0 >= 20, `only ate ${dots1 - dots0} pellets in 600 frames`);
  return `${dots1 - dots0} pellets`;
});

check('pellet-layer erases mirror dot-eat events 1:1', () => {
  const erases = stats1.pelletErases - stats0.pelletErases;
  assert(
    erases === dots1 - dots0,
    `${erases} erases vs ${dots1 - dots0} dotsEaten`,
  );
  return `${erases} erases = ${dots1 - dots0} eats`;
});

check('pellet layer builds once, never rebuilds per frame', () => {
  const builds = stats1.pelletBuilds - stats0.pelletBuilds;
  assert(builds <= 1, `${builds} layer builds in 600 frames (expected ≤1)`);
  return `builds=${builds} in 600 frames`;
});

check('sprite bakes stay inside the bucket space', () => {
  const pacBakes = stats1.pacBakes - stats0.pacBakes;
  const ghostBakes = stats1.ghostBakes - stats0.ghostBakes;
  assert(pacBakes <= PAC_BAKE_CEILING, `pacBakes=${pacBakes} > ${PAC_BAKE_CEILING}`);
  assert(ghostBakes <= GHOST_BAKE_CEILING, `ghostBakes=${ghostBakes} > ${GHOST_BAKE_CEILING}`);
  return `pac=${pacBakes}≤${PAC_BAKE_CEILING} ghost=${ghostBakes}≤${GHOST_BAKE_CEILING}`;
});

// 2b. HUD chrome rebakes only when its text actually changes: once per
// score bump at most, never per frame.
check('HUD layer rebakes on score change, never per frame', () => {
  const hudBakes = stats1.hudBakes - stats0.hudBakes;
  const bandBakes = stats1.bandBakes - stats0.bandBakes;
  assert(hudBakes >= 1, `score changed ${dots1 - dots0}× but HUD never rebaked`);
  assert(
    hudBakes <= dots1 - dots0 + 2,
    `HUD rebaked ${hudBakes}× over ${dots1 - dots0} score changes (600 frames)`,
  );
  assert(bandBakes === 0, `band rebaked ${bandBakes}× with lives/history unchanged`);
  return `hud=${hudBakes} for ${dots1 - dots0} score changes, band=0`;
});

// 3. Window B: warm-up plateau — identical animation yields zero new bakes.
frame(600);
const stats2 = R.rendererCacheStats();
check('bakes plateau after warm-up (zero new bakes in window B)', () => {
  const pacBakes = stats2.pacBakes - stats1.pacBakes;
  const ghostBakes = stats2.ghostBakes - stats1.ghostBakes;
  const hudBakes = stats2.hudBakes - stats1.hudBakes;
  const bandBakes = stats2.bandBakes - stats1.bandBakes;
  const overlayBakes = stats2.overlayBakes - stats1.overlayBakes;
  assert(pacBakes === 0, `${pacBakes} new pac bakes after warm-up`);
  assert(ghostBakes === 0, `${ghostBakes} new ghost bakes after warm-up`);
  assert(hudBakes === 0, `${hudBakes} new HUD bakes with a static score`);
  assert(bandBakes === 0, `${bandBakes} new band bakes with static chrome`);
  assert(overlayBakes === 0, `${overlayBakes} new overlay bakes while playing`);
  return '0 × 5';
});

// 4. Forcing a maze reset mid-run invalidates exactly one layer build.
check('maze.reset() forces exactly one pellet-layer rebuild', () => {
  const before = R.rendererCacheStats().pelletBuilds;
  snap().maze.reset();
  frame(1);
  const after = R.rendererCacheStats().pelletBuilds;
  assert(after - before === 1, `${after - before} builds after reset (expected 1)`);
  return '+1 build';
});

/* -------------------------------- verdict -------------------------------- */

console.log(results.join('\n'));
if (failed > 0) {
  console.log(`${failed}/${results.length} renderperf checks FAILED`);
  process.exit(1);
}
console.log(`${results.length}/${results.length} renderperf checks passed`);
