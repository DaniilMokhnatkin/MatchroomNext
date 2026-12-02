// Shared drawing for the arcade games. Everything is painted in code, no image files.
// Static pictures (the sky, the rock texture, the bulkhead wall) are painted once per size
// into an offscreen canvas and copied every frame, so a frame stays cheap on a weak PC.

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const rand = (lo, hi) => lo + Math.random() * (hi - lo);

/** A repeatable random sequence: the same seed paints the same picture. */
export function seeded(seed) {
  let s = (Math.floor(seed * 2654435761) >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Stable noise for a whole number: the same world spot always looks the same. */
export function hash(n) {
  let x = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export const MATERIAL = {
  rock: '#2a2520', pebble: '#3b342c', pebbleLight: 'rgba(255, 238, 214, 0.09)',
  soil: '#3a2f24', moss: '#4b5632', mossLight: '#7d8a51', scorch: '#17120e',
  wood: '#7b5a39', woodDark: '#22180f', woodLight: '#a98256',
  metal: '#6a7580', metalDark: '#30363d', metalLight: '#b3bdc7',
  sand: '#a68d5c', sandDark: '#6a5636', sandLight: '#cdb581',
};

/* ---------- Cached layers ---------- */

const cache = new Map();

/** The pixel ratio the context draws at (the arcade scales it for sharp HiDPI). */
function scaleOf(g) {
  const m = g.getTransform?.();
  return m ? Math.max(1, Math.round(Math.hypot(m.a, m.b) * 100) / 100) : 1;
}

/**
 * Copy a cached picture of w×h at (x, y). `paint(g, w, h)` runs again only when
 * the variant, the size or the pixel ratio changes; one slot per key.
 */
export function layer(g, key, variant, w, h, paint, x = 0, y = 0) {
  const scale = scaleOf(g);
  const id = `${variant}|${w}x${h}@${scale}`;
  let entry = cache.get(key);
  if (!entry || entry.id !== id) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * scale));
    canvas.height = Math.max(1, Math.ceil(h * scale));
    const lg = canvas.getContext('2d');
    lg.scale(scale, scale);
    paint(lg, w, h);
    entry = { id, canvas };
    cache.set(key, entry);
  }
  g.drawImage(entry.canvas, x, y, w, h);
}

const AHEAD = 512;

/**
 * A scrolling picture: `paint(g, width, from)` paints the world from x = `from` over `width` px
 * (a little more than the view), and each frame only slides it. It is painted again when the
 * view runs off its end, every few hundred pixels of travel.
 */
export function strip(g, key, variant, offset, w, h, y, paint) {
  const scale = scaleOf(g);
  const id = `${variant}|${w}x${h}@${scale}`;
  let entry = cache.get(key);
  if (!entry || entry.id !== id || offset < entry.from || offset > entry.from + AHEAD) {
    const canvas = entry?.id === id ? entry.canvas : document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil((w + AHEAD) * scale));
    canvas.height = Math.max(1, Math.ceil(h * scale));
    const lg = canvas.getContext('2d');
    lg.setTransform(scale, 0, 0, scale, 0, 0);
    const from = Math.floor(offset / 64) * 64;
    paint(lg, w + AHEAD, from);
    entry = { id, canvas, from };
    cache.set(key, entry);
  }
  g.drawImage(entry.canvas, -(offset - entry.from), y, w + AHEAD, h);
}

/* ---------- Sky and mountains ---------- */

