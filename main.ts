// robot-bake-bread — one 1024x1024 picture, drawn from scratch in code.
//
// A tiny, earnest kitchen robot, dusted head-to-toe in flour, proudly hoists
// a hilariously lopsided sourdough loaf over its head like a trophy. The
// loaf's tall side stands proud; the other side has slumped and droops.
// One clean comic idea, big silhouette, warm kitchen, nothing busy.
//
// Pure Node, no dependencies: shapes are rasterised into a 2x supersampled
// buffer, box-downsampled for antialiasing, and encoded as PNG by hand.
// Output: /output/entry.png (falls back to ./entry.png when /output is not
// writable, e.g. a local preview run).

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// ---------------------------------------------------------------- canvas
const SIZE = 1024; // final picture is SIZE x SIZE
const SS = 2; // supersample factor
const W = SIZE * SS;
const buf = new Float32Array(W * W * 4); // r,g,b,a in 0..255

type RGBA = [number, number, number, number];
type Paint = RGBA | ((x: number, y: number) => RGBA);

const C = (hex: string, a = 1): RGBA => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
  a * 255,
];
const mix = (p: RGBA, q: RGBA, t: number): RGBA => [
  p[0] + (q[0] - p[0]) * t,
  p[1] + (q[1] - p[1]) * t,
  p[2] + (q[2] - p[2]) * t,
  p[3] + (q[3] - p[3]) * t,
];

function plot(px: number, py: number, col: RGBA): void {
  if (px < 0 || py < 0 || px >= W || py >= W) return;
  const i = (py * W + px) * 4;
  const sa = col[3] / 255;
  const da = buf[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return;
  for (let k = 0; k < 3; k++) {
    buf[i + k] = (col[k] * sa + buf[i + k] * da * (1 - sa)) / oa;
  }
  buf[i + 3] = oa * 255;
}

// Fill every pixel whose centre (in 1024-space) satisfies sdf(x,y) <= 0.
// The bbox is in 1024-space; a soft edge of `feather` px fades the alpha.
function fill(
  bbox: [number, number, number, number],
  sdf: (x: number, y: number) => number,
  paint: Paint,
  feather = 0,
): void {
  const x0 = Math.max(0, Math.floor(bbox[0] * SS));
  const y0 = Math.max(0, Math.floor(bbox[1] * SS));
  const x1 = Math.min(W - 1, Math.ceil(bbox[2] * SS));
  const y1 = Math.min(W - 1, Math.ceil(bbox[3] * SS));
  for (let py = y0; py <= y1; py++) {
    const y = (py + 0.5) / SS;
    for (let px = x0; px <= x1; px++) {
      const x = (px + 0.5) / SS;
      const d = sdf(x, y);
      if (d > feather) continue;
      const col = typeof paint === "function" ? paint(x, y) : paint;
      if (feather > 0 && d > -feather) {
        const t = 0.5 - d / (2 * feather);
        plot(px, py, [col[0], col[1], col[2], col[3] * t]);
      } else {
        plot(px, py, col);
      }
    }
  }
}

const rotPt = (x: number, y: number, cx: number, cy: number, deg: number) => {
  const r = (-deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(r) - dy * Math.sin(r), cy + dx * Math.sin(r) + dy * Math.cos(r)] as const;
};

function ellipse(cx: number, cy: number, rx: number, ry: number, paint: Paint, deg = 0, feather = 0): void {
  const m = Math.max(rx, ry) + feather + 2;
  fill(
    [cx - m, cy - m, cx + m, cy + m],
    (x, y) => {
      const [lx, ly] = deg ? rotPt(x, y, cx, cy, deg) : [x, y];
      const qx = (lx - cx) / rx;
      const qy = (ly - cy) / ry;
      return (Math.sqrt(qx * qx + qy * qy) - 1) * Math.min(rx, ry);
    },
    paint,
    feather,
  );
}

function ring(cx: number, cy: number, rx: number, ry: number, thick: number, paint: Paint, deg = 0): void {
  const m = Math.max(rx, ry) + thick + 2;
  fill(
    [cx - m, cy - m, cx + m, cy + m],
    (x, y) => {
      const [lx, ly] = deg ? rotPt(x, y, cx, cy, deg) : [x, y];
      const qx = (lx - cx) / rx;
      const qy = (ly - cy) / ry;
      return Math.abs(Math.sqrt(qx * qx + qy * qy) - 1) * Math.min(rx, ry) - thick / 2;
    },
    paint,
  );
}

function rrect(cx: number, cy: number, w: number, h: number, r: number, paint: Paint, deg = 0): void {
  const m = Math.hypot(w, h) / 2 + 2;
  fill(
    [cx - m, cy - m, cx + m, cy + m],
    (x, y) => {
      const [lx, ly] = deg ? rotPt(x, y, cx, cy, deg) : [x, y];
      const qx = Math.abs(lx - cx) - (w / 2 - r);
      const qy = Math.abs(ly - cy) - (h / 2 - r);
      const ax = Math.max(qx, 0);
      const ay = Math.max(qy, 0);
      return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
    },
    paint,
  );
}

function capsule(x1: number, y1: number, x2: number, y2: number, r: number, paint: Paint): void {
  const m = r + 2;
  fill(
    [Math.min(x1, x2) - m, Math.min(y1, y2) - m, Math.max(x1, x2) + m, Math.max(y1, y2) + m],
    (x, y) => {
      const vx = x2 - x1;
      const vy = y2 - y1;
      const t = Math.max(0, Math.min(1, ((x - x1) * vx + (y - y1) * vy) / (vx * vx + vy * vy)));
      return Math.hypot(x - (x1 + vx * t), y - (y1 + vy * t)) - r;
    },
    paint,
  );
}

// Thick stroke along a quadratic bezier, stamped with soft discs.
function curve(
  x0: number, y0: number, cx: number, cy: number, x1: number, y1: number,
  r: number, paint: Paint, taper = 0,
): void {
  const steps = 90;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
    const y = u * u * y0 + 2 * u * t * cy + t * t * y1;
    const rr = r * (1 - taper * Math.abs(t - 0.5) * 2);
    ellipse(x, y, Math.max(rr, 0.6), Math.max(rr, 0.6), paint);
  }
}

