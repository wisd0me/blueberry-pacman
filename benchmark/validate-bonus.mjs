#!/usr/bin/env node
/*
 * Bonus-item validation — the pure core of src/bonus.ts (classic_mechanix).
 *
 *   node benchmark/validate-bonus.mjs [workspace-dir]
 *
 * Covers:
 *   1. level→bonus progression table incl. the 13+ key repeat
 *   2. dot-threshold spawn counts derived from the REAL maze pellet total
 *      (classic 0.29 / 0.70 ratios — never hardcoded 70/170)
 *   3. the bonus spawn tile is an open, dot-free, non-gate, non-tunnel tile
 *      below the ghost house that Pac-Man can actually reach from spawn
 *   4. elogo sprite sizing: 8% height boost, aspect synced to the SVG
 *      viewBox in public/pix (drift = squash = FAIL), never squashed
 *   5. timing/life constants (9.33..10.0s window, 10000-pt 1UP)
 * and, driving the real Game headless (siren-gate harness):
 *   6. spawns fire exactly at 29%/70% of the live pellet total
 *   7. collection: score + popup + chime, once
 *   8. despawn after the timer — frozen across hitstop, running after
 *   9. losing a life clears the bonus
 *  10. 10k 1UP: exactly one extra life per run, re-armed by a new game
 *
 * Exit code 0 = PASS. Same headless esbuild pattern as validate-maze.mjs.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const src = (f) => path.join(root, 'src', f);

function loadModules() {
  for (const f of ['bonus.ts', 'maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f} — the bonus gate validates src/bonus.ts itself`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-bonus-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as B from ${JSON.stringify(src('bonus.ts'))};`,
      `export * as M from ${JSON.stringify(src('maze.ts'))};`,
      `export * as T from ${JSON.stringify(src('types.ts'))};`,
    ].join('\n'),
  );
  return import(bundle(dir, entry));
}

async function loadGame() {
  for (const f of ['game.ts', 'audio.ts', 'renderer.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f}`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-bonus-game-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export { Game, KILL_SCREEN_LEVEL } from ${JSON.stringify(src('game.ts'))};`,
      `export { AudioEngine } from ${JSON.stringify(src('audio.ts'))};`,
    ].join('\n'),
  );
  const mod = await import(bundle(dir, entry));
  fs.rmSync(dir, { recursive: true, force: true });
  return mod;
}

function bundle(dir, entry) {
  const out = path.join(dir, 'bundle.mjs');
  const local = path.join(root, 'node_modules', '.bin', 'esbuild');
  const cmd = fs.existsSync(local) ? local : 'npx';
  const args = fs.existsSync(local) ? [] : ['-y', 'esbuild'];
  execFileSync(cmd, [...args, entry, '--bundle', `--outfile=${out}`, '--format=esm', '--platform=node', '--log-level=warning'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return pathToFileURL(out).href;
}

/* ------------------- Game harness (mirrors validate-siren) ---------------- */

const audioCtxCtor = class {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = { disconnect() {} };
  }
  resume() {
    return Promise.resolve();
  }
  createGain() {
    return {
      gain: { value: 0, setTargetAtTime() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      disconnect() {},
    };
  }
  createOscillator() {
    return {
      type: 'sine',
      frequency: { value: 0, setTargetAtTime() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
      disconnect() {},
    };
  }
};

function makeEnv() {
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
  globalThis.document = globalThis.document ?? {
    createElement: () => ({ width: 0, height: 0, dataset: {}, getContext: () => ctx }),
  };
  const canvas = { getContext: () => ctx, width: 504, height: 600, dataset: {} };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    AudioContext: audioCtxCtor,
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
    removeItem: (k) => void store.delete(k),
  };
  return { canvas, storage: store };
}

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

const { B, M, T } = await loadModules();
const { COLS, ROWS, TILE } = T;
const LAYOUT = M.MAZE_LAYOUT ?? M.LAYOUT;
const grid = (c, r) => LAYOUT[r][c];

/* --------------------------------- run ----------------------------------- */

