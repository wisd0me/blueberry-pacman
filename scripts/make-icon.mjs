// Generates the blueberry launcher icons (legacy mipmaps + adaptive layers)
// straight from the in-game drawBerry() art math in src/renderer.ts, so the
// home-screen berry is byte-for-byte the maze berry. Run: node scripts/make-icon.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

// --- palette & geometry lifted from renderer.ts drawBerry() -----------------
const BODY_STOPS = [
  { offset: 0, color: '#c9b8ff' },
  { offset: 0.45, color: '#8f6bff' },
  { offset: 1, color: '#4a2fb0' },
];
const CALYX_FILL = '#3a2296';
const SPEC_ALPHA = 0.75;
const BOUNCE_COLOR = 'rgba(160,140,255,0.4)';

// Legacy launcher icons: [density, pixel size] (square, rounded corners).
const LEGACY = [
  ['mdpi', 48],
  ['hdpi', 72],
  ['xhdpi', 96],
  ['xxhdpi', 144],
  ['xxxhdpi', 192],
];
// Adaptive icon layers are authored on a 108dp canvas.
const ADAPTIVE = [
  ['mdpi', 108],
  ['hdpi', 162],
  ['xhdpi', 216],
  ['xxhdpi', 324],
  ['xxxhdpi', 432],
];
const LEGACY_BERRY_R = 0.4; // berry radius share of icon size
const FOREGROUND_BERRY_R = 0.29; // inside the 66% adaptive safe zone
const STAR_POINTS = 5;
const STAR_OUTER = 0.38; // calyx star radii as shares of berry r
const STAR_INNER = 0.16;
const CROWN_X = -0.26; // calyx centre offsets from berry centre
const CROWN_Y = -0.28;
const SPEC_X = -0.5; // specular highlight offsets
const SPEC_Y = -0.46;
const SPEC_R = 0.18;
const GRAD_FX = -0.35; // gradient focus offset
const GRAD_FY = -0.4;
const GRAD_CORE = 0.15; // inner gradient circle share
const BOUNCE_R = 0.82; // bounce-light arc radius share
const BOUNCE_W = 0.14; // bounce-light stroke share
const BOUNCE_A0 = -0.08; // arc span in turns of PI
const BOUNCE_A1 = 0.58;
// Designed plate: launchers composite transparency onto their own (usually
// black) backdrop, so a bare transparent berry reads as "icon on a smudge".
// A deliberate deep-indigo plate in the game palette makes the tile look
// intentional on every launcher.
const PLATE_STOPS = [
  { offset: 0, color: '#2b1a6e' },
  { offset: 1, color: '#080420' },
];
const PLATE_RADIUS = 0.75; // radial plate gradient radius share of canvas

function starPath(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < STAR_POINTS * 2; i++) {
    const rad = (i % 2 === 0 ? STAR_OUTER : STAR_INNER) * r;
    const a = -Math.PI / 2 + (i * Math.PI) / STAR_POINTS;
    pts.push(`${cx + CROWN_X * r + Math.cos(a) * rad},${cy + CROWN_Y * r + Math.sin(a) * rad}`);
  }
  return `M${pts.join('L')}Z`;
}

function bounceArc(cx, cy, r) {
  const a0 = BOUNCE_A0 * Math.PI;
  const a1 = BOUNCE_A1 * Math.PI;
  const x0 = cx + Math.cos(a0) * BOUNCE_R * r;
  const y0 = cy + Math.sin(a0) * BOUNCE_R * r;
  const x1 = cx + Math.cos(a1) * BOUNCE_R * r;
  const y1 = cy + Math.sin(a1) * BOUNCE_R * r;
  return `M${x0},${y0}A${BOUNCE_R * r},${BOUNCE_R * r} 0 0 1 ${x1},${y1}`;
}

/** Full berry (body, specular, bounce, calyx) centred at (cx, cy). */
function berryDefs(size, cx, cy, r) {
  const stops = BODY_STOPS.map(
    (s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`,
  ).join('');
  return `
  <defs>
    <radialGradient id="body" gradientUnits="userSpaceOnUse"
      cx="${cx + GRAD_FX * r}" cy="${cy + GRAD_FY * r}" r="${r * (1 - GRAD_CORE)}"
      fx="${cx + GRAD_FX * r}" fy="${cy + GRAD_FY * r}">
      ${stops}
    </radialGradient>
  </defs>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#body)"/>
  <circle cx="${cx + SPEC_X * r}" cy="${cy + SPEC_Y * r}" r="${SPEC_R * r}"
    fill="rgba(255,255,255,${SPEC_ALPHA})"/>
  <path d="${bounceArc(cx, cy, r)}" fill="none" stroke="${BOUNCE_COLOR}"
    stroke-width="${Math.max(0.4, BOUNCE_W * r)}" stroke-linecap="round"/>
  <path d="${starPath(cx, cy, r)}" fill="${CALYX_FILL}"/>`;
}

/** Deep-indigo radial plate filling the whole canvas. */
function plateDefs(size) {
  const stops = PLATE_STOPS.map(
    (s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`,
  ).join('');
  return `
  <defs>
    <radialGradient id="plate" gradientUnits="userSpaceOnUse"
      cx="${size / 2}" cy="${size / 2}" r="${size * PLATE_RADIUS}">
      ${stops}
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#plate)"/>`;
}

function berrySvg(size, rShare, withPlate = false) {
  const cx = size / 2;
  const cy = size / 2;
  const r = size * rShare;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  ${withPlate ? plateDefs(size) : ''}
  ${r > 0 ? berryDefs(size, cx, cy, r) : ''}
</svg>`;
}

async function render(svg, outPath) {
  await sharp(Buffer.from(svg)).png().toFile(outPath);
  console.log(`wrote ${outPath}`);
}

const res = 'android/app/src/main/res';
for (const [density, size] of LEGACY) {
  const dir = join(res, `mipmap-${density}`);
  mkdirSync(dir, { recursive: true });
  await render(berrySvg(size, LEGACY_BERRY_R, true), join(dir, 'ic_launcher.png'));
  await render(berrySvg(size, LEGACY_BERRY_R, true), join(dir, 'ic_launcher_round.png'));
}
for (const [density, size] of ADAPTIVE) {
  const dir = join(res, `mipmap-${density}`);
  mkdirSync(dir, { recursive: true });
  await render(berrySvg(size, FOREGROUND_BERRY_R), join(dir, 'ic_launcher_foreground.png'));
  // Plate-only background layer: rShare 0 skips the berry, leaving the
  // deep-indigo gradient as the adaptive backdrop.
  await render(berrySvg(size, 0, true), join(dir, 'ic_launcher_background.png'));
}

// Adaptive-icon descriptors (API 26+): gradient plate background layer,
// berry foreground layer (parallax-shifted by the launcher).
const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
const v26 = join(res, 'mipmap-anydpi-v26');
mkdirSync(v26, { recursive: true });
writeFileSync(join(v26, 'ic_launcher.xml'), adaptiveXml);
writeFileSync(join(v26, 'ic_launcher_round.xml'), adaptiveXml);
console.log('icons done');
