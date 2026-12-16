// made by wisd0me 2026

import { COLS, ROWS, Tile } from './types.ts';

/**
 * 28 x 31 maze. '#' wall, '.' blueberry, 'o' super-blueberry, '-' ghost-house gate,
 * 'T' tunnel opening (wrap-around on row 14), ' ' empty.
 *
 * NOTE: ' ' (void) is walkable — canGo() only blocks '#'/'-'. The open
 * pockets around the ghost house (tunnel-row side corridors, the bands
 * above/below the house) are deliberate: they're a shortcut loop that
 * makes the tunnel run risky/fun. benchmark/validate-maze.mjs still
 * guards pellet reachability, the house seal behind the gate and the
 * GHOST_HOUSE constants, but does NOT require the padding to be sealed.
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
  /**
   * Bumped on every reset() — render-side layer caches key on (instance,
   * revision) so a reset board is re-rasterised without any per-frame diffing.
   */
  revision = 0;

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
    this.revision++;
  }
}

/**
 * Ghost house geometry (tile coordinates) — the single source of truth.
 * game.ts (bob/exit/revive), ghostAI.ts (eyes' target) and entities.ts
 * (spawns) all derive from this, and validate-maze.mjs asserts these
 * constants match the layout's actual gate/door tiles.
 */
export const GHOST_HOUSE = {
  /** Column ghosts slide to, then run the door line vertically through the gate. */
  doorCol: 13,
  /** The two gate tiles closing the door on gateRow. */
  gateCols: [13, 14],
  gateRow: 12,
  /** Row where caged ghosts bob and eaten eyes revive. */
  insideRow: 15,
  /** Row just above the gate where leaving ghosts emerge into the maze. */
  exitRow: 11,
};

/** Row that wraps around the map edges (T tiles). */
export const TUNNEL_ROW = 14;
