import { AudioEngine } from './audio.ts';
import { Game } from './game.ts';
import { fitCanvas } from './scale.ts';

/**
 * The UI typeface ships with the build (no CDN): Vite serves it from
 * public/fonts/. It is registered from JS instead of a CSS @font-face so the
 * URL can carry import.meta.env.BASE_URL — under Capacitor's file:// packaging
 * (base: './') a root-absolute url would miss the bundle entirely. A failed
 * load is silent: every canvas font string lists the fallback stack.
 */
function registerUiFont(): Promise<unknown> {
  if (typeof FontFace === 'undefined') return Promise.resolve();
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  const face = new FontFace('BlueberryUI', `url("${base}fonts/blueberry-ui.otf")`);
  return face.load().then(
    (loaded) => document.fonts.add(loaded),
    () => undefined,
  );
}

function main(): void {
  // Register + warm the face so the first drawn frames already use it; canvas
  // strings list the sans-mono stack behind it.
  void registerUiFont().then(() =>
    Promise.allSettled([
      document.fonts.load('bold 11px BlueberryUI'),
      document.fonts.load('bold 13px BlueberryUI'),
      document.fonts.load('13px BlueberryUI'),
      document.fonts.load('bold 34px BlueberryUI'),
    ]),
  );

  const canvas = document.getElementById('game') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Canvas #game not found');

  const ctx = canvas.getContext('2d');
  if (ctx) fitCanvas(canvas, ctx);

  const muteBtn = document.getElementById('mute-btn') as HTMLButtonElement | null;
  const playAgainBtn = document.getElementById('play-again-btn') as HTMLButtonElement | null;

  const audio = new AudioEngine();
  const game = new Game(canvas, audio, {
    onStateChange: (state) => {
      if (playAgainBtn) {
        playAgainBtn.hidden = !(state === 'gameOver' || state === 'glitch');
      }
    },
    onMuteChange: (muted) => {
      if (muteBtn) muteBtn.textContent = muted ? 'UNMUTE' : 'MUTE';
    },
  });
  // The engine may boot muted (persisted preference) — reflect that on the
  // button now; no toggle event fires for an initial state.
  if (muteBtn && audio.isMuted) muteBtn.textContent = 'UNMUTE';

  const unlock = (): void => {
    audio.unlock();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  muteBtn?.addEventListener('click', () => game.toggleMute());
  const pauseBtn = document.getElementById('pause-btn') as HTMLButtonElement | null;
  pauseBtn?.addEventListener('click', () => {
    audio.unlock();
    game.togglePause();
    pauseBtn.textContent = game.debugSnapshot().state === 'paused' ? 'RESUME' : 'PAUSE';
  });
  playAgainBtn?.addEventListener('click', () => {
    audio.unlock();
    game.requestRestart();
  });

  let last = performance.now();
  const loop = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    game.frame(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  // Window resizes and browser zoom (which changes devicePixelRatio) re-fit the
  // canvas; assigning canvas.width resets the context, so the transform is
  // re-applied by fitCanvas itself.
  window.addEventListener('resize', () => {
    if (ctx) fitCanvas(canvas, ctx);
  });
}

main();
