// made by wisd0me 2026

import type { Direction } from './types.ts';

/**
 * Touch steering — swipe on the maze, Pac-Man turns. The whole point is a
 * one-thumb arcade: no d-pad, no buttons, the board IS the stick.
 */

/** Displacement needed before a drag counts as a turn (CSS px). */
export const SWIPE_DEADZONE_PX = 20;

/**
 * Pure swipe math: map a drag vector to a turn or null (inside the deadzone).
 * Dominant-axis wins; exact diagonals fall to horizontal (the classic
 * thumb-shape reads as "go right/left" more often than "go up/down").
 */
export function swipeDirection(
  dx: number,
  dy: number,
  deadzone = SWIPE_DEADZONE_PX,
): Direction | null {
  if (dx * dx + dy * dy < deadzone * deadzone) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/**
 * Turn an element into a virtual joystick: after every direction fires, the
 * origin RE-ANCHORS at the current finger, so one continuous drag can trace
 * a whole corridor maze (down, then left, then down again — no lifting).
 * Directions go through Game.applyDirection(), so the input buffer, READY
 * pre-arm and wall guards all apply exactly like the keyboard.
 */
export function attachSwipeInput(
  el: HTMLElement,
  onDirection: (dir: Direction) => void,
): void {
  let ox: number | null = null;
  let oy = 0;

  el.addEventListener('pointerdown', (e) => {
    ox = e.clientX;
    oy = e.clientY;
  });
  el.addEventListener('pointermove', (e) => {
    if (ox === null) return;
    const dir = swipeDirection(e.clientX - ox, e.clientY - oy);
    if (!dir) return;
    ox = e.clientX; // re-anchor: chained turns from a single drag
    oy = e.clientY;
    onDirection(dir);
  });
  const end = (): void => {
    ox = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}
