// made by wisd0me 2026

import {
  COLS,
  ROWS,
  Direction,
  GameState,
  Ghost,
  GhostName,
  Pacman,
  Particle,
  SCORE_POPUP_LIFE,
  ScorePopup,
  SPEED_SCALE,
  TILE,
  GHOST_EAT_FREEZE_DURATION,
  DOT_EAT_FREEZE_DURATION,
  ENERGIZER_EAT_FREEZE_DURATION,
  pixelToCol,
  pixelToRow,
} from './types.ts';
import { Maze, GHOST_HOUSE, TUNNEL_ROW } from './maze.ts';
import { AudioEngine } from './audio.ts';
import { GhostAI, elroy1Dots, elroySpeedBonus, GHOST_SPEED_BASE, GHOST_SPEED_MAX, ELROY_SPEED_MAX } from './ghostAI.ts';
import {
  canGo,
  createGhost,
  createPacman,
  entitiesCollide,
  queueInput,
  stepGhost,
  stepPacman,
  animateMouth,
} from './entities.ts';
import { drawFrame } from './renderer.ts';
import {
  ActiveBonus,
  BONUS_LIFE_MAX,
  BONUS_LIFE_MIN,
  BONUS_TILE,
  ONE_UP_SCORE,
  BonusName,
  bonusForLevel,
  bonusHistoryNames,
  bonusSpawnPx,
  bonusSpawnThresholds,
} from './bonus.ts';

const HIGH_SCORE_KEY = 'blueberry-pacman-high-score';
/**
 * The arcade's level counter is a single byte: clear level 255 and the count
 * rolls over into fruit/sprite tables that no longer exist — the famous
 * split-screen kill screen. The run is endless until THAT happens.
 */
export const KILL_SCREEN_LEVEL = 2 ** 8;
/**
 * The arcade's 100% clock; every speed ratio in this file is a fraction of
 * it (Pac-Man 0.80 → 96, roaming ghost L1 0.75 → 90, tunnel 0.40, frightened
 * 0.50 — see ../blueberry-pacman-notes/analyze_ai_adequacy.txt).
 */
export const SPEED_REFERENCE = 120;
/** Ghosts crawl through the tunnel corridors; Pac-Man and returning eyes don't. */
export const TUNNEL_SPEED_FACTOR = 0.4;
/** Flat 0.40 × reference inside the warp tunnels — Pac-Man's escape lane. */
export const GHOST_TUNNEL_SPEED = SPEED_REFERENCE * TUNNEL_SPEED_FACTOR;
/**
 * Arcade penal zone: the crawl grips only the outer columns of the tunnel
 * row (the wrap-around stretch), NOT the whole horizontal line past the
 * ghost house.
 */
export const TUNNEL_PENAL_COLS = 6;
/** Frightened ghosts crawl at 0.50 of the reference clock (arcade). */
export const FRIGHT_SPEED = SPEED_REFERENCE * 0.5;
/**
 * Pac-Man <-> ghost hitbox: centre-to-centre distance for a registered hit.
 * 0.60 x TILE mirrors the arcade's single-tile overlap — the old 0.72 was an
 * outer-bounding-circle grab that killed Pac-Man a fifth of a tile early.
 */
export const HIT_RADIUS = TILE * 0.6;
/**
 * Ghost-house release, dot-counter style (arcade): ghosts wait until N
 * blueberries have been eaten this level (Level 1 keeps Inky and Clyde caged
 * the longest). The last entry applies to every level beyond the table.
 */
const HOUSE_DOTS_BY_LEVEL: Array<Record<GhostName, number>> = [
  { blinky: 0, pinky: 0, inky: 30, clyde: 60 }, // level 1
  { blinky: 0, pinky: 0, inky: 0, clyde: 50 }, // level 2
  { blinky: 0, pinky: 0, inky: 0, clyde: 0 }, // level 3+
];
/** After a mid-level death, ghosts re-cage to these tighter since-respawn caps. */
const RESPAWN_HOUSE_DOTS: Record<GhostName, number> = {
  blinky: 0,
  pinky: 7,
  inky: 17,
  clyde: 32,
};
/** Anti-stall: with no dot eaten for this long, the next caged ghost goes anyway. */
export const HOUSE_STALL_DURATION = 4;
/** Live (writable) view of the ghost-house release bookkeeping. */
export interface HouseDebugView {
  dotsThisLevel: number;
  dotsThisLife: number;
  stallTimer: number;
  stallName: GhostName | null;
}

/* --------------------------------------------------------------------------
 * Intermission cutscenes — the arcade's little cartoons at level starts
 * (level 1 "faceoff", level 2 "galagon", then a lap race every fourth
 * level). Pure presentation: scripted keyframe tracks replace simulation
 * for a few seconds along the tunnel row (our stand-in for the arcade's
 * replaced-wall stage), then the level starts for real.
 * -------------------------------------------------------------------------- */

export type CutsceneName = 'faceoff' | 'galagon' | 'chaser';

/** Which intermission a level opens with — the arcade cadence: nothing for
 *  the first two boards, then the cartoons land after the 2nd, 5th and 9th
 *  clears (opening levels 3, 6 and 10) and every 4th level on (14, 18, 22…).
 *  The kill screen gets no cartoon. */
export function cutsceneForLevel(level: number): CutsceneName | null {
  if (level >= KILL_SCREEN_LEVEL) return null;
  if (level === 3) return 'faceoff';
  if (level === 6) return 'galagon';
  if (level >= 10 && (level - 2) % CUTSCENE_PERIOD === 0) return 'chaser';
  return null;
}

