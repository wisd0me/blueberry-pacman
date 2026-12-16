// made by wisd0me 2026

import {
  COLS,
  Ghost,
  GhostName,
  HudData,
  Pacman,
  Particle,
  ROWS,
  ScorePopup,
  Tile,
  TILE,
  Direction,
} from './types.ts';
import { GHOST_HOUSE, Maze } from './maze.ts';
import type { GameState } from './types.ts';
import type { ActiveBonus, BonusName } from './bonus.ts';
import { elogoDrawSize } from './bonus.ts';

export const HUD_H = 42;
/** Arcade-style bottom chrome: the level bonus-history band (mirrors HUD_H). */
export const BAND_H = HUD_H;
/** UI typeface (see @font-face in index.html); sans-mono stack until/unless it loads. */
const UI_FONT =
  '"BlueberryUI", ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';
const W = COLS * TILE;

const GHOST_COLORS: Record<GhostName, string> = {
  blinky: '#ff4f4f',
  pinky: '#ffb3dd',
  inky: '#4fdcff',
  clyde: '#ffb347',
};

const DIR_ANGLE: Record<Direction, number> = {
  right: 0,
  down: Math.PI / 2,
  left: Math.PI,
  up: -Math.PI / 2,
  none: 0,
};

export interface FrameData {
  maze: Maze;
  time: number;
  pac: Pacman;
  ghosts: Ghost[];
  particles: Particle[];
  popups: ScorePopup[];
  hud: HudData;
  state: GameState;
  /**
   * Name of the ghost swallowed this frame, set for the whole eat-ghost
   * hitstop: Pac-Man and that ghost are hidden and only the combo popup shows.
   */
  frozenGhost: GhostName | null;
  frightActive: boolean;
  frightFlashing: boolean;
  deathProgress: number; // 0..1 during death animation
  levelFlash: boolean;
  /** True while the initial READY holds for the first user gesture (see Game). */
  startHint: boolean;
  /** Live maze bonus item (see bonus.ts) drawn below Pac-Man, or null. */
  bonus: ActiveBonus | null;
  /** Intermission presentation (see game.ts cutscenes); null outside them. */
  cutscene: { name: 'faceoff' | 'galagon' | 'chaser'; t: number } | null;
  /**
   * Tile positions of pellets eaten since the previous render — the static
   * dot layer punches destination-out holes at these instead of redrawing
   * the whole field (see drawPellets). Consumed synchronously by drawFrame.
   */
  pelletEats: readonly { col: number; row: number }[];
}

export function drawFrame(ctx: CanvasRenderingContext2D, f: FrameData): void {
  ctx.clearRect(0, 0, W, HUD_H + ROWS * TILE + BAND_H);
  ctx.save();
  ctx.translate(0, HUD_H);
  drawMaze(ctx, f);
  drawPellets(ctx, f);
  if (f.cutscene) drawCutsceneStage(ctx); // the cartoon owns the whole board
  drawBonus(ctx, f);
  drawParticles(ctx, f.particles);
  const pursuing = f.cutscene?.name === 'chaser'; // pursuit cartoon look
  if (f.state !== 'dying') {
    if (!f.frozenGhost) drawPacman(ctx, f.pac, pursuing ? CUTSCENE_PAC_SCALE : 1, 0);
  } else {
    drawPacmanDeath(ctx, f.pac, f.deathProgress);
  }
  for (const g of f.ghosts) {
    // The kill screen's release table overflowed — nothing ever leaves home.
    if (f.state === 'glitch') break;
    if (g.name === f.frozenGhost) continue;
    drawGhost(ctx, g, pursuing || f.frightActive, pursuing ? false : f.frightFlashing);
  }
  if (f.state === 'glitch') drawGlitchLayer(ctx);
  drawPopups(ctx, f.popups);
  if (f.cutscene) drawCutsceneFx(ctx, f);
  ctx.restore();
  drawHud(ctx, f.hud);
  drawBonusBand(ctx, f);
  drawOverlay(ctx, f.state, f.startHint, f.time);
}

/**
 * In the pursuit cartoon Pac-Man looms twice his size and the ghosts run
 * frightened-blue (solid, no flash) — the classic intermission sizing.
 */
const CUTSCENE_PAC_SCALE = 2;

/**
 * The arcade intermission blanks the whole board — one black stage between
 * the HUD and the bottom band while the cartoon plays on it.
 */
function drawCutsceneStage(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, ROWS * TILE);
  ctx.restore();
}

/**
 * Faceoff's "!" bubble: Blinky clocks Pac-Man a beat before everyone bolts
 * (window mirrors the scene's faces table in game.ts — visual timing data,
 * kept where it is drawn).
 */
const FACEOFF_BUBBLE_T0 = 2.0;
const FACEOFF_BUBBLE_T1 = 4.0;

