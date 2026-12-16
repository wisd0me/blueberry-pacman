// made by wisd0me 2026

import {
  COLS,
  Direction,
  DIR_VECTORS,
  Ghost,
  GhostName,
  Pacman,
  ROWS,
  SPEED_SCALE,
  Tile,
  CORNER_PRE_WINDOW,
  CORNER_POST_WINDOW,
  INPUT_BUFFER_TTL,
  Vec2,
  OPPOSITE,
  TILE,
  pixelToCol,
  pixelToRow,
  wrapCol,
} from './types.ts';
import { Maze, GHOST_HOUSE } from './maze.ts';

const MAX_INPUT = 2;

export function createPacman(level: number = 1): Pacman {
  return {
    x: 12 * TILE + TILE / 2,
    y: 26 * TILE + TILE / 2,
    dir: 'left',
    speed: (96 + Math.min(level - 1, 4) * 4) * SPEED_SCALE,
    mouthAngle: 0.25,
    mouthOpen: true,
    inputQueue: [],
    eatPauseTimer: 0,
    facing: 'left',
  };
}

const GHOST_SPAWNS: Record<GhostName, { col: number; row: number; scatter: { x: number; y: number } }> = {
  blinky: { col: GHOST_HOUSE.doorCol, row: GHOST_HOUSE.exitRow, scatter: { x: 25, y: 0 } },
  pinky: { col: GHOST_HOUSE.doorCol, row: GHOST_HOUSE.insideRow, scatter: { x: 2, y: 0 } },
  inky: { col: GHOST_HOUSE.doorCol - 2, row: GHOST_HOUSE.insideRow, scatter: { x: 27, y: 30 } },
  clyde: { col: GHOST_HOUSE.doorCol + 2, row: GHOST_HOUSE.insideRow, scatter: { x: 0, y: 30 } },
};

export function createGhost(name: GhostName, mode: Ghost['mode'] = 'house'): Ghost {
  const spawn = GHOST_SPAWNS[name];
  return {
    x: spawn.col * TILE + TILE / 2,
    y: spawn.row * TILE + TILE / 2,
    dir: 'up',
    // Game.updateGhost overwrites this every playing tick, but the headless
    // gates step ghosts directly — a sane non-zero default is part of the
    // constructor contract.
    speed: 88,
    name,
    mode,
    houseTimer: 0,
    scatterTarget: spawn.scatter,
    reversePending: false,
    wigglePhase: Math.random() * Math.PI * 2,
  };
}

export function queueInput(pac: Pacman, dir: Direction): void {
  if (dir === 'none') return;
  if (pac.inputQueue.length >= MAX_INPUT) pac.inputQueue.shift();
  if (pac.inputQueue[pac.inputQueue.length - 1]?.dir === dir) return;
  pac.inputQueue.push({ dir, ttl: INPUT_BUFFER_TTL });
}

/** Age the buffered turns; a turn nobody used is dropped once its TTL runs out. */
function ageInputBuffer(pac: Pacman, dt: number): void {
  for (let i = pac.inputQueue.length - 1; i >= 0; i--) {
    pac.inputQueue[i].ttl -= dt;
    if (pac.inputQueue[i].ttl <= 0) pac.inputQueue.splice(i, 1);
  }
}

export function canGo(
  maze: Maze,
  col: number,
  row: number,
  dir: Direction,
  canPassGate: boolean,
): boolean {
  if (dir === 'none') return false;
  const v = DIR_VECTORS[dir];
  const nc = wrapCol(col + v.x);
  const nr = row + v.y;
  if (nr < 0 || nr >= ROWS) return false;
  const t = maze.tileAt(nc, nr);
  if (t === Tile.Wall) return false;
  if (t === Tile.Gate) return canPassGate;
  return true;
}

function wrapEntity(e: { x: number }): void {
  const W = COLS * TILE;
  if (e.x < -TILE / 2) e.x += W + TILE;
  else if (e.x > W + TILE / 2) e.x -= W + TILE;
}

/**
 * Tile centre the entity is heading towards along `v`.
 *
 * The entity is either still short of its own tile centre (aim at that centre)
 * or has already drifted past it while travelling (aim at the centre of the
 * NEXT tile). Aiming at the current tile centre in the second case would drag
 * the entity backwards and cancel out the movement made in the previous frame.
 */
function nextCenter(x: number, y: number, v: Vec2): Vec2 {
  const cx = pixelToCol(x) * TILE + TILE / 2;
  const cy = pixelToRow(y) * TILE + TILE / 2;
  const past = (x - cx) * v.x + (y - cy) * v.y; // signed offset along the travel axis
  if (past > 1e-6) return { x: cx + v.x * TILE, y: cy + v.y * TILE };
  return { x: cx, y: cy };
}

