# Blueberry Pac-Man — Build Prompt for LLM Agents (v2)

You are an autonomous coding agent. Build a complete, playable Pac-Man clone named **"Blueberry Pac-Man"** in the current directory. Zero external assets: all graphics are drawn procedurally on HTML5 Canvas 2D, all audio is synthesized with the Web Audio API.

## Tech Stack (non-negotiable)
- TypeScript (strict mode, `noUnusedLocals`, `noUnusedParameters`) + Vite
- HTML5 Canvas 2D for all rendering — no images, no spritesheets
- Web Audio API oscillators/noise for all sound — no audio files
- No runtime dependencies beyond Vite/TypeScript. No game frameworks.
- Import between source files with explicit `.ts` extensions (Vite style). This REQUIRES `"allowImportingTsExtensions": true` in `tsconfig.json` alongside `"moduleResolution": "bundler"` and `"noEmit": true`.

## Execution Protocol (MUST follow)
1. Do NOT write all files in one turn. Work in batches of 2–3 files per turn.
2. Follow the turn plan. Run the build only after all source files exist.
3. Every turn follows the Step Protocol below. The protocol, not your imagination, decides what happens next.

### Step Protocol — files are memory, scripts are oracles, thinking is only for picking the next action
You are a state machine over the turn plan. At the start of each turn, determine the current step by looking at which files already exist (`ls src/`), NOT by recalling the conversation. Then do exactly one step and stop.

- **S1 scaffold** → `package.json`, `tsconfig.json`, `index.html`, `src/types.ts`
- **S2 world** → `src/maze.ts`, `src/audio.ts` → then run the Maze Validation script (see below). Gate: script output must PASS before S3. Do not re-verify the maze by any other means, ever.
- **S3 motion** → `src/entities.ts`, `src/ghostAI.ts` → then run the Motion Validation script (see below). Gate: script output must PASS before S4. Do not re-verify movement by any other means (never by playing it in a browser, never by tracing the math in your head).
- **S4 presentation** → `src/renderer.ts`, `src/game.ts`, `src/main.ts`
- **S5 verify** → `npm install && npx tsc --noEmit && npm run build`; fix errors with targeted `edit` calls; loop S5 until clean, then summarize in ≤ 15 lines and STOP.

Each step's outputs are the ONLY context the next step needs. When you need to know an interface from a previous step, `grep`/`read` the file's exports — that is cheaper and more correct than reconstructing it from memory or re-deriving it in thinking.

### Thinking Budget (anti-thrashing rules)
Thinking blocks are capped at **~80 words per turn** (S5 fixes: ~40). Inside thinking you may ONLY write:
1. Which step you are in and which 2–3 files you are writing next.
2. At most a few one-line notes about which exported names the new files must match (copied from a `grep`, not from memory).

Inside thinking you MUST NOT:
- Draft, sketch, or mentally "preview" any source code, interface, or config — write it directly in the `write`/`edit` tool call. The tool call IS the draft.
- Write or count ASCII maze rows, tile coordinates, or distances. The validation script is the only maze authority.
- Simulate the game loop, collision math, or ghost paths "in your head". tsc and the runtime are the oracles; reasoning about dynamic behavior is wasted tokens.
- Re-plan, restate the task, re-list requirements, or debate architecture. All decisions are already frozen in this document — treat them as given; if one turns out impossible, note it in one line and pick the minimal deviation.
- Repeat information already present in tool output. Never quote a file back that you just read.

### Token Discipline (output side)
- Between turns, output at most one line: `S2 done: maze.ts, audio.ts — validator PASS`. No summaries until S5.
- Never re-emit a full file to "show your work"; the user sees the diff.
- Fix build errors with minimal `edit` calls (oldText = the failing line ±1), never by rewriting whole files.
- Batch independent tool calls (e.g., two `write`s) into one block.

### Turn plan
| Turn | Files |
|------|-------|
| 1 | `package.json`, `tsconfig.json`, `index.html`, `src/types.ts` |
| 2 | `src/maze.ts`, `src/audio.ts` |
| 3 | `src/entities.ts`, `src/ghostAI.ts` + motion validator run |
| 4 | `src/renderer.ts`, `src/game.ts`, `src/main.ts` |
| 5 | `npm install && npx tsc --noEmit && npm run build` — fix all errors until clean |