function paintSky(g, w, h, seed) {
  const r = seeded(seed);
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#05070c');
  sky.addColorStop(0.5, '#0b111b');
  sky.addColorStop(0.8, '#181a24');
  sky.addColorStop(1, '#2a2128');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  // A warm glow low on the horizon: a battle somewhere far away.
  const haze = g.createRadialGradient(w * 0.7, h * 0.95, 0, w * 0.7, h * 0.95, w * 0.65);
  haze.addColorStop(0, 'rgba(244, 146, 70, 0.17)');
  haze.addColorStop(1, 'rgba(244, 146, 70, 0)');
  g.fillStyle = haze;
  g.fillRect(0, 0, w, h);
  // Stars, thinning toward the horizon.
  const count = Math.round(w * 0.11);
  for (let i = 0; i < count; i++) {
    const x = r() * w, y = Math.pow(r(), 1.5) * h * 0.62;
    const alpha = (0.1 + r() * 0.55) * (1 - y / (h * 0.7));
    const size = r() < 0.07 ? 1.7 : 0.6 + r() * 0.7;
    g.fillStyle = `rgba(226, 232, 255, ${alpha.toFixed(3)})`;
    g.fillRect(x, y, size, size);
  }
  // A thin moon with a soft halo.
  const mx = w * (0.3 + r() * 0.1), my = h * (0.19 + r() * 0.06), mr = 10;
  const halo = g.createRadialGradient(mx, my, mr * 0.6, mx, my, mr * 5);
  halo.addColorStop(0, 'rgba(232, 228, 210, 0.13)');
  halo.addColorStop(1, 'rgba(232, 228, 210, 0)');
  g.fillStyle = halo;
  g.beginPath();
  g.arc(mx, my, mr * 5, 0, Math.PI * 2);
  g.fill();
  g.save();
  g.beginPath();
  g.arc(mx, my, mr, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = '#ebe5d2';
  g.fillRect(mx - mr, my - mr, mr * 2, mr * 2);
  g.fillStyle = '#080b13';
  g.beginPath();
  g.arc(mx + 4.6, my - 2.6, mr * 0.94, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

const RIDGES = [
  { base: 0.64, amp: 72, freq: 0.0058, top: '#171d2a', edge: 'rgba(160, 180, 220, 0.07)', speed: 0.05 },
  { base: 0.73, amp: 50, freq: 0.0094, top: '#11161f', edge: 'rgba(160, 180, 220, 0.05)', speed: 0.14 },
];

/** Mountain height at x: sharp peaks from folded sines, not soft waves. */
export function ridgeY(x, base, amp, freq, phase) {
  const t = x * freq + phase;
  const peaks = Math.pow(1 - Math.abs(Math.sin(t)), 1.5) * 0.62
    + Math.pow(1 - Math.abs(Math.sin(t * 2.3 + 1.3)), 2) * 0.28
    + Math.sin(t * 6.1 + 0.7) * 0.05;
  return base - amp * peaks;
}

/** One mountain range across `w` px of the world starting at x = `from`. */
function paintRidge(g, w, h, index, from, seed) {
  const ridge = RIDGES[index];
  const phase = seed * 1.7 + index * 2.1;
  const base = h * ridge.base;
  const points = [];
  for (let x = -6; x <= w + 6; x += 6) points.push([x, ridgeY(x + from, base, ridge.amp, ridge.freq, phase)]);
  g.beginPath();
  g.moveTo(-6, h);
  for (const [x, y] of points) g.lineTo(x, y);
  g.lineTo(w + 6, h);
  g.closePath();
  const fill = g.createLinearGradient(0, base - ridge.amp, 0, h);
  fill.addColorStop(0, ridge.top);
  fill.addColorStop(1, '#07090d');
  g.fillStyle = fill;
  g.fill();
  g.strokeStyle = ridge.edge;
  g.lineWidth = 1;
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  if (index === 0) {
    // Mist between the ranges gives the far one its distance.
    const mist = g.createLinearGradient(0, h * 0.58, 0, h * 0.84);
    mist.addColorStop(0, 'rgba(120, 110, 125, 0)');
    mist.addColorStop(0.7, 'rgba(120, 110, 125, 0.07)');
    mist.addColorStop(1, 'rgba(120, 110, 125, 0)');
    g.fillStyle = mist;
    g.fillRect(0, h * 0.58, w, h * 0.26);
  }
}

/**
 * Night sky with mountains. Without `shift` the whole picture is cached;
 * with it (the runner) the sky is cached and each range is a strip that slides at its own speed.
 */
export function backdrop(g, w, h, { seed = 1, shift = null } = {}) {
  if (shift === null) {
    layer(g, 'backdrop', seed, w, h, (lg, lw, lh) => {
      paintSky(lg, lw, lh, seed);
      RIDGES.forEach((ridge, index) => paintRidge(lg, lw, lh, index, 0, seed));
    });
    return;
  }
  layer(g, 'sky', seed, w, h, (lg, lw, lh) => paintSky(lg, lw, lh, seed));
  RIDGES.forEach((ridge, index) => {
    // Only the band the range covers is kept, from just above its peaks down to the bottom.
    const top = Math.max(0, Math.floor(Math.min(h * 0.58, h * ridge.base - ridge.amp) - 4));
    strip(g, `ridge${index}`, seed, shift * ridge.speed, w, h - top, top, (lg, width, from) => {
      lg.translate(0, -top);
      paintRidge(lg, width, h, index, from, seed);
    });
  });
}

/* ---------- Ground ---------- */

const TILE = 192;
let rock = null;

function polygon(g, x, y, points) {
  g.beginPath();
  points.forEach(([px, py], i) => (i ? g.lineTo(x + px, y + py) : g.moveTo(x + px, y + py)));
  g.closePath();
  g.fill();
}

function paintRock(g) {
  const r = seeded(7);
  g.fillStyle = MATERIAL.rock;
  g.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 1100; i++) {
    g.fillStyle = r() < 0.55 ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 232, 205, 0.04)';
    const size = 0.8 + r() * 1.9;
    g.fillRect(r() * TILE, r() * TILE, size, size);
  }
  // Pebbles, drawn again across the edges so the tile repeats without a seam.
  for (let i = 0; i < 30; i++) {
    const x = r() * TILE, y = r() * TILE, radius = 1.8 + r() * 5, sides = 5 + Math.floor(r() * 3), turn = r() * 6;
    const points = [];
    for (let k = 0; k < sides; k++) {
      const a = turn + (k / sides) * Math.PI * 2, rr = radius * (0.7 + r() * 0.3);
      points.push([Math.cos(a) * rr, Math.sin(a) * rr * 0.72]);
    }
    for (const dx of [-TILE, 0, TILE]) {
      for (const dy of [-TILE, 0, TILE]) {
        const px = x + dx, py = y + dy;
        if (px < -12 || px > TILE + 12 || py < -12 || py > TILE + 12) continue;
        g.fillStyle = 'rgba(0, 0, 0, 0.38)';
        polygon(g, px + 1, py + 1.6, points);
        g.fillStyle = MATERIAL.pebble;
        polygon(g, px, py, points);
        g.fillStyle = MATERIAL.pebbleLight;
        g.beginPath();
        g.arc(px - radius * 0.28, py - radius * 0.22, radius * 0.38, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
}

/** The rock texture as a fill; `shift` scrolls it with the world. */
export function rockPattern(g, shift = 0) {
  const scale = scaleOf(g);
  if (!rock || rock.scale !== scale) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.ceil(TILE * scale);
    const tg = canvas.getContext('2d');
    tg.scale(scale, scale);
    paintRock(tg);
    rock = { scale, pattern: g.createPattern(canvas, 'repeat') };
  }
  if (rock.pattern?.setTransform && typeof DOMMatrix !== 'undefined') {
    rock.pattern.setTransform(new DOMMatrix().translateSelf(-(shift % TILE), 0).scaleSelf(1 / scale));
  }
  return rock.pattern;
}

/**
 * A stretch of ground under the surface `points` ([x, y] from left to right; flat runs need
 * only their ends): textured rock that darkens with depth, strata that follow the surface,
 * a soil band and moss on top. `bare(i)` marks burned points, which get scorched earth instead.
 */
export function ground(g, h, points, { shift = 0, bare = null } = {}) {
  const n = points.length;
  g.beginPath();
  g.moveTo(points[0][0], h + 2);
  for (const [x, y] of points) g.lineTo(x, y);
  g.lineTo(points[n - 1][0], h + 2);
  g.closePath();
  g.fillStyle = rockPattern(g, shift) || MATERIAL.rock;
  g.fill();
  let top = h;
  for (const point of points) top = Math.min(top, point[1]);
  const shade = g.createLinearGradient(0, top, 0, h);
  shade.addColorStop(0, 'rgba(10, 8, 6, 0)');
  shade.addColorStop(1, 'rgba(10, 8, 6, 0.6)');
  g.fillStyle = shade;
  g.fill();

  g.lineJoin = 'round';
  const along = (dy, color, width) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y + dy) : g.moveTo(x, y + dy)));
    g.stroke();
  };
  along(17, 'rgba(0, 0, 0, 0.24)', 3);
  along(20, 'rgba(255, 226, 190, 0.04)', 1.5);
  along(36, 'rgba(0, 0, 0, 0.18)', 4);
  along(4.5, MATERIAL.soil, 7);

  // Moss along the top, scorch where shells burned it.
  const runs = (wanted, color, width, dy) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    let open = false;
    points.forEach(([x, y], i) => {
      const on = Boolean(bare?.(i)) === wanted;
      if (on && !open) { g.moveTo(x, y + dy); open = true; } else if (on) g.lineTo(x, y + dy);
      else open = false;
    });
    g.stroke();
  };
  g.lineCap = 'round';
  runs(false, MATERIAL.moss, 3.2, 0.4);
  runs(false, MATERIAL.mossLight, 1.1, -0.9);
  if (bare) runs(true, MATERIAL.scorch, 3.4, 0.6);
  g.lineCap = 'butt';
}