interface StepOptions {
  canPassGate: boolean;
  /**
   * Invoked when the entity may take a turn; return the direction to take, or
   * null to keep going. Called on tile centres, and — when `cornering` is on —
   * also inside the corner windows (`corner === true`) with the junction
   * tile's coordinates. The callback consumes whatever it returns.
   */
  onCenter: (col: number, row: number, corner: boolean) => Direction | null;
  /** Invoked when the entity may not continue straight; return a fallback direction, or null to stop. */
  onBlocked?: (col: number, row: number) => Direction | null;
  /**
   * Arcade cornering for Pac-Man: a buffered perpendicular turn starts inside
   * the corner windows instead of waiting for the entity to land on the
   * junction centre. Ghosts leave this off — the AI decides on centres, and a
   * ghost that cut corners would desync from its own tile logic.
   */
  cornering?: boolean;
}

function isPerpendicular(a: Direction, b: Direction): boolean {
  return DIR_VECTORS[a].x * DIR_VECTORS[b].x + DIR_VECTORS[a].y * DIR_VECTORS[b].y === 0;
}

/** Centre of the tile nearest (x, y) — the junction a corner cut aims for. */
function nearestCenter(x: number, y: number): Vec2 {
  return {
    x: Math.round((x - TILE / 2) / TILE) * TILE + TILE / 2,
    y: Math.round((y - TILE / 2) / TILE) * TILE + TILE / 2,
  };
}

/**
 * Walk the off-lane axis back onto the exit corridor's centreline at the travel
 * rate. The target is the junction captured when the cut started, so it never
 * flips reference mid-cut.
 */
function closeLane(e: LaneEntity, budget: number): void {
  const t = e.cornerLane;
  if (!t) return;
  const v = DIR_VECTORS[e.dir];
  const off = v.x !== 0 ? e.y - t.y : e.x - t.x;
  if (Math.abs(off) <= budget) {
    if (v.x !== 0) e.y = t.y;
    else e.x = t.x;
    e.cornerLane = null;
    return;
  }
  const pull = Math.sign(off) * budget;
  if (v.x !== 0) e.y -= pull;
  else e.x -= pull;
}

/**
 * Delta-time movement that only changes direction on tile centers.
 *
 * With `cornering` (Pac-Man only) a buffered perpendicular turn is honoured
 * inside two windows around the junction centre, like the 1980 cabinet:
 *
 *  - **Pre-window** (`CORNER_PRE_WINDOW` before the centre): commit the turn and
 *    step along the new axis while the old axis closes on the centreline at the
 *    same rate — a diagonal slice across the corner. Both corridors are checked
 *    before turning, and the old axis is back on the centreline after at most
 *    `CORNER_PRE_WINDOW` px of travel — i.e. before the entity leaves the
 *    junction tile — so the diagonal can never touch a wall tile and no
 *    blueberry is skipped.
 *  - **Post-window** (`CORNER_POST_WINDOW` past the centre): a keypress that
 *    landed a frame late snaps back onto the centre and takes the side corridor
 *    instead of costing a whole tile. Only fires on a real direction change
 *    into an open corridor, so it cannot reproduce the old zero-displacement
 *    centre jitter.
 */
interface LaneEntity {
  x: number;
  y: number;
  dir: Direction;
  speed: number;
  /** Set while a corner cut is still dragging the old axis onto the new lane. */
  cornerLane?: Vec2 | null;
}

function moveAlongGrid(
  e: LaneEntity,
  maze: Maze,
  dt: number,
  opts: StepOptions,
): void {
  let dist = e.speed * dt;
  if (opts.cornering) closeLane(e, dist);
  let guard = 0;
  // Set right after a corner cut so the centre branch does not immediately ask
  // for another turn and override it with the next buffered input.
  let justTurned = false;
  while (dist > 1e-6 && guard++ < 12) {
    const v = DIR_VECTORS[e.dir];

    if (opts.cornering && !justTurned && !e.cornerLane) {
      const j = nearestCenter(e.x, e.y);
      const along = (e.x - j.x) * v.x + (e.y - j.y) * v.y; // <0 approaching, >0 past
      const inPre = along < -1e-9 && -along <= CORNER_PRE_WINDOW;
      const inPost = along > 1e-9 && along <= CORNER_POST_WINDOW;
      if (inPre || inPost) {
        const col = wrapCol(pixelToCol(j.x));
        const row = pixelToRow(j.y);
        const turn = opts.onCenter(col, row, true);
        if (turn && turn !== e.dir && isPerpendicular(e.dir, turn) && canGo(maze, col, row, turn, opts.canPassGate)) {
          const nv = DIR_VECTORS[turn];
          e.dir = turn;
          justTurned = true;
          if (inPre) {
            // Diagonal cut: the frame's distance along the new axis while the old
            // axis closes on the junction centreline at the same rate, never past
            // it. The residual is finished by closeLane on the following frames.
            const move = Math.min(dist, TILE);
            const pull = Math.min(move, -along);
            e.x += nv.x * move + v.x * pull;
            e.y += nv.y * move + v.y * pull;
            e.cornerLane = { x: j.x, y: j.y };
            dist -= move;
            continue;
          }
          e.x = j.x; // late input: snap back onto the junction centre
          e.y = j.y;
          continue;
        }
      }
    }

    const target = nextCenter(e.x, e.y, v);
    const toCenter = (target.x - e.x) * v.x + (target.y - e.y) * v.y;

    if (toCenter > 1e-6) {
      const step = Math.min(dist, toCenter);
      e.x += v.x * step;
      e.y += v.y * step;
      dist -= step;
      continue;
    }

    // Exactly on a tile center: decide the next direction.
    e.x = target.x;
    e.y = target.y;
    const col = wrapCol(pixelToCol(e.x));
    const row = pixelToRow(e.y);

    const wanted = justTurned ? null : opts.onCenter(col, row, false);
    justTurned = false;
    if (wanted && wanted !== e.dir && canGo(maze, col, row, wanted, opts.canPassGate)) {
      e.dir = wanted;
      e.cornerLane = null;
      continue;
    }

    if (e.dir !== 'none' && canGo(maze, col, row, e.dir, opts.canPassGate)) {
      e.x += v.x * dist;
      e.y += v.y * dist;
    } else {
      const fallback = opts.onBlocked?.(col, row) ?? null;
      e.dir = fallback && canGo(maze, col, row, fallback, opts.canPassGate) ? fallback : 'none';
      e.cornerLane = null;
    }
    dist = 0;
  }
  wrapEntity(e);
}

