// made by wisd0me 2026

import type { BonusName } from './bonus.ts'; // type-only: bonus.ts imports TILE from here

export const TILE = 18;
export const COLS = 28;
export const ROWS = 31;

/**
 * How much larger than its 504x600 logical grid the game renders by default.
 * Purely visual: TILE, px/s speeds and tile-centre math stay in logical units.
 * Overridable per run with `?scale=`, localStorage `blueberry-pacman.scale`, or
 * `data-scale` on the canvas (see src/scale.ts).
 */
export const DEFAULT_DISPLAY_SCALE = 1.18;

/**
 * Global pace multiplier for movement and entity animation (1 = original speed).
 * Applied to Pac-Man's and the ghosts' px/s speeds, the ghost house exit run,
 * the idle house bob and the mouth/wiggle animation rates, so the whole board
 * slows down together. State timers (READY!, hitstop, death, level) are real
 * seconds and stay untouched.
 */
export const SPEED_SCALE = 0.9;

/**
 * Arcade cornering windows, in logical px around the centre of the junction
 * Pac-Man is heading for (ghosts ignore them and still turn on the centre).
 *
 *  - PRE:  a buffered perpendicular turn starts here as a diagonal cut across
 *          the corner — 3 px on the original 8 px tile, so 0.375 of ours.
 *  - POST: a turn pressed this late still snaps back onto the centre instead of
 *          costing the player a whole tile.
 */
export const CORNER_PRE_WINDOW = TILE * 0.375;
export const CORNER_POST_WINDOW = TILE * 0.32;

/**
 * How long a buffered turn survives without executing (~220 ms, about 1.5
 * tiles of travel). Long enough to cover the corner windows, short enough that
 * a key mashed in a straight corridor cannot hijack a junction much later.
 */
export const INPUT_BUFFER_TTL = 0.22;

/**
 * Hitstop length, in seconds, when Pac-Man eats a frightened ghost.
 *
 * Entity movement, the ghost-house/AI timers and the score popups all hold
 * still for this long while Pac-Man and the swallowed ghost are hidden and the
 * combo value (200/400/800/1600) is shown where the ghost died. When it ends the
 * ghost resumes in `eaten` (eyes-only) state, heading back to the house.
 */
export const GHOST_EAT_FREEZE_DURATION = 1.2;

/** Classic 1980 arcade dot-eating micro-pause, normalised to a 60 Hz tick. */
export const DOT_EAT_FREEZE_DURATION = 1 / 60;
export const ENERGIZER_EAT_FREEZE_DURATION = 3 / 60;

/** How long a score popup floats and fades once the hitstop around it ends. */
export const SCORE_POPUP_LIFE = 1;

/** Tile semantics encoded as single characters in the maze layout strings. */
export const enum Tile {
  Empty = ' ',
  Wall = '#',
  Blueberry = '.',
  SuperBlueberry = 'o',
  Gate = '-',
  Tunnel = 'T',
}

export interface Vec2 {
  x: number;
  y: number;
}

export type Direction = 'up' | 'down' | 'left' | 'right' | 'none';

export const DIR_VECTORS: Record<Direction, Vec2> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  none: { x: 0, y: 0 },
};

export const OPPOSITE: Record<Direction, Direction> = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left',
  none: 'none',
};

export type GhostName = 'blinky' | 'pinky' | 'inky' | 'clyde';

export type GhostMode = 'house' | 'leaving' | 'scatter' | 'chase' | 'frightened' | 'eaten';

export type GameState =
  | 'ready'
  | 'cutscene'
  | 'playing'
  | 'paused'
  | 'dying'
  | 'levelComplete'
  | 'gameOver'
  | 'glitch';

export interface Entity {
  /** Position in pixels (center of entity). */
  x: number;
  y: number;
  dir: Direction;
  speed: number;
  /**
   * Set while a diagonal corner cut is still dragging the old axis onto the new
   * corridor's centreline (Pac-Man only; ghosts never have one).
   */
  cornerLane?: Vec2 | null;
}

/** A turn the player buffered, plus the time left before it is dropped. */
export interface BufferedInput {
  dir: Direction;
  ttl: number;
}

export interface Pacman extends Entity {
  mouthAngle: number;
  mouthOpen: boolean;
  inputQueue: BufferedInput[];
  /** Remaining micro-pause seconds from eating a dot/energizer (0 = no pause). */
  eatPauseTimer: number;
  /**
   * Render-only facing. dir goes 'none' at a wall stop, but the sprite must
   * keep looking at the wall it hit instead of snapping to DIR_ANGLE.none
   * (right). Updated whenever dir is a real direction.
   */
  facing: Direction;
}

export interface Ghost extends Entity {
  name: GhostName;
  mode: GhostMode;
  houseTimer: number;
  scatterTarget: Vec2;
  reversePending: boolean;
  wigglePhase: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface ScorePopup {
  x: number;
  y: number;
  value: number;
  life: number;
  /** Overrides the numeric text (e.g. '1UP'); renderer falls back to value. */
  label?: string;
}

export interface HudData {
  score: number;
  highScore: number;
  lives: number;
  level: number;
  /** Distinct bonus-per-level for the bottom history band (see bonus.ts). */
  bonusHistory: BonusName[];
}

export function pixelToCol(x: number): number {
  return Math.floor(x / TILE);
}

export function pixelToRow(y: number): number {
  return Math.floor(y / TILE);
}

export function wrapCol(col: number): number {
  if (col < 0) return COLS - 1;
  if (col >= COLS) return 0;
  return col;
}