function drawCutsceneFx(ctx: CanvasRenderingContext2D, f: FrameData): void {
  const c = f.cutscene;
  if (!c || c.name !== 'faceoff' || c.t < FACEOFF_BUBBLE_T0 || c.t > FACEOFF_BUBBLE_T1) return;
  const blinky = f.ghosts.find((g) => g.name === 'blinky');
  if (!blinky) return;
  const x = blinky.x;
  const y = blinky.y - 17;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#101028';
  ctx.font = `bold 13px ${UI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', x, y + 1);
  ctx.restore();
}

function isWallAt(maze: Maze, c: number, r: number): boolean {
  if (r < 0 || r >= ROWS) return true;
  if (c < 0 || c >= COLS) return false; // tunnel openings stay open
  return maze.tileAt(c, r) === Tile.Wall;
}

function drawMaze(ctx: CanvasRenderingContext2D, f: FrameData): void {
  // Wall strokes with shadowBlur are the most expensive 2D op in the game and
  // the layout never changes: rasterise the wall layer once per Maze instance
  // and canvas resolution (normal + level-flash variant), then blit per frame.
  const t = ctx.getTransform();
  if (
    !mazeLayers ||
    mazeLayers.maze !== f.maze ||
    mazeLayers.sx !== t.a ||
    mazeLayers.sy !== t.d
  ) {
    mazeLayers = buildMazeLayers(f.maze, t.a, t.d);
  }
  const flashing = f.levelFlash && Math.floor(f.time * 6) % 2 === 0;
  const layer = flashing ? mazeLayers.flash : mazeLayers.normal;
  ctx.drawImage(layer, 0, 0, W, ROWS * TILE);
}

interface MazeLayers {
  maze: Maze;
  sx: number;
  sy: number;
  normal: HTMLCanvasElement;
  flash: HTMLCanvasElement;
}

let mazeLayers: MazeLayers | null = null;

function buildMazeLayers(maze: Maze, sx: number, sy: number): MazeLayers {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) {
    // Degenerate transform — should never happen via fitCanvas; fall back to
    // identity so the cache still rasterises something sane.
    sx = 1;
    sy = 1;
  }
  const make = (
    stroke: string,
    glow: string,
    fill: { base: string; dark: string; light: string },
  ): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(W * sx));
    canvas.height = Math.max(1, Math.ceil(ROWS * TILE * sy));
    const mctx = canvas.getContext('2d');
    if (!mctx) throw new Error('2D canvas context unavailable');
    mctx.setTransform(sx, 0, 0, sy, 0, 0);
    fillWallBodies(mctx, maze, fill);
    strokeMazeWalls(mctx, maze, stroke, glow);
    return canvas;
  };
  return {
    maze,
    sx,
    sy,
    normal: make('#4636b8', '#6a4fff', { base: 'rgba(58,44,152,0.42)', dark: '#2c2172', light: '#8a7ae0' }),
    flash: make('#ffffff', '#ffffff', { base: 'rgba(238,238,255,0.45)', dark: '#b9b4e8', light: '#ffffff' }),
  };
}

// ── Concrete wall fill ──────────────────────────────────────────────
// Walls are solid slabs of the same colour family as their neon border,
// mottled like concrete: one seeded, tileable noise pattern rasterised per
// layer (blotches + fine grain, edge-wrapped so repeats are seamless),
// sampled continuously across tiles so adjacent wall blocks read as one
// pour of concrete instead of per-tile wrapping. Deterministic seed — the
// texture must not shimmer between cache rebuilds.

const CONCRETE_TILE = 96;

// ── Wall silhouette ────────────────────────────────────────────
// Like the original, walls do not hog whole grid cells: each wall edge
// retreats WALL_INSET px from its walkable neighbour (lanes read wider, slabs
// narrower) and convex corners round off at WALL_RADIUS. Purely visual —
// movement/collision keep owning the full grid. Coords are logical px: the
// layer raster (and every sprite bake) runs under setTransform(sx, sy), so
// both scale up cleanly with the screen.
const WALL_INSET = 8;
/** Ghost-house walls already read thin enough — they keep the snug inset. */
const WALL_INSET_HOUSE = 4;
const WALL_RADIUS = 3;
/** Pac-Man sprite grows a touch with the lanes (visual only). */
const PAC_GROWTH = 3;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeConcretePattern(
  ctx: CanvasRenderingContext2D,
  colors: { base: string; dark: string; light: string },
): CanvasPattern | string {
  const canvas = document.createElement('canvas');
  canvas.width = CONCRETE_TILE;
  canvas.height = CONCRETE_TILE;
  const pctx = canvas.getContext('2d');
  if (!pctx) return colors.base; // headless/odd context: plain fill still reads fine
  const rnd = mulberry32(0x8f3a21);
  pctx.fillStyle = colors.base;
  pctx.fillRect(0, 0, CONCRETE_TILE, CONCRETE_TILE);
  // Mid-scale blotches: the concrete's pour mottling.
  for (let i = 0; i < 30; i++) {
    const x = rnd() * CONCRETE_TILE;
    const y = rnd() * CONCRETE_TILE;
    const r = 2 + rnd() * 7;
    pctx.globalAlpha = 0.04 + rnd() * 0.06;
    pctx.fillStyle = rnd() < 0.5 ? colors.dark : colors.light;
    for (let ox = -CONCRETE_TILE; ox <= CONCRETE_TILE; ox += CONCRETE_TILE) {
      for (let oy = -CONCRETE_TILE; oy <= CONCRETE_TILE; oy += CONCRETE_TILE) {
        pctx.beginPath();
        pctx.arc(x + ox, y + oy, r, 0, Math.PI * 2);
        pctx.fill();
      }
    }
  }
  // Fine grain.
  for (let i = 0; i < 900; i++) {
    pctx.globalAlpha = 0.03 + rnd() * 0.07;
    pctx.fillStyle = rnd() < 0.5 ? colors.dark : colors.light;
    pctx.fillRect(rnd() * (CONCRETE_TILE - 1), rnd() * (CONCRETE_TILE - 1), 1, 1);
  }
  pctx.globalAlpha = 1;
  return ctx.createPattern(canvas, 'repeat') ?? colors.base;
}

function fillWallBodies(
  ctx: CanvasRenderingContext2D,
  maze: Maze,
  colors: { base: string; dark: string; light: string },
): void {
  ctx.save();
  ctx.fillStyle = makeConcretePattern(ctx, colors);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (maze.tileAt(c, r) === Tile.Wall) {
        ctx.beginPath();
        wallTileBody(ctx, maze, c, r);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

/** Inset a wall tile's walkable-facing edges use (house cage stays snug). */
function wallInset(c: number, r: number): number {
  return isGhostHouseWall(c, r) ? WALL_INSET_HOUSE : WALL_INSET;
}

/** Shared inset/rounding geometry for one wall tile. */
interface WallShape {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rTL: number;
  rTR: number;
  rBR: number;
  rBL: number;
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

function wallShape(maze: Maze, c: number, r: number): WallShape {
  const inset = isGhostHouseWall(c, r) ? WALL_INSET_HOUSE : WALL_INSET;
  const x = c * TILE;
  const y = r * TILE;
  const up = isWallAt(maze, c, r - 1);
  const down = isWallAt(maze, c, r + 1);
  const left = isWallAt(maze, c - 1, r);
  const right = isWallAt(maze, c + 1, r);
  const x0 = x + (left ? 0 : inset);
  const y0 = y + (up ? 0 : inset);
  const x1 = x + TILE - (right ? 0 : inset);
  const y1 = y + TILE - (down ? 0 : inset);
  // A corner rounds only where two walkable sides meet (convex blob corner).
  const rad = (a: boolean, b: boolean): number =>
    !a && !b ? Math.min(WALL_RADIUS, (x1 - x0) / 2, (y1 - y0) / 2) : 0;
  return {
    x0,
    y0,
    x1,
    y1,
    rTL: rad(up, left),
    rTR: rad(up, right),
    rBR: rad(down, right),
    rBL: rad(down, left),
    up,
    down,
    left,
    right,
  };
}

/**
 * Closed concrete body of a wall tile (inset + convex-rounded): adjacent
 * tiles' bodies meet edge-to-edge so the blob pours as one solid.
 *
 * Corner cases per tile corner:
 * - two walkable sides  → convex round (rXX)
 * - two wall sides + walkable diagonal → concave step: this tile's square
 *   corner would otherwise jab through the inset neon of the arms around
 *   that walkable notch (ugly tab in +-blob centres and L-elbow joints).
 *   Step it in at the exact right angle the concave neon bridge draws — a
 *   letter-L joint, matching the two notch-face owners' insets.
 * - mixed → plain right angle.
 */
function wallTileBody(ctx: CanvasRenderingContext2D, maze: Maze, c: number, r: number): void {
  const { x0, y0, x1, y1, rTL, rTR, rBR, rBL, up, down, left, right } = wallShape(maze, c, r);
  interface Trim {
    rx: number;
    ry: number;
  }
  const trim = (cond: boolean, vC: number, vR: number, hC: number, hR: number): Trim | null =>
    cond ? { rx: wallInset(vC, vR), ry: wallInset(hC, hR) } : null;
  // vC/vR: wall owning the vertical notch face (up/down neighbour),
  // hC/hR: wall owning the horizontal one (left/right neighbour).
  const tl = trim(up && left && !isWallAt(maze, c - 1, r - 1), c, r - 1, c - 1, r);
  const tr = trim(up && right && !isWallAt(maze, c + 1, r - 1), c, r - 1, c + 1, r);
  const bl = trim(down && left && !isWallAt(maze, c - 1, r + 1), c, r + 1, c - 1, r);
  const br = trim(down && right && !isWallAt(maze, c + 1, r + 1), c, r + 1, c + 1, r);

  ctx.moveTo(x0 + (tl ? tl.rx : rTL), y0);
  ctx.lineTo(x1 - (tr ? tr.rx : rTR), y0);
  if (tr) {
    ctx.lineTo(x1 - tr.rx, y0 + tr.ry);
    ctx.lineTo(x1, y0 + tr.ry);
  } else ctx.arcTo(x1, y0, x1, y1, rTR);
  ctx.lineTo(x1, y1 - (br ? br.ry : rBR));
  if (br) {
    ctx.lineTo(x1 - br.rx, y1 - br.ry);
    ctx.lineTo(x1 - br.rx, y1);
  } else ctx.arcTo(x1, y1, x0, y1, rBR);
  ctx.lineTo(x0 + (bl ? bl.rx : rBL), y1);
  if (bl) {
    ctx.lineTo(x0 + bl.rx, y1 - bl.ry);
    ctx.lineTo(x0, y1 - bl.ry);
  } else ctx.arcTo(x0, y1, x0, y0, rBL);
  ctx.lineTo(x0, y0 + (tl ? tl.ry : rTL));
  if (tl) {
    ctx.lineTo(x0 + tl.rx, y0 + tl.ry);
    ctx.lineTo(x0 + tl.rx, y0);
  } else ctx.arcTo(x0, y0, x1, y0, rTL);
  ctx.closePath();
}

/** Ghost-house ring wall? Derived from GHOST_HOUSE: rows gateRow..insideRow+2
 * and columns gateCols[0]-3..gateCols[1]+3 cover the painted 12..17 × 10..17
 * box — everything inside it that is a Wall belongs to the cage itself. */
function isGhostHouseWall(c: number, r: number): boolean {
  return (
    r >= GHOST_HOUSE.gateRow &&
    r <= GHOST_HOUSE.insideRow + 2 &&
    c >= GHOST_HOUSE.gateCols[0] - 3 &&
    c <= GHOST_HOUSE.gateCols[1] + 3
  );
}

/**
 * Exposed neon outline of one wall tile: only edges facing walkable space,
 * with convex corners rounded. Interior edges contribute nothing so
 * neighbouring tiles' segments meet seamlessly. Accumulates into the
 * caller's path (pair with concaveCornerArcs for the inner corners).
 */
function wallTileOutline(ctx: CanvasRenderingContext2D, maze: Maze, c: number, r: number): void {
  const { x0, y0, x1, y1, rTL, rTR, rBR, rBL, up, down, left, right } = wallShape(maze, c, r);

  if (!up) {
    ctx.moveTo(x0 + rTL, y0);
    ctx.lineTo(x1 - rTR, y0);
    if (rTR) ctx.arcTo(x1, y0, x1, y1, rTR);
  }
  if (!right) {
    if (up) ctx.moveTo(x1, y0 + rTR);
    ctx.lineTo(x1, y1 - rBR);
    if (rBR) ctx.arcTo(x1, y1, x0, y1, rBR);
  }
  if (!down) {
    if (right) ctx.moveTo(x1 - rBR, y1);
    ctx.lineTo(x0 + rBL, y1);
    if (rBL) ctx.arcTo(x0, y1, x0, y0, rBL);
  }
  if (!left) {
    if (down) ctx.moveTo(x0, y1 - rBL);
    ctx.lineTo(x0, y0 + rTL);
    if (rTL) ctx.arcTo(x0, y0, x1, y0, rTL);
  }
}

/**
 * Concave (inner) corner bridge for a walkable tile: where two orthogonal
 * wall faces meet offset from this corner, their inset lines stop short and
 * leave a blank notch. Bridge each junction as a right-angle step (a
 * letter-L joint) whose two legs use the face owners' own insets — so house
 * faces (snug) meet open-wall faces (deep) flush. No diagonal-wall
 * exemption: whenever U&L (etc.) are walls, the diagonal wall's body corner
 * is always concave-stepped by wallTileBody, so the neon must bridge here
 * too (cross-centre and L-elbow joints!). Accumulates into the caller's
 * path.
 */
function concaveCornerArcs(ctx: CanvasRenderingContext2D, maze: Maze, c: number, r: number): void {
  const x = c * TILE;
  const y = r * TILE;
  const up = isWallAt(maze, c, r - 1);
  const down = isWallAt(maze, c, r + 1);
  const left = isWallAt(maze, c - 1, r);
  const right = isWallAt(maze, c + 1, r);
  if (up && left) {
    const rx = wallInset(c - 1, r);
    const ry = wallInset(c, r - 1);
    ctx.moveTo(x - rx, y);
    ctx.lineTo(x - rx, y - ry);
    ctx.lineTo(x, y - ry);
  }
  if (up && right) {
    const rx = wallInset(c + 1, r);
    const ry = wallInset(c, r - 1);
    ctx.moveTo(x + TILE, y - ry);
    ctx.lineTo(x + TILE + rx, y - ry);
    ctx.lineTo(x + TILE + rx, y);
  }
  if (down && left) {
    const rx = wallInset(c - 1, r);
    const ry = wallInset(c, r + 1);
    ctx.moveTo(x - rx, y + TILE);
    ctx.lineTo(x - rx, y + TILE + ry);
    ctx.lineTo(x, y + TILE + ry);
  }
  if (down && right) {
    const rx = wallInset(c + 1, r);
    const ry = wallInset(c, r + 1);
    ctx.moveTo(x + TILE, y + TILE + ry);
    ctx.lineTo(x + TILE + rx, y + TILE + ry);
    ctx.lineTo(x + TILE + rx, y + TILE);
  }
}

function strokeMazeWalls(ctx: CanvasRenderingContext2D, maze: Maze, stroke: string, glow: string): void {
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = glow;
  ctx.shadowBlur = 7;

  // One path, one stroke: per-tile strokes stack their shadowBlur at the
  // seams (fat blobs on joins, washed-out middles). A single batched stroke
  // composites the glow once, so the neon reads evenly everywhere.
  ctx.beginPath();
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const t = maze.tileAt(c, r);
      if (t === Tile.Wall) wallTileOutline(ctx, maze, c, r);
      else if (t !== Tile.Gate) concaveCornerArcs(ctx, maze, c, r);
    }
  }
  ctx.stroke();

  // Ghost-house gate: the pink door bar, batched separately (own style).
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#ff9ecf';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (maze.tileAt(c, r) !== Tile.Gate) continue;
      ctx.moveTo(c * TILE + 1, r * TILE + TILE / 2);
      ctx.lineTo(c * TILE + TILE - 1, r * TILE + TILE / 2);
    }
  }
  ctx.stroke();
  ctx.restore();
}

// ── Pre-rendered berry sprites ───────────────────────────────────────
// drawBerry() builds a fresh radial gradient per call: ~243 of those per frame
// is wasteful for a look that never changes. Rasterise a normal berry once and
// a max-pulse energiser (with its glow baked in) once, then blit scaled.

const BERRY_SPRITE = 8; // logical px; covers r=2.4 + crown + highlight
const SUPER_MAX_R = 5 + 1.4; // pulse peak from drawPellets
const SUPER_SPRITE = Math.ceil((SUPER_MAX_R * 1.16 + 12) * 2); // berry + crown + blur margin

let berrySprite: HTMLCanvasElement | null = null;
let superSprite: HTMLCanvasElement | null = null;
let spriteSx = 0;
let spriteSy = 0;

function ensureBerrySprites(sx: number, sy: number): void {
  if (berrySprite && superSprite && spriteSx === sx && spriteSy === sy) return;
  const raster = (side: number, draw: (bctx: CanvasRenderingContext2D, c: number) => void): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(side * sx));
    canvas.height = Math.max(1, Math.ceil(side * sy));
    const bctx = canvas.getContext('2d');
    if (!bctx) throw new Error('2D canvas context unavailable');
    bctx.setTransform(sx, 0, 0, sy, 0, 0);
    draw(bctx, side / 2);
    return canvas;
  };
  berrySprite = raster(BERRY_SPRITE, (bctx, c) => drawBerry(bctx, c, c, 2.4));
  superSprite = raster(SUPER_SPRITE, (bctx, c) => {
    bctx.shadowColor = '#8f6bff';
    bctx.shadowBlur = 12;
    drawBerry(bctx, c, c, SUPER_MAX_R);
  });
  spriteSx = sx;
  spriteSy = sy;
}

function drawBerry(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
): void {
  // Body with radial gradient for glossiness
  const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
  grad.addColorStop(0, '#c9b8ff');
  grad.addColorStop(0.45, '#8f6bff');
  grad.addColorStop(1, '#4a2fb0');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  // Specular highlight — nudged to the rim so the crown owns the upper-left
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.arc(x - r * 0.5, y - r * 0.46, Math.max(0.6, r * 0.18), 0, Math.PI * 2);
  ctx.fill();
  // Cool bounce light hugging the bottom-right — cartoon plumpness, and the
  // diagonal counterweight to the crown
  ctx.strokeStyle = 'rgba(160,140,255,0.4)';
  ctx.lineWidth = Math.max(0.4, r * 0.14);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.82, -Math.PI * 0.08, Math.PI * 0.58);
  ctx.stroke();
  // The calyx: the blueberry's signature star crown, parked upper-left for
  // a hip asymmetric look — the bounce light balances it bottom-right.
  ctx.fillStyle = '#3a2296';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r * 0.38 : r * 0.16;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const px = x - r * 0.26 + Math.cos(a) * rad;
    const py = y - r * 0.28 + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

// ── Static dot layer ─────────────────────────────────────────
// Regular berries only ever change by disappearing one at a time: rasterise
// the whole field once per (maze revision, device scale), punch a hole per
// eat event, and blit the layer — 1 drawImage per frame instead of ~240.
const PELLET_ERASE_PAD = 1; // a hair past the 8px berry so AA rims never linger
const SUPER_PULSE_BASE = 5; // the old literal 5 + sin(...)*1.4 pulse
const SUPER_PULSE_AMP = 1.4;

let pelletLayer: HTMLCanvasElement | null = null;
let pelletLayerCtx: CanvasRenderingContext2D | null = null;
let pelletLayerMaze: Maze | null = null;
let pelletLayerRev = -1;
let pelletLayerSx = 0;
let pelletLayerSy = 0;
let pelletSuperSpots: { col: number; row: number }[] = [];
const pelletLayerStats = { builds: 0, erases: 0 };

function drawPellets(ctx: CanvasRenderingContext2D, f: FrameData): void {
  const maze = f.maze;
  const t = ctx.getTransform();
  ensureBerrySprites(t.a, t.d);
  const superB = superSprite!;

  if (
    !pelletLayer ||
    !pelletLayerCtx ||
    pelletLayerMaze !== maze ||
    pelletLayerRev !== maze.revision ||
    pelletLayerSx !== t.a ||
    pelletLayerSy !== t.d
  ) {
    pelletLayer = document.createElement('canvas');
    pelletLayer.width = Math.max(1, Math.ceil(W * t.a));
    pelletLayer.height = Math.max(1, Math.ceil(ROWS * TILE * t.d));
    pelletLayerCtx = pelletLayer.getContext('2d');
    if (!pelletLayerCtx) throw new Error('2D canvas context unavailable');
    pelletLayerMaze = maze;
    pelletLayerRev = maze.revision;
    pelletLayerSx = t.a;
    pelletLayerSy = t.d;
    pelletLayerStats.builds++;
    const l = pelletLayerCtx;
    l.setTransform(t.a, 0, 0, t.d, 0, 0);
    pelletSuperSpots = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const t2 = maze.tileAt(c, r);
        if (t2 === Tile.Blueberry) {
          l.drawImage(
            berrySprite!,
            c * TILE + TILE / 2 - BERRY_SPRITE / 2,
            r * TILE + TILE / 2 - BERRY_SPRITE / 2,
            BERRY_SPRITE,
            BERRY_SPRITE,
          );
        } else if (t2 === Tile.SuperBlueberry) {
          // Energizers stay live blits: their pulse scales per frame, and at
          // most a handful exist anyway.
          pelletSuperSpots.push({ col: c, row: r });
        }
      }
    }
  }

  // Vanished dots since the last frame: destination-out arcs on the layer.
  // Supers arrive here too — erasing their (transparent) slot is a no-op.
  if (f.pelletEats.length > 0) {
    const l = pelletLayerCtx;
    l.setTransform(pelletLayerSx, 0, 0, pelletLayerSy, 0, 0);
    l.globalCompositeOperation = 'destination-out';
    for (const e of f.pelletEats) {
      l.beginPath();
      l.arc(
        e.col * TILE + TILE / 2,
        e.row * TILE + TILE / 2,
        BERRY_SPRITE / 2 + PELLET_ERASE_PAD,
        0,
        Math.PI * 2,
      );
      l.fill();
      pelletLayerStats.erases++;
    }
    l.globalCompositeOperation = 'source-over';
  }

  ctx.drawImage(pelletLayer, 0, 0, W, ROWS * TILE);

  for (const s of pelletSuperSpots) {
    if (maze.tileAt(s.col, s.row) !== Tile.SuperBlueberry) continue; // eaten
    // Pulse by scaling the baked max-size sprite (the glow scales with it,
    // which reads as the halo breathing).
    const pulse = SUPER_PULSE_BASE + Math.sin(f.time * 6 + s.col + s.row) * SUPER_PULSE_AMP;
    const side = SUPER_SPRITE * (pulse / SUPER_MAX_R);
    const cx = s.col * TILE + TILE / 2;
    const cy = s.row * TILE + TILE / 2;
    ctx.drawImage(superB, cx - side / 2, cy - side / 2, side, side);
  }
}

// ── Pre-baked Pac-Man sprites ──────────────────────────────────────
// A fresh radial gradient + shadowBlur pass per frame was top of the budget
// on weak integrated GPUs. Bucket the mouth swing and facing, bake the wedge
// once per bucket (gradient + glow + gloss baked in), blit per frame.
const PAC_MOUTH_BUCKETS = 12;
const PAC_MOUTH_MAX = 0.32; // swing ceiling in stepPacman (entities.ts)
const PAC_GLOW_PAD = 16; // shadowBlur 10 plus blur falloff margin

interface PacSpriteSet {
  sx: number;
  sy: number;
  scale: number;
  sprites: Map<string, HTMLCanvasElement>;
}
let pacSet: PacSpriteSet | null = null;
const pacSpriteStats = { bakes: 0 };

function pacSpriteSide(scale: number): number {
  return 2 * ((TILE / 2 + PAC_GROWTH) * scale + PAC_GLOW_PAD);
}

function pacSpriteFor(
  scale: number,
  sx: number,
  sy: number,
  facing: Direction,
  mouthAngle: number,
): HTMLCanvasElement {
  if (!pacSet || pacSet.sx !== sx || pacSet.sy !== sy || pacSet.scale !== scale) {
    pacSet = { sx, sy, scale, sprites: new Map() };
  }
  const bucket = Math.min(
    PAC_MOUTH_BUCKETS - 1,
    Math.max(0, Math.floor((mouthAngle / PAC_MOUTH_MAX) * PAC_MOUTH_BUCKETS)),
  );
  const key = `${facing}|${bucket}`;
  let sp = pacSet.sprites.get(key);
  if (!sp) {
    const side = pacSpriteSide(scale);
    sp = document.createElement('canvas');
    sp.width = Math.max(1, Math.ceil(side * sx));
    sp.height = Math.max(1, Math.ceil(side * sy));
    const pctx = sp.getContext('2d');
    if (!pctx) throw new Error('2D canvas context unavailable');
    pctx.setTransform(sx, 0, 0, sy, 0, 0);
    pctx.translate(side / 2, side / 2);
    pctx.rotate(DIR_ANGLE[facing]);
    // Bucket midpoint keeps the average mouth open even at bucket edges.
    const mouth = (0.06 + ((bucket + 0.5) / PAC_MOUTH_BUCKETS) * PAC_MOUTH_MAX) * Math.PI;
    drawPacmanWedge(pctx, (TILE / 2 + PAC_GROWTH) * scale, mouth);
    pacSet.sprites.set(key, sp);
    pacSpriteStats.bakes++;
  }
  return sp;
}

/** The gradient wedge + gloss, shared by the baked sprites and the death anim. */
function drawPacmanWedge(ctx: CanvasRenderingContext2D, r: number, mouth: number): void {
  const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r);
  grad.addColorStop(0, '#c3ccff');
  grad.addColorStop(0.5, '#7f8cff');
  grad.addColorStop(1, '#4b58d8');
  ctx.fillStyle = grad;
  ctx.shadowColor = '#7f8cff';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, r, mouth / 2, Math.PI * 2 - mouth / 2);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  // Glossy shine
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.ellipse(-r * 0.25, -r * 0.45, r * 0.3, r * 0.16, -0.6, 0, Math.PI * 2);
  ctx.fill();
}

function drawPacman(ctx: CanvasRenderingContext2D, pac: Pacman, scale: number, deathT: number): void {
  // The death spin morphs the mouth continuously — one short live render per
  // life is cheaper than buckets that would only ever be used by dying.
  if (deathT > 0) {
    drawPacmanLive(ctx, pac, scale, deathT);
    return;
  }
  // Widened lanes read empty with the old hitbox-sized sprite — +1.5px of
  // pure swagger (collision is grid-based, so physics never notices); the
  // radius contract lives in pacSpriteSide.
  // facing, not dir: dir is 'none' while stopped at a wall, and DIR_ANGLE.none
  // would snap the wedge around to face right.
  const facing = pac.facing ?? pac.dir;
  const t = ctx.getTransform();
  const sp = pacSpriteFor(scale, t.a, t.d, facing, pac.mouthAngle);
  const side = pacSpriteSide(scale);
  ctx.drawImage(sp, pac.x - side / 2, pac.y - side / 2, side, side);
}

/** Uncached path, only for the death animation's continuously morphing mouth. */
function drawPacmanLive(ctx: CanvasRenderingContext2D, pac: Pacman, scale: number, deathT: number): void {
  const r = (TILE / 2 + PAC_GROWTH) * scale;
  const mouth = (0.06 + pac.mouthAngle) * Math.PI + deathT * Math.PI * 1.9;
  const rot = DIR_ANGLE[pac.facing ?? pac.dir];
  ctx.save();
  ctx.translate(pac.x, pac.y);
  ctx.rotate(rot);
  drawPacmanWedge(ctx, r, mouth);
  ctx.restore();
}

function drawPacmanDeath(ctx: CanvasRenderingContext2D, pac: Pacman, p: number): void {
  const scale = Math.max(0.05, 1 - p * 0.9);
  ctx.save();
  ctx.globalAlpha = Math.max(0, 1 - p * p);
  drawPacman(ctx, { ...pac, mouthAngle: 0.25, dir: pac.dir }, scale, p);
  ctx.restore();
}

// ── Pre-baked ghost bodies ───────────────────────────────────────────
// 4 ghosts × dome+skirt+shadowBlur every frame dominated the old-PC profile.
// Bake each (personality, skin, wiggle bucket) body once with the glow baked
// in, blit per frame; eyes and the frightened face stay live on top (small,
// blur-free) because they track direction/flash cheaply.
const GHOST_WIG_BUCKETS = 8; // 1.2px skirt sway quantised into 8 phases
const GHOST_GLOW_PAD = 14; // shadowBlur 8 plus blur falloff margin
const FRIGHT_BODY = '#3b4cc9';
const FRIGHT_BODY_FLASH = '#f4f4ff';

type GhostSkin = 'normal' | 'fright' | 'frightFlash';

let ghostSet: { sx: number; sy: number; sprites: Map<string, HTMLCanvasElement> } | null = null;
const ghostSpriteStats = { bakes: 0 };

function ghostBodySide(): number {
  return 2 * (TILE / 2 + 1 + GHOST_GLOW_PAD);
}

function ghostBodySprite(
  name: GhostName,
  skin: GhostSkin,
  wigglePhase: number,
  sx: number,
  sy: number,
): HTMLCanvasElement {
  if (!ghostSet || ghostSet.sx !== sx || ghostSet.sy !== sy) {
    ghostSet = { sx, sy, sprites: new Map() };
  }
  const twoPi = Math.PI * 2;
  const bucket =
    Math.floor((((wigglePhase % twoPi) + twoPi) % twoPi) / twoPi * GHOST_WIG_BUCKETS) %
    GHOST_WIG_BUCKETS;
  const key = `${name}|${skin}|${bucket}`;
  let sp = ghostSet.sprites.get(key);
  if (!sp) {
    const side = ghostBodySide();
    const r = TILE / 2 + 1;
    sp = document.createElement('canvas');
    sp.width = Math.max(1, Math.ceil(side * sx));
    sp.height = Math.max(1, Math.ceil(side * sy));
    const bctx = sp.getContext('2d');
    if (!bctx) throw new Error('2D canvas context unavailable');
    bctx.setTransform(sx, 0, 0, sy, 0, 0);
    bctx.translate(side / 2, side / 2);
    // Bucket midpoint keeps every phase equally swayed at the edges too.
    const wig = Math.sin(((bucket + 0.5) / GHOST_WIG_BUCKETS) * twoPi) * 1.2;
    const color =
      skin === 'normal' ? GHOST_COLORS[name] : skin === 'fright' ? FRIGHT_BODY : FRIGHT_BODY_FLASH;
    bctx.fillStyle = color;
    bctx.shadowColor = color;
    bctx.shadowBlur = 8;
    // Body: dome + wavy skirt, centred on the sprite (same path as before).
    bctx.beginPath();
    bctx.arc(0, -1, r, Math.PI, 0);
    bctx.lineTo(r, r - 2);
    const humps = 3;
    const seg = (r * 2) / humps;
    for (let i = 0; i < humps; i++) {
      const bx = r - i * seg;
      const ex = bx - seg;
      const dir = i % 2 === 0 ? 1 : -1;
      bctx.quadraticCurveTo((bx + ex) / 2, r - 2 + dir * (2.4 + wig), ex, r - 2);
    }
    bctx.closePath();
    bctx.fill();
    ghostSet.sprites.set(key, sp);
    ghostSpriteStats.bakes++;
  }
  return sp;
}

/**
 * Cache-activity counters — benchmark/validate-renderperf.mjs asserts the
 * per-frame cost amortises to plain blits: bakes/builds stay bounded and
 * erases mirror dot-eat events 1:1.
 */
export function rendererCacheStats(): {
  pelletBuilds: number;
  pelletErases: number;
  pacBakes: number;
  ghostBakes: number;
  hudBakes: number;
  bandBakes: number;
  overlayBakes: number;
} {
  return {
    pelletBuilds: pelletLayerStats.builds,
    pelletErases: pelletLayerStats.erases,
    pacBakes: pacSpriteStats.bakes,
    ghostBakes: ghostSpriteStats.bakes,
    hudBakes: chromeBakeStats.hud,
    bandBakes: chromeBakeStats.band,
    overlayBakes: chromeBakeStats.overlay,
  };
}

function drawGhost(
  ctx: CanvasRenderingContext2D,
  g: Ghost,
  frightActive: boolean,
  frightFlashing: boolean,
): void {
  const r = TILE / 2 + 1;
  const x = g.x;
  const y = g.y;
  const eaten = g.mode === 'eaten';
  const inHouse = g.mode === 'house';

  ctx.save();
  if (!eaten) {
    // Body: pre-baked dome + skirt with glow (see ghostBodySprite above).
    const skin: GhostSkin =
      !frightActive || inHouse
        ? 'normal'
        : frightFlashing && Math.floor(g.wigglePhase * 3) % 2 === 0
          ? 'frightFlash'
          : 'fright';
    const t = ctx.getTransform();
    const body = ghostBodySprite(g.name, skin, g.wigglePhase, t.a, t.d);
    const side = ghostBodySide();
    ctx.drawImage(body, x - side / 2, y - side / 2, side, side);

    if (frightActive && !inHouse) {
      // Frightened face: dot eyes + zigzag mouth
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x - r * 0.35, y - 2, 1.4, 0, Math.PI * 2);
      ctx.arc(x + r * 0.35, y - 2, 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      const my = y + r * 0.45;
      ctx.moveTo(x - r * 0.55, my);
      for (let i = 0; i < 4; i++) {
        ctx.lineTo(x - r * 0.55 + (i + 0.5) * (r * 1.1 / 4), my + (i % 2 === 0 ? -1.8 : 1.8));
      }
      ctx.lineTo(x + r * 0.55, my);
      ctx.stroke();
      ctx.restore();
      return;
    }
  }

  // Eyes (also used for eaten state)
  const look = { x: 0, y: 0 };
  switch (g.dir) {
    case 'left': look.x = -1.6; break;
    case 'right': look.x = 1.6; break;
    case 'up': look.y = -1.6; break;
    case 'down': look.y = 1.6; break;
    default: break;
  }
  for (const side of [-1, 1]) {
    const ex = x + side * r * 0.4;
    const ey = y - 2;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(ex, ey, r * 0.3, r * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#26308f';
    ctx.beginPath();
    ctx.arc(ex + look.x, ey + look.y, r * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, particles: Particle[]): void {
  for (const p of particles) {
    const a = Math.max(0, p.life / p.maxLife);
    ctx.globalAlpha = a;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ── Bonus item sprites ─────────────────────────────────────────────────
// Fruit is static art like the berry: rasterise once per name (and device
// scale), blit per frame. 'elogo' blits the supplied SVG once it loads — the
// Image is built lazily (never at module scope: the headless gates bundle
// this file) and a procedural blueberry stands in until/unless it does.

const BONUS_ICON = 20; // logical px box for standard fruit (roomier lanes allow it)
/** Rendered size in the footer band (42px tall — fruit finally gets room). */
const BAND_ICON = 28;
const BAND_ICON_GAP = 8;

const BONUS_NAMES: BonusName[] = [
  'cherry',
  'strawberry',
  'orange',
  'apple',
  'melon',
  'elogo',
  'bell',
  'key',
];

interface BonusSprite {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
}

const bonusSprites = new Map<string, BonusSprite>(); // key: name@box
let bonusSpriteScale = 0;
let elogoImage: HTMLImageElement | null = null;
let elogoLoadAttempted = false;

function ensureBonusSprites(sx: number, sy: number): void {
  const scale = sx * 100 + sy;
  if (bonusSpriteScale !== scale) {
    bonusSprites.clear();
    bonusSpriteScale = scale;
  }
  if (!elogoLoadAttempted) {
    elogoLoadAttempted = true;
    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => {
        elogoImage = img;
        for (const key of [...bonusSprites.keys()]) {
          if (key.startsWith('elogo@')) bonusSprites.delete(key); // re-raster with the real logo
        }
      };
      const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
      img.src = `${base}pix/elogo.svg`;
    }
  }
}

/** Bake (or fetch) one sprite at its exact display box — no upscale blur. */
function getBonusSprite(name: BonusName, box: number, sx: number, sy: number): BonusSprite {
  const key = `${name}@${box}`;
  let sp = bonusSprites.get(key);
  if (!sp) {
    sp = rasterBonus(name, sx, sy, box);
    bonusSprites.set(key, sp);
  }
  return sp;
}

function rasterBonus(name: BonusName, sx: number, sy: number, box: number): BonusSprite {
  const size = name === 'elogo' ? elogoDrawSize(box) : { w: box, h: box };
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(size.w * sx));
  canvas.height = Math.max(1, Math.ceil(size.h * sy));
  const bctx = canvas.getContext('2d');
  if (!bctx) throw new Error('2D canvas context unavailable');
  bctx.setTransform(sx, 0, 0, sy, 0, 0);
  if (name === 'elogo' && elogoImage) {
    bctx.drawImage(elogoImage, 0, 0, size.w, size.h);
    return { canvas, w: size.w, h: size.h };
  }
  drawBonusArt(bctx, name, size.w / 2, size.h / 2, Math.min(size.w, size.h) / 2);
  return { canvas, w: size.w, h: size.h };
}

function drawBonus(ctx: CanvasRenderingContext2D, f: FrameData): void {
  const b = f.bonus;
  if (!b) return;
  // Classic end-of-life blink: 4 Hz flashes over the last two seconds.
  if (b.timer < 2 && Math.floor(f.time * 8) % 2 === 0) return;
  const t = ctx.getTransform();
  ensureBonusSprites(t.a, t.d);
  const sp = getBonusSprite(b.name, BONUS_ICON, t.a, t.d);
  ctx.drawImage(sp.canvas, b.x - sp.w / 2, b.y - sp.h / 2, sp.w, sp.h);
}

/** Tiny flat-colour arcade fruit, centred in a 2r box. */
function drawBonusArt(
  ctx: CanvasRenderingContext2D,
  name: BonusName,
  cx: number,
  cy: number,
  r: number,
): void {
  const dot = (x: number, y: number, rad: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  };
  const gloss = (x: number, y: number, rad: number) => dot(x, y, rad, 'rgba(255,255,255,0.75)');
  // Sticker-black outlines like the 1980 fruit (elogo exempt): filled shapes
  // get a rim, line-arts (stems, key) get the black drawn under the colour.
  const ow = Math.max(1, r * 0.16);
  const shape = (fill: string, trace: () => void) => {
    ctx.beginPath();
    trace();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = ow;
    ctx.stroke();
  };
  const stem = (color: string, width: number, trace: () => void) => {
    ctx.beginPath();
    trace();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = width + ow;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  switch (name) {
    case 'cherry': {
      const cr = r * 0.34;
      stem('#3ecf6a', 1.3, () => {
        ctx.moveTo(cx - r * 0.38, cy + r * 0.1);
        ctx.quadraticCurveTo(cx - r * 0.1, cy - r * 0.85, cx + r * 0.18, cy - r * 0.72);
        ctx.moveTo(cx + r * 0.3, cy + r * 0.18);
        ctx.quadraticCurveTo(cx + r * 0.35, cy - r * 0.4, cx + r * 0.18, cy - r * 0.72);
      });
      shape('#ff3b30', () => ctx.arc(cx - r * 0.38, cy + r * 0.34, cr, 0, Math.PI * 2));
      shape('#ff3b30', () => ctx.arc(cx + r * 0.3, cy + r * 0.42, cr, 0, Math.PI * 2));
      gloss(cx - r * 0.48, cy + r * 0.24, cr * 0.22);
      gloss(cx + r * 0.2, cy + r * 0.32, cr * 0.22);
      break;
    }
    case 'strawberry': {
      shape('#ff5a6e', () => {
        ctx.moveTo(cx, cy + r * 0.78);
        ctx.quadraticCurveTo(cx - r * 0.78, cy + r * 0.15, cx - r * 0.5, cy - r * 0.32);
        ctx.quadraticCurveTo(cx, cy - r * 0.6, cx + r * 0.5, cy - r * 0.32);
        ctx.quadraticCurveTo(cx + r * 0.78, cy + r * 0.15, cx, cy + r * 0.78);
      });
      for (const [ox, oy] of [[-0.25, -0.05], [0.22, 0.02], [0, 0.28], [-0.32, 0.3], [0.3, 0.32]] as const) {
        dot(cx + ox * r, cy + oy * r, r * 0.07, '#ffd93d');
      }
      shape('#3ecf6a', () => ctx.ellipse(cx, cy - r * 0.44, r * 0.5, r * 0.16, 0, 0, Math.PI * 2));
      break;
    }
    case 'orange': {
      shape('#ff9f0a', () => ctx.arc(cx, cy + r * 0.06, r * 0.66, 0, Math.PI * 2));
      shape('#3ecf6a', () =>
        ctx.ellipse(cx + r * 0.24, cy - r * 0.6, r * 0.3, r * 0.13, -0.5, 0, Math.PI * 2),
      );
      gloss(cx - r * 0.24, cy - r * 0.2, r * 0.14);
      break;
    }
    case 'apple': {
      shape('#ff3b30', () => ctx.ellipse(cx, cy + r * 0.12, r * 0.68, r * 0.6, 0, 0, Math.PI * 2));
      stem('#8b5a2b', 1.4, () => {
        ctx.moveTo(cx, cy - r * 0.42);
        ctx.lineTo(cx + r * 0.08, cy - r * 0.78);
      });
      shape('#3ecf6a', () =>
        ctx.ellipse(cx + r * 0.3, cy - r * 0.62, r * 0.28, r * 0.12, -0.4, 0, Math.PI * 2),
      );
      gloss(cx - r * 0.26, cy - r * 0.14, r * 0.14);
      break;
    }
    case 'melon': {
      shape('#3ecf6a', () => ctx.arc(cx, cy + r * 0.06, r * 0.68, 0, Math.PI * 2));
      ctx.fillStyle = '#1e7d3e';
      for (const k of [-0.44, 0, 0.44]) {
        const ox = k * r * 0.68;
        const oy = Math.sqrt(Math.max(0, (r * 0.68) ** 2 - ox * ox));
        ctx.beginPath();
        ctx.ellipse(cx + ox, cy + r * 0.06, Math.max(0.7, r * 0.09), oy, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      stem('#8b5a2b', 1.4, () => {
        ctx.moveTo(cx, cy - r * 0.58);
        ctx.lineTo(cx, cy - r * 0.78);
      });
      break;
    }
    case 'elogo': {
      drawBerry(ctx, cx, cy, r * 0.62); // fallback until the SVG image lands
      break;
    }
    case 'bell': {
      shape('#ffd60a', () => {
        ctx.moveTo(cx - r * 0.55, cy + r * 0.28);
        ctx.quadraticCurveTo(cx - r * 0.55, cy - r * 0.62, cx, cy - r * 0.62);
        ctx.quadraticCurveTo(cx + r * 0.55, cy - r * 0.62, cx + r * 0.55, cy + r * 0.28);
        ctx.lineTo(cx + r * 0.72, cy + r * 0.46);
        ctx.lineTo(cx - r * 0.72, cy + r * 0.46);
        ctx.closePath();
      });
      shape('#8b5a2b', () => ctx.arc(cx, cy + r * 0.62, r * 0.14, 0, Math.PI * 2));
      gloss(cx - r * 0.24, cy - r * 0.3, r * 0.12);
      break;
    }
    case 'key': {
      stem('#e8e8f0', 2, () => {
        ctx.arc(cx, cy - r * 0.34, r * 0.3, 0, Math.PI * 2);
        ctx.moveTo(cx, cy - r * 0.04);
        ctx.lineTo(cx, cy + r * 0.72);
        ctx.moveTo(cx, cy + r * 0.4);
        ctx.lineTo(cx + r * 0.34, cy + r * 0.4);
        ctx.moveTo(cx, cy + r * 0.72);
        ctx.lineTo(cx + r * 0.26, cy + r * 0.72);
      });
      break;
    }
    default: {
      const exhaustive: never = name; // new BonusName must draw something
      throw new Error(`bonus sprite art missing for "${exhaustive}"`);
    }
  }
}

/**
 * Bottom chrome, arcade layout: Pac-Man lives rear-left (little pac icons),
 * one icon per distinct bonus level played rear-right.
 * Baked per (scale, lives, bonus history) like the HUD — blits per frame.
 */
let hudLayer: { canvas: HTMLCanvasElement; key: string } | null = null;
let bandLayer: { canvas: HTMLCanvasElement; key: string } | null = null;
let overlayLayer: { canvas: HTMLCanvasElement; key: string } | null = null;
const chromeBakeStats = { hud: 0, band: 0, overlay: 0 };

function drawBonusBand(ctx: CanvasRenderingContext2D, f: FrameData): void {
  const top = HUD_H + ROWS * TILE;
  const t = ctx.getTransform();
  ensureBonusSprites(t.a, t.d);
  const key = `${t.a}x${t.d}|${f.hud.lives}|${f.hud.bonusHistory.join(',')}`;
  if (!bandLayer || bandLayer.key !== key) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(W * t.a));
    canvas.height = Math.max(1, Math.ceil(BAND_H * t.d));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('2D canvas context unavailable');
    g.setTransform(t.a, 0, 0, t.d, 0, 0);
    bakeBonusBand(g, t.a, t.d, f.hud.lives, f.hud.bonusHistory);
    bandLayer = { canvas, key };
    chromeBakeStats.band++;
  }
  ctx.drawImage(bandLayer.canvas, 0, top, W, BAND_H);
}

function bakeBonusBand(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  lives: number,
  bonusHistory: readonly string[],
): void {
  // Layer-local: the canvas only spans the band, origin is the band's top edge.
  const top = 0;
  ctx.save();
  ctx.fillStyle = 'rgba(9,7,26,0.9)';
  ctx.fillRect(0, top, W, BAND_H);
  ctx.strokeStyle = 'rgba(143,107,255,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, top + 0.5);
  ctx.lineTo(W, top + 0.5);
  ctx.stroke();
  const cy = top + BAND_H / 2;
  // Lives, rear-left — the arcade's corner.
  ctx.fillStyle = '#7f8cff';
  for (let i = 0; i < lives; i++) {
    const lx = 16 + 7 + i * 22;
    ctx.beginPath();
    ctx.moveTo(lx, cy);
    ctx.arc(lx, cy, 7, Math.PI * 0.25, Math.PI * 1.75);
    ctx.closePath();
    ctx.fill();
  }
  // Bonus history, rear-right: right-aligned block, oldest→newest left→right.
  const n = bonusHistory.length;
  bonusHistory.forEach((name, i) => {
    const sp = getBonusSprite(name as BonusName, BAND_ICON, sx, sy);
    const x = W - 14 - BAND_ICON / 2 - (n - 1 - i) * (BAND_ICON + BAND_ICON_GAP);
    ctx.drawImage(sp.canvas, x - sp.w / 2, cy - sp.h / 2, sp.w, sp.h);
  });
  ctx.restore();
}

/**
 * Level-256 split screen: the right half of the maze gets overwritten with
 * deterministic garbage — the byte-level table overflow the arcade famous for.
 * Static corruption, so it rasterizes once per canvas size and blits, in the
 * same spirit as the maze cache.
 */
const GLITCH_FIRST_COL = COLS / 2; // the split keeps the left half sane
const GLITCH_SEED = 0x102; // same corruption every run, like the real bug
const GLITCH_SHIFT_A = 13; // xorshift32 — the corruption generator
const GLITCH_SHIFT_B = 17;
const GLITCH_SHIFT_C = 5;
const GLITCH_GLYPHS = '█▓▒░#%&@*+=/><ACDEFHJKLMNPRTUVWXY3479';
const GLITCH_PALETTE = ['#ff51de', '#fffd00', '#00ffff', '#ffffff', '#ff7518', '#2de557'];
const GLITCH_CHANCE_BLANK = 0.12;
const GLITCH_CHANCE_FRUIT = 0.3;
const GLITCH_CHANCE_EYE = 0.42;
const GLITCH_CHANCE_BAR = 0.55;
const GLITCH_ICON_R = 0.45; // fruit radius as a fraction of TILE
const GLITCH_BAR_H = 2;

let glitchLayer: HTMLCanvasElement | null = null;
let glitchLayerKey = '';

function drawGlitchLayer(ctx: CanvasRenderingContext2D): void {
  const halfW = (COLS - GLITCH_FIRST_COL) * TILE;
  const halfH = ROWS * TILE;
  const key = `${ctx.canvas.width}x${ctx.canvas.height}`;
  if (!glitchLayer || glitchLayerKey !== key) {
    const scale = ctx.canvas.width / W;
    glitchLayer = document.createElement('canvas');
    glitchLayer.width = Math.max(1, Math.round(halfW * scale));
    glitchLayer.height = Math.max(1, Math.round(halfH * scale));
    const g = glitchLayer.getContext('2d');
    if (!g) throw new Error('Canvas 2D context unavailable');
    let seed = GLITCH_SEED;
    const rand = (): number => {
      seed ^= seed << GLITCH_SHIFT_A;
      seed ^= seed >>> GLITCH_SHIFT_B;
      seed ^= seed << GLITCH_SHIFT_C;
      return (seed >>> 0) / 0x100000000;
    };
    g.scale(scale, scale);
    g.fillStyle = '#000';
    g.fillRect(0, 0, halfW, halfH);
    g.font = `bold 10px ${UI_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let r = 0; r < ROWS; r++) {
      for (let c = GLITCH_FIRST_COL; c < COLS; c++) {
        const x = (c - GLITCH_FIRST_COL) * TILE + TILE / 2;
        const y = r * TILE + TILE / 2;
        const roll = rand();
        if (roll < GLITCH_CHANCE_BLANK) continue;
        if (roll < GLITCH_CHANCE_FRUIT) {
          const name = BONUS_NAMES[Math.floor(rand() * BONUS_NAMES.length)];
          drawBonusArt(g, name, x, y, TILE * GLITCH_ICON_R);
        } else if (roll < GLITCH_CHANCE_EYE) {
          // ghost eyes still watching from inside the garbage
          const eyeR = TILE * 0.22;
          for (const side of [-1, 1]) {
            g.fillStyle = '#fff';
            g.beginPath();
            g.arc(x + side * eyeR, y, eyeR, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = '#2121de';
            g.beginPath();
            g.arc(x + side * eyeR, y, eyeR * 0.5, 0, Math.PI * 2);
            g.fill();
          }
        } else if (roll < GLITCH_CHANCE_BAR) {
          g.fillStyle = GLITCH_PALETTE[Math.floor(rand() * GLITCH_PALETTE.length)];
          g.fillRect(x - TILE / 2, y, TILE, GLITCH_BAR_H);
        } else {
          g.fillStyle = GLITCH_PALETTE[Math.floor(rand() * GLITCH_PALETTE.length)];
          g.fillText(GLITCH_GLYPHS[Math.floor(rand() * GLITCH_GLYPHS.length)], x, y);
        }
      }
    }
    glitchLayerKey = key;
  }
  ctx.drawImage(glitchLayer, GLITCH_FIRST_COL * TILE, 0, halfW, halfH);
}