/**
 * Ping-pong Pac-Man's jaw. Shared with the cutscene presenter, which never
 * runs stepPacman but must still show him clamping like in the real game.
 */
export function animateMouth(pac: Pacman, dt: number): void {
  const swing = 9 * SPEED_SCALE * dt * 0.7; // 30% slower jaw animation
  if (pac.mouthOpen) {
    pac.mouthAngle += swing;
    if (pac.mouthAngle >= 0.32) pac.mouthOpen = false;
  } else {
    pac.mouthAngle -= swing;
    if (pac.mouthAngle <= 0.03) pac.mouthOpen = true;
  }
  if (pac.dir === 'none') pac.mouthAngle = 0.22;
}

/** Advance Pac-Man with delta-time movement, arcade cornering and a buffered input queue. */
export function stepPacman(pac: Pacman, maze: Maze, dt: number): void {
  ageInputBuffer(pac, dt);

  // Mouth animation
  animateMouth(pac, dt);

  // Dot-eat micro-pause: shave this tick's movement without losing sub-frame
  // precision across refresh rates. Input buffering and the mouth keep running
  // at full dt; ghosts are never throttled by this.
  let moveDt = dt;
  if (pac.eatPauseTimer > 0) {
    const consumed = Math.min(pac.eatPauseTimer, moveDt);
    pac.eatPauseTimer -= consumed;
    moveDt -= consumed;
  }
  if (moveDt <= 1e-6) return;

  moveAlongGrid(pac, maze, moveDt, {
    canPassGate: false,
    cornering: true,
    onCenter: (col, row, corner) => {
      // Try buffered turns (first valid wins). A buffered turn that the wall
      // blocks stays in the queue until it expires or the player overrides it.
      for (let i = 0; i < pac.inputQueue.length; i++) {
        const d = pac.inputQueue[i].dir;
        if (d === pac.dir) continue;
        // Reversals stay a centre-only move; corner cuts are 90° turns.
        if (corner && !isPerpendicular(pac.dir, d)) continue;
        if (canGo(maze, col, row, d, false)) {
          pac.inputQueue.splice(i, 1);
          return d;
        }
      }
      return null;
    },
  });

  // Track render facing after the step: turns apply immediately, and a wall
  // stop (dir -> 'none') keeps the sprite looking at the wall instead of
  // snapping to face right.
  if (pac.dir !== 'none') pac.facing = pac.dir;
}

/**
 * Advance a ghost. `decide` is invoked whenever the ghost reaches a tile center
 * and returns the direction it wants to take next (or 'none' to keep going).
 */
export function stepGhost(
  ghost: Ghost,
  maze: Maze,
  dt: number,
  canPassGate: boolean,
  decide: (col: number, row: number) => Direction,
): void {
  ghost.wigglePhase += dt * 6 * SPEED_SCALE;
  moveAlongGrid(ghost, maze, dt, {
    canPassGate,
    onCenter: (col, row) => {
      const wanted = decide(col, row);
      return wanted === 'none' ? null : wanted;
    },
    onBlocked: (col, row) => {
      // Should not happen with a sane AI; recover by reversing.
      const back = OPPOSITE[ghost.dir];
      return back === 'none' ? null : (canGo(maze, col, row, back, canPassGate) ? back : null);
    },
  });
}

export function entitiesCollide(a: { x: number; y: number }, b: { x: number; y: number }, radius: number): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy < radius * radius;
}
