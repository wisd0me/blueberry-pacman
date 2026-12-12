# Blueberry Pac-Man — Project Rules

## Stack & Layout
- Vite + TypeScript + HTML5 Canvas + WebAudio (zero external runtime dependencies, offline-first for Capacitor Android with `base: './'`).
- `src/entities.ts` — grid movement (`nextCenter`, `moveAlongGrid`), `stepPacman`, `stepGhost`.
- `src/game.ts` — game loop, level progression, dot/energizer/fruit triggers, hitstop timers, HUD state.
- `public/pix/`, `public/fonts/` — static assets; always reference via `${import.meta.env.BASE_URL}pix/...` (never hardcoded `/` root paths).

## Gameplay & Physics Invariants (Do Not Break)
- **Grid stepping:** `nextCenter` aims at current tile center before crossing it and next tile center once past; never snap backwards on normal forward movement (prevents zero-displacement jitter).
- **Asymmetric cornering:** Pac-Man uses diagonal pre-center cornering (`~0.375 * TILE`), post-center late-turn snap (`~0.32 * TILE`, triggered only on valid perpendicular `nextDir` change), and persistent `nextDir` buffer. Ghosts (`stepGhost`) must stay strictly orthogonal with no corner cutting.
- **Eat micro-pauses:** Dot (`1/60s`) and energizer (`3/60s`) pauses throttle only Pac-Man's `moveDt`; ghost movement and timers run unthrottled on full `dt`.
- **Rendering:** sprites are pre-rastered to offscreen canvases once (berries, energizers, wall cache) and blitted per frame — never build gradients per frame. UI text uses the `UI_FONT` chain (BlueberryUI + cross-platform sans-mono fallbacks); `@font-face src` must stay url()-only, platform fallbacks belong in the font-family chain.

## Constant Gotchas
- Never hardcode tile/canvas pixel sizes in notes, gates or comments — read them from the code that defines them: `TILE` (types.ts — it is NOT the 24 some stale note once claimed), `HUD_H` + `BAND_H` (renderer.ts), and the derived logical canvas height `LOGICAL_H` (scale.ts). Gates should compute expectations from these exports.
- Spawn tile is (col 12, row 26): left/down open, up/right are walls.
- Gates bundle `src/` with esbuild headless: NO module-scope `new Image()`, and `import.meta.env` must be optional-chained (`import.meta.env?.BASE_URL`). Gates call `startGame()` explicitly — the constructor waits for a gesture.
- `localStorage` keys: `blueberry-pacman-high-score`, `blueberry-pacman-muted`.

## Verification
- After edits, run with timeout:
  `timeout 30s npx tsc --noEmit && timeout 30s npm run build`
- Full green bar: `npm run check` — tsc + headless gates (`benchmark/validate-*.mjs`) + vite build. New behaviour ships with a check in the matching gate (exit code = verdict, Proxy-stubbed canvas).
