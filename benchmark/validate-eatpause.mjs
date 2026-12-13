#!/usr/bin/env node
/*
 * Dot-eat micro-pause validation — the gate for the classic 1980 eating hitch.
 *
 *   node benchmark/validate-eatpause.mjs [workspace-dir]
 *
 * Drives the real stepPacman / stepGhost / Game headless (esbuild bundle, no
 * DOM beyond the canvas stub hitstop already uses, no test framework) and
 * asserts:
 *   - a dot costs exactly DOT_EAT_FREEZE_DURATION of Pac-Man movement, an
 *     energizer exactly ENERGIZER_EAT_FREEZE_DURATION;
 *   - the pause splits sub-frames: 60 Hz and 120 Hz produce identical travel;
 *   - spec (a): a dotted corridor measurably slows Pac-Man vs the same corridor
 *     stripped bare, by exactly dots_eaten * speed * DOT_EAT_FREEZE_DURATION;
 *   - spec (b): ghosts keep covering full dt through the whole window — the
 *     pause must never throttle them;
 *   - the real Game arms the timer on eat, and resetPositions (READY / life
 *     loss / level) clears it.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-eatpause-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as E from ${JSON.stringify(src('entities.ts'))};`,
      `export * as M from ${JSON.stringify(src('maze.ts'))};`,
      `export * as T from ${JSON.stringify(src('types.ts'))};`,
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
  // Renderers may pre-render offscreen layers (static maze raster, berry
  // sprites) — give them a blit-able createElement('canvas') to reach for.
  globalThis.document = globalThis.document ?? {
    createElement: () => ({ width: 0, height: 0, dataset: {}, getContext: () => ctx }),
  };
  return { getContext: () => ctx, width: 504, height: 600, dataset: {} };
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
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertNear(actual, expected, tol, what) {
  if (!(Math.abs(actual - expected) <= tol)) {
    throw new Error(`${what}: got ${actual.toFixed(4)}, expected ${expected.toFixed(4)} ±${tol}`);
  }
}

/* --------------------------------- run ----------------------------------- */

const { E, M, T, Game, AudioEngine } = await loadModules();
const { createPacman, createGhost, stepPacman, stepGhost } = E;
const Maze = M.default ?? M.Maze;
const { TILE, DOT_EAT_FREEZE_DURATION, ENERGIZER_EAT_FREEZE_DURATION, pixelToCol, pixelToRow } = T;

assert(
  Math.abs(DOT_EAT_FREEZE_DURATION - 1 / 60) < 1e-9,
  `DOT_EAT_FREEZE_DURATION=${DOT_EAT_FREEZE_DURATION}, expected 1/60`,
);
assert(
  Math.abs(ENERGIZER_EAT_FREEZE_DURATION - 3 / 60) < 1e-9,
  `ENERGIZER_EAT_FREEZE_DURATION=${ENERGIZER_EAT_FREEZE_DURATION}, expected 3/60`,
);

const center = (c) => c * TILE + TILE / 2;
const STEP = 1 / 60;
const ROW = 29; // open cols 1..26, every tile a blueberry

/** Row 29 corridor with (dots=true) or without pellets. */
function corridor(dots) {
  const m = new Maze();
  m.grid[ROW] = m.grid[ROW].map((ch) => (ch === '.' || ch === 'o' ? (dots ? ch : ' ') : ch));
  return m;
}

function corridorPac(maze) {
  const pac = createPacman(1);
  pac.x = center(26);
  pac.y = center(ROW);
  pac.dir = 'left';
  return pac;
}

// 1. Fresh Pac-Man never starts pre-frozen.
check('createPacman initialises eatPauseTimer to 0', () => {
  const pac = createPacman(1);
  assert(pac.eatPauseTimer === 0, `eatPauseTimer=${pac.eatPauseTimer}`);
  return 'timer=0';
});

// 2. One dot = one exact frame of lost movement at 60 Hz, then full speed again.
check('dot pause costs exactly one 60Hz frame, then travel resumes', () => {
  const m = corridor(false);
  const pac = corridorPac(m);
  const perFrame = pac.speed * STEP;
  pac.eatPauseTimer = DOT_EAT_FREEZE_DURATION;
  stepPacman(pac, m, STEP);
  assertNear(pac.x, center(26), 1e-9, 'x during the frozen frame');
  assert(pac.eatPauseTimer <= 1e-9, `timer left at ${pac.eatPauseTimer}`);
  stepPacman(pac, m, STEP);
  assertNear(center(26) - pac.x, perFrame, 1e-9, 'x on the next frame');
  return `1 frame held, then ${perFrame.toFixed(2)}px/frame`;
});