// Deterministic speckle source so every run paints the identical picture.
let seed = 20261217;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function speckle(cx: number, cy: number, spreadX: number, spreadY: number, n: number, paint: Paint, rMax = 5): void {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd());
    const x = cx + Math.cos(a) * d * spreadX;
    const y = cy + Math.sin(a) * d * spreadY;
    const r = 1.2 + rnd() * rMax;
    ellipse(x, y, r, r * 0.8, paint);
  }
}

function sparkle(cx: number, cy: number, r: number, paint: Paint): void {
  // Four-point star: two slim rotated ellipses plus a bright core.
  ellipse(cx, cy, r, r * 0.16, paint);
  ellipse(cx, cy, r * 0.16, r, paint);
  ellipse(cx, cy, r * 0.22, r * 0.22, paint);
}

// ---------------------------------------------------------------- palette
const ink = C("#4a2c1a"); // warm brown outline
const flour = C("#fffdf6");
const cream = C("#fff3df");
const enamel = C("#fdf6e9");
const mint = C("#7fc8b5");
const mintDark = C("#4e9a86");
const teal = C("#3f8f7d");
const blush = C("#f6a08c");
const crustHi = C("#f2b25c");
const crust = C("#dd8f3e");
const crustDark = C("#b96a26");
const crumb = C("#f7dcab");

// ---------------------------------------------------------------- backdrop
// Warm kitchen wall, lighter toward a round window glow behind the robot.
fill([0, 0, SIZE, SIZE], () => -1, (x, y) => {
  const t = y / SIZE;
  let col = mix(C("#f9e7c8"), C("#f3cf9e"), t);
  const d = Math.hypot(x - 512, y - 470) / 560;
  col = mix(C("#fff6de"), col, Math.min(1, d));
  return col;
});
// Arched window glow: pale disc + slim frame, high and quiet.
ellipse(512, 452, 392, 392, C("#fff9e8", 0.55));
ring(512, 452, 392, 392, 10, C("#e8bd85", 0.8));
capsule(512, 66, 512, 838, 5, C("#e8bd85", 0.35));
capsule(126, 452, 898, 452, 5, C("#e8bd85", 0.35));
// Wooden floor with plank seams and a soft front edge.
fill([0, 812, SIZE, SIZE], () => -1, (_x, y) => mix(C("#d29a63"), C("#b57a45"), (y - 812) / 212));
for (const px of [90, 300, 512, 724, 934]) {
  capsule(px, 820, px - 46, 1024, 3, C("#9c6535", 0.55));
}
capsule(0, 812, SIZE, 812, 5, C("#a06a38", 0.8));
// Contact shadow the robot stands in.
ellipse(512, 946, 300, 42, C("#8a5a2e", 0.35), 0, 26);