const CUTSCENE_PERIOD = 4;
const CUTSCENE_DURATION: Record<CutsceneName, number> = {
  faceoff: 5.4,
  galagon: 5.2,
  chaser: 5.0,
};

/** One scripted participant: x keyframes on a fixed lane (+ in-place flips). */
interface SceneActor {
  who: GhostName | 'pac';
  y: number;
  keys: Array<[time: number, x: number]>;
  faces?: Array<[time: number, dir: Direction]>;
  /** Tunnel-width modulo — the chase laps the board edge to edge. */
  wrap?: boolean;
}

/** Piecewise-linear keyframe sampling; dir 'none' = standing still. */
function sampleTrack(
  keys: Array<[time: number, x: number]>,
  t: number,
): { x: number; dir: Direction } {
  if (t <= keys[0][0]) return { x: keys[0][1], dir: 'none' };
  for (let i = 1; i < keys.length; i++) {
    const [t0, x0] = keys[i - 1];
    const [t1, x1] = keys[i];
    if (t <= t1) {
      const f = t1 === t0 ? 1 : (t - t0) / (t1 - t0);
      return { x: x0 + (x1 - x0) * f, dir: x1 === x0 ? 'none' : x1 > x0 ? 'right' : 'left' };
    }
  }
  return { x: keys[keys.length - 1][1], dir: 'none' };
}

/** Choreography tables (seconds / logical px). Literal timelines are scene
 *  data, not scattered physics magic — each scene reads top to bottom. */
function buildSceneActors(name: CutsceneName): SceneActor[] {
  const cy = TUNNEL_ROW * TILE + TILE / 2;
  const cx = (col: number) => col * TILE + TILE / 2;
  const offRight = COLS * TILE + 40;
  const offLeft = -40;

  if (name === 'faceoff') {
    const stand = [18, 19, 20, 21] as const; // blinky … clyde, backs turned
    const actors: SceneActor[] = [
      { who: 'pac', y: cy, keys: [[0, offLeft], [2.6, cx(8)], [CUTSCENE_DURATION.faceoff, cx(8)]] },
    ];
    stand.forEach((col, i) => {
      actors.push({
        who: (['blinky', 'pinky', 'inky', 'clyde'] as const)[i],
        y: cy,
        keys: [[0, cx(col)], [4.0, cx(col)], [5.2, offRight]],
        // Blinky clocks Pac-Man (the "!"), then everyone bolts right.
        faces: i === 0 ? [[0, 'right'], [2.0, 'left'], [4.0, 'right']] : [[0, 'right'], [4.0, 'right']],
      });
    });
    return actors;
  }

  if (name === 'galagon') {
    const fly = (
      who: GhostName,
      lane: number,
      trail: number,
      pass1: number,
      rejoin: number,
      pass2: number,
    ): SceneActor => ({
      who,
      y: cy + lane * TILE,
      keys: [
        [0, offRight + trail],
        [pass1, offLeft - trail],
        [rejoin, offRight + trail],
        [pass2, offLeft - trail],
      ],
    });
    return [
      { who: 'pac', y: cy, keys: [[0, offLeft], [3.2, cx(8)], [CUTSCENE_DURATION.galagon, cx(8)]] },
      fly('blinky', 0, 0, 2.2, 2.7, 4.3),
      fly('pinky', -1, 30, 2.4, 2.9, 4.5),
      fly('inky', 1, 30, 2.55, 3.05, 4.6),
      fly('clyde', 0, 60, 2.7, 3.2, 4.7),
    ];
  }

  // chaser: a full-speed lap race through the tunnel — frightened Blinky
  // flees AHEAD and the big Pac-Man hunts him forever, never the other way
  // around (that's the arcade scene: the hunter never gets the meal).
  // Equal speeds keep a constant, forever-out-of-reach gap — big Pac's jaw
  // radius is ~24px, so anything tighter and Blinky sits INSIDE him.
  const pace = 165;
  const lead = 70; // constant centre-to-centre gap — always a bit behind, never inside
  const dur = CUTSCENE_DURATION.chaser;
  return [
    { who: 'pac', y: cy, wrap: true, keys: [[0, cx(4)], [dur, cx(4) + pace * dur]] },
    { who: 'blinky', y: cy, wrap: true, keys: [[0, cx(4) + lead], [dur, cx(4) + lead + pace * dur]] },
  ];
}
const DEATH_DURATION = 1.6;
const READY_DURATION = 2;
/** READY left after the starting gesture — a blink, not a countdown. */
const GESTURE_READY_TAIL = 0.25;
const LEVEL_COMPLETE_DURATION = 2.2;
// 1980 dron-radar: the siren wails higher as the nearest roaming ghost
// closes in (pitch = threat proximity), idle hum when the board is clear.
const SIREN_BASE_INTENSITY = 0.25;
const SIREN_MAX_DIST = Math.hypot(COLS * TILE, ROWS * TILE); // radar range = board diagonal

export interface GameUiCallbacks {
  onStateChange: (state: GameState) => void;
  onMuteChange: (muted: boolean) => void;
}

export class Game {
  private ctx: CanvasRenderingContext2D;
  private audio: AudioEngine;
  private ui: GameUiCallbacks;

  private maze = new Maze();
  private ai = new GhostAI();
  private pac: Pacman = createPacman();
  private ghosts: Ghost[] = [];
  private particles: Particle[] = [];
  private popups: ScorePopup[] = [];

