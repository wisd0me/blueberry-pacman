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
 *   - the siren is NOT active before any gesture (no crash, no fake start);
 *   - the first keypress arms it within one frame (the real user path:
 *     Game.onKeyDown → audio.unlock() → siren on);
 *   - pause stops it, resume restarts it;
 *   - holding P (key repeat) toggles pause exactly once;
 *   - paused freezes the world clock (time, particles, popups).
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
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };

  const press = (key, repeat = false) => {
    for (const h of keyHandlers) h({ key, repeat, preventDefault() {} });
  };
  return { canvas, press };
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

// 1. No gesture yet → the whole first level would run; siren stays off (and
//    nothing constructs an AudioContext behind the autoplay policy's back).
check('siren stays silent (and no AudioContext) before any user gesture', () => {
  for (let i = 0; i < 150 && snap().state !== 'playing'; i++) frame();
  assert(snap().state === 'playing', `still ${snap().state} after READY`);
  frame(60); // a full simulated second of "playing" with no gesture
  assert(audio.sirenActive === false, 'siren started without a user gesture');
  assert(AudioCtxInstances.length === 0, 'AudioContext constructed before unlock()');
  return 'ready→playing happened, zero audio side effects';
});

// 2. THE regression test: the first keypress must make the siren audible
//    within one frame. Pre-fix the context appeared but nothing re-called
//    startSiren, so this stayed false for the entire level.
check('first keypress arms the siren within one frame', () => {
  env.press('arrowleft');
  assert(AudioCtxInstances.length === 1, `AudioContext count after keydown=${AudioCtxInstances.length}`);
  assert(audio.sirenActive === false, 'siren magically started before the next game frame');
  frame(1);
  assert(audio.sirenActive === true, 'one frame after unlock the siren STILL has not started');
  return 'keydown → ctx → siren in the same frame step';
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

/* -------------------------------- verdict -------------------------------- */

if (failed === 0) {
  console.log('validate-siren: PASS');
  for (const line of results) console.log('  ' + line);
} else {
  console.log(`validate-siren: FAIL (${failed} failing of ${results.length})`);
  for (const line of results) console.log('  ' + line);
  process.exit(1);
}