/** Grass tufts at fixed world spots; `surface(x)` gives the height, `bare(x)` skips burned ground. */
export function tufts(g, w, shift, surface, bare = null) {
  g.strokeStyle = MATERIAL.mossLight;
  g.lineWidth = 1;
  g.beginPath();
  const first = Math.floor(shift / 9);
  for (let k = first; k * 9 - shift < w; k++) {
    const r = hash(k);
    if (r > 0.42) continue;
    const x = k * 9 - shift + r * 6;
    if (bare?.(x)) continue;
    const y = surface(x);
    const tall = 2.5 + hash(k + 7) * 3.5;
    g.moveTo(x, y);
    g.lineTo(x - 1.6, y - tall);
    g.moveTo(x + 1, y);
    g.lineTo(x + 2.2, y - tall * 0.8);
  }
  g.stroke();
}

/* ---------- Forts ---------- */

function beams(g, list, color, width, dx = 0, dy = 0) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  for (const [x1, y1, x2, y2] of list) {
    g.moveTo(x1 + dx, y1 + dy);
    g.lineTo(x2 + dx, y2 + dy);
  }
  g.stroke();
}

/** A riveted armour plate. */
export function plate(g, x, y, w, h) {
  const fill = g.createLinearGradient(x, y, x + w, y + h);
  fill.addColorStop(0, MATERIAL.metalLight);
  fill.addColorStop(0.45, MATERIAL.metal);
  fill.addColorStop(1, MATERIAL.metalDark);
  g.fillStyle = fill;
  g.fillRect(x, y, w, h);
  g.strokeStyle = 'rgba(8, 10, 12, 0.8)';
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.fillStyle = 'rgba(20, 24, 28, 0.85)';
  const rivets = w > h ? [[x + 3, y + h / 2], [x + w - 3, y + h / 2]] : [[x + w / 2, y + 3], [x + w / 2, y + h - 3]];
  for (const [rx, ry] of rivets) {
    g.beginPath();
    g.arc(rx, ry, 1.1, 0, Math.PI * 2);
    g.fill();
  }
}