// 3. Sub-frame split: a 0.4-frame pause must shave 0.4 frames of travel, and a
//    120 Hz run must land on the exact same pixel as the 60 Hz one.
check('sub-frame split is frame-rate independent (60 vs 120 Hz)', () => {
  const perFrame = createPacman(1).speed * STEP;

  const m60 = corridor(false);
  const p60 = corridorPac(m60);
  p60.eatPauseTimer = 0.4 * STEP;
  stepPacman(p60, m60, STEP);
  assertNear(center(26) - p60.x, 0.6 * perFrame, 1e-9, '60Hz displacement with a 0.4-frame pause');

  const m120 = corridor(false);
  const p120 = corridorPac(m120);
  p120.eatPauseTimer = 0.4 * STEP;
  stepPacman(p120, m120, STEP / 2); // consumed entirely on the first half-frame
  stepPacman(p120, m120, STEP / 2);
  assertNear(p60.x, p120.x, 1e-9, '60Hz vs 120Hz x after the same wall-clock second');
  return `both land at x=${p60.x.toFixed(4)}`;
});

// 4. Energizer = exactly three held frames, movement back on frame four.
check('energizer pause costs exactly three 60Hz frames', () => {
  const m = corridor(false);
  const pac = corridorPac(m);
  pac.eatPauseTimer = ENERGIZER_EAT_FREEZE_DURATION;
  for (let f = 1; f <= 3; f++) {
    stepPacman(pac, m, STEP);
    assertNear(pac.x, center(26), 1e-9, `x during held frame ${f}`);
  }
  stepPacman(pac, m, STEP);
  assertNear(center(26) - pac.x, pac.speed * STEP, 1e-6, 'x on frame 4');
  return 'held 3 frames, resumed on 4';
});

// 5. Spec (a): dotted vs stripped corridor. Every dot eaten must cost exactly
//    speed * DOT_EAT_FREEZE_DURATION of net displacement — no more, no less.
check('dotted corridor slows Pac-Man by exactly dots * speed * DOT_FREEZE', () => {
  const FRAMES = 240; // 4 simulated seconds, stays clear of the col-1 wall
  const run = (dots) => {
    const m = corridor(dots);
    const pac = corridorPac(m);
    let eaten = 0;
    for (let f = 0; f < FRAMES; f++) {
      stepPacman(pac, m, STEP);
      const got = m.eatPellet(pixelToCol(pac.x), pixelToRow(pac.y));
      if (got === 'normal') {
        eaten++;
        pac.eatPauseTimer = Math.max(pac.eatPauseTimer, DOT_EAT_FREEZE_DURATION);
      } else if (got) {
        pac.eatPauseTimer = Math.max(pac.eatPauseTimer, ENERGIZER_EAT_FREEZE_DURATION);
      }
    }
    return { dist: center(26) - pac.x, eaten };
  };
  const bare = run(false);
  const fed = run(true);
  assert(fed.eaten >= 15, `only ${fed.eaten} dots eaten — corridor setup is wrong`);
  assertNear(bare.dist, createPacman(1).speed * FRAMES * STEP, 1e-6, 'stripped corridor must be unpauseed');

  const expectedLoss = fed.eaten * createPacman(1).speed * DOT_EAT_FREEZE_DURATION;
  const loss = bare.dist - fed.dist;
  assertNear(loss, expectedLoss, 0.01, 'displacement lost to dot micro-pauses');
  const ratio = loss / bare.dist;
  assert(ratio > 0.04, `only ${(ratio * 100).toFixed(1)}% loss — the pause is too weak to be the arcade hitch`);
  assert(ratio < 0.15, `${(ratio * 100).toFixed(1)}% loss — the pause is throttling far beyond one frame per dot`);
  return `${fed.eaten} dots, loss ${loss.toFixed(2)}px (${(ratio * 100).toFixed(1)}% of ${bare.dist.toFixed(0)}px)`;
});

