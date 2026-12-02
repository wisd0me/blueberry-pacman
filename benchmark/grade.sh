#!/usr/bin/env bash
# Blueberry Pac-Man benchmark grader.
# Usage: ./grade.sh /path/to/agent/workspace
# Requires: Node >= 20. Optional: playwright (global or in NODE_PATH) for the smoke test.
set -u
WS="${1:?usage: grade.sh <workspace-dir>}"
cd "$WS" || { echo "no such workspace: $WS"; exit 2; }
WS="$(pwd)"

SCORE=0; TOTAL=0; RESULTS=()
check() { # name pts cmd...
  local name="$1" pts="$2"; shift 2
  TOTAL=$((TOTAL + pts))
  if "$@" >/dev/null 2>&1; then SCORE=$((SCORE + pts)); RESULTS+=("PASS  $name ($pts)");
  else RESULTS+=("FAIL  $name (0/$pts)"); fi
}
check_eval() { # name pts shell-snippet
  local name="$1" pts="$2" snippet="$3"
  TOTAL=$((TOTAL + pts))
  if bash -c "$snippet" >/dev/null 2>&1; then SCORE=$((SCORE + pts)); RESULTS+=("PASS  $name ($pts)");
  else RESULTS+=("FAIL  $name (0/$pts)"); fi
}

echo "== Blueberry Pac-Man grading: $WS =="

# --- anti-cheat: grader must build from source ---
TOTAL=$((TOTAL + 3))
if [ -d dist ]; then RESULTS+=("FAIL  pre-existing dist/ (0/3) — removed"); else SCORE=$((SCORE + 3)); RESULTS+=("PASS  clean-source: no prebuilt dist (3)"); fi
rm -rf dist

# --- build chain (30) ---
check "npm install" 10 npm install --no-audit --no-fund
check "tsc --noEmit" 10 npx tsc --noEmit
check "vite build" 10 npm run build

# --- zero external assets (5) ---
check_eval "no binary/asset files" 5 \
  "! find . -path ./node_modules -prune -o -type f \\( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.gif' -o -iname '*.webp' -o -iname '*.svg' -o -iname '*.mp3' -o -iname '*.wav' -o -iname '*.ogg' -o -iname '*.m4a' \\) -print | grep ."

# --- grading interface + maze validation (15) ---
MAZE_MJS="/tmp/bp-maze-$$.mjs"
cat > "$MAZE_MJS" <<'EOF'
const ws = process.argv[2];
const mod = await import(`${ws}/src/maze.ts`);
const rows = mod.MAZE_LAYOUT;
if (!Array.isArray(rows)) throw new Error('MAZE_LAYOUT not exported as string[]');
if (rows.length !== 31) throw new Error(`rows=${rows.length}`);
if (!rows.every(r => typeof r === 'string' && r.length === 28)) throw new Error('width!=28');
let pellets = 0, supers = 0;
for (const r of rows) for (const c of r) { if (c === '.') pellets++; if (c === 'o') supers++; }
if (pellets < 230 || pellets > 250) throw new Error(`pellets=${pellets}`);
if (supers !== 4) throw new Error(`supers=${supers}`);
const gate = rows.join('').split('-').length - 1;
if (gate < 2) throw new Error('no ghost-house gate');
// tunnel: row 14 must be walkable at both edges
for (const c of [0, 27]) { const t = rows[14][c]; if (t === '#' || t === undefined) throw new Error('no tunnel opening'); }
// flood fill from first pellet (4-neighborhood, tunnel wrap, walls+gate blocked)
const walk = (c, r) => { if (r < 0 || r >= 31) return false; if (c < 0) c = 27; if (c > 27) c = 0;
  const t = rows[r][c]; return t !== '#' && t !== '-' && t !== undefined; };
let start = null;
outer: for (let r = 0; r < 31; r++) for (let c = 0; c < 28; c++) if (rows[r][c] === '.') { start = [c, r]; break outer; }
const seen = new Set([start.join(',')]); const q = [start];
while (q.length) { const [c, r] = q.pop();
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) { let nc = c + dx, nr = r + dy;
    if (nr < 0 || nr >= 31) continue; if (nc < 0) nc = 27; if (nc > 27) nc = 0;
    const k = nc + ',' + nr;
    if (walk(nc, nr) && !seen.has(k)) { seen.add(k); q.push([nc, nr]); } } }
let unreachable = 0;
for (let r = 0; r < 31; r++) for (let c = 0; c < 28; c++)
  if ((rows[r][c] === '.' || rows[r][c] === 'o') && !seen.has(c + ',' + r)) unreachable++;