/** A team flag on a pole; `time` makes the cloth wave. */
export function flag(g, x, y, color, dir, time) {
  g.strokeStyle = MATERIAL.metalLight;
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x, y - 22);
  g.stroke();
  const wave = Math.sin(time * 5 + x) * 2;
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(x, y - 22);
  g.quadraticCurveTo(x + dir * 8, y - 24 + wave, x + dir * 16, y - 20 + wave);
  g.lineTo(x + dir * 15, y - 13 + wave * 0.6);
  g.quadraticCurveTo(x + dir * 7, y - 16 - wave * 0.5, x, y - 13);
  g.closePath();
  g.fill();
  g.fillStyle = 'rgba(0, 0, 0, 0.22)';
  g.beginPath();
  g.moveTo(x, y - 17);
  g.quadraticCurveTo(x + dir * 8, y - 19 + wave, x + dir * 15.5, y - 16 + wave);
  g.lineTo(x + dir * 15, y - 13 + wave * 0.6);
  g.quadraticCurveTo(x + dir * 7, y - 16 - wave * 0.5, x, y - 13);
  g.closePath();
  g.fill();
}

/**
 * A fort of wooden bracing centred on x: `cols`×`rows` cells of `cell` px, metal joints,
 * armour on the side given by `armor` (-1 left, 1 right, 0 none) and a flag.
 * Cells listed in `open` ([col, row], row 0 at the bottom) keep no diagonal: the reactor sits there.
 * Returns the frame's box.
 */