// 6. Spec (b): while Pac-Man hitches on dots, ghosts cover their full dt.
check('ghosts are never throttled while Pac-Man eats', () => {
  const FRAMES = 240;
  const m = corridor(true);
  const pac = corridorPac(m);
  const g = createGhost('blinky', 'chase');
  g.x = center(24); // far enough right that a full-speed straight never reaches the col-1 wall
  g.y = center(ROW);
  g.dir = 'left';
  let eaten = 0;
  for (let f = 0; f < FRAMES; f++) {
    stepPacman(pac, m, STEP);
    const got = m.eatPellet(pixelToCol(pac.x), pixelToRow(pac.y));
    if (got) {
      eaten++;
      pac.eatPauseTimer = Math.max(pac.eatPauseTimer, DOT_EAT_FREEZE_DURATION);
    }
    stepGhost(g, m, STEP, false, () => 'none'); // keep straight down the corridor
    assert(pixelToRow(g.y) === ROW, `ghost left the corridor row at y=${g.y}`);
  }
  assert(eaten >= 14, 'pacman ate nothing — the window was not actually a pause window');
  assertNear(center(24) - g.x, g.speed * FRAMES * STEP, 1e-6, 'ghost displacement');
  return `ghost covered ${(g.speed * FRAMES * STEP).toFixed(1)}px untouched while pac hitched ${eaten}x`;
});

/* ------------------------- real Game integration -------------------------- */

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  AudioContext: undefined,
  webkitAudioContext: undefined,
};
// Writable storage so the high-score gate can watch writes land.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, v),
};

const game = new Game(makeCanvas(), new AudioEngine(), { onStateChange() {}, onMuteChange() {} });
game.startGame(); // unhold the gesture-gated READY once, for every check below
const frame = (n = 1) => {
  for (let i = 0; i < n; i++) game.frame(STEP);
};

/** The gates' single read view: every internal comes through this contract. */
const snap = () => game.debugSnapshot();

const parkGhosts = () => {
  for (const g of snap().ghosts) {
    g.mode = 'house';
    g.houseTimer = 999;
  }
};

// 7. The real Game arms the dot pause the frame a blueberry goes down.
check('Game arms the dot pause on eat', () => {
  for (let i = 0; i < 1500 && snap().state !== 'playing'; i++) frame(); // READY + level-1 cutscene
  assert(snap().state === 'playing', `still ${snap().state} after READY`);
  parkGhosts();
  const p = snap().pac;
  p.x = center(26);
  p.y = center(ROW);
  p.dir = 'none'; // stand still so exactly one pellet is in play
  const before = snap().maze.remaining;
  frame();
  assert(snap().maze.remaining === before - 1, 'pacman standing on a blueberry did not eat it');
  assertNear(p.eatPauseTimer, DOT_EAT_FREEZE_DURATION, 1e-9, 'eatPauseTimer right after eating a dot');
  return `timer=${p.eatPauseTimer.toFixed(5)}s after a ${10}-point bite`;
});

// 8. The real Game arms the longer energizer pause (and the fright wave).
check('Game arms the energizer pause on eat', () => {
  parkGhosts();
  const p = snap().pac;
  p.x = center(1); // row 23 col 1 is a super-blueberry in the reference layout
  p.y = center(23);
  p.dir = 'none';
  assert(snap().maze.grid[23][1] === 'o', 'the reference layout moved its energizer');
  const before = snap().maze.remaining;
  frame();
  assert(snap().maze.remaining === before - 1, 'pacman standing on an energizer did not eat it');
  assertNear(p.eatPauseTimer, ENERGIZER_EAT_FREEZE_DURATION, 1e-9, 'eatPauseTimer right after an energizer');
  return `timer=${p.eatPauseTimer.toFixed(5)}s, ghosts frightened`;
});

// 9. resetPositions (READY / life loss / level up funnel through it) clears it.
check('resetPositions clears a pending eat pause', () => {
  snap().pac.eatPauseTimer = 0.5; // pretend a pause is mid-flight
  game.resetPositions();
  assert(snap().pac.eatPauseTimer === 0, `eatPauseTimer survived reset: ${snap().pac.eatPauseTimer}`);
  assert(snap().state === 'ready', `state=${snap().state}, expected ready`);
  return 'timer=0, state=ready';
});

