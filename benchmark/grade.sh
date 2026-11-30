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
await page.keyboard.press('KeyP'); // pause -> overlay proves state machine alive
const blank = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return true;
  const g = c.getContext('2d');
  const d = g.getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 40 || d[i + 1] > 40 || d[i + 2] > 60) return false;
  return true;
});
await browser.close(); srv.close();
if (errors.length) { console.error(errors[0]); process.exit(1); }
if (blank) { console.error('canvas stayed blank'); process.exit(1); }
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