  state: GameState = 'ready';
  private score = 0;
  private highScore = 0;
  private lives = 3;
  private level = 1;

  private totalPellets = 1;
  private dotsEaten = 0;
  /**
   * Pellet tiles eaten since the last render — drained into the renderer's
   * static dot layer (destination-out holes) by render() each frame.
   */
  private pelletEats: { col: number; row: number }[] = [];
  /** Berries eaten since level start — drives the caged-ghost dot release. */
  private dotsThisLevel = 0;
  /** Berries eaten since the last respawn — the post-death release counter. */
  private dotsThisLife = 0;
  /** Seconds without an eat; at HOUSE_STALL_DURATION the next caged ghost goes. */
  private houseStallTimer = 0;
  private stallReleaseName: GhostName | null = null;
  private houseLimits: Record<GhostName, number> = HOUSE_DOTS_BY_LEVEL[0];
  /** True after a mid-level death: houseLimits are compared to dotsThisLife. */
  private houseLimitsUseLife = false;
  /**
   * Live view of the house-release bookkeeping through debugSnapshot:
   * headless gates stage dot counters and the stall timer directly, which
   * copied snapshot numbers could never express.
   */
  private readonly houseDebug: HouseDebugView = (() => {
    const self = this;
    return {
      get dotsThisLevel(): number {
        return self.dotsThisLevel;
      },
      set dotsThisLevel(v: number) {
        self.dotsThisLevel = v;
      },
      get dotsThisLife(): number {
        return self.dotsThisLife;
      },
      set dotsThisLife(v: number) {
        self.dotsThisLife = v;
      },
      get stallTimer(): number {
        return self.houseStallTimer;
      },
      set stallTimer(v: number) {
        self.houseStallTimer = v;
      },
      get stallName(): GhostName | null {
        return self.stallReleaseName;
      },
      set stallName(v: GhostName | null) {
        self.stallReleaseName = v;
      },
    };
  })();
  /**
   * A live collectible at BONUS_TILE (classic spawns twice per level at
   * 29%/70% of the dots). Null = nothing on the board.
   */
  private bonus: ActiveBonus | null = null;
  private bonusSpawns = 0;
  /** Bottom band history, rebuilt only on level change (buildFrame runs 60×/s). */
  private bonusHistory: BonusName[] = [];
  private historyLevel = 0;
  private oneUpAwarded = false;
  private ghostCombo = 0;
  /** Remaining hitstop seconds after eating a frightened ghost (0 = no freeze). */
  private freezeTimer = 0;
  /** Ghost hidden together with Pac-Man while the hitstop popup is on screen. */
  private frozenGhost: GhostName | null = null;
  private readyTimer = READY_DURATION;
  private deathTimer = 0;
  private levelTimer = 0;
  private sirenTimer = 0;
  private time = 0;
  private levelFlash = false;
  /**
   * The page-load READY holds until the first gesture. Browsers refuse any
   * sound before a click/keypress (autoplay policy), and the opening —
   * READY flip, siren, first bites — used to play out entirely silently
   * while nobody had touched anything yet. Frozen READY + "CLICK OR PRESS
   * ANY KEY" means the run's very first sound is the run's real start.
   * Gates call startGame() programmatically, which never arms this flag.
   */
  private waitingForGesture = false;
  /** Intermission bookkeeping: which scene runs, its clock, and its cast. */
  private cutsceneName: CutsceneName | null = null;
  private cutsceneTimer = 0;
  /** Loop clock for the scene's jingle (arcade tunes repeat throughout). */
  private cutsceneRiff = 0;
  private cutsceneJingleTimer = 0;
  private sceneActors: SceneActor[] = [];
  /** Level whose intermission already played (one showing per level per run). */
  private cutsceneLevelPlayed = 0;
  /** Direction pre-armed during the READY before a cutscene (carried across). */
  private launchDir: Direction = 'none';

