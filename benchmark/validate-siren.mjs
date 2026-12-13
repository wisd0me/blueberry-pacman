#!/usr/bin/env node
/*
 * Siren lifecycle gate — the arcade background loop must actually SOUND.
 * Regression (found by audit): AudioContext is lazy (autoplay policy), and the
 * ready→playing transition usually happens before any user gesture, so the one
 * startSiren() call on that transition was a silent no-op — nothing re-armed
 * it, and the game ran the whole first level without a siren until you
 * paused/resumed once.
 *
 *   node benchmark/validate-siren.mjs [workspace-dir]
 *
 * Drives the real Game headless with a stubbed AudioContext (constructor only
 * ever reached via unlock(), matching the browser policy) and asserts:
 *   - without a gesture the opening READY HOLDS (no silent autoplay of the
 *     intro) and no AudioContext is constructed;
 *   - a keypress unlocks audio, unholds READY, and the siren is live at the
 *     ready→playing flip (the real user path: Game.onKeyDown → audio.unlock);
 *   - pause stops it, resume restarts it;
 *   - holding P (key repeat) toggles pause exactly once;
 *   - paused freezes the world clock (time, particles, popups);
 *   - READY pre-arm ignores spawn directions that face a wall;
 *   - the mute preference survives a reload (persisted via localStorage).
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-siren-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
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

/* ------------------------------ DOM / audio stubs ------------------------ */