export function fort(g, x, groundY, { cols = 2, rows = 2, cell = 22, team, armor = 0, roof = false, open = [], flagSide = -1, time = 0 }) {
  const width = cols * cell, left = x - width / 2, top = groundY - rows * cell;
  const list = [];
  for (let c = 0; c <= cols; c++) list.push([left + c * cell, groundY, left + c * cell, top]);
  for (let r = 1; r <= rows; r++) list.push([left, groundY - r * cell, left + width, groundY - r * cell]);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (open.some(([oc, or]) => oc === c && or === r)) continue;
      const x0 = left + c * cell, y0 = groundY - r * cell;
      list.push((r + c) % 2 ? [x0 + cell, y0, x0, y0 - cell] : [x0, y0, x0 + cell, y0 - cell]);
    }
  }
  // Backing panels in a dark tint of the team colour.
  g.fillStyle = 'rgba(8, 10, 14, 0.62)';
  g.fillRect(left, top, width, rows * cell);
  g.fillStyle = hexAlpha(team, 0.07);
  g.fillRect(left, top, width, rows * cell);
  g.lineCap = 'round';
  beams(g, list, MATERIAL.woodDark, 6);
  beams(g, list, MATERIAL.wood, 3.4);
  beams(g, list, MATERIAL.woodLight, 1, -0.7, -0.7);
  g.lineCap = 'butt';
  if (armor) {
    const ax = armor > 0 ? left + width - 1 : left - 7;
    for (let r = 0; r < rows; r++) plate(g, ax, groundY - (r + 1) * cell + 1, 8, cell - 2);
  }
  if (roof) for (let c = 0; c < cols; c++) plate(g, left + c * cell + 1, top - 6, cell - 2, 7);
  // Joints.
  for (let c = 0; c <= cols; c++) {
    for (let r = 0; r <= rows; r++) {
      g.fillStyle = MATERIAL.metalDark;
      g.beginPath();
      g.arc(left + c * cell, groundY - r * cell, 2.8, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = MATERIAL.metalLight;
      g.beginPath();
      g.arc(left + c * cell - 0.6, groundY - r * cell - 0.6, 1.1, 0, Math.PI * 2);
      g.fill();
    }
  }
  const pole = flagSide < 0 ? left + 3 : left + width - 3;
  flag(g, pole, top - (roof ? 6 : 0), team, flagSide < 0 ? -1 : 1, time);
  return { left, top, width, height: rows * cell };
}

