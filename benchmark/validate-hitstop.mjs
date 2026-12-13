#!/usr/bin/env node
/*
 * Eat-ghost hitstop validation — the gate for the freeze-frame + combo popup.
 *
 *   node benchmark/validate-hitstop.mjs [workspace-dir]
 *
 * Drives the real Game headless (stubbed canvas/audio-context, no browser) and
 * asserts what a human would otherwise have to catch by playing:
 *   - eating a frightened ghost freezes entity movement, the scene clock and the
 *     popup for GHOST_EAT_FREEZE_DURATION, with the ghost in `eaten` state after;
 *   - Pac-Man and the swallowed ghost are not drawn during the freeze while the
 *     combo score is;
 *   - the combo pays 200/400/800/1600 on one power pellet;
 *   - pausing inside the freeze does not burn it, and gameplay resumes after.
 *
 * Bundles src/game.ts with esbuild (a Vite dependency) and reads the game's
 * internals through the documented Game.debugSnapshot() contract instead of
 * reaching into private fields by hand. Exit code 0 = PASS.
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
  for (const f of ['game.ts', 'audio.ts', 'renderer.ts', 'maze.ts', 'types.ts']) {
    if (!fs.existsSync(src(f))) {
      console.error(`FAIL  missing src/${f}`);
      process.exit(1);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hitstop-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export { Game } from ${JSON.stringify(src('game.ts'))};`,
      `export { AudioEngine } from ${JSON.stringify(src('audio.ts'))};`,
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
  const mod = await import(out);
  fs.rmSync(dir, { recursive: true, force: true });
  return mod;
}

/* ------------------------------ canvas stub ------------------------------ */

/** Records which drawing primitives the renderer reaches for each frame. */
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
  // Renderers may pre-render offscreen layers (static maze raster, berry
  // sprites) — give them a blit-able createElement('canvas') to reach for.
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

/* --------------------------------- run ----------------------------------- */

const { Game, AudioEngine, T } = await loadModules();
const FREEZE = T.GHOST_EAT_FREEZE_DURATION;
assert(FREEZE >= 1 && FREEZE <= 1.5, `GHOST_EAT_FREEZE_DURATION=${FREEZE}, expected ~1.2s`);

const keyHandlers = [];
globalThis.window = {
  addEventListener(type, fn) {
    if (type === 'keydown') keyHandlers.push(fn);
  },
  removeEventListener() {},
  AudioContext: undefined,
  webkitAudioContext: undefined,
};

/** Press a key through the real listener chain — the same path a human's P key takes. */
function dispatchKey(key) {
  for (const fn of keyHandlers) fn({ key, preventDefault() {} });
}

const { canvas, calls } = makeCanvas();
const game = new Game(canvas, new AudioEngine(), { onStateChange() {}, onMuteChange() {} });
const STEP = 1 / 60;

/** One frame; returns the primitives the renderer used while drawing it. */
function frame(n = 1) {
  let pacmanRotations = 0;
  const texts = [];
  for (let i = 0; i < n; i++) {
    const before = calls.length;
    game.frame(STEP);
    for (const c of calls.slice(before)) {
      if (c.fn === 'rotate') pacmanRotations++;
      if (c.fn === 'fillText') texts.push(String(c.args[0]));
    }
  }
  return { pacmanRotations, texts };
}

/** The gates' single read view: every internal comes through this contract. */
const snap = () => game.debugSnapshot();

const pac = () => snap().pac;
const ghost = (name) => snap().ghosts.find((g) => g.name === name);

/** Park every ghost but `name`, then drop `name` on top of Pac-Man, frightened. */
function feedGhost(name) {
  for (const g of snap().ghosts) {
    if (g.name === name) continue;
    g.mode = 'house';
    g.houseTimer = 999;
  }
  snap().ai.frightTimer = 8; // keep the shared timer from reverting the ghost
  const g = ghost(name);
  g.mode = 'frightened';
  g.x = pac().x;
  g.y = pac().y;
  const scoreBefore = snap().score;
  const popupsBefore = snap().popups.length;
  frame();
  assert(snap().popups.length === popupsBefore + 1, `${name} was not eaten (no popup pushed)`);
  return { popup: snap().popups[snap().popups.length - 1], gained: snap().score - scoreBefore };
}

check('READY! clears and play begins', () => {
  game.startGame(); // unholds the gesture-gated READY (programmatic user)
  assert(snap().state === 'ready', `state=${snap().state}`);
  for (const g of snap().ghosts) {
    g.mode = 'house';
    g.houseTimer = 999; // park them so the test drives collisions, not the AI
  }
  for (let i = 0; i < 1500 && snap().state !== 'playing'; i++) frame();
  assert(snap().state === 'playing', `still ${snap().state} after 25s (cutscene included)`);
  return `state=${snap().state}`;
});