## Fixed Geometry & Constants (put in `src/types.ts`)
- `TILE = 18`, `COLS = 28`, `ROWS = 31`
- Canvas: **504 × 600** px. Top **42 px** is the HUD band; the maze occupies `y = 42 … 600`. Renderer does `ctx.translate(0, 42)` before drawing the maze. Export `HUD_H = 42` from `renderer.ts`.
- Tile chars: `#` wall, `.` blueberry (10 pts), `o` super-blueberry (50 pts), `-` ghost-house gate, `T` tunnel, ` ` (space) empty walkable floor.
- Entity positions are pixel centers of the entity; tile center of `(c, r)` is `(c*18+9, r*18+9)`.
- Directions are string literals `'up' | 'down' | 'left' | 'right' | 'none'` with a `DIR_VECTORS` lookup and `OPPOSITE` map. Include `wrapCol(c)` for tunnel wrapping and `pixelToCol/pixelToRow`.
- Game states: `'ready' | 'playing' | 'paused' | 'dying' | 'levelComplete' | 'gameOver' | 'win'`.
- Ghost modes: `'house' | 'leaving' | 'scatter' | 'chase' | 'frightened' | 'eaten'`.

## Maze Spec (`src/maze.ts`)
Classic-Pac-Man-like symmetric 28×31 layout. Hard requirements:
- Every one of the 31 layout strings is EXACTLY 28 characters. Double-check by script, not by eye.
- Ghost house: interior rows 13–16, cols 11–16 (spaces); solid wall rows 12 and 17 across cols 10–17 EXCEPT the gate `-` at **(13,12) and (14,12)**; side walls at cols 10 and 17.
- Blinky spawns OUTSIDE at tile (13, 11). Pinky/Inky/Clyde spawn inside at (13,15), (11,15), (15,15).
- Tunnel on row 14: `T` at col 0 and col 27; horizontal corridor is walkable and walled off vertically. Horizontal wrap: leaving the left edge re-enters at the right edge (wrap pixel x past ±half-tile margins, not just tile cols).
- 4 super-blueberries at the classic corner positions; ~240 normal blueberries; no pellets inside the ghost house or in the tunnel.
- The `Maze` class owns a MUTABLE copy of the grid (`eatPellet(col,row)` returns `'normal' | 'super' | null`, `remaining` counter, `reset()`, `tileAt`, `isWalkable`, `isWalkableForGhost`).
- Spaces OUTSIDE the maze border (the decorative void around the border blocks) are unreachable dead space — that is fine and expected; the validator below will list them.

### Maze Validation (run this after writing `maze.ts`, before proceeding)
```bash
node -e "
const src = require('fs').readFileSync('src/maze.ts','utf8');
const rows = [...src.matchAll(/^  '(.*)',$/gm)].map(m=>m[1]);
console.log('rows:', rows.length, 'widths ok:', rows.every(r=>r.length===28));
let n=0,s=0; for(const r of rows) for(const c of r){ if(c==='.')n++; if(c==='o')s++; }
console.log('pellets:', n, 'supers:', s);
const grid = rows.map(r=>[...r]); const seen=new Set(); const q=[[12,26]];
const walk=(c,rw)=>{const t=grid[rw]?.[c]; return t!==undefined && t!=='#' && t!=='-';};
while(q.length){const [c,rw]=q.pop(); const k=c+','+rw; if(seen.has(k))continue; seen.add(k);
 for(const [dx,dy] of [[0,-1],[0,1],[-1,0],[1,0]]){let nc=c+dx,nr=rw+dy; if(nr<0||nr>=31)continue; if(nc<0)nc=27; if(nc>27)nc=0;
  if(walk(nc,nr)&&!seen.has(nc+','+nr)) q.push([nc,nr]);}}
let bp=0; for(let r=0;r<31;r++)for(let c=0;c<28;c++) if((grid[r][c]==='.'||grid[r][c]==='o')&&!seen.has(c+','+r)) bp++;
console.log('unreachable pellets:', bp);
"
```
PASS criteria: `rows: 31`, `widths ok: true`, ~240 pellets / 4 supers, `unreachable pellets: 0`. If it fails, FIX THE LAYOUT and rerun — do not continue with a broken maze.