check('level→bonus progression table', () => {
  const expect = [
    [1, 'cherry', 100], [2, 'strawberry', 300], [3, 'orange', 500], [4, 'orange', 500],
    [5, 'apple', 700], [6, 'apple', 700], [7, 'melon', 1000], [8, 'melon', 1000],
    [9, 'elogo', 2000], [10, 'elogo', 2000], [11, 'bell', 3000], [12, 'bell', 3000],
    [13, 'key', 5000], [14, 'key', 5000], [42, 'key', 5000],
  ];
  for (const [lv, name, value] of expect) {
    const d = B.bonusForLevel(lv);
    if (d.name !== name || d.value !== value) {
      throw new Error(`level ${lv}: got ${d.name}/${d.value}, expected ${name}/${value}`);
    }
  }
  const weird = B.bonusForLevel(0); // clamped, never crashes
  if (weird.name !== 'cherry') throw new Error(`level 0 → ${weird.name}, expected clamped cherry`);
  return 'levels 1..13+ mapped, level 0 clamps';
});

check('spawn thresholds derive from the real maze total', () => {
  let total = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const t = grid(c, r);
      if (t === '.' || t === 'o') total++;
    }
  }
  const [a, b] = B.bonusSpawnThresholds(total);
  const ea = Math.floor(total * 0.29);
  const eb = Math.floor(total * 0.7);
  if (a !== ea || b !== eb) throw new Error(`total ${total}: got [${a},${b}], expected [${ea},${eb}]`);
  if (!(a > 0 && a < b && b < total)) throw new Error(`thresholds [${a},${b}] not strictly inside (0,${total})`);
  return `total=${total} → spawn at ${a} and ${b} dots`;
});

check('bonus spawn tile is open, dot-free, non-tunnel, reachable', () => {
  const { col, row } = B.BONUS_TILE;
  const t = grid(col, row);
  if (t !== ' ') throw new Error(`(${col},${row}) is '${t}', expected open ' '`);
  if (row === M.TUNNEL_ROW) throw new Error(`bonus tile sits on the tunnel row`);
  if (typeof M.GHOST_HOUSE?.gateRow === 'number' && row <= M.GHOST_HOUSE.gateRow) {
    throw new Error(`bonus tile row ${row} is not below the ghost-house gate`);
  }
  // BFS from Pac-Man spawn with Pac-Man walkability (walls + gate block).
  const passable = (x) => x !== '#' && x !== '-';
  const seen = new Set(['12,26']);
  const q = [[12, 26]];
  while (q.length) {
    const [c, r] = q.pop();
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let nc = c + dc;
      const nr = r + dr;
      if (nr < 0 || nr >= ROWS) continue;
      if (nc < 0) nc = COLS - 1;
      if (nc >= COLS) nc = 0;
      const k = `${nc},${nr}`;
      if (seen.has(k) || !passable(grid(nc, nr))) continue;
      seen.add(k);
      q.push([nc, nr]);
    }
  }
  if (!seen.has(`${col},${row}`)) throw new Error(`(${col},${row}) unreachable from spawn (12,26)`);
  const px = B.bonusSpawnPx();
  if (Math.abs(px.x - (col + 0.5) * TILE) > 1e-9 || Math.abs(px.y - (row + 0.5) * TILE) > 1e-9) {
    throw new Error(`bonusSpawnPx ${JSON.stringify(px)} not the tile centre`);
  }
  return `(${col},${row}) centre @ (${px.x.toFixed(1)},${px.y.toFixed(1)}), reachable`;
});

check('elogo sizing matches the bundled SVG viewBox (never squashed)', () => {
  const svg = fs.readFileSync(path.join(root, 'public/pix/elogo.svg'), 'utf8');
  const m = svg.match(/viewBox="\s*[\d.]+\s+[\d.]+\s+([\d.]+)\s+([\d.]+)"/);
  if (!m) throw new Error('no usable viewBox in public/pix/elogo.svg');
  const svgW = Number(m[1]);
  const svgH = Number(m[2]);
  if (Math.abs(B.ELOGO_SVG_W - svgW) > 1e-6 || Math.abs(B.ELOGO_SVG_H - svgH) > 1e-6) {
    throw new Error(`ELOGO_SVG_W/H (${B.ELOGO_SVG_W}×${B.ELOGO_SVG_H}) drifted from the file (${svgW}×${svgH})`);
  }
  const iconH = 12;
  const { w, h } = B.elogoDrawSize(iconH);
  if (Math.abs(h - iconH * B.ELOGO_HEIGHT_BOOST) > 1e-9) throw new Error(`h=${h}, expected ${iconH * B.ELOGO_HEIGHT_BOOST}`);
  if (Math.abs(w / h - svgW / svgH) > 1e-9) throw new Error(`draw w/h=${w / h}, expected SVG aspect ${svgW / svgH} — the blit would squash`);
  return `file ${svgW}×${svgH} ↔ draw ${w.toFixed(2)}×${h.toFixed(2)} in sync`;
});

