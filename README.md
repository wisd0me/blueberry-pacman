# Blueberry Pac-Man

![Pac-Man consuming a blueberry, cycled](.github/assets/intro.gif)

A neon, blueberry-themed homage to the 1980 arcade classic, built with Vite + TypeScript +
HTML5 Canvas + WebAudio. Zero runtime dependencies, offline-first, and packaged for
Android via Capacitor.

This complete project — every line of code, art math, and documentation — was made
with **Qwen 3.8 Flash Next IQ-4XS running fully locally**. Zero bytes went to the
internet during its creation.

## The Game

Guide Pac-Man through a 28×31 maze, devouring every blueberry while four ghosts hunt
him down. Super blueberries turn the tables: the ghosts turn frightened and vulnerable,
and the hunt reverses. Clear the board and the cycle begins again — faster, meaner, and
with a new bonus treat waiting.

## Implemented Mechanics

### Grid movement & input feel
- Strict grid stepping that aims at the current tile center before crossing it, never
  snapping backwards (no zero-displacement jitter).
- **Classic-accurate Pac-Man cornering:** diagonal pre-center corner cutting inside a
  `~0.375 × TILE` window (matching the arcade's 3px-on-8px pre-turn), a forgiving
  post-center late-turn snap (`~0.32 × TILE`) for inputs pressed just past a junction,
  and a persistent direction buffer (~220 ms TTL) that survives blocked intermediate
  requests until the turn can execute.
- Ghosts stay strictly orthogonal — no corner cutting for them, as in the original.

### Ghost AI
- Four personalities (Blinky, Pinky, Inky, Clyde) with their classic targeting rules:
  direct chase, four-tiles-ahead ambush, Blinky-reflected flank, and the
  retreat-when-close scatterer.
- Scheduled scatter/chase waves with forced direction reversals on mode switches.
- Arcade Level-1 pacing on a shared reference clock: Pac-Man 0.80, roaming ghosts
  0.75, warp-tunnel ghosts a flat 0.40 (the escape lane), frightened 0.50.
- Dot-counter ghost-house release (Level 1: Pinky immediately, Inky at 30
  berries, Clyde at 60), a 4 s anti-stall fallback for players who never eat,
  and tighter since-respawn caps after a lost life.
- **Cruise Elroy:** Blinky accelerates as the board empties (arcade dot thresholds)
  and ignores scheduled reversals while enraged.
- Frightened mode with pseudo-random turns, a countdown (6 s, shortened to 5 s from
  level 5), and flashing warning over the final 2 s.
- Eaten ghosts become eyes-only racing back to the ghost house; combo scores of
  200 / 400 / 800 / 1600 for consecutive ghosts on one power pellet, served with a
  1.2 s hitstop freeze-frame and floating score popup.
- Wrap-around side tunnel (row 14) that slows the ghosts but not Pac-Man.

### Eating physics
- **Dot-eat micro-pauses** faithful to the arcade: 1/60 s freeze on a regular
  blueberry, 3/60 s on a super blueberry — throttling only Pac-Man's movement while
  ghosts keep moving at full speed, preserving the risk/reward of corridor sweeping.
- Frame-rate-independent sub-frame integration (identical pacing on 60/120/144 Hz).

### Bonus & scoring
- Classic level-based bonus progression: cherry → strawberry → orange → apple →
  melon → *elogo* (custom SVG Easter egg, 2000 pts) → bell → key, up to 5000 pts.
- Proportional dot-threshold spawns (29% and 70% of dots eaten, mirroring the
  arcade's 70/244 and 170/244), ~9.5 s lifetime, floating score popups and pickup
  chimes.
- Bottom-right level-history strip showing bonus icons for the last 7 levels.
- Extra life (`1UP`) awarded once per run at 10,000 points.
- Persistent high score via `localStorage`.

### Audio
- Procedural WebAudio throughout: siren drone, eat/pause ticks, ghost-hit, bonus
  pickup, and 1UP chimes — no audio files shipped.
- Mute preference persists across sessions; AudioContext unlocks on first gesture
  per autoplay policy.

### Presentation
- All sprites (berries, ghosts, fruit icons, wall textures) pre-rastered to offscreen
  canvases once and blitted per frame — zero per-frame gradients.
- Neon dark-blueberry aesthetic with a concrete-textured maze, crisp HiDPI
  (`devicePixelRatio`) rendering, and shrink-to-fit scaling for any window size.

### Mobile & Android
- Swipe controls with a deadzone and re-anchored touch origin, so corner chains
  work in a single continuous drag.
- On-screen PAUSE/MUTE buttons, auto-pause when backgrounded, safe-area-aware
  portrait layout.
- Capacitor Android project with relative asset paths — the APK runs fully offline.

## Controls

| Input | Action |
| --- | --- |
| Arrow keys / WASD | Move |
| P | Pause |
| M | Mute |
| Swipe on maze | Move (touch) |

## Development

```bash
npm install
npm run dev        # Vite dev server
npm run check      # tsc + headless verification gates + production build
```

The `benchmark/validate-*.mjs` gates bundle `src/` with esbuild and run the game
headlessly against a Proxy-stubbed canvas: motion/cornering, hitstop, scaling,
eat-pause timing, maze integrity, siren scheduling, bonus progression, classic
scoring, and touch input. Exit code is the verdict.

## Android build

```bash
npm run android:sync   # build web assets + cap sync
npm run android:apk    # ./gradlew assembleDebug
```

## Fonts

The only third-party resource in the project is the typeface
[Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) by Cody
"CodeMan38" Boisclair, used as the UI font (bundled at
`public/fonts/blueberry-ui.otf`). It is licensed under the **SIL Open Font
License, Version 1.1**. No CDN, no network fetches — it ships with the build.

## License

Blueberry Pac-Man is licensed under the **GNU Affero General Public License v3.0**
— see [LICENSE](LICENSE).

The Press Start 2P font is covered separately by the SIL Open Font License 1.1.
