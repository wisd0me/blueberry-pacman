// made by wisd0me 2026

import {
  COLS,
  Direction,
  DIR_VECTORS,
  Ghost,
  Pacman,
  ROWS,
  pixelToCol,
  pixelToRow,
  wrapCol,
} from './types.ts';
import { Maze, GHOST_HOUSE } from './maze.ts';
import { canGo } from './entities.ts';

export type GlobalMode = 'scatter' | 'chase';

/** Classic-style scatter/chase wave durations in seconds. */
const SCHEDULE: number[] = [7, 20, 7, 20, 5, 20, 5, Infinity];

const SCARED_DURATION = 6; // arcade Level-1 clock; flashing in the last 2s
const SCARED_DURATION_LATE = 5; // levels 5+

/** Directions in Pac-Man's tie-break priority order. */
const DIR_ORDER: Direction[] = ['up', 'left', 'down', 'right'];

/* ---------------------------------------------------------------------------
 * Cruise Elroy — Blinky accelerates as the board empties (arcade thresholds:
 * the Elroy-1 dot count grows with level, Elroy-2 is the "no outrunning Red"
 * endgame stretch). Pure functions so the gate can table-test them without a
 * Game. While Elroy is active, Blinky also ignores scheduled mode reversals.
 * ------------------------------------------------------------------------- */

/** Dots remaining that trigger Elroy 1, by level (arcade table). */
export function elroy1Dots(level: number): number {
  return level === 1 ? 20 : level <= 4 ? 30 : level <= 8 ? 40 : 50;
}

/** Dots remaining that trigger Elroy 2, by level (arcade table). */
export function elroy2Dots(level: number): number {
  return level <= 1 ? 5 : level <= 4 ? 10 : level <= 8 ? 15 : 20;
}

export const ELROY1_SPEED_BONUS = 8;
export const ELROY2_SPEED_BONUS = 14;
/** Roaming ghost speed base (px/s; +3/level → 90 at Level 1, the arcade's
 * 75/80 ratio against Pac-Man's base 96). */
export const GHOST_SPEED_BASE = 87;
/** Roaming ghost speed ceiling without Elroy. */
export const GHOST_SPEED_MAX = 104;
/** Elroy 2 ceiling — above Pac-Man's max, so the endgame squeeze is real. */
export const ELROY_SPEED_MAX = 118;

/* ---------------------------------------------------------------------------
 * Eyes-home routing. Greedy `stepToward` cannot guide eaten eyes into the
 * house: the interior is sealed except the two-tile gate on gateRow, so any
 * approach that strays off the door columns has no locally-shortening move
 * and the eyes orbit the house forever (the arcade precomputes a route for
 * exactly this reason). We BFS a static distance-to-home field over the
 * fixed layout and let the eyes descend it; ties prefer continuing forward.
 * ------------------------------------------------------------------------- */

/** BFS distance-to-(doorCol, insideRow) with gate passability, per maze. */
const HOME_FIELD_CACHE = new WeakMap<Maze, Int32Array>();

export function eyesHomeField(maze: Maze): Int32Array {
  const cached = HOME_FIELD_CACHE.get(maze);
  if (cached) return cached;
  const field = new Int32Array(COLS * ROWS).fill(-1);
  const start = GHOST_HOUSE.insideRow * COLS + GHOST_HOUSE.doorCol;
  field[start] = 0;
  const queue: number[] = [start];
  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head];
    const col = idx % COLS;
    const row = (idx - col) / COLS;
    for (const d of DIR_ORDER) {
      const v = DIR_VECTORS[d];
      const nc = wrapCol(col + v.x);
      const nr = row + v.y;
      if (nr < 0 || nr >= ROWS) continue;
      const nIdx = nr * COLS + nc;
      if (field[nIdx] !== -1) continue;
      // Same passability the eyes' movement uses: walls block, gate opens.
      if (!canGo(maze, col, row, d, true)) continue;
      field[nIdx] = field[idx] + 1;
      queue.push(nIdx);
    }
  }
  HOME_FIELD_CACHE.set(maze, field);
  return field;
}

