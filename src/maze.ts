import { COLS, ROWS, Tile } from './types.ts';

/**
 * 28 x 31 maze. '#' wall, '.' blueberry, 'o' super-blueberry, '-' ghost-house gate,
 * 'T' tunnel opening (wrap-around on row 14), ' ' empty.
 */
export const MAZE_LAYOUT: readonly string[] = [
  '############################',
  '#............##............#',
  '#.####.#####.##.#####.####.#',
  '#o####.#####.##.#####.####o#',
  '#.####.#####.##.#####.####.#',
  '#..........................#',
  '#.####.##.########.##.####.#',
  '#.####.##.########.##.####.#',
  '#......##....##....##......#',
  '######.##### ## #####.######',
  '     #.##### ## #####.#     ',
  '     #.##          ##.#     ',
  '     #.## ###--### ##.#     ',
  '######.## #      # ##.######',
  'T     .   #      #   .     T',
  '######.## #      # ##.######',
  '######.## #      # ##.######',
  '     #.## ######## ##.#     ',
  '     #.##          ##.#     ',
  '######.## ######## ##.######',
  '#............##............#',
  '#.####.#####.##.#####.####.#',
  '#.####.#####.##.#####.####.#',
  '#o..##.......##.......##..o#',
  '###.##.##.########.##.##.###',
  '###.##.##.########.##.##.###',
  '#......##....##....##......#',
  '#.##########.##.##########.#',
  '#.##########.##.##########.#',
  '#..........................#',
  '############################',
];

export class Maze {
  /** Mutable copy of the layout: pellets are removed as they are eaten. */
  grid: string[][];
  remaining: number = 0;

  constructor() {
    this.grid = MAZE_LAYOUT.map((row) => row.split(''));
    this.recount();
  }

  private recount(): void {
    let n = 0;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const t = this.grid[r][c];
        if (t === Tile.Blueberry || t === Tile.SuperBlueberry) n++;
      }
    }
    this.remaining = n;
  }

  tileAt(col: number, row: number): string {
    if (row < 0 || row >= ROWS) return Tile.Wall;
    if (col < 0 || col >= COLS) return Tile.Tunnel;
    return this.grid[row][col];
  }

  isWall(col: number, row: number): boolean {
    return this.tileAt(col, row) === Tile.Wall;
  }

  isGate(col: number, row: number): boolean {
    return this.tileAt(col, row) === Tile.Gate;
  }

  /** Walkable for Pac-Man (walls and gate block). */
  isWalkable(col: number, row: number): boolean {
    const t = this.tileAt(col, row);
    return t !== Tile.Wall && t !== Tile.Gate;
  }

  /** Walkable for ghosts; gate passable when returning home or leaving/exiting house. */
  isWalkableForGhost(col: number, row: number, canPassGate: boolean): boolean {
    const t = this.tileAt(col, row);
    if (t === Tile.Wall) return false;
    if (t === Tile.Gate) return canPassGate;
    return true;
  }

  /** Removes the pellet at (col,row). Returns what was eaten, or null. */
  eatPellet(col: number, row: number): 'normal' | 'super' | null {
    const t = this.tileAt(col, row);
    if (t === Tile.Blueberry) {
      this.grid[row][col] = ' ';
      this.remaining--;
      return 'normal';
    }
    if (t === Tile.SuperBlueberry) {
      this.grid[row][col] = ' ';
      this.remaining--;
      return 'super';
    }
    return null;
  }

  reset(): void {
    this.grid = MAZE_LAYOUT.map((row) => row.split(''));
    this.recount();
  }
}

/** Ghost house geometry (tile coordinates). */
export const GHOST_HOUSE = {
  gateCol1: 13,
  gateCol2: 14,
  gateRow: 12,
  doorX: 13.5 * 18 + 9, // pixel x just above the gate center (between cols 13/14)
  insideRow: 15,
  exitRow: 11,
};

export const TUNNEL_ROW = 14;