check('level history strip: distinct icons, natural cap of 8', () => {
  const h = (l) => B.bonusHistoryNames(l).join(',');
  if (h(1) !== 'cherry') throw new Error(`level 1: ${h(1)}`);
  if (h(3) !== 'cherry,strawberry,orange') throw new Error(`level 3: ${h(3)}`);
  if (h(5) !== 'cherry,strawberry,orange,apple') throw new Error(`level 5: ${h(5)}`);
  if (h(10) !== 'cherry,strawberry,orange,apple,melon,elogo') throw new Error(`level 10: ${h(10)}`);
  const full = 'cherry,strawberry,orange,apple,melon,elogo,bell,key';
  if (h(13) !== full) throw new Error(`level 13: ${h(13)}`);
  if (h(99) !== full) throw new Error(`level 99: ${h(99)}`);
  if (B.bonusHistoryNames(0).join() !== 'cherry') throw new Error('level 0 must clamp');
  return '8 distinct slots, key caps the strip';
});

check('timing and 1UP constants', () => {
  if (!(B.BONUS_LIFE_MIN >= 9.0 && B.BONUS_LIFE_MIN < B.BONUS_LIFE_MAX && B.BONUS_LIFE_MAX <= 10.5)) {
    throw new Error(`bonus life window [${B.BONUS_LIFE_MIN},${B.BONUS_LIFE_MAX}] outside 9..10.5s`);
  }
  if (B.ONE_UP_SCORE !== 10000) throw new Error(`ONE_UP_SCORE=${B.ONE_UP_SCORE}, expected 10000`);
  return `life ${B.BONUS_LIFE_MIN}..${B.BONUS_LIFE_MAX}s, 1UP at ${B.ONE_UP_SCORE}`;
});

/* --------------------------- gameplay (Game) ----------------------------- */

const STEP = 1 / 60;
const env = makeEnv();
const { Game, AudioEngine, KILL_SCREEN_LEVEL } = await loadGame();

function newRun() {
  const audio = new AudioEngine();
  const calls = { bonusPickup: 0, extraLife: 0 };
  audio.bonusPickup = () => calls.bonusPickup++;
  audio.extraLife = () => calls.extraLife++;
  const game = new Game(env.canvas, audio, { onStateChange() {}, onMuteChange() {} });
  game.startGame();
  // Burn READY *and* the level-1 intermission cartoon before feeding dots.
  for (let i = 0; i < 1500 && game.debugSnapshot().state !== 'playing'; i++) game.frame(STEP);
  if (game.debugSnapshot().state !== 'playing') {
    throw new Error(`newRun stuck in ${game.debugSnapshot().state}`);
  }
  // Park every ghost in the house so teleport-based checks never collide.
  for (const g of game.debugSnapshot().ghosts) {
    g.mode = 'house';
    g.houseTimer = 1e9;
  }
  return { game, calls, frame: (n) => { for (let i = 0; i < n; i++) game.frame(STEP); }, snap: () => game.debugSnapshot() };
}

/**
 * Feeds n REAL pellets through the game's own eat path (handlePellets is
 * private at compile time, live at runtime). Pac-Man is teleported tile by
 * tile; only tiles that actually eat count.
 */
function feedDots(game, n) {
  const pac = game.debugSnapshot().pac;
  let fed = 0;
  for (let r = 0; r < ROWS && fed < n; r++) {
    for (let c = 0; c < COLS && fed < n; c++) {
      const t = grid(c, r);
      if (t !== '.' && t !== 'o') continue;
      pac.x = c * TILE + TILE / 2;
      pac.y = r * TILE + TILE / 2;
      const before = game.debugSnapshot().dotsEaten;
      game.handlePellets();
      if (game.debugSnapshot().dotsEaten > before) fed++;
      if (game.debugSnapshot().state !== 'playing') return fed; // level cleared mid-feed
    }
  }
  return fed;
}

