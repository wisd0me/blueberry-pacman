// made by wisd0me 2026

/**
 * Mute survives reloads: "I don't want sound" is a player preference, not a
 * per-session accident. The autoplay policy still gates the AudioContext
 * itself — a restored-muted engine simply never makes sound once unlocked,
 * and the HUD button boots pre-labelled UNMUTE (main.ts syncs it).
 * Storage access is wrapped: private-mode browsers throw on touch.
 */
const MUTE_KEY = 'blueberry-pacman-muted';

function loadPersistedMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function persistMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    /* storage unavailable — the toggle still works for this session */
  }
}

/** Looping-siren output level (post-master). Half the original 0.05 — the
 * old value was ear-wormy-loud over long chases. */
const SIREN_GAIN = 0.025;

/**
 * Procedural Web Audio API synthesizer. Zero assets.
 * All sounds are generated with oscillators + gain envelopes.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted: boolean = loadPersistedMuted();

  // Siren state
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenLfo: OscillatorNode | null = null;
  private sirenLfoGain: GainNode | null = null;

  /** Must be called from a user gesture to satisfy autoplay policies. */
  unlock(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.35;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    persistMuted(this.muted);
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.35, this.ctx.currentTime, 0.02);
    }
    return this.muted;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** True while the looping siren is sounding (used to re-arm it after audio unlock). */
  get sirenActive(): boolean {
    return this.sirenOsc !== null;
  }

  private blip(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    volume: number,
    startDelay: number = 0,
  ): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + startDelay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), t0 + duration);
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  /** Quick high "chomp" for a normal blueberry. */
  eatBlueberry(): void {
    this.blip('square', 620, 1040, 0.07, 0.16);
  }

  /** Descending warble for a super-blueberry. */
  eatSuper(): void {
    this.blip('triangle', 880, 220, 0.28, 0.3);
    this.blip('square', 440, 110, 0.28, 0.12, 0.02);
  }

  /** Rising arpeggio when a frightened ghost is eaten. */
  eatGhost(): void {
    this.blip('square', 300, 600, 0.09, 0.22, 0);
    this.blip('square', 600, 1200, 0.09, 0.22, 0.09);
    this.blip('square', 1200, 2400, 0.12, 0.22, 0.18);
  }

  /** Descending minor cadence on death. */
  death(): void {
    const notes = [740, 620, 520, 440, 370, 311, 262, 220];
    notes.forEach((f, i) => this.blip('sawtooth', f, f * 0.97, 0.14, 0.2, i * 0.11));
    this.blip('triangle', 160, 60, 0.6, 0.25, notes.length * 0.11);
  }

  /** Sad descending tune on game over. */
  gameOver(): void {
    const notes = [523, 494, 440, 392, 349, 311, 262];
    notes.forEach((f, i) => this.blip('triangle', f, f, 0.22, 0.24, i * 0.2));
    this.blip('sawtooth', 130, 65, 0.9, 0.2, notes.length * 0.2);
  }

  /** Happy fanfare on level complete. */
  levelComplete(): void {
    const notes = [523, 659, 784, 1047, 784, 1047, 1319];
    notes.forEach((f, i) => this.blip('square', f, f, 0.16, 0.18, i * 0.13));
  }

  /**
   * Procedural intermission tunes — the arcade scored its cutscenes (the
   * "coffee break" tradition); ours are original blip riffs, one per scene.
   * Returns the riff length in seconds so the game can loop it for the
   * scene's duration; the last riff only starts if it still fits.
   */
  intermission(name: 'faceoff' | 'galagon' | 'chaser'): number {
    if (name === 'faceoff') {
      // Tip-toeing riff that ends on a startled leap (Blinky clocks Pac).
      const notes = [330, 330, 294, 330, 440, 330, 294, 330, 494, 587, 659, 880];
      notes.forEach((f, i) =>
        this.blip('square', f, f, i >= notes.length - 3 ? 0.16 : 0.07, 0.15, i * 0.09),
      );
      return 1.2;
    }
    if (name === 'galagon') {
      // Incoming-formation swoop: detuned layers answering each other.
      const notes = [1047, 880, 784, 659, 587, 494, 392, 330];
      notes.forEach((f, i) => {
        this.blip('triangle', f, f * 0.98, 0.1, 0.16, i * 0.08);
        this.blip('square', f / 2, f / 2, 0.1, 0.09, i * 0.08 + 0.04);
      });
      return 0.8;
    }
    // Full-throttle chase: machine-gun ascending steps.
    for (let i = 0; i < 10; i++) {
      this.blip('square', 220 + i * 90, 260 + i * 90, 0.05, 0.14, i * 0.06);
    }
    return 0.65;
  }

  /** Bright double-rise when a maze bonus item is collected. */
  bonusPickup(): void {
    this.blip('square', 523, 1046, 0.12, 0.2, 0);
    this.blip('square', 784, 1568, 0.16, 0.18, 0.1);
  }

  /** Two confident taps for the 10k extra life. */
  extraLife(): void {
    this.blip('triangle', 880, 880, 0.09, 0.25, 0);
    this.blip('triangle', 1318, 1318, 0.14, 0.25, 0.1);
  }

  /** Start the looping background siren. intensity 0..1 raises pitch. */
  startSiren(intensity: number = 0.4): void {
    if (!this.ctx || !this.master) return;
    this.stopSiren();
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();

    osc.type = 'sawtooth';
    const base = 180 + intensity * 260;
    osc.frequency.value = base;

    lfo.type = 'sine';
    lfo.frequency.value = 5.5 + intensity * 6;
    lfoGain.gain.value = 40 + intensity * 60;

    gain.gain.value = SIREN_GAIN;

    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    osc.connect(gain);
    gain.connect(this.master);

    osc.start();
    lfo.start();

    this.sirenOsc = osc;
    this.sirenGain = gain;
    this.sirenLfo = lfo;
    this.sirenLfoGain = lfoGain;
  }

  setSirenIntensity(intensity: number): void {
    if (!this.ctx || !this.sirenOsc || !this.sirenLfo) return;
    const base = 180 + intensity * 260;
    this.sirenOsc.frequency.setTargetAtTime(base, this.ctx.currentTime, 0.3);
    this.sirenLfo.frequency.setTargetAtTime(5.5 + intensity * 6, this.ctx.currentTime, 0.3);
  }

  stopSiren(): void {
    for (const node of [this.sirenOsc, this.sirenLfo]) {
      if (node) {
        try {
          node.stop();
        } catch {
          /* already stopped */
        }
        node.disconnect();
      }
    }
    if (this.sirenGain) this.sirenGain.disconnect();
    if (this.sirenLfoGain) this.sirenLfoGain.disconnect();
    this.sirenOsc = null;
    this.sirenGain = null;
    this.sirenLfo = null;
    this.sirenLfoGain = null;
  }
}
