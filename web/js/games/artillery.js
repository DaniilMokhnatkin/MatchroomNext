// "Artillery": aim by direction and power, mind the wind, hit the enemy fort's reactor.
import { t, number } from '../lib/i18n.js';
import {
  backdrop, layer, ground, tufts, fort, reactor, shellGlow, explode, Particles, Shake, hud, pips, hexAlpha, clamp, rand, MATERIAL,
} from './scene.js';

const GRAVITY = 320;
const MAX_SPEED = 640;
const SHOTS = 3;
const STEP = 4;               // terrain sample width, px
const PAD = 10;               // flat samples on each side of a fort
const BLEND = 12;             // samples that ease the slope into a pad

function makeTerrain(w, h, playerX, enemyX) {
  const base = h * 0.72;
  const a = rand(0, 6), b = rand(0, 6), c = rand(0, 6), hill = rand(18, 42), peak = rand(42, 70);
  const heights = [];
  for (let x = 0; x <= w + STEP; x += STEP) {
    let y = base - hill * Math.sin(x * 0.006 + a) - 16 * Math.sin(x * 0.017 + b) - 6 * Math.sin(x * 0.05 + c);
    // A hill in the middle so a straight shot rarely works.
    y -= peak * Math.exp(-((x - w * 0.5) ** 2) / (2 * (w * 0.09) ** 2));
    heights.push(clamp(y, h * 0.4, h - 26));
  }
  // Flat pads for both forts.
  for (const fx of [playerX, enemyX]) {
    const i = Math.round(fx / STEP), level = heights[i];
    for (let k = -PAD; k <= PAD; k++) if (heights[i + k] !== undefined) heights[i + k] = level;
    // Ease the slopes around into the pad, so it has no wall at its edge.
    for (let k = 1; k <= BLEND; k++) {
      const s = k / (BLEND + 1), ease = s * s * (3 - 2 * s);
      for (const j of [i - PAD - k, i + PAD + k]) if (heights[j] !== undefined) heights[j] = level + (heights[j] - level) * ease;
    }
  }
  return heights;
}