// ------------------------------------------------------------- the loaf
// Held high like a trophy. Left dome tall and proud, right side slumped
// and drooping — the one clear joke, readable at thumbnail size.
const loafPaint: Paint = (x, y) => {
  const t = Math.max(0, Math.min(1, (y - 96) / 330));
  let col = mix(crustHi, crust, Math.min(1, t * 1.6));
  col = mix(col, crustDark, Math.max(0, (t - 0.72) / 0.28) * 0.85);
  const glow = Math.max(0, 1 - Math.hypot(x - 408, y - 176) / 300);
  return mix(col, C("#ffd98f"), glow * 0.45);
};
// Silhouette: tall dome left, sagging shoulder right, droopy tip that
// hangs well below the loaf's bottom line — the slump is the joke, so it
// droops hard. The whole loaf rides high, clear of the head, hoisted.
ellipse(412, 238, 196, 166, ink); // outline pass (slightly larger, below)
ellipse(600, 272, 166, 124, ink);
ellipse(736, 356, 82, 116, ink, 18);
rrect(506, 346, 466, 116, 56, ink);
ellipse(412, 238, 186, 156, loafPaint);
ellipse(600, 272, 156, 114, loafPaint);
ellipse(736, 356, 73, 107, loafPaint, 18);
rrect(506, 346, 448, 102, 50, loafPaint);
// Darker baked underside band along the bottom edge.
rrect(500, 384, 400, 26, 13, C("#a55d20", 0.3));
// Slump crease where the proud dome gives up and folds over.
curve(556, 172, 610, 240, 592, 338, 8, C("#a55d20", 0.6), 0.7);
curve(592, 338, 640, 384, 712, 396, 6, C("#a55d20", 0.45), 0.7);
// A second fold on the drooping tip, like a melting candle.
curve(700, 300, 726, 356, 716, 424, 6, C("#a55d20", 0.4), 0.8);
// Scoring slashes on the tall side: pale crumb showing through.
for (const [sx, sy, deg] of [[348, 174, -32], [434, 146, -26], [318, 250, -38]] as const) {
  ellipse(sx, sy, 56, 15, C("#a55d20", 0.5), deg);
  ellipse(sx, sy - 4, 52, 12, crumb, deg);
}
// One sad little slash on the droopy tip, sliding downhill.
ellipse(752, 330, 34, 10, C("#a55d20", 0.45), 58);
ellipse(750, 326, 31, 8, crumb, 58);
// Flour dusting across the crust.
speckle(426, 128, 150, 40, 46, C("#fffdf6", 0.75), 6);
speckle(636, 228, 110, 38, 26, C("#fffdf6", 0.6), 5);
ellipse(388, 106, 84, 22, C("#fffdf6", 0.5), -8, 14);
// Steam curls: fresh out of the oven, soft and wispy.
for (const [sx, flip] of [[352, 1], [496, -1], [628, 1]] as const) {
  curve(sx, 92, sx + 30 * flip, 56, sx - 4 * flip, 22, 6, C("#ffffff", 0.55), 0.9);
}
// Pride sparkles around the trophy.
sparkle(196, 150, 30, C("#f4b942"));
sparkle(842, 196, 24, C("#f4b942"));
sparkle(806, 96, 16, C("#f7cd72"));
sparkle(238, 300, 15, C("#f7cd72"));

// ------------------------------------------------------------- the robot
// Arms first (behind head/body edges), reaching up to grip the loaf.
for (const side of [-1, 1] as const) {
  const shX = 512 + side * 140;
  const handX = 512 + side * 238;
  const handY = side < 0 ? 404 : 428; // right hand strains lower, under the slump
  capsule(shX, 652, handX, handY + 16, 40, ink);
  capsule(shX, 652, handX, handY + 16, 31, mint);
  const elbX = 512 + side * 204;
  const elbY = side < 0 ? 532 : 548;
  ellipse(elbX, elbY, 34, 34, ink); // elbow joint
  ellipse(elbX, elbY, 26, 26, mintDark);
  ellipse(elbX, elbY, 10, 10, C("#d9f2e8"));
  // Mitten hand wrapped under the loaf's bottom edge, finger bumps up.
  ellipse(handX, handY, 52, 44, ink);
  ellipse(handX, handY, 43, 36, cream);
  for (const f of [-26, 0, 26]) {
    ellipse(handX + f, handY - 34, 15, 20, ink);
    ellipse(handX + f, handY - 32, 11, 16, cream);
  }
  speckle(handX, handY, 34, 26, 14, C("#fffdf6", 0.9), 4);
}
// Shoulder caps.
ellipse(374, 648, 52, 52, ink);
ellipse(650, 648, 52, 52, ink);
ellipse(374, 648, 43, 43, mintDark);
ellipse(650, 648, 43, 43, mintDark);