function drawPopups(ctx: CanvasRenderingContext2D, popups: ScorePopup[]): void {
  ctx.save();
  ctx.font = `15px ${UI_FONT}`;
  ctx.textAlign = 'center';
  for (const s of popups) {
    ctx.globalAlpha = Math.min(1, s.life);
    ctx.fillStyle = '#9be8ff';
    ctx.fillText(s.label ?? String(s.value), s.x, s.y - (1 - s.life) * 14);
  }
  ctx.restore();
}

function drawHud(ctx: CanvasRenderingContext2D, hud: HudData): void {
  // Text rasterisation is the expensive part (font reshaping + measureText);
  // the HUD only changes when a number changes, so bake per (scale, numbers)
  // and blit. Keys are short strings compared once per frame.
  const t = ctx.getTransform();
  const key = `${t.a}x${t.d}|${hud.highScore}|${hud.score}|${hud.level}`;
  if (!hudLayer || hudLayer.key !== key) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(W * t.a));
    canvas.height = Math.max(1, Math.ceil(HUD_H * t.d));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('2D canvas context unavailable');
    g.setTransform(t.a, 0, 0, t.d, 0, 0);
    bakeHud(g, hud);
    hudLayer = { canvas, key };
    chromeBakeStats.hud++;
  }
  ctx.drawImage(hudLayer.canvas, 0, 0, W, HUD_H);
}