/** Feed until dotsEaten hits n exactly (spawn tile dot pops on GO, so
 *  counting starts at 1 — thresholds are absolute dotsEaten values). */
function feedTo(game, n) {
  while (game.debugSnapshot().dotsEaten < n) {
    const before = game.debugSnapshot().dotsEaten;
    if (feedDots(game, n - before) === 0) throw new Error(`ran out of dots at ${before}`);
  }
}

check('spawns fire exactly at 29% and 70% of the live total', () => {
  const { game, snap } = newRun();
  feedTo(game, 69);
  if (snap().bonus !== null) throw new Error('bonus spawned before threshold (69 dots)');
  feedTo(game, 70);
  const b1 = snap().bonus;
  if (!b1) throw new Error('no bonus at the 70-dot threshold');
  if (b1.name !== 'cherry' || b1.value !== 100) throw new Error(`level 1 bonus is ${b1.name}/${b1.value}`);
  game.bonus = null; // despawn, then cross the second threshold
  feedTo(game, 169);
  if (snap().bonus !== null) throw new Error('bonus spawned before the 170-dot threshold');
  feedTo(game, 170);
  if (!snap().bonus) throw new Error('no second spawn at the 170-dot threshold');
  game.bonus = null;
  feedTo(game, 173);
  if (snap().bonus !== null) throw new Error('a third spawn fired — classic allows two per level');
  return '70 → cherry/100, 170 → replacement, never a third';
});

check('collecting pays score + popup + chime exactly once', () => {
  const { game, calls, frame, snap } = newRun();
  feedDots(game, 70);
  const b = snap().bonus;
  const scoreBefore = snap().score;
  const pac = snap().pac;
  pac.x = b.x;
  pac.y = b.y;
  frame(1);
  const after = snap();
  if (after.score - scoreBefore !== b.value) {
    throw new Error(`score delta ${after.score - scoreBefore}, expected ${b.value}`);
  }
  if (!after.popups.some((p) => p.value === b.value && p.x === b.x && p.y === b.y)) {
    throw new Error('no score popup at the bonus tile');
  }
  if (calls.bonusPickup !== 1) throw new Error(`bonusPickup chime fired ${calls.bonusPickup}x`);
  if (after.bonus !== null) throw new Error('bonus survived collection');
  frame(2);
  if (calls.bonusPickup !== 1) throw new Error('collected twice');
  return `+${b.value}, popup + chime, one-shot`;
});

check('despawn countdown — frozen by hitstop, running after', () => {
  const { game, frame, snap } = newRun();
  feedDots(game, 70);
  const b = snap().bonus;
  b.timer = 0.5;
  frame(20); // 1/3 s
  if (snap().bonus === null || Math.abs(snap().bonus.timer - (0.5 - 20 / 60)) > 1e-6) {
    throw new Error('timer did not tick with play');
  }
  frame(40); // past 0.5 s total
  if (snap().bonus !== null) throw new Error('bonus outlived its timer');

  // Fresh run: hitstop must pause the countdown.
  const run2 = newRun();
  feedDots(run2.game, 70);
  const b2 = run2.snap().bonus;
  b2.timer = 5;
  run2.game.beginFreeze(run2.snap().ghosts[0]);
  run2.frame(60);
  if (run2.snap().bonus.timer !== 5) throw new Error('hitstop drained the bonus timer');
  run2.frame(150); // 1.2 s freeze + slack
  if (run2.snap().bonus === null) throw new Error('bonus despawned during the freeze tail');
  if (run2.snap().bonus.timer >= 4.5) throw new Error('timer still frozen after hitstop ended');
  return 'ticks with play, pauses across hitstop, despawns on time';
});