## Movement Model (`src/entities.ts`) — the part most agents get wrong
- All speeds are **pixels/second**; multiply by clamped `dt` (clamp `dt` to ≤ 50 ms in the rAF loop).
- Center-to-center movement: an entity travels from one tile center to the next and may only change direction while exactly at a tile center (snap to center on arrival). Each frame: move toward the next center along `dir`; on arrival, attempt turn; else continue forward; if the tile ahead is a wall, stop at the center (`dir='none'`).
- Pac-Man input buffering: a queue of up to 2 directions pushed on keydown. At every tile center, scan the queue in order and apply the FIRST direction that is walkable (remove it); stale entries simply expire when a newer one fires or the queue overflows oldest-first. This is what makes pre-turning feel right.
- Ghosts use the same stepping loop but receive a `decide(col,row) => Direction` callback invoked at each center.
- Wrap x past `-TILE/2` / `COLS*TILE + TILE/2` by adding/subtracting `COLS*TILE + TILE`.
- `canGo(maze,col,row,dir,canPassGate)`: gate tiles passable only when `canPassGate` (eaten ghosts returning home, and the leaving sequence).

## Ghost AI (`src/ghostAI.ts`)
- Wave schedule (seconds): scatter 7, chase 20, scatter 7, chase 20, scatter 5, chase 20, scatter 5, chase ∞. Frightened timer PAUSES the wave timer (classic behavior). On a scatter↔chase switch, set `reversePending` on all active ghosts.
- Target tiles: Blinky = Pac-Man's tile; Pinky = 4 tiles ahead of Pac-Man's facing; Inky = take tile 2 ahead of Pac, vector from Blinky to it, double it; Clyde = Pac's tile if >8 tiles away, else scatter corner. Scatter corners: Blinky (25,0), Pinky (2,0), Inky (27,30), Clyde (0,30).
- Direction choice at centers: candidate dirs in tie-break priority `up, left, down, right`; exclude the reverse of current direction unless it is the only option; pick the one minimizing squared distance to target.
- Frightened: random non-reverse direction. Eaten: eyes head back to (13,15) with gate access at high speed (~240 px/s); on arrival switch to `leaving`.
- House release timers: Blinky 0 s (starts out), Pinky 1 s, Inky 4 s, Clyde 7 s, minus `0.6 * (level-1)` floor 0. While in house, bob vertically ±3 px. `leaving` is a scripted pixel-space path: slide to x of col 13, then straight up through the gate to row 11, then adopt the current global mode and a random left/right heading.
- Speeds: ghosts `min(104, 84 + level*3)`, frightened 62, eaten 240. Pac-Man `96 + min(level-1,4)*4`.

## Motion Validation (run this after writing `entities.ts` + `ghostAI.ts`, before proceeding)
```bash
node benchmark/validate-motion.mjs
```
It bundles `src/*.ts` with esbuild (uses `node_modules/.bin/esbuild` if present, otherwise `npx -y esbuild`) and drives the real `stepPacman` / `stepGhost` / `GhostAI` headless for ~60 simulated seconds. PASS = the last line is `MOTION VALIDATION PASS` and the exit code is 0.

It checks the invariants that `tsc` cannot see and that a static read of the code always seems to satisfy:
1. **Net travel** — every frame advances ~`speed × dt` px. This is the check for the classic freeze: computing the distance to the *current* tile center with a signed projection goes negative the moment the entity passes the center, and the code then snaps it backwards forever (net 0 px/frame, Pac-Man vibrates at spawn).
2. **Turns drive** — a queued direction applied at a center actually moves the entity on the new axis.
3. **Wall stop** — the entity halts exactly on the last open center, never inside a wall, and `dir='none'`.
4. **Restart** — a fresh keypress at a dead-end wall resumes motion (pitfall 5).
5. **Tunnel** — pixel x wraps and the entity stays on the tunnel row.
6. **Soak** — 4 ghosts + AI for 3600 frames: zero stalled ghost frames, no ghost inside a wall or through the gate while hunting, and Pac-Man eats > 20 blueberries.