function bakeHud(ctx: CanvasRenderingContext2D, hud: HudData): void {
  ctx.save();
  ctx.font = `bold 12px ${UI_FONT}`;
  ctx.textBaseline = 'middle';
  // Two-column header: HIGH SCORE leads (topmost), the live score sits
  // label-less beneath it. The value column is placed from the measured width
  // of the widest label, so a 7+ digit high score can never grow back into
  // the text.
  const rows: Array<[string, number, number]> = [
    ['HIGH SCORE', hud.highScore, 12],
    ['', hud.score, 30],
  ];
  const labelX = 16;
  const valueX = labelX + Math.max(...rows.map(([l]) => ctx.measureText(l).width)) + 12;
  ctx.fillStyle = '#8f86c9';
  ctx.textAlign = 'left';
  for (const [label, , y] of rows) ctx.fillText(label, labelX, y);
  ctx.fillStyle = '#eae6ff';
  for (const [, value, y] of rows) ctx.fillText(String(value).padStart(6, '0'), valueX, y);

  // Right column, arcade-menu style: title on row 1, LEVEL on row 2, both
  // right-aligned off the fixed edge. Nothing is measured or clamped — the
  // score column would need ten-digit scores to grow into it, so collision
  // is structurally impossible.
  ctx.fillStyle = '#8f86c9';
  ctx.textAlign = 'right';
  ctx.fillText('BLUEBERRY PAC-MAN', W - 16, 12);
  ctx.fillText(`LEVEL ${hud.level}`, W - 16, 30);
  ctx.restore();
}