// 10. Regression: a ghost touching Pac-Man on the exact frame the LAST
//     blueberry goes down used to override levelComplete with 'dying' — and
//     the death path respawns into the same, now-empty, unclearable maze.
//     The level clear must win, always.
check('a collision on the last-dot frame cannot override levelComplete', () => {
  game.startGame();
  for (let i = 0; i < 1500 && snap().state !== 'playing'; i++) frame(); // READY + level-1 cutscene
  assert(snap().state === 'playing', `still ${snap().state} after READY`);
  // Leave exactly one pellet, under Pac-Man; everything else is declared eaten.
  const p = snap().pac;
  p.x = center(12);
  p.y = center(26);
  p.dir = 'none';
  const m = snap().maze;
  assert(m.grid[26][12] === '.', 'reference layout moved the pellet under pac');
  // Physically strip every other pellet (eatPellet recounts from the grid, so
  // poking `remaining` directly would be undone on the next bite).
  m.grid = m.grid.map((row, r) =>
    row.map((ch, c) => ((ch === '.' || ch === 'o') && !(r === 26 && c === 12) ? ' ' : ch)),
  );
  m.recount();
  assert(m.remaining === 1, `strip failed, remaining=${m.remaining}`);
  // A lethal ghost parked exactly on top: collision is true the same frame.
  const blinky = snap().ghosts[0];
  blinky.mode = 'chase';
  blinky.x = p.x;
  blinky.y = p.y;
  const livesBefore = snap().lives;
  frame();
  assert(snap().state === 'levelComplete', `state=${snap().state} — the collision stomped the level clear`);
  assert(snap().lives === livesBefore, `lives dropped ${livesBefore} -> ${snap().lives} on a cleared level`);
  // And the level actually advances (pre-fix this branch never ran).
  frame(Math.ceil(2.2 / STEP) + 5);
  assert(snap().level === 2, `level=${snap().level} after LEVEL_COMPLETE_DURATION`);
  assert(snap().state === 'ready', `state=${snap().state}, expected ready on level 2`);
  return 'last dot beats collision; level advances with lives intact';
});

// 11. The record must hit localStorage the MOMENT it is set — not only when
//     the run finally ends in gameOver/win (close the tab mid-record and the
//     old number used to come back).
check('high score persists the moment the record updates', () => {
  // Fresh instance with EMPTY storage: its in-memory record starts at 0,
  // so the first dot is provably a new record. (The shared `game` already
  // banked a record in earlier checks and never re-reads storage.)
  store.clear();
  const game2 = new Game(makeCanvas(), new AudioEngine(), { onStateChange() {}, onMuteChange() {} });
  const s2 = () => game2.debugSnapshot();
  game2.startGame();
  for (let i = 0; i < 1500 && s2().state !== 'playing'; i++) game2.frame(STEP);
  assert(s2().state === 'playing', `still ${s2().state} after READY`);
  assert(store.size === 0, `no save before any record, but storage has ${[...store]}`);
  const p = s2().pac;
  p.x = center(12);
  p.y = center(26);
  game2.frame(2); // eat the dot under pac: 10 points, a new record vs 0
  assert(s2().score >= 10, `no pellet eaten (score=${s2().score}) — check broken`);
  assert(s2().highScore === s2().score, `highScore=${s2().highScore} lagging score=${s2().score}`);
  assert(
    store.get('blueberry-pacman-high-score') === String(s2().score),
    `storage says ${JSON.stringify([...store])}, expected the fresh record immediately`,
  );
  // A later, WORSE score must not clobber it: the record only ever ratchets.
  const record = s2().highScore;
  s2().score = 0;
  game2.frame(5);
  assert(s2().highScore === record, 'high score regressed in memory');
  assert(store.get('blueberry-pacman-high-score') === String(record), 'storage got clobbered');
  return `record ${record} written on the bite, immune to score resets`;
});

/* -------------------------------- verdict -------------------------------- */

if (failed === 0) {
  console.log('validate-eatpause: PASS');
  for (const line of results) console.log('  ' + line);
} else {
  console.log(`validate-eatpause: FAIL (${failed} failing of ${results.length})`);
  for (const line of results) console.log('  ' + line);
  process.exit(1);
}