check('losing a life clears the bonus', () => {
  const { game, frame, snap } = newRun();
  feedDots(game, 70);
  if (!snap().bonus) throw new Error('setup: no bonus');
  const pac = snap().pac;
  const ghost = snap().ghosts[1];
  ghost.mode = 'chase'; // newRun() parked them all; promote one for the kill
  pac.x = ghost.x;
  pac.y = ghost.y;
  frame(1);
  if (snap().state !== 'dying') throw new Error(`expected dying, got ${snap().state}`);
  frame(200); // DEATH_DURATION + respawn into READY/playing
  const after = snap();
  if (after.lives !== 2) throw new Error(`lives=${after.lives}`);
  if (after.bonus !== null) throw new Error('bonus survived the death');
  return 'death clears the board bonus';
});

check('10k 1UP: one extra life per run, re-armed by a new game', () => {
  const { game, calls, snap } = newRun();
  game.score = 9990;
  feedDots(game, 1); // crosses 10000
  if (snap().lives !== 4) throw new Error(`lives=${snap().lives}, expected 4`);
  if (calls.extraLife !== 1) throw new Error(`extraLife chime ${calls.extraLife}x`);
  if (!snap().popups.some((p) => p.label === '1UP')) throw new Error('no 1UP popup');
  feedDots(game, 5); // 10050 — must NOT award again
  if (snap().lives !== 4 || calls.extraLife !== 1) throw new Error('1UP awarded twice in one run');
  game.startGame();
  if (snap().lives !== 3) throw new Error('new game did not reset lives');
  game.score = 9990;
  feedDots(game, 1);
  if (snap().lives !== 4) throw new Error('new game did not re-arm the 1UP');
  return 'fires once at 10000, per run only';
});

const MAX_WAIT_FRAMES = 1200; // generous ceiling for level/ready transitions

check('endless levels: 8 full clears reach level 9 — elogo included, no YOU WIN', () => {
  const { game, frame, snap } = newRun();
  const park = () => {
    for (const g of snap().ghosts) {
      g.mode = 'house';
      g.houseTimer = 1e9;
    }
  };
  for (let target = 2; target <= 9; target++) {
    feedDots(game, 9999); // feedDots bails the moment the board clears
    for (let i = 0; i < MAX_WAIT_FRAMES && snap().level !== target; i++) frame(1);
    if (snap().level !== target) throw new Error(`level stuck at ${snap().level} clearing into ${target}`);
    for (let i = 0; i < MAX_WAIT_FRAMES && snap().state !== 'playing'; i++) frame(1);
    if (snap().state !== 'playing') throw new Error(`level ${target} never reached playing (${snap().state})`);
    park(); // ghosts released during the wait could catch us mid-feed
  }
  feedTo(game, 70);
  const b = snap().bonus;
  if (!b || b.name !== 'elogo') throw new Error(`level 9 first spawn is ${b ? b.name : 'nothing'}, expected elogo`);
  return '8 back-to-back clears; level 9 spawns elogo at 70 dots';
});

check('level 255 clears into the byte-overflow kill screen; a key resets the run', () => {
  const { game, frame, snap } = newRun();
  game.level = KILL_SCREEN_LEVEL - 1; // the byte counter about to roll over
  feedDots(game, 9999);
  for (let i = 0; i < MAX_WAIT_FRAMES && snap().state !== 'glitch'; i++) frame(1);
  if (snap().state !== 'glitch') throw new Error(`state after clearing 255: ${snap().state}`);
  const before = JSON.stringify({ x: snap().pac.x, dots: snap().dotsEaten, score: snap().score });
  frame(180); // the kill screen is a painting, not a level
  const after = JSON.stringify({ x: snap().pac.x, dots: snap().dotsEaten, score: snap().score });
  if (before !== after) throw new Error(`kill screen world still running: ${before} → ${after}`);
  game.requestRestart();
  const s = snap();
  if (s.state !== 'ready' || s.level !== 1 || s.score !== 0) throw new Error('kill screen does not reset the run');
  return `${KILL_SCREEN_LEVEL} swallows the board; ENTER starts fresh at level 1`;
});

/* -------------------------------- report --------------------------------- */

console.log(`\n== bonus validation: ${root} ==`);
for (const line of results) console.log('  ' + line);
if (failed) {
  console.log(`\nBONUS VALIDATION FAIL (${failed} failed)`);
  process.exit(1);
}
console.log('\nBONUS VALIDATION PASS');
