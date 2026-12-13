#!/usr/bin/env node
/**
 * Blueberry Pac-Man — touch input validation gate (developer-side).
 *
 * Guards the swipe steering contract (src/touch.ts):
 *   - a drag only turns once past the deadzone;
 *   - dominant axis wins, ties fall to horizontal;
 *   - the origin RE-ANCHORS after every fired turn, so one continuous
 *     drag chains corners (down → left → down without lifting);
 *   - movement after pointerup/cancel is ignored.
 *
 * Runs against the real src/touch.ts via esbuild with a fake element.
 *
 *   node benchmark/validate-touch.mjs
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const out = await build({
  stdin: {
    contents: `export * from ${JSON.stringify(path.join(root, 'src', 'touch.ts'))};`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
});

const dir = mkdtempSync(path.join(tmpdir(), 'bp-touch-'));
const outFile = path.join(dir, 'bundle.mjs');
writeFileSync(outFile, out.outputFiles[0].text);

try {
  const T = await import(pathToFileURL(outFile).href);
  const { swipeDirection, attachSwipeInput, SWIPE_DEADZONE_PX } = T;

  check('deadzone is a sane thumb measure (~20 CSS px)',
    SWIPE_DEADZONE_PX >= 12 && SWIPE_DEADZONE_PX <= 30, String(SWIPE_DEADZONE_PX));

  check('inside the deadzone: no turn',
    swipeDirection(5, -3) === null && swipeDirection(-SWIPE_DEADZONE_PX + 1, 0) === null);

  check('four cardinal swipes map true',
    swipeDirection(40, 0) === 'right' && swipeDirection(-40, 0) === 'left' &&
    swipeDirection(0, 40) === 'down' && swipeDirection(0, -40) === 'up');

  check('dominant axis wins, exact tie falls horizontal',
    swipeDirection(25, -12) === 'right' && swipeDirection(-8, -30) === 'up' &&
    swipeDirection(25, 25) === 'right' && swipeDirection(-25, -25) === 'left');

  // --- attach/behaviour tests over a fake element ---------------------------
  function fakeEl() {
    const ls = {};
    return {
      addEventListener(n, f) { (ls[n] ??= []).push(f); },
      fire(n, ev) { for (const f of ls[n] ?? []) f(ev); },
    };
  }
  const p = (x, y) => ({ clientX: x, clientY: y });

  const el = fakeEl();
  const turns = [];
  attachSwipeInput(el, (d) => turns.push(d));

  el.fire('pointerdown', p(100, 100));
  el.fire('pointermove', p(115, 100)); // inside deadzone
  check('no turn before the deadzone breaks', turns.length === 0, JSON.stringify(turns));

  el.fire('pointermove', p(125, 104)); // 25 right of the ORIGIN
  el.fire('pointermove', p(130, 105)); // only 5 past the re-anchor → nothing
  check('turn fires once past the deadzone', JSON.stringify(turns) === '["right"]', JSON.stringify(turns));

  el.fire('pointermove', p(104, 106)); // 26 LEFT of the re-anchored origin
  check('origin re-anchors: a reversed drag turns again mid-gesture',
    JSON.stringify(turns) === '["right","left"]', JSON.stringify(turns));

  el.fire('pointermove', p(106, 133)); // and down again — a corner chain
  check('one continuous drag chains corners (right → left → down)',
    JSON.stringify(turns) === '["right","left","down"]', JSON.stringify(turns));

  el.fire('pointerup', p(106, 133));
  el.fire('pointermove', p(300, 133));
  check('after pointerup the maze ignores stray drags',
    JSON.stringify(turns) === '["right","left","down"]', JSON.stringify(turns));

  const el2 = fakeEl();
  const turns2 = [];
  attachSwipeInput(el2, (d) => turns2.push(d));
  el2.fire('pointermove', p(999, 999)); // never touched
  check('a move with no pointerdown is nothing', turns2.length === 0);
  el2.fire('pointerdown', p(0, 0));
  el2.fire('pointercancel', p(0, 0));
  el2.fire('pointermove', p(90, 0));
  check('pointercancel also ends the gesture', turns2.length === 0, JSON.stringify(turns2));
} catch (err) {
  check('touch validator ran', false, String(err && err.stack ? err.stack.split('\n')[0] : err));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} touch checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