  constructor(canvas: HTMLCanvasElement, audio: AudioEngine, ui: GameUiCallbacks) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.audio = audio;
    this.ui = ui;
    this.highScore = this.loadHighScore();
    this.startGame();
    // The page-load run waits for a gesture; restarts via startGame()
    // (PLAY AGAIN button — itself a gesture) never re-arm this.
    this.waitingForGesture = true;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('pointerdown', this.onPointerDown);
  }

  private onPointerDown = (): void => {
    this.audio.unlock();
    this.releaseStartHold();
  };

  /**
   * A deliberate start gesture deserves a snappy launch: cap the remaining
   * READY instead of making the player watch a full countdown they did not
   * ask for. (Page-load READY still shows all of it behind the start hint.)
   */
  private releaseStartHold(): void {
    if (!this.waitingForGesture) return;
    this.waitingForGesture = false;
    this.readyTimer = Math.min(this.readyTimer, GESTURE_READY_TAIL);
  }

  private loadHighScore(): number {
    try {
      return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
    } catch {
      return 0;
    }
  }

  private saveHighScore(): void {
    try {
      localStorage.setItem(HIGH_SCORE_KEY, String(this.highScore));
    } catch {
      /* storage unavailable */
    }
  }

  /**
   * Single choke point for beating the record: persist the MOMENT it
   * happens. Saving only on game-over meant a session record died on
   * tab-close (or a crash) — the player saw "HIGH SCORE" on screen and
   * found the old number on the next visit.
   */
  private bumpHighScore(): void {
    if (this.score > this.highScore) {
      this.highScore = this.score;
      this.saveHighScore();
    }
  }

  /**
   * Single scoring funnel: the 10k 1UP watches it so every point source
   * (dots, energizers, ghost combos, bonuses) arms the extra life uniformly.
   */
  private addScore(n: number): void {
    this.score += n;
    if (!this.oneUpAwarded && this.score >= ONE_UP_SCORE) {
      this.oneUpAwarded = true;
      this.lives++;
      this.audio.extraLife();
      this.popups.push({
        x: this.pac.x,
        y: this.pac.y - TILE,
        value: 0,
        label: '1UP',
        life: SCORE_POPUP_LIFE,
      });
    }
  }

  /** Classic twice-per-level spawns: 29% and 70% of the dots. Replaces a
   *  still-live bonus, exactly like the arcade swapping cherry for orange. */
  private maybeSpawnBonus(): void {
    if (this.bonusSpawns >= 2) return;
    const thresholds = bonusSpawnThresholds(this.totalPellets);
    if (this.dotsEaten < thresholds[this.bonusSpawns]) return;
    const def = bonusForLevel(this.level);
    const { x, y } = bonusSpawnPx();
    this.bonus = {
      name: def.name,
      value: def.value,
      x,
      y,
      timer: BONUS_LIFE_MIN + Math.random() * (BONUS_LIFE_MAX - BONUS_LIFE_MIN),
    };
    this.bonusSpawns++;
  }

  private updateBonus(dt: number): void {
    if (!this.bonus) return;
    this.bonus.timer -= dt;
    if (this.bonus.timer <= 0) {
      this.bonus = null;
      return;
    }
    if (
      pixelToCol(this.pac.x) === BONUS_TILE.col &&
      pixelToRow(this.pac.y) === BONUS_TILE.row
    ) {
      const { x, y, value } = this.bonus;
      this.bonus = null;
      this.addScore(value);
      this.bumpHighScore();
      this.popups.push({ x, y, value, life: SCORE_POPUP_LIFE });
      this.audio.bonusPickup();
    }
  }

  /** Rebuilds the cached strip when the level changed; free otherwise. */
  private cachedBonusHistory(): BonusName[] {
    if (this.historyLevel !== this.level) {
      this.historyLevel = this.level;
      this.bonusHistory = bonusHistoryNames(this.level);
    }
    return this.bonusHistory;
  }

  private setState(s: GameState): void {
    this.state = s;
    this.ui.onStateChange(s);
  }

  startGame(): void {
    this.waitingForGesture = false; // programmatic entry (gates, PLAY AGAIN gesture)
    this.score = 0;
    this.lives = 3;
    this.level = 1;
    this.dotsEaten = 0;
    this.bonusSpawns = 0;
    this.oneUpAwarded = false; // one extra life per RUN, re-armed here only
    this.cutsceneLevelPlayed = 0; // a fresh run gets its intermissions again
    this.launchDir = 'none';
    this.particles = [];
    this.popups = [];
    this.maze.reset();
    this.totalPellets = this.maze.remaining;
    this.dotsThisLevel = 0;
    this.resetPositions();
  }

  requestRestart(): void {
    if (this.state === 'gameOver' || this.state === 'glitch') {
      this.startGame();
    }
  }

  private beginCutscene(name: CutsceneName): void {
    this.cutsceneName = name;
    this.cutsceneTimer = 0;
    this.sceneActors = buildSceneActors(name);
    // Everyone starts parked; the scene's cast is dressed as roaming ghosts
    // (sprites + facing follow the tracks), the rest stay locked in the house
    // and are filtered out of the frame anyway.
    for (const g of this.ghosts) {
      g.mode = 'house';
      g.houseTimer = 1e9;
      g.reversePending = false;
      if (this.sceneActors.some((a) => a.who === g.name)) g.mode = 'scatter';
    }
    this.setState('cutscene');
    // The tune loops for the scene's duration; a stubbed engine returning
    // garbage still gets a sane retrigger clock.
    const riff = this.audio.intermission(name);
    this.cutsceneRiff = Number.isFinite(riff) && riff > 0 ? riff : 1;
    this.cutsceneJingleTimer = this.cutsceneRiff;
    this.applySceneTracks(); // stage at t=0 before the first frame renders
  }

  private applySceneTracks(): void {
    const t = this.cutsceneTimer;
    const worldW = COLS * TILE;
    for (const a of this.sceneActors) {
      const ent = a.who === 'pac' ? this.pac : this.ghosts.find((g) => g.name === a.who);
      if (!ent) continue;
      const s = sampleTrack(a.keys, t);
      ent.x = a.wrap ? ((s.x % worldW) + worldW) % worldW : s.x;
      ent.y = a.y;
      if (s.dir !== 'none') {
        ent.dir = s.dir;
        if (ent === this.pac) this.pac.facing = s.dir;
      }
      if (a.faces) {
        for (const [ft, fd] of a.faces) {
          if (t >= ft) {
            ent.dir = fd;
            if (ent === this.pac) this.pac.facing = fd;
          }
        }
      }
    }
  }

  private resetPositions(): void {
    this.ai.reset(this.level);
    this.pac = createPacman(this.level);
    // Dot-counter house release: a fresh level uses the per-level table
    // (Level 1 cages Inky until 30 berries, Clyde until 60); a mid-level
    // respawn switches to the tighter since-respawn caps.
    this.houseLimitsUseLife = this.dotsThisLevel > 0;
    this.houseLimits = this.houseLimitsUseLife
      ? RESPAWN_HOUSE_DOTS
      : HOUSE_DOTS_BY_LEVEL[Math.min(this.level - 1, HOUSE_DOTS_BY_LEVEL.length - 1)];
    this.dotsThisLife = 0;
    this.houseStallTimer = 0;
    this.stallReleaseName = null;
    this.ghosts = (['blinky', 'pinky', 'inky', 'clyde'] as const).map((name) =>
      createGhost(name, name === 'blinky' ? this.ai.globalMode : 'house'),
    );
    this.ghostCombo = 0;
    this.freezeTimer = 0;
    this.frozenGhost = null;
    this.bonus = null; // classic clears the board bonus on death AND level restart
    this.readyTimer = READY_DURATION;
    this.setState('ready');
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.audio.unlock();
    this.releaseStartHold();
    // Held keys must not machine-gun the toggles: OS key repeat fires
    // keydown at ~30 Hz, so a pressed-and-held P strobed pause/resume (with
    // siren start/stop spam) and a held M flickered mute. Directional keys
    // gain nothing from repeats either — queueInput dedupes them anyway.
    if (e.repeat) return;
    const key = e.key.toLowerCase();
    const dirMap: Record<string, Direction> = {
      arrowup: 'up', w: 'up',
      arrowdown: 'down', s: 'down',
      arrowleft: 'left', a: 'left',
      arrowright: 'right', d: 'right',
    };
    if (dirMap[key]) {
      e.preventDefault();
      this.applyDirection(dirMap[key]);
    }
    if (key === 'p') {
      this.togglePause();
      return;
    }
    if (key === 'm') {
      this.ui.onMuteChange(this.audio.toggleMute());
      return;
    }
    if (key === 'enter' || key === ' ') {
      this.requestRestart();
    }
  };

  /**
   * The shared direction funnel: keyboard, swipes (src/touch.ts) and any
   * future input all land here.
   */
  applyDirection(dir: Direction): void {
    if (this.state === 'playing') {
      queueInput(this.pac, dir);
    } else if (this.state === 'ready') {
      // Classic behavior: pressing during READY pre-arms the spawn
      // direction — but ONLY turns the spawn tile can actually execute.
      // Accepting a blocked one (up/right from spawn are walls) made
      // Pac-Man spin around and stare at the wall on the live frame
      // before he had taken a single step. Impossible presses are simply
      // ignored and the classic auto-left launch stands.
      // DIR only — nothing steps while READY runs, so the turn stays
      // invisible until the flip, when facing syncs and movement starts
      // in the very same frame (no turn-then-pause hiccup).
      // (The in-play input buffer is only 0.22s — it would expire long
      // before the flip.)
      if (canGo(this.maze, pixelToCol(this.pac.x), pixelToRow(this.pac.y), dir, false)) {
        this.pac.dir = dir;
      }
    }
  }

  /** P key, PAUSE button and the background auto-pause all funnel here. */
  togglePause(): void {
    if (this.state === 'playing') {
      this.setState('paused');
      this.audio.stopSiren();
    } else if (this.state === 'paused') {
      this.setState('playing');
      this.startSiren();
    }
  }

  toggleMute(): void {
    this.audio.unlock();
    this.ui.onMuteChange(this.audio.toggleMute());
  }

  private startSiren(): void {
    // Keep the siren silent through a hitstop, even if the game was paused and
    // resumed inside one.
    if (this.freezeTimer > 0) return;
    this.audio.startSiren(this.sirenIntensity());
  }

  private sirenIntensity(): number {
    let nearest = Infinity;
    for (const g of this.ghosts) {
      if (g.mode === 'eaten') continue; // eyes-in-transit are no threat
      const d = Math.hypot(g.x - this.pac.x, g.y - this.pac.y);
      if (d < nearest) nearest = d;
    }
    if (nearest === Infinity) return SIREN_BASE_INTENSITY;
    const closeness = 1 - Math.min(1, nearest / SIREN_MAX_DIST);
    return SIREN_BASE_INTENSITY + closeness * (1 - SIREN_BASE_INTENSITY);
  }

  frame(dt: number): void {
    this.update(dt);
    this.render();
  }

  private update(dt: number): void {
    if (this.state === 'playing' && this.freezeTimer > 0) {
      this.stepFreeze(dt);
      return;
    }
    // A paused world stands completely still — the animation clock used to
    // run behind the PAUSED overlay (ghosts bobbing, berries pulsing, popups
    // fading to nothing while "frozen").
    if (this.state !== 'paused') {
      this.time += dt * SPEED_SCALE; // animation clock (house bob, pellet pulse, level flash)
    }
    switch (this.state) {
      case 'ready':
        if (this.waitingForGesture) break; // hold the opening until a click/keypress
        this.readyTimer -= dt;
        if (this.readyTimer <= 0) {
          // Reveal the direction armed during READY now — facing flips with
          // the GO, not at the keypress.
          if (this.pac.dir !== 'none') this.pac.facing = this.pac.dir;
          const scene = cutsceneForLevel(this.level);
          if (scene && this.cutsceneLevelPlayed !== this.level) {
            // The cartoon replaces the GO — keep the pre-armed input so the
            // second READY (after the scene) launches the way the player asked.
            this.launchDir = this.pac.dir;
            this.beginCutscene(scene);
          } else {
            this.setState('playing');
            this.startSiren();
          }
        }
        break;
      case 'playing':
        this.updatePlaying(dt);
        break;
      case 'dying':
        this.deathTimer += dt;
        if (this.deathTimer >= DEATH_DURATION) {
          if (this.lives <= 0) {
            this.audio.gameOver();
            this.setState('gameOver');
          } else {
            this.resetPositions();
          }
        }
        break;
      case 'cutscene': {
        const name = this.cutsceneName;
        if (!name) {
          this.resetPositions(); // defensive: never strand the state
          break;
        }
        this.cutsceneTimer += dt;
        this.cutsceneJingleTimer -= dt;
        if (
          this.cutsceneJingleTimer <= 0 &&
          this.cutsceneTimer + this.cutsceneRiff <= CUTSCENE_DURATION[name]
        ) {
          this.audio.intermission(name);
          this.cutsceneJingleTimer = this.cutsceneRiff;
        }
        this.applySceneTracks();
        animateMouth(this.pac, dt); // clamping jaw, exactly like in-game
        for (const g of this.ghosts) g.wigglePhase += dt * 2 * SPEED_SCALE;
        if (this.cutsceneTimer >= CUTSCENE_DURATION[name]) {
          this.cutsceneLevelPlayed = this.level;
          this.cutsceneName = null;
          this.sceneActors = [];
          this.resetPositions(); // back to READY — then the level starts for real
          if (this.launchDir !== 'none') {
            const p = this.pac;
            if (canGo(this.maze, pixelToCol(p.x), pixelToRow(p.y), this.launchDir, false)) {
              p.dir = this.launchDir;
            }
            this.launchDir = 'none';
          }
        }
        break;
      }
      case 'levelComplete':
        this.levelTimer -= dt;
        this.levelFlash = true;
        if (this.levelTimer <= 0) {
          this.levelFlash = false;
          this.level++;
          if (this.level >= KILL_SCREEN_LEVEL) {
            // The split screen swallows the board: no maze reset, no ghosts,
            // no next level — only a keypress / PLAY AGAIN ends the run.
            this.audio.stopSiren();
            this.setState('glitch');
          } else {
            this.maze.reset();
            this.totalPellets = this.maze.remaining;
            this.dotsEaten = 0;
            this.dotsThisLevel = 0;
            this.bonusSpawns = 0;
            this.resetPositions();
          }
        }
        break;
      default:
        break;
    }
    if (this.state !== 'paused') {
      this.updateParticles(dt);
      this.updatePopups(dt);
    }
  }

  /**
   * Eat-ghost hitstop: nothing but this timer advances (not even `this.time`),
   * so the frozen frame (Pac-Man hidden, ghost hidden, combo popup shown) holds
   * perfectly still.
   */
  private stepFreeze(dt: number): void {
    this.freezeTimer -= dt;
    if (this.freezeTimer > 0) return;
    this.freezeTimer = 0;
    this.frozenGhost = null;
    this.startSiren();
  }

  private updatePlaying(dt: number): void {
    // The AudioContext is lazy (autoplay policy): the ready→playing flip
    // usually happens BEFORE the first user gesture, so the startSiren() on
    // that transition is a silent no-op. Re-arm on every playing frame while
    // the siren is down — free once audio exists, instant start on the first
    // keypress (which constructs the context via audio.unlock()).
    if (!this.audio.sirenActive) this.startSiren();

    const modeSwitched = this.ai.update(dt);
    if (modeSwitched) {
      for (const g of this.ghosts) {
        if (g.mode === 'scatter' || g.mode === 'chase') {
          // Cruise Elroy is on a mission — scheduled reversals don't touch him.
          if (g.name === 'blinky' && this.maze.remaining <= elroy1Dots(this.level)) continue;
          g.reversePending = true;
          g.mode = this.ai.globalMode;
        }
      }
    }

    // Siren intensity follows progress
    this.sirenTimer -= dt;
    if (this.sirenTimer <= 0) {
      this.sirenTimer = 0.5;
      this.audio.setSirenIntensity(this.sirenIntensity());
    }

    stepPacman(this.pac, this.maze, dt);
    this.handlePellets();
    // Eating the LAST blueberry flips the state to levelComplete right here.
    // The rest of this tick must not run: a ghost standing on Pac-Man used to
    // collide in handleCollisions the very same frame, overriding the level
    // clear with 'dying' — and the death path respawns WITHOUT resetting the
    // maze, dropping the player into an empty, permanently unclearable board.
    if (this.state !== 'playing') return;

    // Bonus lifetime + pickup. Lives here (not in stepFreeze's path), so the
    // despawn countdown freezes for free during hitstop and PAUSED.
    this.updateBonus(dt);

    // Anti-stall fallback: a player who never eats still gets the next
    // caged ghost after the classic berry-timer window expires.
    this.houseStallTimer += dt;
    if (this.houseStallTimer >= HOUSE_STALL_DURATION) {
      const waiting = this.ghosts.find(
        (g) => g.mode === 'house' && !this.houseReleased(g),
      );
      if (waiting) this.stallReleaseName = waiting.name;
      this.houseStallTimer = 0;
    }

    const blinky = this.ghosts[0];
    for (const g of this.ghosts) {
      this.updateGhost(g, dt, blinky);
    }
    this.handleCollisions();
  }

  private handlePellets(): void {
    const col = pixelToCol(this.pac.x);
    const row = pixelToRow(this.pac.y);
    const eaten = this.maze.eatPellet(col, row);
    if (!eaten) return;
    this.pelletEats.push({ col, row });

    // Classic arcade micro-pause: Pac-Man hitches on the bite (max, so an
    // energizer already in flight is never shortened by a plain dot).
    this.pac.eatPauseTimer = Math.max(
      this.pac.eatPauseTimer,
      eaten === 'normal' ? DOT_EAT_FREEZE_DURATION : ENERGIZER_EAT_FREEZE_DURATION,
    );

    const cx = col * TILE + TILE / 2;
    const cy = row * TILE + TILE / 2;
    this.spawnJuice(cx, cy, eaten === 'super' ? 14 : 7);

    if (eaten === 'normal') {
      this.addScore(10);
      this.audio.eatBlueberry();
    } else {
      this.addScore(50);
      this.audio.eatSuper();
      this.ai.startFrightened();
      this.ghostCombo = 0;
      for (const g of this.ghosts) {
        if (g.mode === 'scatter' || g.mode === 'chase') {
          g.mode = 'frightened';
          g.reversePending = true;
        }
      }
    }
    this.bumpHighScore();
    this.dotsEaten++;
    // House-release bookkeeping: every berry counts on both level and
    // since-respawn counters and re-arms the anti-stall fallback.
    this.dotsThisLevel++;
    this.dotsThisLife++;
    this.houseStallTimer = 0;
    this.maybeSpawnBonus();

    if (this.maze.remaining <= 0) {
      this.audio.stopSiren();
      this.audio.levelComplete();
      this.levelTimer = LEVEL_COMPLETE_DURATION;
      this.setState('levelComplete');
    }
  }

  /** Has the dot counter (or the anti-stall fallback) freed this caged ghost? */
  private houseReleased(g: Ghost): boolean {
    const dots = this.houseLimitsUseLife ? this.dotsThisLife : this.dotsThisLevel;
    return dots >= this.houseLimits[g.name] || this.stallReleaseName === g.name;
  }

  private updateGhost(g: Ghost, dt: number, blinky: Ghost): void {
    if (g.mode === 'house') {
      const baseY = GHOST_HOUSE.insideRow * TILE + TILE / 2;
      g.y = baseY + Math.sin(this.time * 3.2 + g.wigglePhase) * 3.2;
      g.wigglePhase += dt * 2 * SPEED_SCALE;
      // Dot-counter / anti-stall release; houseTimer then still holds the
      // ghost at the door (headless gates park them with a huge value).
      if (this.houseReleased(g)) {
        g.houseTimer -= dt;
        if (g.houseTimer <= 0) {
          g.mode = 'leaving';
        }
      }
      return;
    }

    if (g.mode === 'leaving') {
      const targetX = GHOST_HOUSE.doorCol * TILE + TILE / 2;
      const exitY = GHOST_HOUSE.exitRow * TILE + TILE / 2;
      const speed = 80 * SPEED_SCALE;
      if (Math.abs(g.x - targetX) > 1) {
        g.x += Math.sign(targetX - g.x) * Math.min(speed * dt, Math.abs(g.x - targetX));
        g.dir = g.x < targetX ? 'right' : 'left';
      } else {
        g.x = targetX;
        g.y -= Math.min(speed * dt, g.y - exitY);
        g.dir = 'up';
        if (g.y <= exitY + 0.5) {
          g.y = exitY;
          g.mode = this.ai.frightened ? 'frightened' : this.ai.globalMode;
          g.dir = Math.random() < 0.5 ? 'left' : 'right';
        }
      }
      return;
    }

    // Frightened expiry: the classic bounces every freed ghost the moment the
    // flashing ends — the reversal lands at the ghost's next tile centre.
    if (g.mode === 'frightened' && !this.ai.frightened) {
      g.mode = this.ai.globalMode;
      g.reversePending = true;
    }

    // Tunnel crawl: roaming ghosts are slowed across the tunnel's outer
    // columns (the classic catch-up lane); eyes keep full speed back to the
    // house, and the mid-row corridor under the house is normal speed.
    const gcol = pixelToCol(g.x);
    const inTunnel =
      (g.mode === 'scatter' || g.mode === 'chase' || g.mode === 'frightened') &&
      pixelToRow(g.y) === TUNNEL_ROW &&
      (gcol < TUNNEL_PENAL_COLS || gcol >= COLS - TUNNEL_PENAL_COLS);
    // Cruise Elroy: Blinky's roaming speed lifts as the board empties.
    const roam =
      g.name === 'blinky' && (g.mode === 'scatter' || g.mode === 'chase')
        ? Math.min(
            ELROY_SPEED_MAX,
            GHOST_SPEED_BASE + this.level * 3 + elroySpeedBonus(this.level, this.maze.remaining),
          )
        : Math.min(GHOST_SPEED_MAX, GHOST_SPEED_BASE + this.level * 3);
    // Speed model on the reference clock: eaten eyes sprint, frightened
    // crawl at 0.50, and roaming ghosts inside the warp tunnels drop to a
    // flat 0.40 (Elroy included — the tunnel is the escape lane the arcade
    // guarantees Pac-Man, so no ghost keeps its boost there).
    g.speed =
      SPEED_SCALE *
      (g.mode === 'eaten' ? 240 :
      g.mode === 'frightened' ? FRIGHT_SPEED :
      inTunnel ? GHOST_TUNNEL_SPEED :
      roam);

    // Eaten eyes already home -> revive. Checked BEFORE stepping as well as
    // after: a low-framerate frame can carry eyes at 240 px/s clean across
    // the home cell in one step, and an after-only check would miss it.
    if (
      g.mode === 'eaten' &&
      pixelToCol(g.x) === GHOST_HOUSE.doorCol &&
      pixelToRow(g.y) === GHOST_HOUSE.insideRow
    ) {
      g.mode = 'leaving';
      return; // 'leaving' owns its own motion; do not also grid-step it
    }

    stepGhost(g, this.maze, dt, g.mode === 'eaten', (col, row) =>
      this.ai.decide(g, this.maze, this.pac, blinky, col, row),
    );

    // Eaten eyes reached the house -> revive
    if (
      g.mode === 'eaten' &&
      pixelToCol(g.x) === GHOST_HOUSE.doorCol &&
      pixelToRow(g.y) === GHOST_HOUSE.insideRow
    ) {
      g.mode = 'leaving';
    }
  }

  private handleCollisions(): void {
    for (const g of this.ghosts) {
      if (g.mode === 'eaten' || g.mode === 'house' || g.mode === 'leaving') continue;
      if (!entitiesCollide(this.pac, g, HIT_RADIUS)) continue;

      if (g.mode === 'frightened') {
        const value = 200 * Math.pow(2, this.ghostCombo);
        this.ghostCombo = Math.min(3, this.ghostCombo + 1);
        this.addScore(value);
        this.bumpHighScore();
        this.popups.push({ x: g.x, y: g.y, value, life: SCORE_POPUP_LIFE });
        this.spawnJuice(g.x, g.y, 12);
        this.audio.eatGhost();
        g.mode = 'eaten';
        this.beginFreeze(g);
        // One ghost per frame: the hitstop owns the rest of it.
        return;
      } else {
        this.lives--;
        this.audio.stopSiren();
        this.audio.death();
        this.deathTimer = 0;
        this.setState('dying');
        return;
      }
    }
  }

  /** Freeze the frame on the eaten ghost while its combo score is on screen. */
  private beginFreeze(g: Ghost): void {
    this.freezeTimer = GHOST_EAT_FREEZE_DURATION;
    this.frozenGhost = g.name;
    this.audio.stopSiren();
  }

  private spawnJuice(x: number, y: number, count: number): void {
    const colors = ['#8f6bff', '#6a4fff', '#b39aff', '#4a2fb0'];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 20 + Math.random() * 60;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 20,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        size: 1 + Math.random() * 2,
        color: colors[Math.floor(Math.random() * colors.length)],
      });
    }
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 140 * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  private updatePopups(dt: number): void {
    for (const s of this.popups) s.life -= dt;
    this.popups = this.popups.filter((s) => s.life > 0);
  }

  private render(): void {
    drawFrame(this.ctx, {
      maze: this.maze,
      time: this.time,
      pac: this.pac,
      ghosts: this.state === 'cutscene'
        ? this.ghosts.filter((g) => this.sceneActors.some((a) => a.who === g.name))
        : this.ghosts,
      particles: this.particles,
      popups: this.popups,
      bonus: this.bonus,
      pelletEats: this.pelletEats,
      hud: {
        score: this.score,
        highScore: this.highScore,
        lives: Math.max(0, this.lives),
        level: this.level,
        bonusHistory: this.cachedBonusHistory(),
      },
      state: this.state,
      frozenGhost: this.frozenGhost,
      frightActive: this.ai.frightened,
      frightFlashing: this.ai.frightenedEndingSoon(),
      deathProgress: this.state === 'dying' ? Math.min(1, this.deathTimer / DEATH_DURATION) : 0,
      levelFlash: this.levelFlash,
      startHint: this.waitingForGesture,
      cutscene:
        this.state === 'cutscene' && this.cutsceneName
          ? { name: this.cutsceneName, t: this.cutsceneTimer }
          : null,
    });
    // drawFrame consumed the eats synchronously — next frame starts fresh.
    this.pelletEats.length = 0;
  }

  /**
   * Read view of the internals the headless benchmark gates assert on
   * (benchmark/validate-hitstop.mjs, validate-eatpause.mjs). TS `private`
   * is compile-time only, but hand-reaching into fields couples every gate
   * to internal naming; this accessor is the documented contract instead.
   * The object values are LIVE references — the gates drive the same
   * instances the game steps and may mutate entity fields (ghost mode /
   * timers) directly. `resetPositions()` stays callable for the same
   * reason: it is a stable lifecycle entry point the reset semantics are
   * tested through.
   */
  debugSnapshot(): {
    state: GameState;
    score: number;
    highScore: number;
    lives: number;
    level: number;
    time: number;
    freezeTimer: number;
    frozenGhost: GhostName | null;
    readyTimer: number;
    pac: Pacman;
    ghosts: Ghost[];
    popups: ScorePopup[];
    particles: Particle[];
    maze: Maze;
    ai: GhostAI;
    bonus: ActiveBonus | null;
    dotsEaten: number;
    house: HouseDebugView;
    cutscene: { name: CutsceneName; t: number } | null;
  } {
    return {
      state: this.state,
      score: this.score,
      highScore: this.highScore,
      lives: this.lives,
      level: this.level,
      time: this.time,
      freezeTimer: this.freezeTimer,
      frozenGhost: this.frozenGhost,
      readyTimer: this.readyTimer,
      pac: this.pac,
      ghosts: this.ghosts,
      popups: this.popups,
      particles: this.particles,
      maze: this.maze,
      ai: this.ai,
      bonus: this.bonus,
      dotsEaten: this.dotsEaten,
      house: this.houseDebug,
      cutscene:
        this.state === 'cutscene' && this.cutsceneName
          ? { name: this.cutsceneName, t: this.cutsceneTimer }
          : null,
    };
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('pointerdown', this.onPointerDown);
    this.audio.stopSiren();
  }
}