// Legs and big earnest shoes, one foot tipped up with effort.
capsule(448, 856, 440, 916, 30, ink);
capsule(576, 856, 592, 908, 30, ink);
capsule(448, 856, 440, 916, 22, mintDark);
capsule(576, 856, 592, 908, 22, mintDark);
ellipse(430, 938, 76, 34, ink, -4);
ellipse(430, 934, 67, 27, C("#d95f43"), -4);
ellipse(606, 928, 76, 34, ink, 12);
ellipse(606, 924, 67, 27, C("#d95f43"), 12);
ellipse(402, 922, 26, 9, C("#ffb59d", 0.55), -4);
ellipse(580, 912, 24, 8, C("#ffb59d", 0.5), 12);

// Body: mint torso under a cream apron.
rrect(512, 762, 300, 248, 92, ink);
rrect(512, 762, 284, 232, 84, (x, y) => mix(mint, teal, Math.max(0, (y - 660) / 230)));
// Apron bib and skirt, with stitched pocket.
rrect(512, 792, 222, 196, 56, ink);
rrect(512, 792, 208, 182, 48, cream);
capsule(438, 700, 470, 652, 13, ink);
capsule(586, 700, 554, 652, 13, ink);
capsule(438, 700, 470, 652, 8, cream);
capsule(586, 700, 554, 652, 8, cream);
rrect(512, 838, 104, 72, 16, C("#f3dfba"));
ring(512, 838, 46, 30, 4, C("#d9b77c"));
// A small heart stitched on the pocket: earnest, not ironic.
ellipse(496, 830, 17, 17, C("#e2725b"));
ellipse(528, 830, 17, 17, C("#e2725b"));
fill([478, 830, 546, 880], (x, y) => {
  const t = (y - 830) / 46;
  return Math.abs(x - 512) - 34 * (1 - t);
}, C("#e2725b"));
// Flour handprint slapped on the apron, plus general dusting.
ellipse(432, 768, 26, 30, C("#fffdf6", 0.95), -14);
for (const [fx, fy] of [[404, 736], [426, 726], [450, 730], [468, 748]] as const) {
  ellipse(fx, fy, 9, 15, C("#fffdf6", 0.95), fx - 436);
}
speckle(560, 800, 90, 70, 30, C("#fffdf6", 0.65), 5);

// Head: big rounded enamel dome, face turned up at the loaf in triumph.
rrect(512, 548, 372, 288, 118, ink);
rrect(512, 548, 356, 272, 110, (x, y) => {
  const glow = Math.max(0, 1 - Math.hypot(x - 440, y - 470) / 330);
  return mix(enamel, C("#ffffff"), glow * 0.7);
});
// Ear dials.
ellipse(330, 566, 34, 44, ink);
ellipse(694, 566, 34, 44, ink);
ellipse(330, 566, 25, 35, C("#f4b942"));
ellipse(694, 566, 25, 35, C("#f4b942"));
ellipse(330, 566, 10, 14, ink);
ellipse(694, 566, 10, 14, ink);
// Face screen: deep warm brown, so the eyes shine.
rrect(512, 556, 288, 196, 88, C("#3a2417"));
rrect(512, 548, 272, 180, 80, (x, y) => mix(C("#4c2f1d"), C("#33200f"), Math.max(0, (y - 460) / 190)));
// Eyes: huge, glossy, pupils rolled up toward the loaf.
for (const side of [-1, 1] as const) {
  const ex = 512 + side * 74;
  ellipse(ex, 540, 40, 48, C("#fff8ec"));
  ellipse(ex + side * 4, 522, 21, 26, C("#2a180c"));
  ellipse(ex - 4, 510, 8, 10, C("#ffffff"));
  ellipse(ex + 10, 534, 4, 5, C("#ffffff", 0.9));
  // Raised, determined brows.
  curve(ex - 34, 478, ex, 462, ex + 34, 476, 7, C("#f7dcab"), 0.6);
}
// Open, delighted smile with a little tongue.
fill([462, 578, 562, 652], (x, y) => {
  const qx = (x - 512) / 46;
  const qy = (y - 592) / 44;
  const d = Math.sqrt(qx * qx + qy * qy) - 1;
  return y < 592 ? Math.max(d * 44, 592 - y) : d * 44;
}, C("#7c2d1e"));
ellipse(512, 626, 28, 15, C("#f28b82"));
ellipse(512, 592, 46, 7, C("#fff8ec")); // top teeth
// Rosy cheeks, one dusted white with flour.
ellipse(404, 612, 34, 20, C("#f6a08c", 0.85), -8);
ellipse(620, 612, 34, 20, C("#f6a08c", 0.85), 8);
speckle(620, 606, 30, 16, 16, C("#fffdf6", 0.95), 4.5);
speckle(430, 470, 90, 34, 22, C("#fffdf6", 0.8), 5); // flour across the brow
ellipse(588, 452, 40, 18, C("#fffdf6", 0.75), 10, 10); // smear on the dome