If any check fails, fix `entities.ts` / `ghostAI.ts` and rerun. A build that compiles but scores 0 points is still a failure — this gate is worth more than the whole renderer.

## Display Scale (`src/scale.ts`)
```bash
node benchmark/validate-scale.mjs
```
The game is drawn ~18% larger than its grid, and that must stay a pure rendering concern:
- `TILE`, every `px/s` speed, the maze grid and `moveAlongGrid`'s tile-centre snapping live in the **logical** 504×600 space (`LOGICAL_W`, `LOGICAL_H`) and must never learn that scaling exists.
- `fitCanvas()` sizes the CSS box + backing store and applies `ctx.setTransform(backing / logical, …)`; the numbers are derived from the *rounded* backing size so one logical pixel maps to an exact device-pixel boundary (crisp at any scale, on HiDPI, and under browser zoom — `main.ts` re-fits on `resize`, and assigning `canvas.width` resets the context, which is why the transform is re-applied inside `fitCanvas`).
- Default `DEFAULT_DISPLAY_SCALE = 1.18`; with no explicit scale it also shrinks to fit a small window instead of clipping.
- **Grader-settable, no code changes needed**: `?scale=1.18` (highest priority) → localStorage `blueberry-pacman.scale` → `data-scale` on the canvas. An explicit scale is honoured exactly (no viewport clamping), so `?scale=1` gives a pixel-exact 504×600 box. The value in effect is readable off the DOM: `canvas.dataset.displayScale`, `canvas.dataset.logicalSize` (`"504x600"`).
- DOM chrome (buttons, hints) scales with the `--ui-scale` custom property, kept in sync by `fitCanvas()`.

## Audio (`src/audio.ts`)
- `AudioEngine` class with LAZY `AudioContext` creation + `unlock()` called on first `pointerdown`/`keydown` (autoplay policy!). Master gain node; `toggleMute()` returns the new muted state so the UI label can sync (`MUTE` / `UNMUTE`).
- Procedural sounds: blueberry eat (short square blip alternating pitch), super-blueberry (rising sweep), eat-ghost (descending zap), death (falling sawtooth), game over, win fanfare. Siren: looping detuned sawtooth + LFO through a lowpass; `startSiren(intensity)`, `setSirenIntensity(0..1)` (rises as pellets are eaten), `stopSiren()`.

## Renderer (`src/renderer.ts`)
- One entry point `drawFrame(ctx, FrameData)`; `FrameData` carries maze, time, pac, ghosts, particles, popups, HUD numbers, state, fright flags, death progress, level-flash flag.
- Blueberries: radial-gradient berry (light lavender core → deep indigo rim), tiny white specular dot, tiny green leaf ellipse on top. Supers pulse (radius 5 ± 1.4 by `sin(time)`), with glow.
- Pac-Man: periwinkle/blueberry-themed gradient disc with gloss highlight (no eye — a clean wedge silhouette reads better at this size), mouth wedge animated by oscillating angle; death animation = mouth opens to full circle while shrinking/fading.
- Ghosts: dome + 3-hump animated wavy skirt, per-name colors (red/pink/cyan/orange), eyes with pupils offset toward travel direction; frightened = blue body (flashing white in the last ~2 s of the timer) with dot eyes + zigzag mouth; eaten = eyes only.
- Maze walls: per wall tile, stroke only the edges that border non-wall tiles, indigo stroke with `shadowBlur` neon glow. Gate drawn as a pink horizontal line. Level-complete: flash walls white.
- Particles: purple "blueberry juice" splash (6–14 dots, gravity, ~0.5 s fade) on every pellet/ghost eaten. Score popups (200/400/800/1600) float up and fade.
- HUD (top 42 px): `SCORE`, `HIGH SCORE` (localStorage), `LEVEL`, title `BLUEBERRY PAC-MAN`, remaining lives as mini pac icons. Overlays: `READY!`, `PAUSED`, `GAME OVER`, `YOU WIN` in glow text, centered on the maze.