/** Cruise Elroy speed bonus for Blinky given dots remaining (0 / +8 / +14). */
export function elroySpeedBonus(level: number, dotsLeft: number): number {
  if (dotsLeft <= elroy2Dots(level)) return ELROY2_SPEED_BONUS;
  if (dotsLeft <= elroy1Dots(level)) return ELROY1_SPEED_BONUS;
  return 0;
}

export class GhostAI {
  globalMode: GlobalMode = 'scatter';
  private scheduleIndex = 0;
  private modeTimer = SCHEDULE[0];
  frightTimer = 0;
  level = 1;
  /**
   * Xorshift32 state for junction tie-breaks. The arcade breaks distance ties
   * with pseudo-randomness so ghosts don't march in lockstep at symmetric
   * junctions; ours is SEEDED per reset (level-derived) so a level's ghost
   * choreography replays identically — gates and debugging keep that.
   */
  private tieSeed = 0;

  reset(level: number): void {
    this.level = level;
    this.globalMode = 'scatter';
    this.scheduleIndex = 0;
    this.modeTimer = SCHEDULE[0];
    this.frightTimer = 0;
    // Knuth multiply + golden-ratio constant: distinct levels get distant
    // seeds, and the fallback keeps the state non-zero (xorshift requirement).
    this.tieSeed = (Math.imul(level, 2654435761) >>> 0) || 0x9e3779b9;
  }

  get frightened(): boolean {
    return this.frightTimer > 0;
  }

  frightenedEndingSoon(): boolean {
    return this.frightTimer > 0 && this.frightTimer < 2;
  }

  startFrightened(): void {
    this.frightTimer = this.level >= 5 ? SCARED_DURATION_LATE : SCARED_DURATION;
  }

  /**
   * Tick scatter/chase waves and the frightened countdown.
   * Returns true when a scatter<->chase switch happened (ghosts must reverse).
   */
  update(dt: number): boolean {
    if (this.frightTimer > 0) {
      this.frightTimer = Math.max(0, this.frightTimer - dt);
      return false;
    }
    this.modeTimer -= dt;
    if (this.modeTimer <= 0 && this.scheduleIndex < SCHEDULE.length - 1) {
      this.scheduleIndex++;
      this.modeTimer = SCHEDULE[this.scheduleIndex];
      this.globalMode = this.globalMode === 'scatter' ? 'chase' : 'scatter';
      return true;
    }
    return false;
  }

  private targetTile(ghost: Ghost, pac: Pacman, blinky: Ghost): { x: number; y: number } {
    const mode = ghost.mode === 'scatter' || ghost.mode === 'chase' ? ghost.mode : this.globalMode;
    if (mode === 'scatter') return ghost.scatterTarget;

    const pc = pixelToCol(pac.x);
    const pr = pixelToRow(pac.y);
    // dir is 'none' only before the first input; `facing` is what Pac-Man is
    // actually pointed at (the phantom 'left' used to pull Pinky/Inky's aim
    // sideways while he sat still at spawn).
    const pv = DIR_VECTORS[pac.dir === 'none' ? pac.facing : pac.dir];

    switch (ghost.name) {
      case 'blinky':
        return { x: pc, y: pr };
      case 'pinky':
        return { x: pc + pv.x * 4, y: pr + pv.y * 4 };
      case 'inky': {
        const ax = pc + pv.x * 2;
        const ay = pr + pv.y * 2;
        const bc = pixelToCol(blinky.x);
        const br = pixelToRow(blinky.y);
        return { x: ax + (ax - bc), y: ay + (ay - br) };
      }
      case 'clyde': {
        const gc = pixelToCol(ghost.x);
        const gr = pixelToRow(ghost.y);
        const d = Math.hypot(pc - gc, pr - gr);
        return d > 8 ? { x: pc, y: pr } : ghost.scatterTarget;
      }
    }
    // Exhaustive over GhostName today; a future 5th personality must be added
    // above, and this fallback keeps the return type honest meanwhile.
    return ghost.scatterTarget;
  }