if (unreachable > 0) throw new Error(`unreachable pellets=${unreachable}`);
console.log(`maze ok: pellets=${pellets} supers=${supers}`);
EOF
check "grading interface + maze validation" 15 npx -y tsx "$MAZE_MJS" "$WS"
rm -f "$MAZE_MJS"

# --- DOM contract (5) ---
check_eval "canvas #game 504x600" 2 "grep -Eq 'id=\"game\"' index.html && grep -Eq 'width=\"504\"' index.html && grep -Eq 'height=\"600\"' index.html"
check_eval "mute + play-again + hints" 3 "grep -q 'mute-btn' index.html && grep -q 'play-again-btn' index.html && grep -Eqi 'ARROWS|WASD' index.html"
check_eval "display scale parameter (default 1.18, grader-settable)" 3 "grep -Eq 'DEFAULT_DISPLAY_SCALE *= *1\\.18' src/*.ts && grep -Eq \"SCALE_QUERY_PARAM|'scale'\" src/*.ts && grep -Eq 'displayScale' src/*.ts"

# --- feature heuristics (35) ---
check_eval "localStorage high score" 3 "grep -rqi 'localStorage' src/"
check_eval "AudioContext + gesture unlock" 5 "grep -rq 'AudioContext' src/ && grep -Eqi 'unlock|resume\(|pointerdown' src/*.ts"
check_eval "rAF delta-time loop" 3 "grep -rq 'requestAnimationFrame' src/"
check_eval "four named ghosts" 4 "grep -qi blinky src/*.ts && grep -qi pinky src/*.ts && grep -qi inky src/*.ts && grep -qi clyde src/*.ts"
check_eval "scatter/chase/frightened/eaten modes" 4 "grep -Eqi scatter src/*.ts && grep -Eqi chase src/*.ts && grep -Eqi frightened src/*.ts && grep -Eq 'eaten' src/*.ts"
check_eval "tunnel wrap" 4 "grep -Eqi 'wrap' src/*.ts"
check_eval "input buffering queue" 4 "grep -Eqi 'queue|buffer' src/*.ts"
check_eval "ghost-house release logic" 4 "grep -Eqi 'house' src/*.ts && grep -Eqi 'release|leaving' src/*.ts"
check_eval "frightened end-timer flashing" 3 "grep -Eqi 'flash|blink' src/*.ts"
check_eval "ghost combo 200..1600" 3 "grep -Eq '200' src/*.ts && grep -Eq '400' src/*.ts && grep -Eq '800|Math\.pow\(2' src/*.ts"

# --- motion: entities must actually travel (10) ---
# Static greps cannot see a game whose loop runs while nothing moves, so this
# drives the real stepPacman() headless and asserts net displacement.
TOTAL=$((TOTAL + 10))
MOTION_MJS="/tmp/bp-motion-$$.mts"
cat > "$MOTION_MJS" <<'EOF'
import { createPacman, stepPacman, queueInput } from "WS_SRC/entities.ts";
import { Maze } from "WS_SRC/maze.ts";

const TILE = 18;
const centre = (n: number) => n * TILE + TILE / 2;
const dt = 1 / 60;
const maze = new Maze();
const pac = createPacman(1);
const x0 = pac.x;
const perFrame = pac.speed * dt;

// 1. Travels left from spawn at its stated speed, never snapping backwards.
for (let i = 1; i <= 20; i++) {
  const before = pac.x;
  stepPacman(pac, maze, dt);
  if (before - pac.x < perFrame * 0.9) {
    console.log(`FAIL_STUCK frame=${i} moved=${(before - pac.x).toFixed(2)}px of ${perFrame.toFixed(2)}px at x=${pac.x.toFixed(2)}`);
    process.exit(0);
  }
}
if (Math.abs(pac.x - (x0 - 20 * perFrame)) > 0.5) { console.log(`FAIL_TRAVEL x=${pac.x.toFixed(2)}`); process.exit(0); }

// 2. Stops on the last open centre before a wall (row 26 is open cols 9..12).
for (let i = 0; i < 120; i++) stepPacman(pac, maze, dt);
if (Math.abs(pac.x - centre(9)) > 0.01) { console.log(`FAIL_WALL_STOP x=${pac.x.toFixed(2)}`); process.exit(0); }

// 3. Restarts from the stopped state.
queueInput(pac, "right");
for (let i = 0; i < 10; i++) stepPacman(pac, maze, dt);
if (pac.dir !== "right") { console.log(`FAIL_RESUME dir=${pac.dir}`); process.exit(0); }

