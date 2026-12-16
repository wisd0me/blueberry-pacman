// made by wisd0me 2026

/**
 * Pure data for the classic bonus-item progression: level→item table,
 * dot-threshold spawn counts, spawn tile, elogo geometry, 1UP threshold.
 *
 * No DOM, no game state, no imports beyond types — the validate-bonus gate
 * bundles THIS file directly, and the renderer/game only consume it.
 */
import { TILE } from './types.ts';

export type BonusName =
  | 'cherry'
  | 'strawberry'
  | 'orange'
  | 'apple'
  | 'melon'
  | 'elogo'
  | 'bell'
  | 'key';

export interface BonusDef {
  name: BonusName;
  value: number;
}

/**
 * Level progression (1-indexed, arcade-style): each entry covers levels up to
 * and including its bound; everything past the last bound is the key slot.
 * 'elogo' replaces the classic 2000-pt Galaxian slot as the house easter egg.
 */
const PROGRESSION: ReadonlyArray<readonly [maxLevel: number, BonusDef]> = [
  [1, { name: 'cherry', value: 100 }],
  [2, { name: 'strawberry', value: 300 }],
  [4, { name: 'orange', value: 500 }],
  [6, { name: 'apple', value: 700 }],
  [8, { name: 'melon', value: 1000 }],
  [10, { name: 'elogo', value: 2000 }],
  [12, { name: 'bell', value: 3000 }],
];

const KEY_SLOT: BonusDef = { name: 'key', value: 5000 };

export function bonusForLevel(level: number): BonusDef {
  const lv = Math.max(1, Math.floor(level));
  for (const [maxLevel, def] of PROGRESSION) {
    if (lv <= maxLevel) return def;
  }
  return KEY_SLOT; // level 13+ repeats
}

/**
 * dotsEaten counts at which the two per-level spawns fire, derived from the
 * live pellet total (classic 70/244 and 170/244 ratios). Callers must compare
 * with >= so recount() shifts can never skip a spawn.
 */
export function bonusSpawnThresholds(totalDots: number): readonly [number, number] {
  return [Math.floor(totalDots * 0.29), Math.floor(totalDots * 0.7)];
}

/** How long an uncollected bonus survives, seconds (callers randomize inside). */
export const BONUS_LIFE_MIN = 9.33;
export const BONUS_LIFE_MAX = 10.0;

/** One extra life, once per game run, when the score first reaches this. */
export const ONE_UP_SCORE = 10000;

/**
 * Empty, dot-free corridor tile directly below the ghost house (validate-bonus
 * pins it walkable and non-tunnel). Classic spawns at (13.5, 17) straddling two
 * columns; we are tile-locked, so col 13 stands in.
 */
export const BONUS_TILE = { col: 13, row: 18 } as const;

export function bonusSpawnPx(): { x: number; y: number } {
  return { x: (BONUS_TILE.col + 0.5) * TILE, y: (BONUS_TILE.row + 0.5) * TILE };
}

/**
 * public/pix/elogo.svg intrinsic viewBox size. If the artwork is ever
 * re-cropped, update this pair together — validate-bonus re-reads the file's
 * viewBox and fails the moment these drift from the asset.
 */
export const ELOGO_SVG_W = 35.172733;
export const ELOGO_SVG_H = 32.000019;
export const ELOGO_ASPECT = ELOGO_SVG_W / ELOGO_SVG_H;

/** The easter egg draws 8% taller than a standard fruit icon. */
export const ELOGO_HEIGHT_BOOST = 1.08;

/** Never-squash sizing for the elogo sprite from the standard icon height. */
export function elogoDrawSize(iconHeight: number): { w: number; h: number } {
  const h = iconHeight * ELOGO_HEIGHT_BOOST;
  return { w: h * ELOGO_ASPECT, h };
}

/** A live maze bonus: fixed tile-centre position + despawn countdown. */
export interface ActiveBonus {
  name: BonusName;
  value: number;
  x: number;
  y: number;
  timer: number;
}

/**
 * Level history strip (arcade bottom band): one icon per DISTINCT bonus for
 * every level played — levels 3-4 share the orange slot, so the strip grows
 * by one icon at 1,2,3,5,7,9,11,13 and caps naturally at eight.
 */
export function bonusHistoryNames(level: number): BonusName[] {
  const out: BonusName[] = [];
  const max = Math.max(1, Math.floor(level));
  for (let l = 1; l <= max; l++) {
    const name = bonusForLevel(l).name;
    if (out[out.length - 1] !== name) out.push(name);
  }
  return out;
}