function drawOverlay(ctx: CanvasRenderingContext2D, state: GameState, startHint: boolean, time: number): void {
  let text = '';
  let sub = '';
  switch (state) {
    case 'ready':
      text = 'READY!';
      // Autoplay policy: nothing can be heard before the first gesture, so
      // the opening READY holds until one lands — the player must be told.
      if (startHint && Math.floor(time * 2) % 2 === 0) {
        sub = 'CLICK OR PRESS ANY KEY TO START';
      }
      break;
    case 'paused': text = 'PAUSED'; sub = 'PRESS P TO RESUME'; break;
    case 'gameOver': text = 'GAME OVER'; sub = 'PRESS ENTER OR CLICK PLAY AGAIN'; break;
    case 'glitch': text = '???'; sub = 'PRESS ENTER OR CLICK PLAY AGAIN'; break;
    default: return;
  }
  // Only a handful of distinct overlay strings exist (× the hint blink), and
  // the screen they sit on is static — bake each variant once, glow included.
  const t = ctx.getTransform();
  const key = `${t.a}x${t.d}|${text}|${sub}`;
  if (!overlayLayer || overlayLayer.key !== key) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(W * t.a));
    canvas.height = Math.max(1, Math.ceil(ROWS * TILE * t.d));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('2D canvas context unavailable');
    g.setTransform(t.a, 0, 0, t.d, 0, 0);
    bakeOverlay(g, text, sub);
    overlayLayer = { canvas, key };
    chromeBakeStats.overlay++;
  }
  ctx.drawImage(overlayLayer.canvas, 0, HUD_H, W, ROWS * TILE);
}

function bakeOverlay(ctx: CanvasRenderingContext2D, text: string, sub: string): void {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cy = (ROWS * TILE) / 2;
  ctx.shadowColor = '#8f6bff';
  ctx.shadowBlur = 18;
  ctx.fillStyle = '#f0ecff';
  ctx.font = `bold 34px ${UI_FONT}`;
  ctx.fillText(text, W / 2, cy);
  if (sub) {
    ctx.shadowBlur = 0;
    ctx.font = `12px ${UI_FONT}`;
    ctx.fillStyle = '#a79ee0';
    ctx.fillText(sub, W / 2, cy + 30);
  }
  ctx.restore();
}
