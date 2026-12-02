// "Intercept": missiles fall on your fort; flak bursts where you click take them down.
import { t, number } from '../lib/i18n.js';
import {
  backdrop, layer, ground, tufts, fort, reactor, rocket, explode, Particles, Shake, hud, pips, hexAlpha, clamp, rand, MATERIAL,
} from './scene.js';

const LIVES = 3;
const BURST = { grow: 0.22, hold: 0.18, fade: 0.3, radius: 36 };
const SHELL_SPEED = 950;
const COOLDOWN = 0.22;
const COLS = 7, ROWS = 2, CELL = 20;   // the fort: 140 px of bracing
const HALF = (COLS * CELL) / 2;

function create({ width, height, over }) {
  let w = width, h = height;
  const particles = new Particles(), shake = new Shake();
  const seed = Math.floor(rand(1, 9999));
  let score = 0, lives = LIVES, time = 0, nextSpawn = 1, cooldown = 0, hurt = 0, flashMuzzle = 0, ending = 0;
  let missiles = [], shells = [], bursts = [], fires = [];
  let aim = -Math.PI / 2, aimTarget = -Math.PI / 2;
  const groundY = () => h - 30;
  const roof = () => groundY() - ROWS * CELL;
  const turret = () => ({ x: w / 2, y: roof() - 10 });

  // Speed and frequency rise with time; the first half minute stays gentle.
  const pace = () => Math.min(1, time / 90);

  function spawn() {
    const sx = rand(20, w - 20);
    const tx = w / 2 + rand(-HALF + 4, HALF - 4);
    const speed = 42 + pace() * 80 + rand(0, 14);
    const dx = tx - sx, dy = roof();
    const len = Math.hypot(dx, dy);
    missiles.push({ x: sx, y: -6, vx: (dx / len) * speed, vy: (dy / len) * speed, trail: [] });
  }

  function turn(x, y) {
    const tr = turret();
    aimTarget = clamp(Math.atan2(y - tr.y, x - tr.x), -Math.PI + 0.15, -0.15);
  }

  function shoot(x, y) {
    turn(x, y);
    if (cooldown > 0 || shells.length >= 3) return;
    const tr = turret();
    const dx = x - tr.x, dy = y - tr.y, len = Math.hypot(dx, dy) || 1;
    const from = { x: tr.x + (dx / len) * 20, y: tr.y + (dy / len) * 20 };
    const rest = Math.hypot(x - from.x, y - from.y);
    shells.push({ x: from.x, y: from.y, tx: x, ty: y, vx: (dx / len) * SHELL_SPEED, vy: (dy / len) * SHELL_SPEED, left: rest / SHELL_SPEED });
    cooldown = COOLDOWN;
    flashMuzzle = 0.08;
    particles.flash(from.x, from.y, 22, 0.1);
  }

  function hitFort(m) {
    lives--;
    hurt = 0.45;
    const x = clamp(m.x, w / 2 - HALF + 8, w / 2 + HALF - 8);
    explode(particles, x, roof(), { power: 1.1, debris: MATERIAL.wood });
    shake.kick(6, 0.3);
    fires.push({ x, y: roof() + rand(6, 16), timer: 0 });
    if (lives <= 0) {
      // The fort goes up, and every missile still in the air with it; the round ends a moment later.
      explode(particles, w / 2, roof() + 10, { power: 2, debris: MATERIAL.wood });
      for (const other of missiles) if (other !== m) explode(particles, other.x, other.y, { power: 0.5, debris: null });
      shake.kick(9, 0.5);
      ending = 1;
    }
  }

  return {
    begin() {},
    resize(nw, nh) { w = nw; h = nh; },
    pointer(type, x, y) {
      if (ending) return;
      if (type === 'down') shoot(x, Math.min(y, roof() - 40));
      if (type === 'move') turn(x, y);
    },
    key() { return false; },
    update(dt) {
      time += dt;
      cooldown = Math.max(0, cooldown - dt);
      hurt = Math.max(0, hurt - dt);
      flashMuzzle = Math.max(0, flashMuzzle - dt);
      aim += (aimTarget - aim) * Math.min(1, dt * 14);
      particles.update(dt);
      shake.update(dt);
      if (ending) {
        ending = Math.max(0, ending - dt);
        if (!ending) over(score);
        return;
      }
      nextSpawn -= dt;
      if (nextSpawn <= 0) {
        spawn();
        if (pace() > 0.55 && Math.random() < 0.3) spawn();
        nextSpawn = 1.6 - pace() * 1.05 + rand(0, 0.3);
      }
      for (const s of shells) {
        const step = Math.min(dt, s.left);
        s.x += s.vx * step;
        s.y += s.vy * step;
        s.left -= dt;
        if (s.left <= 0) {
          bursts.push({ x: s.tx, y: s.ty, age: 0 });
          particles.flash(s.tx, s.ty, 46, 0.18);
          particles.burst(s.tx, s.ty, { kind: 'spark', count: 12, speed: 220, life: 0.35, size: 1.4 });
          particles.burst(s.tx, s.ty, { kind: 'smoke', count: 6, speed: 30, color: '#25282d', life: 1.4, size: 6 });
        }
      }
      shells = shells.filter(s => s.left > 0);
      for (const b of bursts) b.age += dt;
      bursts = bursts.filter(b => b.age < BURST.grow + BURST.hold + BURST.fade);
      for (const fire of fires) {
        fire.timer -= dt;
        if (fire.timer <= 0) {
          fire.timer = rand(0.08, 0.16);
          particles.puff(fire.x + rand(-3, 3), fire.y - 8, { color: '#34363b', size: 4, life: 1.6, vx: rand(-6, 6), vy: -26 });
        }
      }
      for (const m of missiles) {
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.trail.push([m.x, m.y]);
        if (m.trail.length > 30) m.trail.shift();
        for (const b of bursts) {
          const r = BURST.radius * Math.min(1, b.age / BURST.grow);
          if (b.age < BURST.grow + BURST.hold && Math.hypot(m.x - b.x, m.y - b.y) < r) {
            m.dead = true;
            score++;
            explode(particles, m.x, m.y, { power: 0.55, debris: '#8d949c' });
            break;
          }
        }
        if (m.dead) continue;
        const onFort = Math.abs(m.x - w / 2) < HALF + 6;
        if (onFort && m.y >= roof() - 4) {
          m.dead = true;
          hitFort(m);
          if (ending) { missiles = []; return; }
        } else if (m.y >= groundY() - 2) {
          m.dead = true;
          explode(particles, m.x, groundY(), { power: 0.8 });
          shake.kick(2, 0.15);
        }
      }
      missiles = missiles.filter(m => !m.dead);
    },
    draw(g, cw, ch, th) {
      g.save();
      shake.apply(g);
      backdrop(g, cw, ch, { seed: seed + 1 });
      const gy = groundY(), top = roof();

      // Searchlights sweep the sky from both ends of the roof.
      g.globalCompositeOperation = 'lighter';
      for (const side of [-1, 1]) {
        const bx = w / 2 + side * (HALF - 6), by = top - 4;
        const a = -Math.PI / 2 + side * 0.42 + 0.3 * Math.sin(time * 0.33 + side * 1.4);
        const reach = h * 1.3, spread = 0.075;
        const beam = g.createLinearGradient(bx, by, bx + Math.cos(a) * reach, by + Math.sin(a) * reach);
        beam.addColorStop(0, 'rgba(255, 238, 200, 0.16)');
        beam.addColorStop(1, 'rgba(255, 238, 200, 0)');
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(bx, by);
        g.lineTo(bx + Math.cos(a - spread) * reach, by + Math.sin(a - spread) * reach);
        g.lineTo(bx + Math.cos(a + spread) * reach, by + Math.sin(a + spread) * reach);
        g.closePath();
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';

      layer(g, 'flat-ground', gy, cw, ch, lg => {
        ground(lg, h, [[0, gy], [w, gy]]);
        tufts(lg, w, 0, () => gy, x => Math.abs(x - w / 2) < HALF + 4);
      });

      fort(g, w / 2, gy, { cols: COLS, rows: ROWS, cell: CELL, team: th.team1, roof: true, open: [[3, 1]], flagSide: 1, time });
      reactor(g, w / 2, gy - 30, 6, hurt ? th.loss : th.accent, hurt ? 2 : 1);

      // Flak turret: twin barrels that follow the pointer, on an armoured dome.
      const tr = turret();
      g.save();
      g.translate(tr.x, tr.y);
      g.rotate(aim);
      const metal = g.createLinearGradient(0, -6, 0, 6);
      metal.addColorStop(0, MATERIAL.metalLight);
      metal.addColorStop(0.5, MATERIAL.metal);
      metal.addColorStop(1, MATERIAL.metalDark);
      g.fillStyle = metal;
      g.fillRect(0, -5, 21, 3.4);
      g.fillRect(0, 1.6, 21, 3.4);
      g.fillStyle = MATERIAL.metalDark;
      g.fillRect(18, -5.6, 3.5, 4.4);
      g.fillRect(18, 1, 3.5, 4.4);
      if (flashMuzzle) {
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = 'rgba(255, 220, 150, 0.9)';
        g.beginPath();
        g.moveTo(22, -6);
        g.lineTo(33, 0);
        g.lineTo(22, 6);
        g.closePath();
        g.fill();
        g.globalCompositeOperation = 'source-over';
      }
      g.restore();
      const dome = g.createLinearGradient(tr.x - 11, tr.y - 10, tr.x + 11, tr.y + 6);
      dome.addColorStop(0, MATERIAL.metalLight);
      dome.addColorStop(1, MATERIAL.metalDark);
      g.fillStyle = dome;
      g.beginPath();
      g.arc(tr.x, tr.y + 4, 11, Math.PI, 0);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(8, 10, 12, 0.8)';
      g.lineWidth = 1;
      g.stroke();

      // Fires where missiles got through.
      g.globalCompositeOperation = 'lighter';
      for (const fire of fires) {
        for (let k = 0; k < 3; k++) {
          const flick = 0.7 + 0.3 * Math.sin(time * (13 + k * 5) + fire.x + k);
          const fh = (12 - k * 3) * flick, fw = 5 - k;
          const flame = g.createLinearGradient(0, fire.y - fh, 0, fire.y);
          flame.addColorStop(0, 'rgba(255, 120, 40, 0)');
          flame.addColorStop(0.5, k === 2 ? 'rgba(255, 240, 200, 0.8)' : 'rgba(255, 160, 60, 0.7)');
          flame.addColorStop(1, 'rgba(255, 200, 120, 0.9)');
          g.fillStyle = flame;
          g.beginPath();
          g.moveTo(fire.x - fw, fire.y);
          g.quadraticCurveTo(fire.x - fw * 0.6, fire.y - fh * 0.6, fire.x + Math.sin(time * 7 + k) * 1.5, fire.y - fh);
          g.quadraticCurveTo(fire.x + fw * 0.6, fire.y - fh * 0.6, fire.x + fw, fire.y);
          g.closePath();
          g.fill();
        }
      }
      g.globalCompositeOperation = 'source-over';

      // Missiles with smoke trails.
      for (const m of missiles) {
        const n = m.trail.length;
        for (let i = 1; i < n; i++) {
          const k = i / n;
          g.strokeStyle = `rgba(190, 196, 204, ${(k * 0.28).toFixed(3)})`;
          g.lineWidth = 1 + (1 - k) * 4;
          g.beginPath();
          g.moveTo(m.trail[i - 1][0], m.trail[i - 1][1]);
          g.lineTo(m.trail[i][0], m.trail[i][1]);
          g.stroke();
        }
        rocket(g, m.x, m.y, Math.atan2(m.vy, m.vx), { length: 16, time, warhead: th.loss });
      }
      for (const s of shells) {
        g.strokeStyle = 'rgba(255, 228, 170, 0.75)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(s.x, s.y);
        g.lineTo(s.x - s.vx * 0.018, s.y - s.vy * 0.018);
        g.stroke();
      }
      particles.draw(g);
      // Flak bursts: a hot core and a ring that shows the reach.
      for (const b of bursts) {
        const grow = Math.min(1, b.age / BURST.grow);
        const fade = b.age > BURST.grow + BURST.hold ? 1 - (b.age - BURST.grow - BURST.hold) / BURST.fade : 1;
        const r = BURST.radius * (0.4 + 0.6 * grow);
        g.globalCompositeOperation = 'lighter';
        const glow = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, r);
        glow.addColorStop(0, hexAlpha('#fff3d6', 0.5 * fade));
        glow.addColorStop(0.55, hexAlpha(th.accent, 0.22 * fade));
        glow.addColorStop(1, hexAlpha(th.accent, 0));
        g.fillStyle = glow;
        g.beginPath();
        g.arc(b.x, b.y, r, 0, Math.PI * 2);
        g.fill();
        g.globalCompositeOperation = 'source-over';
        g.strokeStyle = `rgba(255, 214, 150, ${(0.45 * fade).toFixed(3)})`;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(b.x, b.y, BURST.radius * grow, 0, Math.PI * 2);
        g.stroke();
      }
      g.restore();
      hud(g, th, 16, 24, t('hudDowned'), number(score));
      pips(g, th, w - 16, 24, t('hudReactor'), Math.max(0, lives), LIVES, 'right');
    },
  };
}

export default {
  id: 'intercept', titleKey: 'gameIntercept', hintKey: 'gameInterceptHint', resultKey: 'gameInterceptResult',
  better: 'high', create,
};