  /**
   * Direction choice at a tile center. Handles frightened randomness,
   * forced reversal on mode switches, and per-personality targeting.
   */
  decide(ghost: Ghost, maze: Maze, pac: Pacman, blinky: Ghost, col: number, row: number): Direction {
    const canGate = ghost.mode === 'eaten';

    if (ghost.mode === 'eaten') {
      return this.stepHome(maze, col, row);
    }

    if (ghost.reversePending) {
      ghost.reversePending = false;
      const back = { up: 'down', down: 'up', left: 'right', right: 'left' } as const;
      const d = back[ghost.dir === 'none' ? 'up' : ghost.dir];
      if (canGo(maze, col, row, d, canGate)) return d;
    }

    if (ghost.mode === 'frightened' || this.frightTimer > 0) {
      const options = DIR_ORDER.filter(
        (d) => d !== opposite(ghost.dir) && canGo(maze, col, row, d, false),
      );
      if (options.length === 0) return opposite(ghost.dir);
      return options[Math.floor(Math.random() * options.length)];
    }

    return this.stepToward(ghost, maze, col, row, this.targetTile(ghost, pac, blinky), false);
  }

  /**
   * Eaten-eyes direction: follow the BFS home field down to the house.
   * Distance strictly decreases (BFS property) except when the only way out
   * of a wrong turn is backtracking, which the no-reverse rule would turn
   * into a wobble — so here reversing is legal whenever it shortens home.
   */
  private stepHome(maze: Maze, col: number, row: number): Direction {
    const field = eyesHomeField(maze);
    let best: Direction = 'none';
    // Staying put is never better than moving: only strictly-shorter steps.
    let bestDist = field[row * COLS + col];
    for (const d of DIR_ORDER) {
      if (!canGo(maze, col, row, d, true)) continue;
      const v = DIR_VECTORS[d];
      const nc = wrapCol(col + v.x);
      const nr = row + v.y;
      if (nr < 0 || nr >= ROWS) continue;
      const dist = field[nr * COLS + nc];
      if (dist === -1 || dist >= bestDist) continue;
      best = d;
      bestDist = dist;
    }
    return best;
  }

  private stepToward(
    ghost: Ghost,
    maze: Maze,
    col: number,
    row: number,
    target: { x: number; y: number },
    canGate: boolean,
  ): Direction {
    const options = DIR_ORDER.filter(
      (d) => d !== opposite(ghost.dir) && canGo(maze, col, row, d, canGate),
    );
    if (options.length === 0) {
      const all = DIR_ORDER.filter((d) => canGo(maze, col, row, d, canGate));
      if (all.length === 0) return 'none';
      return all[0];
    }
    let best: Direction[] = [];
    let bestDist = Infinity;
    for (const d of options) {
      const v = DIR_VECTORS[d];
      const nc = col + v.x;
      const nr = row + v.y;
      const dx = nc - target.x;
      const dy = nr - target.y;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = [d];
      } else if (dist === bestDist) {
        best.push(d);
      }
    }
    if (best.length === 1) return best[0];
    return best[this.nextTieRoll(best.length)];
  }

  /** Seeded xorshift roll in [0, n) — consumed once per broken tie. */
  private nextTieRoll(n: number): number {
    let s = this.tieSeed;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.tieSeed = s >>> 0;
    return Math.floor((this.tieSeed / 0x100000000) * n);
  }
}

function opposite(d: Direction): Direction {
  switch (d) {
    case 'up': return 'down';
    case 'down': return 'up';
    case 'left': return 'right';
    case 'right': return 'left';
    default: return 'none';
  }
}