const audioCtxCtor = class {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = { disconnect() {} };
    AudioCtxInstances.push(this);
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
const AudioCtxInstances = [];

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

  const keyHandlers = [];
  globalThis.window = {
    addEventListener(type, handler) {
      if (type === 'keydown') keyHandlers.push(handler);
    },
    removeEventListener() {},
    AudioContext: audioCtxCtor,
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
    removeItem: (k) => void store.delete(k),
  };

  const press = (key, repeat = false) => {
    for (const h of keyHandlers) h({ key, repeat, preventDefault() {} });
  };
  return { canvas, press, storage: store };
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

const { Game, AudioEngine } = await loadModules();
const STEP = 1 / 60;

const env = makeEnv();
const audio = new AudioEngine();
const game = new Game(env.canvas, audio, { onStateChange() {}, onMuteChange() {} });
const frame = (n = 1) => {
  for (let i = 0; i < n; i++) game.frame(STEP);
};
const snap = () => game.debugSnapshot();

// 0. The contract the Game relies on to re-arm the siren exists.
check('AudioEngine exposes a sirenActive flag', () => {
  assert(typeof audio.sirenActive === 'boolean', `sirenActive=${typeof audio.sirenActive}`);
  assert(audio.sirenActive === false, 'siren claims to be active before anything started');
  return 'boolean, initially false';
});

// 1. No gesture yet → the opening READY HOLDS (autoplay policy makes the
//    first seconds inaudible, so the run must not burn them silently). No
//    AudioContext may exist behind the policy's back.
check('without a gesture the READY holds frozen and audio stays dark', () => {
  for (let i = 0; i < 300; i++) frame(); // 5 simulated seconds
  assert(snap().state === 'ready', `state=${snap().state} — the opening ran without input`);
  assert(snap().readyTimer > 1.9, `readyTimer drained to ${snap().readyTimer} while waiting`);
  assert(audio.sirenActive === false, 'siren started without a user gesture');
  assert(AudioCtxInstances.length === 0, 'AudioContext constructed before unlock()');
  return 'READY pinned at 2.0s across 5s, zero audio side effects';
});

// 2. THE regression test: a keypress unlocks audio AND unholds the READY;
//    when the game flips to playing the siren must be live on that frame.
//    Pre-fix the level started silently on load and nothing ever called
//    startSiren again, so this stayed false for the whole level.
check('first keypress starts the run and the siren is live at playing', () => {
  assert(snap().readyTimer > 1.9, `precondition: readyTimer=${snap().readyTimer}`);
  env.press('arrowdown'); // direction key during the hold: start intent AND spawn direction
  assert(AudioCtxInstances.length === 1, `AudioContext count after keydown=${AudioCtxInstances.length}`);
  assert(snap().readyTimer <= 0.25, `readyTimer=${snap().readyTimer} — launch after a deliberate press must be snappy`);
  assert(snap().pac.dir === 'down', `press during READY did not arm the direction (dir=${snap().pac.dir})`);
  assert(snap().pac.facing === 'left', `the turn is revealed too early (facing=${snap().pac.facing}) — must stay hidden until GO`);
  assert(audio.sirenActive === false, 'siren magically started during READY');
  frame(5); // mid-tail: still frozen, still facing left, still ready
  assert(snap().state === 'ready' && snap().pac.facing === 'left', 'pac turned or moved before the flip');
  let i = 0;
  for (; i < 1600 && snap().state !== 'playing'; i++) frame(1); // ready → cutscene → ready → GO
  assert(snap().state === 'playing', `never reached playing (${snap().state} after ${i} frames)`);
  assert(audio.sirenActive === true, 'siren still silent at the ready→playing flip');
  frame(3);
  // (12,27) below spawn is an open stub, so the pre-armed DOWN press must
  // land: the flip reveals pac facing down and he actually travels down.
  frame(8);
  assert(snap().pac.facing === 'down', `the direction held during READY was dropped (facing=${snap().pac.facing})`);
  assert(snap().pac.y > 26 * 18 + 9 + 5, `pre-armed down press never moved him (y=${snap().pac.y})`);
  return `READY capped to ${snap().readyTimer.toFixed(2)}s, siren live at the flip, pac launches facing 'down'`;
});

// 3. Pause must silence it; resume must bring it back.
check('pause stops the siren, resume re-arms it', () => {
  env.press('p');
  assert(snap().state === 'paused', `state=${snap().state}`);
  assert(audio.sirenActive === false, 'siren kept running through the pause');
  env.press('p');
  frame(1);
  assert(snap().state === 'playing', `state=${snap().state}`);
  assert(audio.sirenActive === true, 'siren did not resume with the game');
  return 'silent while paused, back on resume';
});

// 4. Key repeat must not machine-gun the toggle: a held P is ONE pause, and
//    the very first real release-and-press is the resume.
check('held P (key repeat) toggles pause exactly once', () => {
  assert(snap().state === 'playing', `precondition broken: ${snap().state}`);
  env.press('p');
  for (let i = 0; i < 31; i++) env.press('p', true); // odd repeats: unguarded toggling would land back on 'playing'
  assert(snap().state === 'paused', `state=${snap().state} — repeat toggled it back`);
  frame(1);
  assert(snap().state === 'paused', 'repeat frames resumed the game');
  env.press('p'); // real second press: resume
  assert(snap().state === 'playing', `state=${snap().state}, expected playing after a genuine second P`);
  return '31 repeat events ignored, 2 real presses toggle twice';
});

// 5. A paused world must stand COMPLETELY still: the animation clock, the
//     juice particles and the score popups all used to keep advancing
//     behind the PAUSED overlay (popup mid-fade frozen mid-air on resume etc).
check('pause freezes the animation clock, particles and popups', () => {
  assert(snap().state === 'playing', `precondition broken: ${snap().state}`);
  const s = snap();
  s.particles.length = 0; // drop juice from earlier checks; index 0 must be OURS
  s.popups.length = 0;
  s.particles.push({ x: 0, y: 0, vx: 0, vy: 0, life: 5, maxLife: 5, size: 2, color: '#fff' });
  s.popups.push({ x: 0, y: 0, value: 100, life: 5 });
  const t0 = snap().time;
  env.press('p');
  assert(snap().state === 'paused', `state=${snap().state} after P`);
  frame(30);
  assert(snap().time === t0, `clock advanced ${(snap().time - t0).toFixed(3)}s during pause`);
  const part = snap().particles[0];
  assert(part && part.life === 5, 'a particle aged during pause');
  const pop = snap().popups[0];
  assert(pop && pop.life === 5, 'a score popup faded during pause');
  env.press('p'); // resume: the world starts ticking again
  frame(5);
  assert(snap().time > t0, 'clock stuck after resume');
  assert(snap().particles[0].life < 5, 'particles still frozen after resume');
  return 'time/particles/popups pinned across 30 paused frames, all move again on resume';
});

// 6. READY pre-arm must only accept directions the spawn tile can actually
//    run. Up/right from spawn are walls; accepting them made Pac-Man spin
//    to face the wall on the live frame and sit there before his first step.
check('READY pre-arm ignores wall-blocked spawn directions', () => {
  game.resetPositions(); // runtime call into the TS-private; fresh READY at spawn
  assert(snap().state === 'ready', `resetPositions: ${snap().state}`);
  const TILE = 18; // src/types.ts; validate-maze pins the 28x31 layout around it
  const s = snap();
  const col = Math.floor(s.pac.x / TILE);
  const row = Math.floor(s.pac.y / TILE);
  const open = (d) => {
    const dc = { left: -1, right: 1, up: 0, down: 0 }[d];
    const dr = { left: 0, right: 0, up: -1, down: 1 }[d];
    const r = s.maze.grid[row + dr];
    return r && r[(col + dc + 28) % 28] !== '#';
  };
  assert(open('left') && !open('up') && !open('right'), 'spawn tile geometry changed — update this check');
  assert(s.pac.dir === 'left', `precondition: dir=${s.pac.dir}`);
  for (const k of ['ArrowUp', 'ArrowRight', 'ArrowUp', 'ArrowRight']) {
    env.press(k);
    assert(snap().pac.dir === 'left', `${k} armed dir=${snap().pac.dir} — spin into the wall`);
  }
  assert(snap().pac.facing === 'left', 'blocked presses must not even re-render-rotate');
  const x0 = snap().pac.x;
  frame(150); // 2.5s > READY_DURATION: launch happens, classic auto-left
  const p = snap().pac;
  assert(snap().state === 'playing', `state=${snap().state}`);
  // ~30 live frames of leftward travel, minus the dot micro-hitches on the way.
  assert(p.x < x0 - 20, `pac did not launch left: x=${p.x.toFixed(1)} from ${x0.toFixed(1)}`);
  return '4 blocked presses ignored, classic left launch intact';
});

// 7. Mute is a player preference, not a per-session accident: it must be
//    written on toggle and restored by the next AudioEngine (fresh page).
check('mute state persists across engines (reload)', () => {
  const fresh1 = new AudioEngine();
  assert(fresh1.isMuted === false, 'engine booted muted with empty storage');
  assert(fresh1.toggleMute() === true, 'first toggle did not mute');
  assert(env.storage.get('blueberry-pacman-muted') === '1', 'toggle did not persist muted');
  const fresh2 = new AudioEngine();
  assert(fresh2.isMuted === true, 'reload forgot the mute — siren would blast the player');
  assert(fresh2.toggleMute() === false, 'unmute toggle on the restored engine failed');
  assert(env.storage.get('blueberry-pacman-muted') === '0', 'unmute did not persist');
  const fresh3 = new AudioEngine();
  assert(fresh3.isMuted === false, 'engine booted muted after persisted unmute');
  return 'muted → reload → still muted → reload → unmuted, storage tracks both';
});

/* -------------------------------- verdict -------------------------------- */

if (failed === 0) {
  console.log('validate-siren: PASS');
  for (const line of results) console.log('  ' + line);
} else {
  console.log(`validate-siren: FAIL (${failed} failing of ${results.length})`);
  for (const line of results) console.log('  ' + line);
  process.exit(1);
}
