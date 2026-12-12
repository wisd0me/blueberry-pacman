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
 *   4. elogo sprite sizing: 8% height boost, 418:574 aspect, never squashed
 *   5. timing/life constants (9.33..10.0s window, 10000-pt 1UP)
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
  const out = path.join(dir, 'bundle.mjs');
  const local = path.join(root, 'node_modules', '.bin', 'esbuild');
  const cmd = fs.existsSync(local) ? local : 'npx';
  const args = fs.existsSync(local) ? [] : ['-y', 'esbuild'];
  execFileSync(cmd, [...args, entry, '--bundle', `--outfile=${out}`, '--format=esm', '--platform=node', '--log-level=warning'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return import(pathToFileURL(out).href);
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

check('elogo sizing keeps the 418:574 aspect', () => {
  const iconH = 12;
  const { w, h } = B.elogoDrawSize(iconH);
  if (Math.abs(h - iconH * 1.08) > 1e-9) throw new Error(`h=${h}, expected ${iconH * 1.08}`);
  if (Math.abs(w / h - 418 / 574) > 1e-9) throw new Error(`w/h=${w / h}, expected ${418 / 574}`);
  if (Math.abs(B.ELOGO_ASPECT - 418 / 574) > 1e-12) throw new Error('ELOGO_ASPECT constant drifted');
  return `icon ${iconH}px → ${w.toFixed(2)}x${h.toFixed(2)} (never squashed)`;
});

check('timing and 1UP constants', () => {
  if (!(B.BONUS_LIFE_MIN >= 9.0 && B.BONUS_LIFE_MIN < B.BONUS_LIFE_MAX && B.BONUS_LIFE_MAX <= 10.5)) {
    throw new Error(`bonus life window [${B.BONUS_LIFE_MIN},${B.BONUS_LIFE_MAX}] outside 9..10.5s`);
  }
  if (B.ONE_UP_SCORE !== 10000) throw new Error(`ONE_UP_SCORE=${B.ONE_UP_SCORE}, expected 10000`);
  return `life ${B.BONUS_LIFE_MIN}..${B.BONUS_LIFE_MAX}s, 1UP at ${B.ONE_UP_SCORE}`;
});

/* -------------------------------- report --------------------------------- */

console.log(`\n== bonus validation: ${root} ==`);
for (const line of results) console.log('  ' + line);
if (failed) {
  console.log(`\nBONUS VALIDATION FAIL (${failed} failed)`);
  process.exit(1);
}
console.log('\nBONUS VALIDATION PASS');
