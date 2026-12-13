#!/usr/bin/env node
/**
 * Blueberry Pac-Man — display-scale validation gate (developer-side).
 *
 * Guards the scaling contract:
 *   - the game ALWAYS draws in the logical grid space (COLS×TILE + HUD_H +
 *     BAND_H; TILE, px/s speeds and
 *     tile-centre snapping are untouched by scaling);
 *   - the automatic scale follows the window: big windows/fullscreen/TVs
 *     grow past the default toward MAX_SCALE, tiny ones (phones) shrink to
 *     fit — the game never clips on either end;
 *   - a grader can pin the scale per run with `?scale=`, localStorage
 *     `blueberry-pacman.scale`, or `data-scale` on the canvas — in that priority
 *     order — and read the applied value off the DOM.
 *
 * Runs against the real src/scale.ts via esbuild with a stubbed DOM.
 *
 *   node benchmark/validate-scale.mjs
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const SCR = await build({
  stdin: {
    contents:
      `export * from ${JSON.stringify(path.join(root, 'src', 'scale.ts'))};` +
      `export { TILE, COLS, ROWS } from ${JSON.stringify(path.join(root, 'src', 'types.ts'))};` +
      `export { HUD_H, BAND_H } from ${JSON.stringify(path.join(root, 'src', 'renderer.ts'))};`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
});

const dir = mkdtempSync(path.join(tmpdir(), 'bp-scale-'));
const outFile = path.join(dir, 'bundle.mjs');
await import('node:fs').then((fs) => fs.writeFileSync(outFile, SCR.outputFiles[0].text));

function makeEnv({ search = '', innerWidth = 1920, innerHeight = 1080, dpr = 1, storage = {}, dataScale = undefined }) {
  const transform = { args: null };
  const ctx = { setTransform: (...a) => { transform.args = a; } };
  const canvas = {
    width: 504,
    height: 600,
    style: {},
    dataset: dataScale === undefined ? {} : { scale: dataScale },
  };
  const win = {
    innerWidth,
    innerHeight,
    devicePixelRatio: dpr,
    location: { search },
  };
  const doc = { documentElement: { style: { setProperty() {} } } };
  const store = { getItem: (k) => storage[k] ?? null };
  return { win, doc, store, canvas, ctx, transform };
}

/** Install a stub environment as the globals src/scale.ts will read. */
function use(env) {
  globalThis.window = env.win;
  globalThis.document = env.doc;
  globalThis.localStorage = env.store;
  return env;
}

