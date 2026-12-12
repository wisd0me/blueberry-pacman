import { AudioEngine } from './audio.ts';
import { Game } from './game.ts';
import { fitCanvas } from './scale.ts';

function main(): void {
  // Warm the @font-face declared in index.html so the first drawn frames use
  // it already; canvas strings list the sans-mono stack behind it.
  void Promise.allSettled([
    document.fonts.load('bold 11px BlueberryUI'),
    document.fonts.load('bold 13px BlueberryUI'),
    document.fonts.load('13px BlueberryUI'),
    document.fonts.load('bold 34px BlueberryUI'),
  ]);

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
