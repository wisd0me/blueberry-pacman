import {
  COLS,
  Direction,
  DIR_VECTORS,
  Ghost,
  GhostName,
  Pacman,
  ROWS,
  Tile,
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
    speed: 96 + Math.min(level - 1, 4) * 4,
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

/** Advance Pac-Man with delta-time movement and buffered input turns at tile centers. */
export function stepPacman(pac: Pacman, maze: Maze, dt: number): void {
  // Mouth animation
  const swing = 9 * dt;
  if (pac.mouthOpen) {
    pac.mouthAngle += swing;
    if (pac.mouthAngle >= 0.32) pac.mouthOpen = false;
  } else {
    pac.mouthAngle -= swing;
    if (pac.mouthAngle <= 0.03) pac.mouthOpen = true;
  }
  if (pac.dir === 'none') pac.mouthAngle = 0.22;

  let dist = pac.speed * dt;
  let guard = 0;
  while (dist > 1e-6 && guard++ < 12) {
    const col = pixelToCol(pac.x);
    const row = pixelToRow(pac.y);
    const cx = col * TILE + TILE / 2;
    const cy = row * TILE + TILE / 2;
    const v = DIR_VECTORS[pac.dir];
    const toCenter = (cx - pac.x) * v.x + (cy - pac.y) * v.y;

    if (toCenter > 1e-6) {
      const step = Math.min(dist, toCenter);
      pac.x += v.x * step;
      pac.y += v.y * step;
      dist -= step;
      continue;
    }

    // Arrived at a tile center: try buffered turns (first valid wins).
    pac.x = cx;
    pac.y = cy;
    let turned = false;
    for (let i = 0; i < pac.inputQueue.length; i++) {
      const d = pac.inputQueue[i];
      if (d !== pac.dir && canGo(maze, col, row, d, false)) {
        pac.dir = d;
        pac.inputQueue.splice(i, 1);
        turned = true;
        break;
      }
    }
    if (turned) continue;

    if (pac.dir !== 'none' && canGo(maze, col, row, pac.dir, false)) {
      pac.x += v.x * dist;
      pac.y += v.y * dist;
    } else {
      pac.dir = 'none';
    }
    dist = 0;
  }
  wrapEntity(pac);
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
  ghost.wigglePhase += dt * 6;
  let dist = ghost.speed * dt;
  let guard = 0;
  while (dist > 1e-6 && guard++ < 12) {
    const col = pixelToCol(ghost.x);
    const row = pixelToRow(ghost.y);
    const cx = col * TILE + TILE / 2;
    const cy = row * TILE + TILE / 2;
    const v = DIR_VECTORS[ghost.dir];
    const toCenter = (cx - ghost.x) * v.x + (cy - ghost.y) * v.y;

    if (toCenter > 1e-6) {
      const step = Math.min(dist, toCenter);
      ghost.x += v.x * step;
      ghost.y += v.y * step;
      dist -= step;
      continue;
    }

    ghost.x = cx;
    ghost.y = cy;
    const wanted = decide(col, row);
    if (wanted !== 'none' && wanted !== ghost.dir && canGo(maze, col, row, wanted, canPassGate)) {
      ghost.dir = wanted;
      continue;
    }

    if (ghost.dir !== 'none' && canGo(maze, col, row, ghost.dir, canPassGate)) {
      ghost.x += v.x * dist;
      ghost.y += v.y * dist;
    } else {
      // Should not happen with a sane AI; recover by reversing.
      const back = OPPOSITE[ghost.dir];
      if (canGo(maze, col, row, back, canPassGate)) ghost.dir = back;
      else ghost.dir = 'none';
    }
    dist = 0;
  }
  wrapEntity(ghost);
}

export function entitiesCollide(a: { x: number; y: number }, b: { x: number; y: number }, radius: number): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy < radius * radius;
}