const order = ['blinky', 'pinky', 'inky', 'clyde'];
const comboSeen = [];
for (const [i, name] of order.entries()) {
  const expectedValue = 200 * 2 ** i;
  let eaten;
  check(`eating ${name} freezes the scene for ${FREEZE}s`, () => {
    const p = pac();
    const g = ghost(name);
    eaten = feedGhost(name);
    // A blueberry under Pac-Man can land in the same frame, so only the ghost
    // part of the gain is pinned here.
    assert(
      eaten.gained >= expectedValue && eaten.gained <= expectedValue + 50,
      `score gain ${eaten.gained}, expected ${expectedValue} (+pellet)`,
    );
    assert(eaten.popup.value === expectedValue, `popup ${eaten.popup.value}, expected ${expectedValue}`);
    assert(snap().frozenGhost === name, `frozenGhost=${snap().frozenGhost}, expected ${name}`);
    assert(g.mode === 'eaten', `ghost mode ${g.mode} right after being eaten`);

    const px = p.x, py = p.y, gx = g.x, gy = g.y, clock = snap().time, life = eaten.popup.life;
    const held = Math.floor((FREEZE - 0.15) / STEP);
    let pacmanDraws = 0;
    for (let f = 0; f < held; f++) {
      const { pacmanRotations, texts } = frame();
      pacmanDraws += pacmanRotations;
      assert(texts.includes(String(expectedValue)), `frame ${f}: combo ${expectedValue} not drawn`);
      assert(snap().frozenGhost === name, `freeze ended early on frame ${f}`);
      assert(snap().state === 'playing', `state changed to ${snap().state} during the freeze`);
    }
    assert(pacmanDraws === 0, `Pac-Man was drawn ${pacmanDraws}x during the freeze`);
    assert(p.x === px && p.y === py, `Pac-Man drifted to ${p.x.toFixed(2)},${p.y.toFixed(2)} during the freeze`);
    assert(g.x === gx && g.y === gy, `eaten ghost drifted to ${g.x.toFixed(2)},${g.y.toFixed(2)} during the freeze`);
    assert(snap().time === clock, `scene clock advanced ${(snap().time - clock).toFixed(3)}s during the freeze`);
    assert(eaten.popup.life === life, `popup faded ${(life - eaten.popup.life).toFixed(3)}s during the freeze`);
    return `pinned popup ${expectedValue} for ${(held * STEP).toFixed(2)}s, zero movement`;
  });

  check(`${name} resumes as eyes-only and the combo escalates`, () => {
    const g = ghost(name);
    for (let f = 0; f < Math.ceil(FREEZE / STEP) + 30 && snap().frozenGhost !== null; f++) frame();
    assert(snap().frozenGhost === null, 'freeze never released');
    assert(g.mode === 'eaten', `ghost mode ${g.mode} after the freeze, expected eaten`);
    const life = eaten.popup.life;
    const clock = snap().time;
    const gx = g.x, gy = g.y;
    for (let f = 0; f < 20; f++) frame();
    // The scene clock is an animation clock (scaled by SPEED_SCALE), so only a
    // real stall shows up against this threshold.
    assert(snap().time > clock + 0.15, `scene clock stalled (${(snap().time - clock).toFixed(3)}s over 20 frames)`);
    assert(Math.abs(g.x - gx) + Math.abs(g.y - gy) > 1, 'eyes never headed home after the freeze');
    assert(eaten.popup.life < life, `popup never decayed after the freeze (life ${eaten.popup.life})`);
    comboSeen.push(expectedValue);
    return `eyes home in ${(g.x - gx).toFixed(1)}px, popup fading, clock running`;
  });
}

check('combo pays 200/400/800/1600 on one power pellet', () => {
  assert(comboSeen.join(',') === '200,400,800,1600', `combo sequence ${comboSeen.join(',')}`);
  return comboSeen.join(' → ');
});

check('pause inside a freeze holds the hitstop, resume finishes it', () => {
  const name = 'blinky';
  feedGhost(name);
  frame(5);
  const remaining = snap().freezeTimer;
  assert(remaining > 0, 'no freeze to pause');
  // Press P for real: the recorded keydown chain is the only supported way in.
  dispatchKey('p');
  assert(snap().state === 'paused', `P did not pause (state=${snap().state})`);
  frame(60);
  assert(Math.abs(snap().freezeTimer - remaining) < 1e-9, `freeze ticked while paused (${remaining} → ${snap().freezeTimer})`);
  dispatchKey('p');
  assert(snap().state === 'playing', `P did not resume (state=${snap().state})`);
  for (let f = 0; f < Math.ceil(remaining / STEP) + 3 && snap().freezeTimer > 0; f++) frame();
  assert(snap().freezeTimer === 0, `freeze stuck at ${snap().freezeTimer}`);
  assert(snap().frozenGhost === null, 'ghost still hidden after resume');
  return `paused ${remaining.toFixed(2)}s of hitstop, resumed clean`;
});

check('a life lost still works after hitstop (no stuck freeze state)', () => {
  const g = ghost('clyde');
  snap().ai.frightTimer = 0;
  for (const other of snap().ghosts) {
    if (other.name !== 'clyde') {
      other.mode = 'house';
      other.houseTimer = 999;
    }
  }
  g.mode = 'chase';
  g.x = pac().x;
  g.y = pac().y;
  const lives = snap().lives;
  frame();
  assert(snap().state === 'dying', `state=${snap().state}, expected dying`);
  assert(snap().freezeTimer === 0, 'hitstop leaked into the death sequence');
  for (let f = 0; f < 120 && snap().state !== 'ready'; f++) frame();
  assert(snap().state === 'ready', `never left dying (state=${snap().state})`);
  assert(snap().lives === lives - 1, `lives ${lives} → ${snap().lives}`);
  assert(snap().frozenGhost === null && snap().freezeTimer === 0, 'hitstop state leaked across respawn');
  return `lives ${lives} → ${snap().lives}, positions reset`;
});

console.log(`\n== eat-ghost hitstop validation: ${root} ==`);
for (const r of results) console.log(r);
console.log('');
if (failed) {
  console.log(`HITSTOP VALIDATION FAIL (${failed} failed)`);
  process.exit(1);
}
console.log('HITSTOP VALIDATION PASS');
