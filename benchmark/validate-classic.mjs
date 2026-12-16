#!/usr/bin/env node
/*
 * Classic mechanix validation — the round-2 gate (tunnel slowdown, Cruise
 * Elroy, fright-end reversal, junction jitter, intermission cutscenes).
 *
 *   node benchmark/validate-classic.mjs [workspace-dir]
 *
 * Drives the real Game headless (stubbed canvas/audio, no browser) exactly
 * like validate-hitstop does, and asserts the classic behaviours that a
 * human would otherwise have to notice by playing. Exit code 0 = PASS.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const src = (f) => path.join(root, 'src', f);

/* ------------------------------- bundling -------------------------------- */

async function loadModules() {
  for (const f of ['game.ts', 'audio.ts', 'renderer.ts', 'maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f}`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-classic-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export { Game, TUNNEL_SPEED_FACTOR, TUNNEL_PENAL_COLS, FRIGHT_SPEED, GHOST_TUNNEL_SPEED, SPEED_REFERENCE, HIT_RADIUS, HOUSE_STALL_DURATION, cutsceneForLevel } from ${JSON.stringify(src('game.ts'))};`,
      `export { TUNNEL_ROW } from ${JSON.stringify(src('maze.ts'))};`,
      `export { AudioEngine } from ${JSON.stringify(src('audio.ts'))};`,
      `export * as T from ${JSON.stringify(src('types.ts'))};`,
      `export * as G from ${JSON.stringify(src('ghostAI.ts'))};`,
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

/* ------------------------------ canvas stub ------------------------------ */

function makeCanvas() {
  const calls = [];
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return () => ({ width: 42 });
        if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => gradient;
        if (typeof prop !== 'string') return undefined;
        return (...a) => {
          calls.push({ fn: prop, args: a });
        };
      },
      set() {
        return true;
      },
    },
  );
  globalThis.document = globalThis.document ?? {
    createElement: () => ({ width: 0, height: 0, dataset: {}, getContext: () => ctx }),
  };
  return { canvas: { getContext: () => ctx, width: 504, height: 600, dataset: {} }, calls };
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

/* --------------------------------- run ----------------------------------- */

const { Game, AudioEngine, T, G, TUNNEL_SPEED_FACTOR, TUNNEL_PENAL_COLS, TUNNEL_ROW, FRIGHT_SPEED, GHOST_TUNNEL_SPEED, SPEED_REFERENCE, HIT_RADIUS, HOUSE_STALL_DURATION, cutsceneForLevel } = await loadModules();
const TILE = T.TILE;

globalThis.window = globalThis.window ?? {
  addEventListener() {},
  removeEventListener() {},
  AudioContext: undefined,
  webkitAudioContext: undefined,
};

const { canvas } = makeCanvas();
const audio = new AudioEngine();
const game = new Game(canvas, audio, { onStateChange() {}, onMuteChange() {} });
const STEP = 1 / 60;

const snap = () => game.debugSnapshot();
const pac = () => snap().pac;
const ghost = (name) => snap().ghosts.find((g) => g.name === name);
const center = (c) => c * TILE + TILE / 2;

/** Start a fresh run and step until the world is live (through READY and any
 *  future pre-play presentation — cutscenes included). */
function toPlaying(limit = 1200) {
  game.startGame();
  let guard = 0;
  while (snap().state !== 'playing' && guard++ < limit) game.frame(STEP);
  assert(snap().state === 'playing', `never reached playing (state=${snap().state} after ${guard} frames)`);
}

/** Park every ghost in the house (teleport-proof parking lot for scenarios). */
function parkAll() {
  for (const g of snap().ghosts) {
    g.mode = 'house';
    g.houseTimer = 1e9;
  }
}

/**
 * Find a horizontal corridor (>= 5 open tiles) far from Pac-Man, so staged
 * ghosts neither wall-jam the scenario nor bump into him mid-check.
 */
function findCorridor() {
  const m = snap().maze;
  const pc = Math.round((pac().x - TILE / 2) / TILE);
  const pr = Math.round((pac().y - TILE / 2) / TILE);
  for (let row = 1; row < 31; row++) {
    for (let col = 1; col <= 23; col++) {
      if (Math.abs(col - pc) + Math.abs(row - pr) < 7) continue;
      let open = true;
      for (let c = col; c < col + 5; c++) {
        const t = m.tileAt(c, row);
        if (t === '#' || t === '-') { open = false; break; }
      }
      if (open) return { col: col + 2, row };
    }
  }
  throw new Error('no corridor found — maze layout changed shape');
}

/** Make frightened random-choice deterministic (it picks options[0]). */
async function withSeededRandom(fn) {
  const real = Math.random;
  Math.random = () => 0;
  try {
    return await fn();
  } finally {
    Math.random = real;
  }
}

/* --------------------------------- checks -------------------------------- */

// Rung: fright-end reversal. When the frightened clock runs out, every freed
// ghost must bounce (classic): the reversal lands at the next tile centre.
check('fright-end: freed ghosts reverse heading when the clock expires', () => {
  toPlaying();
  parkAll();
  const b = ghost('blinky');
  const spot = findCorridor();
  b.mode = 'frightened';
  b.x = center(spot.col) - 3; // just past the centre, walking left
  b.y = center(spot.row);
  b.dir = 'left';
  b.reversePending = false;
  snap().ai.frightTimer = 2 / 60; // expires on the next frame

  let sawFrightEnd = false;
  let flippedAt = -1;
  for (let i = 0; i < 30 && flippedAt < 0; i++) {
    game.frame(STEP);
    if (snap().ai.frightTimer <= 0) sawFrightEnd = true;
    if (b.dir === 'right') flippedAt = i;
  }
  assert(sawFrightEnd, 'frightened clock never expired');
  if (flippedAt < 0) throw new Error(`blinky never reversed (dir=${b.dir}) — fright-end bounce is missing`);
  assert(b.mode === 'scatter' || b.mode === 'chase', `mode=${b.mode}, expected scatter/chase after expiry`);
  return `reversed ${flippedAt + 1} frame(s) after expiry at col ${spot.col} row ${spot.row}, mode=${b.mode}`;
});

// Ghosts still frightened (clock live) must NOT be reversed by the expiry path,
// and house-bound ghosts are exempt entirely.
await checkAsync('fright-end: no bounce while the clock is live, house ghosts exempt', async () => {
  await withSeededRandom(async () => {
    toPlaying();
    parkAll();
    const b = ghost('blinky');
    const spot = findCorridor();
    b.mode = 'frightened';
    b.x = center(spot.col) - 3;
    b.y = center(spot.row);
    b.dir = 'left';
    b.reversePending = false;
    snap().ai.frightTimer = 30; // stays frightened the whole scenario
    const c = ghost('clyde');
    const cDirBefore = c.dir;

    for (let i = 0; i < 30; i++) game.frame(STEP);
    assert(b.mode === 'frightened', `mode=${b.mode} — expiry fired while the clock was live`);
    assert(b.dir !== 'right', 'blinky reversed while still frightened — expiry fired early');
    assert(c.mode === 'house' && c.dir === cDirBefore, 'house ghost was touched by the fright clock');
  });
  return `30 frames frightened, dir=${ghost('blinky').dir}, clyde still parked`;
});

// Rung: tunnel crawl. Roaming ghosts must slow to a crawl on the tunnel row
// (the classic catch-up lane); returning eyes keep their full house speed.
check('tunnel: roaming ghosts crawl, eyes keep full speed', () => {
  assert(TUNNEL_SPEED_FACTOR > 0.3 && TUNNEL_SPEED_FACTOR <= 0.45, `TUNNEL_SPEED_FACTOR=${TUNNEL_SPEED_FACTOR}, expected ~0.4 (arcade escape lane)`);
  toPlaying();
  parkAll();
  const b = ghost('blinky');
  const level = snap().level;

  const stage = (mode, frames) => {
    b.mode = mode;
    b.x = center(1) - 9; // left tunnel stretch — corridors there only go right
    b.y = center(TUNNEL_ROW);
    b.dir = 'right';
    const before = { x: b.x, y: b.y };
    for (let i = 0; i < frames; i++) game.frame(STEP);
    return Math.hypot(b.x - before.x, b.y - before.y);
  };

  // Roaming: a flat 0.40 × reference inside the tunnels (no boosts survive),
  // and the stepping actually honours it.
  const roam = GHOST_TUNNEL_SPEED * T.SPEED_SCALE;
  const dChase = stage('chase', 20);
  assertNear(b.speed, roam, 1e-6, 'chase speed in the tunnel');
  assertNear(dChase, roam * 20 * STEP, 0.5, 'chase displacement over 20 frames');

  // Frightened ghosts crawl too (0.50 × reference, tunnel-independent).
  snap().ai.frightTimer = 5;
  b.mode = 'chase';
  const dFright = stage('frightened', 20);
  assertNear(b.speed, FRIGHT_SPEED * T.SPEED_SCALE, 1e-6, 'frightened speed in the tunnel');
  assert(
    Math.abs(FRIGHT_SPEED - SPEED_REFERENCE * 0.5) < 1e-9,
    `FRIGHT_SPEED=${FRIGHT_SPEED} must sit at 0.50 of the ${SPEED_REFERENCE} reference`,
  );

  // Eaten eyes hurt home at full speed.
  const dEaten = stage('eaten', 20);
  assertNear(b.speed, 240 * T.SPEED_SCALE, 1e-6, 'eye speed in the tunnel');
  assertNear(dEaten, 240 * T.SPEED_SCALE * 20 * STEP, 0.5, 'eye displacement over 20 frames');
  assert(dEaten > dChase * 1.5, `eyes (${dEaten.toFixed(1)}px) should visibly outrun the crawl (${dChase.toFixed(1)}px)`);
  // Regression: the crawl is a ZONE, not the whole row — first column past
  // the penal stretch runs at full roaming speed.
  b.mode = 'chase';
  b.x = center(TUNNEL_PENAL_COLS);
  b.y = center(TUNNEL_ROW);
  b.dir = 'right';
  for (let i = 0; i < 3; i++) game.frame(STEP);
  assertNear(
    b.speed,
    Math.min(G.GHOST_SPEED_MAX, G.GHOST_SPEED_BASE + level * 3) * T.SPEED_SCALE,
    1e-6,
    'speed just outside the penal zone (mid-row corridor)',
  );
  return `chase ${dChase.toFixed(1)}px vs eyes ${dEaten.toFixed(1)}px per 20 frames (factor ${TUNNEL_SPEED_FACTOR})`;
});

// ── Arcade fairness calibration (see ../blueberry-pacman-notes/
// analyze_ai_adequacy.txt): dot-counter house release, anti-stall fallback,
// post-death respawn caps, and the single-tile hitbox. Fresh Game so the
// scenario state is nobody else's leftover.
const game2 = new Game(canvas, audio, { onStateChange() {}, onMuteChange() {} });
const snap2 = () => game2.debugSnapshot();
const pac2 = () => snap2().pac;
const ghost2 = (name) => snap2().ghosts.find((g) => g.name === name);
const frame2 = (n = 1) => {
  for (let i = 0; i < n; i++) game2.frame(STEP);
};
const toPlaying2 = (limit = 1500) => {
  game2.startGame();
  let guard = 0;
  while (snap2().state !== 'playing' && guard++ < limit) frame2();
  assert(snap2().state === 'playing', `game2 never reached playing (${snap2().state})`);
};
/** Cage everything that must not interfere, keeping the tested ghosts honest. */
const park2 = (...names) => {
  for (const name of names) {
    const g = ghost2(name);
    g.mode = 'house';
    g.houseTimer = 1e9;
  }
};

check('release: Level 1 cages Inky at 30 and Clyde at 60 berries', () => {
  toPlaying2();
  pac2().dir = 'none'; // freeze the stroll: every unscripted berry would skew the counts
  frame2(1); // the berry under the spawn tile munches itself — get it out of the way
  park2('blinky', 'pinky'); // pac sits safe; the caged pair is what we watch
  const s = snap2();
  assert(ghost2('inky').mode === 'house', 'Inky left the house at level start');
  assert(ghost2('clyde').mode === 'house', 'Clyde left the house at level start');
  s.house.dotsThisLevel = 29;
  frame2();
  assert(ghost2('inky').mode === 'house', 'Inky released at 29 berries');
  s.house.dotsThisLevel = 30;
  frame2();
  assert(ghost2('inky').mode === 'leaving', `Inky at 30: mode=${ghost2('inky').mode}`);
  assert(ghost2('clyde').mode === 'house', 'Clyde released at 30 berries');
  s.house.dotsThisLevel = 60;
  frame2();
  assert(ghost2('clyde').mode === 'leaving', `Clyde at 60: mode=${ghost2('clyde').mode}`);
  return 'inky@30, clyde@60 — to the dot';
});

check('release: 4s anti-stall frees the next caged ghost without any eat', () => {
  toPlaying2();
  park2('blinky', 'pinky');
  const s = snap2();
  // Re-cage the pair check1 freed (fresh positions come with 'leaving').
  for (const name of ['inky', 'clyde']) {
    const g = ghost2(name);
    g.mode = 'house';
    g.houseTimer = 0;
  }
  pac2().dir = 'none'; // a strolling Pac-Man would keep re-arming the stall timer
  frame2(1); // munch the spawn berry first so the stall window eats nothing
  s.house.dotsThisLevel = 0;
  s.house.stallTimer = 0;
  frame2(Math.ceil(HOUSE_STALL_DURATION / STEP) + 2);
  assert(s.house.stallName === 'inky', `stall released ${s.house.stallName}, expected inky`);
  assert(ghost2('inky').mode === 'leaving', 'stall-released Inky did not leave');
  s.house.stallTimer = 0;
  frame2(Math.ceil(HOUSE_STALL_DURATION / STEP) + 2);
  assert(s.house.stallName === 'clyde', `second stall released ${s.house.stallName}, expected clyde`);
  return 'inky then clyde on the berry timer';
});

check('release: mid-level death re-cages to the 7/17/32 respawn caps', () => {
  // game2 continues, mid-level with dots eaten → dying routes through the
  // respawn table. Feed Pac-Man to a roaming ghost to die on purpose.
  const s = snap2();
  s.house.dotsThisLevel = 40; // mid-level history → respawn uses the life caps
  pac2().dir = 'none'; // keep the stroll from eating dots into the asserts
  frame2(120); // let stall-released ghosts roam again after the reset above
  const pinky = ghost2('pinky');
  pinky.mode = 'chase';
  pinky.houseTimer = 0;
  pinky.x = pac2().x;
  pinky.y = pac2().y;
  frame2(2); // contact registers the kill
  assert(snap2().state === 'dying' || snap2().state === 'ready' || snap2().state === 'playing', 'death never began');
  let guard = 0;
  while (snap2().state !== 'playing' && guard++ < 2000) frame2();
  assert(snap2().state === 'playing', `no revival after death (${snap2().state})`);
  park2('blinky');
  assert(ghost2('pinky').mode === 'house', 'Pinky did not re-cage after respawn');
  assert(ghost2('inky').mode === 'house', 'Inky released instantly after respawn');
  snap2().house.dotsThisLife = 6;
  frame2();
  assert(ghost2('pinky').mode === 'house', 'Pinky released at 6 since-respawn dots');
  snap2().house.dotsThisLife = 7;
  frame2();
  assert(ghost2('pinky').mode === 'leaving', 'Pinky stuck at 7 since-respawn dots');
  snap2().house.dotsThisLife = 16;
  frame2();
  assert(ghost2('inky').mode === 'house', 'Inky released at 16');
  snap2().house.dotsThisLife = 17;
  frame2();
  assert(ghost2('inky').mode === 'leaving', 'Inky stuck at 17');
  return 'pinky@7, inky@17 after the life';
});

check('hitbox: single-tile overlap kills, a fifth of a tile further does not', () => {
  assertNear(HIT_RADIUS, TILE * 0.6, 1e-9, 'HIT_RADIUS must be 0.60 × TILE');
  toPlaying2();
  park2('pinky', 'inky', 'clyde');
  pac2().dir = 'none';
  const b = ghost2('blinky');
  // Just outside the hitbox, moving: one frame of closing must not kill.
  b.mode = 'chase';
  b.x = pac2().x - 0.75 * TILE;
  b.y = pac2().y;
  b.dir = 'right';
  frame2(1);
  assert(snap2().state === 'playing', `killed at 0.75 tile (old 0.72 bug) — state=${snap2().state}`);
  // Dead centre overlap distance: registered hit.
  b.x = pac2().x - 0.5 * TILE;
  b.y = pac2().y;
  frame2(1);
  assert(snap2().state === 'dying', `no kill at 0.5 tile — state=${snap2().state}`);
  return `kill ≤ ${HIT_RADIUS.toFixed(1)}px, safe > ${(0.75 * TILE - 2).toFixed(1)}px`;
});

check('fright clock: Level 1 runs 6s with the last 2s flashing', () => {
  const ai = snap2().ai;
  ai.level = 1;
  ai.frightTimer = 0;
  ai.startFrightened();
  assertNear(ai.frightTimer, 6, 1e-9, 'Level-1 frightened duration');
  ai.frightTimer = 1.999;
  assert(ai.frightenedEndingSoon(), 'flashing must cover the final 2s');
  ai.frightTimer = 2.5;
  assert(!ai.frightenedEndingSoon(), 'must not flash before the final 2s');
  return '6s clock, flash window 2s';
});

// Rung: Cruise Elroy — arcade dot thresholds, pure and table-testable.
check('elroy: arcade dot thresholds and speed stages', () => {
  const e1 = JSON.stringify([1, 2, 5, 9].map(G.elroy1Dots));
  const e2 = JSON.stringify([1, 2, 5, 9].map(G.elroy2Dots));
  assert(e1 === '[20,30,40,50]', `elroy1Dots(1,2,5,9)=${e1}, expected [20,30,40,50]`);
  assert(e2 === '[5,10,15,20]', `elroy2Dots(1,2,5,9)=${e2}, expected [5,10,15,20]`);
  assert(G.elroySpeedBonus(1, G.elroy1Dots(1) + 1) === 0, 'no bonus expected above the Elroy 1 threshold');
  assert(G.elroySpeedBonus(1, G.elroy1Dots(1)) === G.ELROY1_SPEED_BONUS, 'Elroy 1 bonus missing at threshold');
  assert(G.elroySpeedBonus(1, G.elroy2Dots(1)) === G.ELROY2_SPEED_BONUS, 'Elroy 2 bonus missing at threshold');
  assert(G.ELROY_SPEED_MAX > 112, 'Elroy 2 ceiling must exceed Pac-Man\u2019s max speed for the squeeze');
  return `tables ok (+${G.ELROY1_SPEED_BONUS}/+${G.ELROY2_SPEED_BONUS}, cap ${G.ELROY_SPEED_MAX})`;
});

// ...and wired: only Blinky speeds up, only while roaming, and Elroy ignores
// the scheduled scatter/chase reversal.
check('elroy: only blinky lifts, and Elroy skips scheduled reversals', () => {
  toPlaying();
  parkAll();
  const b = ghost('blinky');
  const p = ghost('pinky');
  const spot = findCorridor();
  for (const g of [b, p]) {
    g.mode = 'chase';
    g.x = center(spot.col) + 7; // off-centre: reversePending survives the frame
    g.y = center(spot.row);
    g.dir = 'left';
    g.reversePending = false;
  }
  const m = snap().maze;
  const roamBase = Math.min(G.GHOST_SPEED_MAX, G.GHOST_SPEED_BASE + snap().level * 3) * T.SPEED_SCALE;

  game.frame(STEP); // dots left (244): both at the plain roaming speed
  assertNear(b.speed, roamBase, 1e-6, 'blinky speed with dots left');
  assertNear(p.speed, roamBase, 1e-6, 'pinky speed with dots left');

  m.remaining = G.elroy1Dots(snap().level);
  game.frame(STEP);
  assertNear(b.speed, (roamBase / T.SPEED_SCALE + G.ELROY1_SPEED_BONUS) * T.SPEED_SCALE, 1e-6, 'blinky Elroy 1 speed');
  assertNear(p.speed, roamBase, 1e-6, 'pinky must not get Elroy');

  m.remaining = G.elroy2Dots(snap().level);
  game.frame(STEP);
  assertNear(b.speed, (roamBase / T.SPEED_SCALE + G.ELROY2_SPEED_BONUS) * T.SPEED_SCALE, 1e-6, 'blinky Elroy 2 speed');

  // Scheduled mode switch: pinky must queue the bounce, Elroy must not.
  snap().ai.modeTimer = STEP;
  const modeBefore = snap().ai.globalMode;
  game.frame(STEP);
  assert(snap().ai.globalMode !== modeBefore, 'mode switch never fired');
  assert(p.reversePending === true, 'pinky missed the scheduled reversal');
  assert(b.reversePending === false, 'Cruise Elroy bounced on a schedule switch');
  return `blinky ${roamBase.toFixed(1)}→${b.speed.toFixed(1)}px/s, reversal immunity ok`;
});

// Rung: intermission cutscenes — the witnessed arcade cadence (boards 1–2
// quiet, then scenes open levels 3, 6, 10, 14, 18…) on a live board.
check('cutscene: arcade cadence — faceoff after the 2nd clear, galagon after the 5th, chase every 4th', () => {
  const got = JSON.stringify([1, 2, 3, 4, 5, 6, 10, 14, 17, 18, 256].map(cutsceneForLevel));
  const want = JSON.stringify([null, null, 'faceoff', null, null, 'galagon', 'chaser', 'chaser', null, 'chaser', null]);
  assert(got === want, `cutsceneForLevel(1,2,3,4,5,6,10,14,17,18,256)=${got}, expected ${want}`);
  return 'quiet through boards 1–2 → faceoff@3 → galagon@6 → chase after 9, 13, 17… (kill screen exempt)';
});

// Teleport Pac-Man over every remaining pellet (park ghosts first or the
// walk crosses live hitboxes).
function feedAll() {
  const s = snap();
  const pac = s.pac;
  for (let r = 0; r < T.ROWS; r++) {
    for (let c = 0; c < T.COLS; c++) {
      const t = s.maze.tileAt(c, r);
      if (t !== '.' && t !== 'o') continue;
      pac.x = center(c);
      pac.y = center(r);
      game.handlePellets();
    }
  }
}

check('cutscene: scenes run live — quiet boards, looping tunes, zero simulation, death silent', () => {
  let jingles = 0;
  audio.intermission = () => {
    jingles++; // stub returns undefined — the game clamps the riff clock to 1s
  };
  game.startGame();

  // Ride the entry into `target` (finish the previous board first) and log
  // how it opens: which cartoon, how many jingle loops, whether it stayed
  // scripted (dots + score frozen, runners locked to the tunnel lane).
  const enterLevel = (target) => {
    let scene = null;
    let frozen = null;
    const j0 = jingles;
    let guard = 0;
    for (;;) {
      game.frame(STEP);
      const s = snap();
      if (s.state === 'cutscene') {
        assert(s.cutscene !== null, 'cutscene state without scene data');
        scene ??= s.cutscene.name;
        frozen ??= { remaining: s.maze.remaining, score: s.score };
        assert(
          s.maze.remaining === frozen.remaining && s.score === frozen.score,
          `the level ${target} cartoon simulated gameplay`,
        );
        assert(s.cutscene.name === scene, 'scene name flickered mid-play');
        assert(s.pac.y === center(TUNNEL_ROW), 'scene runner left the tunnel lane');
      }
      if (s.state === 'playing' && s.level === target) break;
      if (++guard > 4000) throw new Error(`never reached playing@${target} (${s.state})`);
    }
    return { scene, loops: jingles - j0 };
  };

  const openings = new Map();
  openings.set(1, enterLevel(1));
  for (let target = 2; target <= 10; target++) {
    parkAll();
    feedAll();
    openings.set(target, enterLevel(target));
  }

  const expect = {
    1: null, 2: null, 3: 'faceoff', 4: null, 5: null,
    6: 'galagon', 7: null, 8: null, 9: null, 10: 'chaser',
  };
  for (const [lvl, want] of Object.entries(expect)) {
    const got = openings.get(Number(lvl));
    assert(got.scene === want, `level ${lvl} opened with ${got.scene}, expected ${want}`);
    if (want) assert(got.loops >= 4, `level ${lvl} tune only played ${got.loops}× — must loop`);
    else assert(got.loops === 0, `level ${lvl} played ${got.loops} jingle(s) with no scene`);
  }

  // Post-death revive must NOT replay the level's cartoon.
  game.resetPositions();
  let replayed = false;
  const jd = jingles;
  let guard = 0;
  while (snap().state !== 'playing' && guard++ < 3000) {
    if (snap().state === 'cutscene') replayed = true;
    game.frame(STEP);
  }
  assert(snap().state === 'playing' && snap().level === 10, 'death never resumed play');
  assert(!replayed && jingles === jd, 'the cadence cartoon replayed after death');
  return 'boards 1–2 straight to play; faceoff@3, galagon@6, chase@10 looped clean; death silent';
});

/* -------------------------------- report --------------------------------- */

if (failed === 0) {
  console.log('validate-classic: PASS');
  for (const line of results) console.log('  ' + line);
} else {
  console.log(`validate-classic: FAIL (${failed} failing of ${results.length})`);
  for (const line of results) console.log('  ' + line);
  process.exit(1);
}