// Chef hat, knocked sideways by the effort, puffing flour.
const hatDeg = -19;
ellipse(352, 446, 92, 58, ink, hatDeg);
ellipse(352, 446, 83, 50, flour, hatDeg);
ellipse(304, 416, 53, 45, ink, hatDeg);
ellipse(304, 416, 45, 37, flour, hatDeg);
ellipse(394, 410, 55, 47, ink, hatDeg);
ellipse(394, 410, 47, 39, flour, hatDeg);
rrect(360, 480, 162, 50, 23, ink, hatDeg);
rrect(360, 480, 150, 40, 18, C("#f3e9d2"), hatDeg);
speckle(282, 360, 56, 28, 18, C("#ffffff", 0.85), 6); // flour puff off the hat
speckle(676, 420, 46, 26, 12, C("#ffffff", 0.7), 5);
// One earnest sweat drop flying off — proud, but it was heavy.
fill([714, 486, 778, 548], (x, y) => {
  const t = Math.max(0, Math.min(1, (y - 490) / 52));
  return Math.abs(x - (754 - 12 * t)) - 21 * Math.pow(t, 0.75);
}, C("#8fd0e8", 0.92));
ellipse(742, 542, 21, 23, C("#8fd0e8", 0.92));
ellipse(734, 540, 6, 11, C("#ffffff", 0.75), 14);

// ------------------------------------------------------------- flour mess
// Dust cloud around the shoes and a trail of little flour footprints.
for (const [cx, cy, rx] of [[356, 952, 92], [512, 966, 130], [676, 950, 96]] as const) {
  ellipse(cx, cy, rx, 30, C("#fffdf6", 0.55), 0, 20);
}
for (const [fx, fy, deg] of [[238, 962, -18], [168, 922, 10], [790, 960, 16], [862, 918, -8]] as const) {
  ellipse(fx, fy, 30, 15, C("#fffdf6", 0.8), deg);
  ellipse(fx + 34, fy - 8, 12, 8, C("#fffdf6", 0.8), deg);
}
speckle(512, 880, 330, 60, 40, C("#fffdf6", 0.5), 4);
// A few motes drifting in the warm light.
speckle(512, 420, 430, 360, 60, C("#ffffff", 0.35), 3);

// Soft vignette to settle the corners.
fill([0, 0, SIZE, SIZE], () => -1, (x, y) => {
  const d = Math.hypot(x - 512, y - 512) / 740;
  const t = Math.max(0, d - 0.72) / 0.28;
  return C("#7a4a22", t * t * 0.28);
});

// ---------------------------------------------------------------- PNG out
function downsample(): Uint8Array {
  const out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const o = (y * SIZE + x) * 4;
      for (let k = 0; k < 4; k++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++) {
          for (let dx = 0; dx < SS; dx++) {
            sum += buf[((y * SS + dy) * W + (x * SS + dx)) * 4 + k];
          }
        }
        out[o + k] = Math.round(sum / (SS * SS));
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const stride = SIZE * 4;
  const raw = Buffer.alloc((stride + 1) * SIZE);
  for (let y = 0; y < SIZE; y++) {
    raw[y * (stride + 1)] = 1; // filter: Sub — flat colour compresses well
    for (let x = 0; x < stride; x++) {
      const cur = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      raw[y * (stride + 1) + 1 + x] = (cur - left) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

const png = encodePng(downsample());
const targets = ["/output/entry.png", "entry.png"];
let written = "";
for (const target of targets) {
  try {
    mkdirSync(dirname(target) || ".", { recursive: true });
    writeFileSync(target, png);
    written = target;
    break;
  } catch {
    // /output may not exist or be writable outside the grader; try next.
  }
}
console.log(`wrote ${written} (${SIZE}x${SIZE}, ${png.length} bytes)`);