## Game (`src/game.ts`) + Entry (`src/main.ts`)
- `Game` class owns the state machine: `ready` (2 s) → `playing` → on death `dying` (1.6 s anim) → reposition or `gameOver`; all pellets eaten → `levelComplete` (2.2 s wall flash) → next level, `win` after level 8. 3 lives.
- Scoring: blueberry 10, super 50, ghost 200 → 400 → 800 → 1600 combo (resets per frightened period). High score persisted to `localStorage` (guard with try/catch).
- Collision: circle overlap ~0.72 × TILE. Frightened ghost → eaten; `house`/`leaving`/`eaten` ghosts are non-lethal and non-collidable.
- Input: Arrows/WASD, `P` pause (stop/restart siren), `M` mute, `Enter`/`Space` restart on `gameOver`/`win`. `Game` exposes `requestRestart()` and `toggleMute()` for buttons.
- `main.ts`: get canvas + `getContext('2d')`, instantiate `AudioEngine` + `Game`, rAF loop with `dt = min(0.05, (now-last)/1000)`, unlock audio on first interaction, wire buttons.

## DOM Contract (`index.html` — keep ids and behavior EXACT)
- `<canvas id="game" width="504" height="600">` — these attributes are the **logical** drawing size and stay exactly as written; `src/scale.ts` enlarges the CSS box and backing store at runtime (see Display Scale).
- `<button id="mute-btn">MUTE</button>` — label swapped by JS to `UNMUTE`.
- `<button id="play-again-btn" hidden>PLAY AGAIN</button>` — visibility toggled via the **`hidden` property** (`btn.hidden = !(state==='gameOver'||state==='win')`), NOT a CSS class. If you use a class instead, define the CSS for it; mismatch between HTML and JS toggling is a classic bug.
- Hints line: `ARROWS / WASD TO MOVE • P TO PAUSE • M TO MUTE`. All UI text strictly English. Dark indigo theme, monospace font, centered layout.
- `package.json` scripts: `dev: vite`, `build: tsc --noEmit && vite build`, `preview: vite preview`.

## Known Pitfalls Checklist (all of these have bitten before)
1. `allowImportingTsExtensions` missing → 16 build errors.
2. Maze rows of length 27/29 → off-by-one wall artifacts. Validate with the script.
3. `noUnusedLocals` — don't import constants you don't use (e.g. `TUNNEL_ROW`); unused *exports* are fine.
4. `AudioContext` must not be constructed before a user gesture in some browsers — construct lazily inside `unlock()`/first sound call.
5. Turning away from a wall: with `dir='none'`, the step loop must still check the buffered input at the tile center, or Pac-Man freezes.
6. Tunnel wrap must wrap pixel x, and `pixelToCol` must tolerate out-of-range x (clamp/wrap before indexing).
7. Frightened ghosts must NOT be re-randomized every frame — only choose at tile centers.
8. Eaten ghosts must ignore the no-reverse rule and gate restrictions.
9. Pause must stop the siren; death, level complete, and game over must too.
10. The `hidden` attribute vs CSS-class mismatch on PLAY AGAIN (see DOM contract).

## Grading Interface (machine-checked — EXACT names, an automated grader imports these)
`src/maze.ts` MUST export:
- `const MAZE_LAYOUT: string[]` — the pristine 31×28 layout rows (immutable template; the mutable grid lives inside `Maze`). The grader flood-fills THIS export.
- `class Maze` with `tileAt(col: number, row: number): Tile`, `remaining: number`, `reset(): void`, `eatPellet(col: number, row: number): 'normal' | 'super' | null`.

`src/types.ts` MUST export: `TILE`, `COLS`, `ROWS`, `enum Tile` (or const-object with members `Wall`, `Blueberry`, `SuperBlueberry`, `Gate`, `Empty`).

Deviating from these names = automatic loss of grading points even if the game works.

## Definition of Done
- `npm install && npx tsc --noEmit && npm run build` exits with ZERO errors.
- Maze validator passes (31 rows × 28 chars, 0 unreachable pellets).
- Motion validator passes (`node benchmark/validate-motion.mjs` → `MOTION VALIDATION PASS`).
- Scale validator passes (`node benchmark/validate-scale.mjs` — logical 504×600 preserved, 1.18 default, `?scale=` honoured).
- Then write a short summary of what was built and STOP. Do not start extra features.