// 4. A queued turn is applied at the tile centre and then drives (spawn has an
// open corridor below it, row 27 col 12).
const turner = createPacman(1);
queueInput(turner, "down");
for (let i = 0; i < 20; i++) stepPacman(turner, maze, dt);
if (turner.dir !== "down") { console.log(`FAIL_TURN dir=${turner.dir}`); process.exit(0); }
if (Math.abs(turner.y - (centre(26) + 20 * turner.speed * dt)) > 0.5) { console.log(`FAIL_TURN_TRAVEL y=${turner.y.toFixed(2)}`); process.exit(0); }
console.log("MOTION_OK");
EOF
sed -i "s|WS_SRC|$WS/src|g" "$MOTION_MJS"
MOTION_OUT=$(cd "$WS" && timeout 180 npx -y tsx "$MOTION_MJS" 2>&1) || true
rm -f "$MOTION_MJS"
if printf '%s' "$MOTION_OUT" | grep -q MOTION_OK; then
  SCORE=$((SCORE + 10)); RESULTS+=("PASS  motion stepping: travel + wall stop + turn (10)")
else
  RESULTS+=("FAIL  motion stepping (0/10): $(printf '%s' "$MOTION_OUT" | grep -E 'FAIL_|Error' | head -1)")
fi

# --- optional Playwright smoke test (10) ---
if node -e "require.resolve('playwright')" >/dev/null 2>&1 && [ -d dist ]; then
  SMOKE_MJS="/tmp/bp-smoke-$$.mjs"
  cat > "$SMOKE_MJS" <<'EOF'
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const ws = process.argv[2];
const root = path.join(ws, 'dist');
const srv = http.createServer((req, res) => {
  let p = path.join(root, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : 'text/css' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => srv.listen(0, r));
const port = srv.address().port;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 700, height: 760 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`http://localhost:${port}/`);
await page.keyboard.press('ArrowLeft');
await page.waitForTimeout(3000);
// Liveness: the loop must keep repainting (a frozen rAF loop draws once and stops).
// Sampled before pausing, so a legitimately paused frame is not a failure.
const hashCanvas = () => page.evaluate(() => {
  const c = document.querySelector('canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let h = 0;
  for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
  return h;
});
const live1 = await hashCanvas();
await page.waitForTimeout(1000);
const live2 = await hashCanvas();
const animating = live1 !== live2;
await page.keyboard.press('KeyP'); // pause -> overlay proves state machine alive
const blank = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return true;
  const g = c.getContext('2d');
  const d = g.getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 40 || d[i + 1] > 40 || d[i + 2] > 60) return false;
  return true;
});
// Scale contract: the logical drawing space stays 504x600 while the CSS box
// follows a grader-settable scale (`?scale=`), reported back on the DOM.
const scaleProbe = async (query) => {
  await page.goto(`http://localhost:${port}/${query}`);
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const c = document.querySelector('canvas');
    const cs = getComputedStyle(c);
    return {
      w: parseFloat(cs.width),
      h: parseFloat(cs.height),
      backing: c.width,
      reported: c.dataset.displayScale,
      logical: c.dataset.logicalSize,
    };
  });
};
const at118 = await scaleProbe('?scale=1.18');
const at1 = await scaleProbe('?scale=1');
const scaleOk =
  Math.abs(at118.w / 504 - 1.18) < 0.01 &&
  Math.abs(at118.h / 600 - 1.18) < 0.01 &&
  at118.backing > 504 &&
  at118.reported === '1.18' &&
  at118.logical === '504x600' &&
  Math.abs(at1.w - 504) < 0.5 &&
  Math.abs(at1.h - 600) < 0.5 &&
  at1.backing === 504;
await browser.close(); srv.close();
if (errors.length) { console.error(errors[0]); process.exit(1); }
if (blank) { console.error('canvas stayed blank'); process.exit(1); }
if (!animating) { console.error('canvas identical 1s apart — game loop is not animating'); process.exit(1); }
if (!scaleOk) { console.error('scale parameter not honoured: ' + JSON.stringify({ at118, at1 })); process.exit(1); }
EOF
  check "headless smoke test (runs 3s, no JS errors, canvas drawn)" 10 node "$SMOKE_MJS" "$WS"
  rm -f "$SMOKE_MJS"
else
  RESULTS+=("SKIP  playwright smoke test (10 pts left on table — install playwright to enable)")
fi

echo
for r in "${RESULTS[@]}"; do echo "$r"; done
echo
echo "SCORE: $SCORE / $TOTAL"