/** A glowing reactor core in a dark housing, the target in several games. */
export function reactor(g, x, y, r, color, glow = 1) {
  g.fillStyle = '#0b0d10';
  g.beginPath();
  g.arc(x, y, r + 3, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = MATERIAL.metal;
  g.lineWidth = 1.5;
  g.stroke();
  const halo = g.createRadialGradient(x, y, r * 0.2, x, y, r * 2.8);
  halo.addColorStop(0, hexAlpha(color, Math.min(1, 0.5 * glow)));
  halo.addColorStop(1, hexAlpha(color, 0));
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = halo;
  g.beginPath();
  g.arc(x, y, r * 2.8, 0, Math.PI * 2);
  g.fill();
  g.globalCompositeOperation = 'source-over';
  const core = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  core.addColorStop(0, '#fff6e0');
  core.addColorStop(0.45, color);
  core.addColorStop(1, hexAlpha(color, 0.75));
  g.fillStyle = core;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

/* ---------- Rockets and shells ---------- */

/** A rocket pointing along `angle`, with fins, a red warhead and a flickering flame. */
export function rocket(g, x, y, angle, { length = 18, time = 0, warhead = '#d8574f' } = {}) {
  const half = length / 2, body = Math.max(2.4, length * 0.14);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  const flick = 0.7 + 0.3 * Math.sin(time * 47 + x * 0.3) * Math.sin(time * 31 + y * 0.2);
  const tail = -half - length * 0.75 * flick;
  g.globalCompositeOperation = 'lighter';
  const fire = g.createLinearGradient(tail, 0, -half, 0);
  fire.addColorStop(0, 'rgba(255, 120, 40, 0)');
  fire.addColorStop(0.55, 'rgba(255, 170, 70, 0.7)');
  fire.addColorStop(1, 'rgba(255, 246, 214, 0.95)');
  g.fillStyle = fire;
  g.beginPath();
  g.moveTo(-half, -body * 0.8);
  g.quadraticCurveTo(tail * 0.8, 0, tail, 0);
  g.quadraticCurveTo(tail * 0.8, 0, -half, body * 0.8);
  g.closePath();
  g.fill();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#5b2420';
  g.beginPath();
  g.moveTo(-half, -body);
  g.lineTo(-half - 2, -body * 2.1);
  g.lineTo(-half + length * 0.22, -body);
  g.moveTo(-half, body);
  g.lineTo(-half - 2, body * 2.1);
  g.lineTo(-half + length * 0.22, body);
  g.fill();
  const skin = g.createLinearGradient(0, -body, 0, body);
  skin.addColorStop(0, '#e1e5ea');
  skin.addColorStop(0.5, '#98a1ab');
  skin.addColorStop(1, '#434a52');
  g.fillStyle = skin;
  g.fillRect(-half, -body, length * 0.72, body * 2);
  g.fillStyle = warhead;
  g.beginPath();
  g.moveTo(-half + length * 0.72, -body);
  g.quadraticCurveTo(half, -body * 0.6, half, 0);
  g.quadraticCurveTo(half, body * 0.6, -half + length * 0.72, body);
  g.closePath();
  g.fill();
  g.fillStyle = 'rgba(0, 0, 0, 0.35)';
  g.fillRect(-half + length * 0.5, -body, 1.5, body * 2);
  g.restore();
}

/** A glowing shell. */
export function shellGlow(g, x, y, r = 3) {
  g.globalCompositeOperation = 'lighter';
  const glow = g.createRadialGradient(x, y, 0, x, y, r * 4);
  glow.addColorStop(0, 'rgba(255, 220, 150, 0.7)');
  glow.addColorStop(1, 'rgba(255, 160, 60, 0)');
  g.fillStyle = glow;
  g.beginPath();
  g.arc(x, y, r * 4, 0, Math.PI * 2);
  g.fill();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#fff6e2';
  g.beginPath();
  g.arc(x, y, r * 0.8, 0, Math.PI * 2);
  g.fill();
}

/* ---------- Particles ---------- */

const MAX_PARTICLES = 420;
const CHIP = [[-1, -0.8], [0.9, -1], [1, 0.6], [-0.6, 1]];

/** Sparks, debris, smoke and flashes. Smoke draws behind, light adds on top. */
export class Particles {
  constructor() { this.list = []; }

  burst(x, y, { kind = 'spark', count = 16, speed = 160, color = '#ffd28a', life = 0.7, size = 2, up = 0, gravity } = {}) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      this.add({
        kind, x, y, color,
        vx: Math.cos(angle) * v, vy: Math.sin(angle) * v - up - (kind === 'smoke' ? 22 : 0),
        life: life * (0.6 + Math.random() * 0.4), size: size * (0.6 + Math.random() * 0.8),
        gravity: gravity ?? (kind === 'smoke' ? -16 : kind === 'debris' ? 560 : 320),
        rot: Math.random() * 6, spin: (Math.random() - 0.5) * 16,
      });
    }
  }

  /** One smoke puff, for trails and dust. */
  puff(x, y, { color = '#8a9099', size = 3, life = 0.8, vx = 0, vy = -14 } = {}) {
    this.add({ kind: 'smoke', x, y, vx, vy, color, size, life, gravity: -8, rot: 0, spin: 0 });
  }

  /** A short flash of light that also lights the ground around it. */
  flash(x, y, radius = 60, life = 0.25) {
    this.add({ kind: 'flash', x, y, vx: 0, vy: 0, size: radius, life, gravity: 0, rot: 0, spin: 0 });
  }

  add(p) {
    p.age = 0;
    this.list.push(p);
    if (this.list.length > MAX_PARTICLES) this.list.splice(0, this.list.length - MAX_PARTICLES);
  }

  update(dt) {
    const smokeDrag = Math.pow(0.94, dt * 60), drag = Math.pow(0.99, dt * 60);
    for (const p of this.list) {
      p.age += dt;
      const d = p.kind === 'smoke' ? smokeDrag : drag;
      p.vx *= d;
      p.vy = p.vy * d + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    this.list = this.list.filter(p => p.age < p.life);
  }

  draw(g) {
    for (const p of this.list) {
      if (p.kind !== 'smoke') continue;
      const k = 1 - p.age / p.life;
      g.globalAlpha = 0.3 * k * Math.min(1, p.age * 10 + 0.2);
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(p.x, p.y, p.size * (1 + 1.8 * (1 - k)), 0, Math.PI * 2);
      g.fill();
    }
    for (const p of this.list) {
      if (p.kind !== 'debris') continue;
      const k = 1 - p.age / p.life;
      g.globalAlpha = Math.min(1, k * 2.5);
      g.fillStyle = p.color;
      // A rough chip: an uneven quad turned by the particle's spin.
      const c = Math.cos(p.rot), s = Math.sin(p.rot), half = p.size / 2;
      g.beginPath();
      CHIP.forEach(([cx, cy], i) => {
        const x = p.x + (cx * c - cy * s) * half, y = p.y + (cx * s + cy * c) * half;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      });
      g.closePath();
      g.fill();
    }
    g.globalCompositeOperation = 'lighter';
    for (const p of this.list) {
      const k = 1 - p.age / p.life;
      if (p.kind === 'spark') {
        g.globalAlpha = k;
        g.strokeStyle = p.color;
        g.lineWidth = p.size;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
        g.stroke();
      } else if (p.kind === 'flash') {
        g.globalAlpha = 1;
        const r = p.size * (0.7 + 0.3 * k);
        const light = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        light.addColorStop(0, `rgba(255, 238, 200, ${0.75 * k})`);
        light.addColorStop(0.35, `rgba(255, 170, 70, ${0.32 * k})`);
        light.addColorStop(1, 'rgba(255, 120, 40, 0)');
        g.fillStyle = light;
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }
}

/** A full explosion: light, sparks, flying debris and a smoke cloud. */
export function explode(particles, x, y, { power = 1, debris = MATERIAL.pebble, smoke = '#4b5058' } = {}) {
  particles.flash(x, y, 70 * power, 0.3);
  particles.burst(x, y, { kind: 'spark', count: Math.round(24 * power), speed: 280 * power, life: 0.6, size: 1.6 });
  if (debris) particles.burst(x, y, { kind: 'debris', count: Math.round(10 * power), speed: 190 * power, color: debris, life: 1.2, size: 3.2, up: 110 });
  particles.burst(x, y, { kind: 'smoke', count: Math.round(9 * power), speed: 45 * power, color: smoke, life: 1.7, size: 6 * power });
}

/** A small, decaying camera shake. */
export class Shake {
  constructor() { this.time = 0; this.power = 0; }
  kick(power = 4, time = 0.25) { this.power = Math.max(this.power, power); this.time = Math.max(this.time, time); }
  update(dt) { this.time = Math.max(0, this.time - dt); if (!this.time) this.power = 0; }
  apply(g) {
    if (!this.time) return;
    const k = this.power * Math.min(1, this.time / 0.25);
    g.translate((Math.random() - 0.5) * k, (Math.random() - 0.5) * k);
  }
}

/* ---------- HUD ---------- */

/** HUD text in a corner: a caption over a value, with a soft shadow for the busy backdrop. */
export function hud(g, th, x, y, caption, value, align = 'left') {
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.font = `600 10px ${th.ui}`;
  g.fillStyle = 'rgba(0, 0, 0, 0.55)';
  g.fillText(caption.toUpperCase(), x + 1, y + 1);
  g.fillStyle = th.dim;
  g.fillText(caption.toUpperCase(), x, y);
  g.font = `600 18px ${th.font}`;
  g.fillStyle = 'rgba(0, 0, 0, 0.55)';
  g.fillText(value, x + 1, y + 22);
  g.fillStyle = th.fg;
  g.fillText(value, x, y + 21);
}

/** HUD counter as pips: `filled` of `total` circles under a caption. */
export function pips(g, th, x, y, caption, filled, total, align = 'left') {
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.font = `600 10px ${th.ui}`;
  g.fillStyle = 'rgba(0, 0, 0, 0.55)';
  g.fillText(caption.toUpperCase(), x + 1, y + 1);
  g.fillStyle = th.dim;
  g.fillText(caption.toUpperCase(), x, y);
  const gap = 13, r = 4.2;
  const first = align === 'right' ? x - (total - 1) * gap - r : x + r;
  for (let i = 0; i < total; i++) {
    const cx = first + i * gap, cy = y + 15;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    if (i < filled) {
      g.fillStyle = th.fg;
      g.fill();
    } else {
      g.strokeStyle = th.faint;
      g.lineWidth = 1.4;
      g.stroke();
    }
  }
}

/** "#rrggbb" or "rgb(...)" with an alpha. */
export function hexAlpha(color, alpha) {
  const hex = String(color).trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `rgba(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255}, ${alpha})`;
  }
  const rgb = String(color).match(/rgba?\(([^)]+)\)/);
  if (rgb) {
    const [r, gg, b] = rgb[1].split(/[ ,/]+/).filter(Boolean);
    return `rgba(${r}, ${gg}, ${b}, ${alpha})`;
  }
  return color;
}