function create({ width, height, over }) {
  let w = width, h = height;
  const particles = new Particles(), shake = new Shake();
  const seed = Math.floor(rand(1, 9999));
  let score = 0, shots = SHOTS, wind = 0, terrain = [], burnt = [], playerX = 0, enemyX = 0, motes = [];
  let angle = -Math.PI / 4, power = 0.6, shell = null, pause = 0, after = null, hitGlow = 0, recoil = 0, clock = 0;
  let aiming = false, version = 0;   // the ground picture is redrawn only when the ground changes

  const groundAt = x => {
    const i = clamp(x / STEP, 0, terrain.length - 1);
    const lo = Math.floor(i), hi = Math.min(terrain.length - 1, lo + 1);
    return terrain[lo] + (terrain[hi] - terrain[lo]) * (i - lo);
  };
  // The gun stands on the roof of your fort; the reactor sits in the enemy's upper middle cell.
  const cannon = () => ({ x: playerX + 6, y: groundAt(playerX) - 49 });
  const core = () => ({ x: enemyX, y: groundAt(enemyX) - 30 });

  function layout() {
    playerX = 70;
    enemyX = rand(w * 0.6, w - 70);
    terrain = makeTerrain(w, h, playerX, enemyX);
    burnt = terrain.map(() => false);
    version++;
    wind = Math.round(rand(-1, 1) * 10) / 10;
    shots = SHOTS;
    shell = null;
    // Dust in the air shows the wind without reading the arrow.
    motes = Array.from({ length: 28 }, () => ({ x: rand(0, w), y: rand(50, h * 0.78), s: rand(0.5, 1.4) }));
  }
  layout();

  function fire() {
    if (shell || pause) return;
    const c = cannon(), speed = power * MAX_SPEED;
    const mx = c.x + Math.cos(angle) * 26, my = c.y + Math.sin(angle) * 26;
    shell = { x: mx, y: my, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed };
    shots--;
    recoil = 1;
    particles.flash(mx, my, 34, 0.14);
    particles.burst(mx, my, { kind: 'spark', count: 8, speed: 140, life: 0.25, size: 1.4 });
    for (let i = 0; i < 5; i++) particles.puff(mx, my, { color: '#9aa1aa', size: 3 + i * 0.6, life: 1, vx: Math.cos(angle) * 40 * Math.random(), vy: -10 - Math.random() * 14 });
  }

  function crater(x, y, r) {
    version++;
    for (let i = Math.floor((x - r) / STEP); i <= Math.ceil((x + r) / STEP); i++) {
      if (terrain[i] === undefined) continue;
      const dx = i * STEP - x;
      if (Math.abs(dx) > r + 3) continue;
      burnt[i] = true;
      if (Math.abs(dx) > r) continue;
      const depth = Math.sqrt(r * r - dx * dx);
      terrain[i] = Math.min(h - 8, Math.max(terrain[i], y + depth * 0.55));
    }
  }

  function aimAt(px, py) {
    const c = cannon();
    const dx = px - c.x, dy = py - c.y;
    angle = clamp(Math.atan2(dy, dx), -Math.PI * 0.95, -0.05);
    power = clamp(Math.hypot(dx, dy) / 260, 0.15, 1);
  }

  return {
    begin() {},
    resize(nw, nh) { w = nw; h = nh; layout(); },
    pointer(type, x, y) {
      if (type === 'down') { aiming = true; aimAt(x, y); }
      if (type === 'move') aimAt(x, y);
      if (type === 'up' && aiming) { aiming = false; fire(); }
    },
    key(event, down) {
      if (!down) return false;
      const k = event.key;
      if (k === 'ArrowLeft') { angle = clamp(angle - 0.03, -Math.PI * 0.95, -0.05); return true; }
      if (k === 'ArrowRight') { angle = clamp(angle + 0.03, -Math.PI * 0.95, -0.05); return true; }
      if (k === 'ArrowUp') { power = clamp(power + 0.02, 0.15, 1); return true; }
      if (k === 'ArrowDown') { power = clamp(power - 0.02, 0.15, 1); return true; }
      if (k === ' ' || k === 'Enter') { fire(); return true; }
      return false;
    },
    update(dt) {
      clock += dt;
      particles.update(dt);
      shake.update(dt);
      hitGlow = Math.max(0, hitGlow - dt);
      recoil = Math.max(0, recoil - dt * 4);
      const drift = wind * 120 + (wind ? Math.sign(wind) * 10 : 6);
      for (const m of motes) {
        m.x += drift * m.s * dt;
        if (m.x > w + 4) m.x = -4;
        if (m.x < -4) m.x = w + 4;
      }
      if (pause) {
        pause = Math.max(0, pause - dt);
        if (!pause && after) { const next = after; after = null; next(); }
        return;
      }
      if (!shell) return;
      // A few sub-steps keep fast shells from passing through thin ground.
      for (let s = 0; s < 3 && shell; s++) {
        const step = dt / 3;
        shell.vx += wind * 60 * step;
        shell.vy += GRAVITY * step;
        shell.x += shell.vx * step;
        shell.y += shell.vy * step;
        const target = core();
        if (Math.hypot(shell.x - target.x, shell.y - target.y) < 16) {
          explode(particles, target.x, target.y, { power: 1.5, debris: MATERIAL.wood });
          particles.burst(target.x, target.y, { kind: 'spark', count: 30, speed: 340, life: 0.9, size: 1.8, color: '#ffe2a8' });
          shake.kick(7, 0.35);
          hitGlow = 0.7;
          score++;
          shell = null;
          pause = 1.2;
          after = layout;
          return;
        }
        if (shell.x < -20 || shell.x > w + 20 || shell.y > h + 20 || shell.y >= groundAt(shell.x)) {
          if (shell.x >= 0 && shell.x <= w && shell.y <= h) {
            const gx = shell.x, gy = groundAt(shell.x);
            crater(gx, gy, 16);
            explode(particles, gx, gy, { power: 0.8 });
            shake.kick(3, 0.2);
          }
          shell = null;
          if (shots <= 0) { pause = 0.9; after = () => over(score); }
          return;
        }
      }
      if (shell) particles.puff(shell.x, shell.y, { color: '#a3a9b2', size: 2, life: 0.8, vy: -6 });
    },
    draw(g, cw, ch, th) {
      g.save();
      shake.apply(g);
      backdrop(g, cw, ch, { seed });
      g.fillStyle = 'rgba(222, 228, 238, 0.14)';
      for (const m of motes) g.fillRect(m.x, m.y, 1 + m.s * 2.4, 0.9);

      layer(g, 'terrain', `${seed}:${version}`, cw, ch, lg => {
        ground(lg, h, terrain.map((y, i) => [i * STEP, y]), { bare: i => burnt[i] });
        tufts(lg, w, 0, groundAt, x => burnt[Math.round(x / STEP)] || Math.abs(x - playerX) < 26 || Math.abs(x - enemyX) < 32);
      });

      fort(g, playerX, groundAt(playerX), { cols: 2, rows: 2, cell: 22, team: th.team1, armor: 1, flagSide: -1, time: clock });
      fort(g, enemyX, groundAt(enemyX), { cols: 3, rows: 2, cell: 20, team: th.team2, armor: 1, open: [[1, 1]], flagSide: 1, time: clock });
      const target = core();
      reactor(g, target.x, target.y, 6, hitGlow ? '#ffffff' : th.accent, 1 + hitGlow * 2);

      // The gun: a barrel that kicks back on each shot, on a riveted mount.
      const c = cannon();
      g.save();
      g.translate(c.x, c.y);
      g.rotate(angle);
      g.translate(-recoil * 5, 0);
      const metal = g.createLinearGradient(0, -4, 0, 4);
      metal.addColorStop(0, MATERIAL.metalLight);
      metal.addColorStop(0.5, MATERIAL.metal);
      metal.addColorStop(1, MATERIAL.metalDark);
      g.fillStyle = metal;
      g.fillRect(-4, -3.6, 28, 7.2);
      g.fillStyle = MATERIAL.metalDark;
      g.fillRect(22, -4.4, 4, 8.8);
      g.fillStyle = 'rgba(0, 0, 0, 0.3)';
      g.fillRect(9, -3.6, 2, 7.2);
      g.restore();
      const mount = g.createLinearGradient(c.x - 8, c.y - 4, c.x + 8, c.y + 6);
      mount.addColorStop(0, MATERIAL.metalLight);
      mount.addColorStop(1, MATERIAL.metalDark);
      g.fillStyle = mount;
      g.beginPath();
      g.arc(c.x, c.y + 5, 8, Math.PI, 0);
      g.closePath();
      g.fill();

      // Aim: dots along the barrel, as many as the power.
      if (!shell && !pause) {
        const dots = Math.round(4 + power * 12);
        for (let i = 0; i < dots; i++) {
          const d = 32 + i * 8;
          g.fillStyle = hexAlpha(th.accent, 0.85 * (1 - i / (dots + 2)));
          g.beginPath();
          g.arc(c.x + Math.cos(angle) * d, c.y + Math.sin(angle) * d, 1.5, 0, Math.PI * 2);
          g.fill();
        }
      }
      particles.draw(g);
      if (shell) shellGlow(g, shell.x, shell.y, 3);
      g.restore();

      hud(g, th, 16, 24, t('hudTargets'), number(score));
      pips(g, th, 110, 24, t('hudShells'), Math.max(0, shots), SHOTS);
      // Wind: an arrow whose length is the strength.
      g.textAlign = 'center';
      g.fillStyle = th.dim;
      g.font = `600 10px ${th.ui}`;
      g.fillText(t('hudWind').toUpperCase(), w / 2, 24);
      const len = Math.abs(wind) * 40;
      g.strokeStyle = wind ? th.fg : th.faint;
      g.lineWidth = 2;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(w / 2 - len, 38);
      g.lineTo(w / 2 + len, 38);
      if (wind) {
        const tip = w / 2 + Math.sign(wind) * len;
        g.moveTo(tip, 38);
        g.lineTo(tip - Math.sign(wind) * 6, 33);
        g.moveTo(tip, 38);
        g.lineTo(tip - Math.sign(wind) * 6, 43);
      }
      g.stroke();
      g.lineCap = 'butt';
      // Power bar.
      g.fillStyle = 'rgba(255, 255, 255, 0.1)';
      g.fillRect(w - 136, 26, 120, 5);
      g.fillStyle = th.accent;
      g.fillRect(w - 136, 26, 120 * power, 5);
      g.textAlign = 'right';
      g.fillStyle = th.dim;
      g.font = `600 10px ${th.ui}`;
      g.fillText(t('hudPower').toUpperCase(), w - 16, 18);
    },
  };
}

export default {
  id: 'artillery', titleKey: 'gameArtillery', hintKey: 'gameArtilleryHint', resultKey: 'gameArtilleryResult',
  better: 'high', create,
};