try {
  const env = use(makeEnv({}));
  const S = await import(pathToFileURL(outFile).href);

  check(
    'logical space is the grid + HUD + band, derived from the exports themselves',
    S.LOGICAL_W === S.TILE * S.COLS && S.LOGICAL_H === S.HUD_H + S.ROWS * S.TILE + S.BAND_H,
    `${S.LOGICAL_W}x${S.LOGICAL_H}`
  );
  check('default display scale is ~18% larger', Math.abs(S.DEFAULT_DISPLAY_SCALE - 1.18) < 1e-9, String(S.DEFAULT_DISPLAY_SCALE));

  const big = S.fitCanvas(env.canvas, env.ctx);
  check(
    'big window grows past the default floor to fill the screen',
    big.scale > S.DEFAULT_DISPLAY_SCALE &&
      Math.abs(big.scale - (env.win.innerHeight - 130) / S.LOGICAL_H) < 1e-9 &&
      big.cssWidth <= env.win.innerWidth &&
      big.cssHeight <= env.win.innerHeight,
    `css ${big.cssWidth.toFixed(1)}x${big.cssHeight.toFixed(1)} backing ${big.backingWidth}x${big.backingHeight}`
  );
  check(
    'backing store grows with the scale (crisp, not stretched)',
    big.backingWidth > S.LOGICAL_W && big.backingHeight > S.LOGICAL_H,
    `${big.backingWidth}x${big.backingHeight} > ${S.LOGICAL_W}x${S.LOGICAL_H}`
  );
  check(
    'context transform maps logical units onto the backing store',
    Math.abs(env.transform.args[0] - big.backingWidth / S.LOGICAL_W) < 1e-9 &&
      Math.abs(env.transform.args[3] - big.backingHeight / S.LOGICAL_H) < 1e-9,
    `setTransform(${env.transform.args.map((n) => n.toFixed(3)).join(', ')})`
  );
  check(
    'applied scale is readable from the DOM for graders',
    env.canvas.dataset.displayScale === String(big.scale) &&
      env.canvas.dataset.logicalSize === `${S.LOGICAL_W}x${S.LOGICAL_H}`,
    `data-display-scale=${env.canvas.dataset.displayScale} data-logical-size=${env.canvas.dataset.logicalSize}`
  );

  const small = use(makeEnv({ innerWidth: 700, innerHeight: 760 }));
  const fitted = S.fitCanvas(small.canvas, small.ctx);
  check(
    'small window shrinks to fit instead of clipping',
    fitted.scale < S.DEFAULT_DISPLAY_SCALE &&
      fitted.cssWidth <= small.win.innerWidth &&
      fitted.cssHeight <= small.win.innerHeight,
    `scale ${fitted.scale.toFixed(3)} box ${fitted.cssWidth.toFixed(0)}x${fitted.cssHeight.toFixed(0)}`
  );

  const huge = use(makeEnv({ innerWidth: 3840, innerHeight: 2160 }));
  const tv = S.fitCanvas(huge.canvas, huge.ctx);
  check(
    '4K screen grows but stops at MAX_SCALE',
    Math.abs(tv.scale - 3) < 1e-9 && tv.cssWidth <= 3840 && tv.cssHeight <= 2160,
    `scale ${tv.scale} box ${tv.cssWidth}x${tv.cssHeight}`
  );

  const pinned = use(makeEnv({ search: '?scale=1', innerWidth: 700, innerHeight: 760 }));
  const one = S.fitCanvas(pinned.canvas, pinned.ctx);
  check(
    'grader can pin the scale with ?scale=1 for a pixel-exact logical box',
    Math.abs(one.scale - 1) < 1e-9 &&
      one.cssWidth === S.LOGICAL_W &&
      one.cssHeight === S.LOGICAL_H &&
      one.backingWidth === S.LOGICAL_W,
    `css ${one.cssWidth}x${one.cssHeight} backing ${one.backingWidth}x${one.backingHeight}`
  );

  const viaStorage = use(makeEnv({ search: '', storage: { 'blueberry-pacman.scale': '1.5' }, dataScale: '1.05' }));
  check('localStorage scale beats data-scale', Math.abs(S.resolveDisplayScale(viaStorage.canvas) - 1.5) < 1e-9);

  const viaDom = use(makeEnv({ dataScale: '1.05' }));
  check('data-scale on the canvas is honoured', Math.abs(S.resolveDisplayScale(viaDom.canvas) - 1.05) < 1e-9);

  const priority = use(makeEnv({ search: '?scale=2', storage: { 'blueberry-pacman.scale': '1.5' }, dataScale: '1.05' }));
  check('URL parameter wins over localStorage and data-scale', Math.abs(S.resolveDisplayScale(priority.canvas) - 2) < 1e-9);

  const junk = use(makeEnv({ search: '?scale=banana', innerWidth: 700, innerHeight: 760 }));
  const junkFit = Math.min((700 - 28) / S.LOGICAL_W, (760 - 130) / S.LOGICAL_H);
  check('junk scale value falls back to auto-fit instead of NaN', Math.abs(S.resolveDisplayScale() - junkFit) < 1e-9);

  const hidpi = use(makeEnv({ dpr: 2 }));
  const crisp = S.fitCanvas(hidpi.canvas, hidpi.ctx);
  check(
    'HiDPI: backing store is CSS box x devicePixelRatio (no resampling blur)',
    hidpi.canvas.width === Math.round(S.LOGICAL_W * crisp.scale * 2) &&
      Math.abs(parseFloat(hidpi.canvas.style.width) * 2 - hidpi.canvas.width) < 1e-6,
    `dpr 2 → backing ${hidpi.canvas.width}x${hidpi.canvas.height}, css ${hidpi.canvas.style.width}`
  );
} catch (err) {
  check('scale validator ran', false, String(err && err.stack ? err.stack.split('\n')[0] : err));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} scale checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
