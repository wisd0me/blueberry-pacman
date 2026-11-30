Create a complete, playable Pac-Man clone named "Blueberry Pac-Man" in the current directory using TypeScript, Vite, HTML5 Canvas 2D, and procedural Web Audio API (no external image or audio files).

Project structure (`src/`):
- `types.ts`, `maze.ts` (valid 28x31 grid with walls, blueberries, super-blueberries, wrap-around tunnel, and ghost house)
- `audio.ts` (procedural Web Audio API synthesizer: eat blueberry, super-blueberry, siren, eat ghost, game over, Mute toggle, AudioContext unlock on first interaction)
- `entities.ts` (smooth delta-time movement, input turn buffering before intersections) and `ghostAI.ts` (Blinky direct chase, Pinky 4 tiles ahead, Inky vector flank with Blinky, Clyde scatter within 8 tiles, timed Scatter/Chase waves, Frightened mode with blinking, eaten eyes returning to house)
- `renderer.ts` (glossy blueberries with highlight and tiny green leaf, pulsing super-blueberries, purple blueberry juice splash particles on eat, animated Pac-Man and ghosts), `game.ts`, and `main.ts`

Requirements:
- Strict English-only UI: title "BLUEBERRY PAC-MAN", HUD (`SCORE`, `HIGH SCORE` persisted in localStorage, `LIVES`, `LEVEL`), states (`READY!`, `PAUSED`, `GAME OVER`, `YOU WIN`), buttons (`MUTE` / `UNMUTE`, `PLAY AGAIN`), and keyboard control hints.
- Follow the global `AGENTS.md` turn-by-turn workflow, then run `npm install && npx tsc --noEmit && npm run build` via `bash` and fix any errors until the build succeeds cleanly.
