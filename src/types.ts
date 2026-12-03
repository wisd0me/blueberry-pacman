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
 * Hitstop length, in seconds, when Pac-Man eats a frightened ghost.
 *
 * Entity movement, the ghost-house/AI timers and the score popups all hold
 * still for this long while Pac-Man and the swallowed ghost are hidden and the
 * combo value (200/400/800/1600) is shown where the ghost died. When it ends the
 * ghost resumes in `eaten` (eyes-only) state, heading back to the house.
 */
export const GHOST_EAT_FREEZE_DURATION = 1.2;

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
  | 'playing'
  | 'paused'
  | 'dying'
  | 'levelComplete'
  | 'gameOver'
  | 'win';

export interface Entity {
  /** Position in pixels (center of entity). */
  x: number;
  y: number;
  dir: Direction;
  speed: number;
}

export interface Pacman extends Entity {
  mouthAngle: number;
  mouthOpen: boolean;
  inputQueue: Direction[];
}

export interface Ghost extends Entity {
  name: GhostName;
  mode: GhostMode;
  /** Ticks remaining before frightened mode ends (shared timer mirrored here for blinking logic). */
  frightTimer: number;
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
}

export interface HudData {
  score: number;
  highScore: number;
  lives: number;
  level: number;
}

export function tileCenter(col: number, row: number): Vec2 {
  return { x: col * TILE + TILE / 2, y: row * TILE + TILE / 2 };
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
