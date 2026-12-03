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
  Vec2,
  OPPOSITE,
  TILE,
  pixelToCol,
  pixelToRow,
  wrapCol,
} from './types.ts';
import { Maze } from './maze.ts';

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
  };
}

const GHOST_SPAWNS: Record<GhostName, { col: number; row: number; scatter: { x: number; y: number } }> = {
  blinky: { col: 13, row: 11, scatter: { x: 25, y: 0 } },
  pinky: { col: 13, row: 15, scatter: { x: 2, y: 0 } },
  inky: { col: 11, row: 15, scatter: { x: 27, y: 30 } },
  clyde: { col: 15, row: 15, scatter: { x: 0, y: 30 } },
};

export function createGhost(name: GhostName, mode: Ghost['mode'] = 'house'): Ghost {
  const spawn = GHOST_SPAWNS[name];
  return {
    x: spawn.col * TILE + TILE / 2,
    y: spawn.row * TILE + TILE / 2,
    dir: 'up',
    speed: 88,
    name,
    mode,
    frightTimer: 0,
    houseTimer: 0,
    scatterTarget: spawn.scatter,
    reversePending: false,
    wigglePhase: Math.random() * Math.PI * 2,
  };
}

export function queueInput(pac: Pacman, dir: Direction): void {
  if (dir === 'none') return;
  if (pac.inputQueue.length >= MAX_INPUT) pac.inputQueue.shift();
  if (pac.inputQueue[pac.inputQueue.length - 1] === dir) return;
  pac.inputQueue.push(dir);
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
  /** Invoked when the entity sits exactly on a tile centre; return a turn, or null to keep going. */
  onCenter: (col: number, row: number) => Direction | null;
  /** Invoked when the entity may not continue straight; return a fallback direction, or null to stop. */
  onBlocked?: (col: number, row: number) => Direction | null;
}

/** Delta-time movement that only changes direction on tile centers. */
function moveAlongGrid(
  e: { x: number; y: number; dir: Direction; speed: number },
  maze: Maze,
  dt: number,
  opts: StepOptions,
): void {
  let dist = e.speed * dt;
  let guard = 0;
  while (dist > 1e-6 && guard++ < 12) {
    const v = DIR_VECTORS[e.dir];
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

    const wanted = opts.onCenter(col, row);
    if (wanted && wanted !== e.dir && canGo(maze, col, row, wanted, opts.canPassGate)) {
      e.dir = wanted;
      continue;
    }

    if (e.dir !== 'none' && canGo(maze, col, row, e.dir, opts.canPassGate)) {
      e.x += v.x * dist;
      e.y += v.y * dist;
    } else {
      const fallback = opts.onBlocked?.(col, row) ?? null;
      e.dir = fallback && canGo(maze, col, row, fallback, opts.canPassGate) ? fallback : 'none';
    }
    dist = 0;
  }
  wrapEntity(e);
}

/** Advance Pac-Man with delta-time movement and buffered input turns at tile centers. */
export function stepPacman(pac: Pacman, maze: Maze, dt: number): void {
  // Mouth animation
  const swing = 9 * SPEED_SCALE * dt;
  if (pac.mouthOpen) {
    pac.mouthAngle += swing;
    if (pac.mouthAngle >= 0.32) pac.mouthOpen = false;
  } else {
    pac.mouthAngle -= swing;
    if (pac.mouthAngle <= 0.03) pac.mouthOpen = true;
  }
  if (pac.dir === 'none') pac.mouthAngle = 0.22;

  moveAlongGrid(pac, maze, dt, {
    canPassGate: false,
    onCenter: (col, row) => {
      // Try buffered turns (first valid wins).
      for (let i = 0; i < pac.inputQueue.length; i++) {
        const d = pac.inputQueue[i];
        if (d !== pac.dir && canGo(maze, col, row, d, false)) {
          pac.inputQueue.splice(i, 1);
          return d;
        }
      }
      return null;
    },
  });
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
