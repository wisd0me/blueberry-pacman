import { AudioEngine } from './audio.ts';
import { Game } from './game.ts';

function main(): void {
  const canvas = document.getElementById('game') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Canvas #game not found');

  const muteBtn = document.getElementById('mute-btn') as HTMLButtonElement | null;
  const playAgainBtn = document.getElementById('play-again-btn') as HTMLButtonElement | null;

  const audio = new AudioEngine();
  const game = new Game(canvas, audio, {
    onStateChange: (state) => {
      if (playAgainBtn) {
        playAgainBtn.hidden = !(state === 'gameOver' || state === 'win');
      }
    },
    onMuteChange: (muted) => {
      if (muteBtn) muteBtn.textContent = muted ? 'UNMUTE' : 'MUTE';
    },
  });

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
}

main();
