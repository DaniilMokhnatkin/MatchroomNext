// "Running shell": a mortar cart rolls on; jump sandbags, craters and low missiles,
// stay down under high ones. Hold the jump to go higher.
import { t, number } from '../lib/i18n.js';
import {
  backdrop, strip, ground, tufts, flag, rocket, explode, Particles, Shake, hud, hash, rand, MATERIAL,
} from './scene.js';

const GRAVITY = 2100;
const JUMP = 640;
const CUT = 260;              // releasing early cuts the jump to this speed
const START_SPEED = 270;
const MAX_SPEED = 640;
const CRATER_DEPTH = 22;

function create({ width, height, over }) {
  let w = width, h = height;
  const particles = new Particles(), shake = new Shake();
  const seed = Math.floor(rand(1, 9999));
  let speed = START_SPEED, distance = 0, travelled = 0, nextGap = 0.9, clock = 0, dust = 0, ending = 0;
  let cart = { x: 90, y: 0, vy: 0, onGround: true }, holding = false, obstacles = [], wheel = 0;
  const ground_ = () => h - 64;
  cart.y = ground_();

  const craterAt = (x, margin = 0) => obstacles.find(o => o.kind === 'crater' && x > o.x - margin && x < o.x + o.w + margin);
  const surface = x => {
    const c = craterAt(x);
    return ground_() + (c ? CRATER_DEPTH * Math.sin((Math.PI * (x - c.x)) / c.w) : 0);
  };

  function jump() {
    if (!cart.onGround || ending) return;
    cart.vy = -JUMP;
    cart.onGround = false;
    holding = true;
    particles.burst(cart.x - 6, ground_(), { kind: 'smoke', count: 5, speed: 50, color: '#6b5d4c', life: 0.5, size: 3 });
  }

  function release() {
    holding = false;
    if (cart.vy < -CUT) cart.vy = -CUT;
  }

  function spawn() {
    const roll = Math.random();
    const pace = (speed - START_SPEED) / (MAX_SPEED - START_SPEED);
    if (roll < 0.42) {
      const tall = rand(22, 36 + pace * 10);
      obstacles.push({ kind: 'bags', x: w + 20, w: rand(24, 40), h: tall });
    } else if (roll < 0.66) {
      obstacles.push({ kind: 'crater', x: w + 20, w: rand(44, 64 + pace * 24), h: 0, smoke: 0 });
    } else if (roll < 0.84 || pace < 0.25) {
      obstacles.push({ kind: 'missile', x: w + 40, w: 34, h: 8, y: ground_() - 18, speedBonus: 120 });
    } else {
      // High missile: stay on the ground and let it pass over.
      obstacles.push({ kind: 'missile', x: w + 40, w: 34, h: 8, y: ground_() - 66, speedBonus: 140 });
    }
  }

  function hit(box) {
    const cx = cart.x - 16, cy = cart.y - 26, cw = 32, ch = 24;
    return cx < box.x + box.w && cx + cw > box.x && cy < box.y + box.h && cy + ch > box.y;
  }

  function crash() {
    explode(particles, cart.x, cart.y - 12, { power: 1.3, debris: MATERIAL.wood });
    shake.kick(8, 0.4);
    ending = 0.9;
  }

  return {
    begin() { jump(); },
    resize(nw, nh) { w = nw; h = nh; cart.y = Math.min(cart.y, ground_()); },
    pointer(type) { if (type === 'down') jump(); if (type === 'up') release(); },
    key(event, down) {
      const k = event.key;
      if (k !== ' ' && k !== 'ArrowUp' && k !== 'w' && k !== 'ц') return false;
      if (down && !event.repeat) jump();
      if (!down) release();
      return true;
    },
    update(dt) {
      clock += dt;
      particles.update(dt);
      shake.update(dt);
      // After a crash the world stops and the wreck burns out for a moment.
      if (ending) {
        ending = Math.max(0, ending - dt);
        if (!ending) over(Math.floor(distance / 10));
        return;
      }
      speed = Math.min(MAX_SPEED, speed + 7 * dt);
      distance += speed * dt;
      travelled += speed * dt;
      wheel += speed * dt / 7;
      // The cart.
      if (!cart.onGround) {
        cart.vy += GRAVITY * (holding && cart.vy < 0 ? 0.62 : 1) * dt;
        cart.y += cart.vy * dt;
      }
      const overCrater = obstacles.find(o => o.kind === 'crater' && cart.x > o.x + 8 && cart.x < o.x + o.w - 8);
      if (cart.y >= ground_()) {
        if (overCrater) { crash(); return; }
        if (!cart.onGround) particles.burst(cart.x, ground_(), { kind: 'smoke', count: 5, speed: 50, color: '#6b5d4c', life: 0.45, size: 2.5 });
        cart.y = ground_();
        cart.vy = 0;
        cart.onGround = true;
      }
      if (cart.onGround) {
        dust -= dt;
        if (dust <= 0) {
          dust = 0.05;
          particles.puff(cart.x - 18, ground_() - 2, { color: '#6b5d4c', size: 2.4, life: 0.45, vx: -speed * 0.5, vy: -18 });
        }
      }
      // Obstacles.
      nextGap -= dt;
      if (nextGap <= 0) {
        spawn();
        nextGap = rand(0.85, 1.6) * (START_SPEED / speed) + 0.25;
      }
      for (const o of obstacles) {
        o.x -= (speed + (o.speedBonus || 0)) * dt;
        if (o.kind === 'bags' && hit({ x: o.x, y: ground_() - o.h, w: o.w, h: o.h })) { crash(); return; }
        if (o.kind === 'missile') {
          if (hit({ x: o.x, y: o.y, w: o.w, h: o.h })) { crash(); return; }
          particles.puff(o.x + o.w + 3, o.y + o.h / 2, { color: '#9aa1aa', size: 2.2, life: 0.5, vx: -speed * 0.9, vy: -4 });
        }
        if (o.kind === 'crater' && o.x < w) {
          o.smoke -= dt;
          if (o.smoke <= 0) {
            o.smoke = rand(0.2, 0.4);
            particles.puff(o.x + o.w / 2 + rand(-6, 6), ground_() + 6, { color: '#4b5058', size: 3, life: 1.3, vx: -speed * 0.95, vy: -16 });
          }
        }
      }
      obstacles = obstacles.filter(o => o.x + o.w > -40);
    },
    draw(g, cw, ch, th) {
      g.save();
      shake.apply(g);
      backdrop(g, cw, ch, { seed, shift: travelled });
      const mid = travelled * MID_SPEED, midTop = Math.floor(h * 0.8 - 130);
      strip(g, 'midground', seed, mid, w, h - midTop, midTop, (lg, width, from) => {
        lg.translate(0, -midTop);
        paintMidground(lg, width, h, from);
      });
      towerLights(g, w, h, mid, clock);
      const gy = ground_();

      // The road is a strip painted every few hundred pixels; craters are cut out of it,
      // so their dips show what is behind and the rock layers break where the shell hit.
      const roadTop = gy - 12;
      const craters = obstacles.filter(o => o.kind === 'crater');
      g.save();
      g.beginPath();
      g.rect(-10, roadTop - 2, w + 20, h - roadTop + 4);
      for (const c of craters) {
        g.moveTo(c.x - 1, roadTop - 2);
        g.lineTo(c.x + c.w + 1, roadTop - 2);
        for (let x = c.x + c.w; x > c.x; x -= 3) g.lineTo(x, surface(x));
        g.lineTo(c.x, gy);
        g.closePath();
      }
      g.clip('evenodd');
      strip(g, 'road', seed, travelled, w, h - roadTop, roadTop, (lg, width, from) => {
        ground(lg, h - roadTop, [[0, 12], [width, 12]], { shift: from });
        tufts(lg, width, from, () => 12);
      });
      g.restore();

      for (const o of obstacles) {
        if (o.kind === 'crater') {
          // Scorched earth along the dip and loose soil thrown on both rims.
          g.strokeStyle = MATERIAL.scorch;
          g.lineWidth = 3.4;
          g.lineCap = 'round';
          g.beginPath();
          for (let x = o.x; x <= o.x + o.w; x += 3) (x === o.x ? g.moveTo(x, surface(x) + 0.6) : g.lineTo(x, surface(x) + 0.6));
          g.stroke();
          g.lineCap = 'butt';
          g.fillStyle = MATERIAL.soil;
          for (const rx of [o.x - 3, o.x + o.w + 3]) {
            g.beginPath();
            g.ellipse(rx, gy - 0.5, 6, 2.6, 0, Math.PI, 0);
            g.fill();
          }
        } else if (o.kind === 'bags') {
          drawBags(g, o, gy);
        } else if (o.kind === 'missile') {
          rocket(g, o.x + o.w / 2, o.y + o.h / 2, Math.PI, { length: o.w, time: clock, warhead: th.loss });
        }
      }

      if (!ending) drawCart(g, cart, gy, wheel, th, clock);
      particles.draw(g);
      g.restore();
      hud(g, th, 16, 24, t('hudDistance'), t('unitMeters', { value: number(Math.floor(distance / 10)) }));
      hud(g, th, w - 16, 24, t('hudSpeed'), number(Math.round(speed / 10)), 'right');
    },
  };
}

const MID_SPEED = 0.32;
const SPAN = 230;

const hillY = (x, h) => h * 0.8 - 14 - 12 * Math.sin(x * 0.011) - 6 * Math.sin(x * 0.027 + 1);

/** The lattice towers of other forts along the way, in midground world coordinates. */
function towersIn(from, to) {
  const list = [];
  for (let k = Math.floor(from / SPAN) - 1; k * SPAN < to + 60; k++) {
    if (hash(k * 13 + 5) > 0.55) continue;
    list.push({ k, x: k * SPAN + hash(k + 99) * 120, tall: 34 + hash(k + 3) * 46, wide: 12 + hash(k + 4) * 10 });
  }
  return list;
}

/** Low hills and lattice towers between the mountains and the road, over `width` px from `from`. */
function paintMidground(g, width, h, from) {
  g.fillStyle = '#0c1017';
  g.beginPath();
  g.moveTo(0, h);
  for (let x = 0; x <= width + 8; x += 8) g.lineTo(x, hillY(x + from, h));
  g.lineTo(width + 8, h);
  g.closePath();
  g.fill();
  g.strokeStyle = '#1b222d';
  g.lineWidth = 2;
  g.beginPath();
  for (const tower of towersIn(from, from + width)) {
    const x = tower.x - from, y = hillY(tower.x, h) + 4, { tall, wide } = tower;
    g.moveTo(x - wide / 2, y);
    g.lineTo(x - wide * 0.3, y - tall);
    g.lineTo(x + wide * 0.3, y - tall);
    g.lineTo(x + wide / 2, y);
    for (let s = 0; s < tall - 8; s += 12) {
      const k1 = s / tall, k2 = Math.min(1, (s + 12) / tall);
      const l1 = x - wide / 2 + wide * 0.2 * k1, r1 = x + wide / 2 - wide * 0.2 * k1;
      const l2 = x - wide / 2 + wide * 0.2 * k2, r2 = x + wide / 2 - wide * 0.2 * k2;
      g.moveTo(l1, y - s);
      g.lineTo(r2, y - s - 12);
      g.moveTo(r1, y - s);
      g.lineTo(l2, y - s - 12);
    }
  }
  g.stroke();
}

/** Warning lights on the towers, blinking; drawn live over the cached hills. */
function towerLights(g, w, h, shift, time) {
  g.globalCompositeOperation = 'lighter';
  for (const tower of towersIn(shift, shift + w)) {
    const x = tower.x - shift, y = hillY(tower.x, h) + 4 - tower.tall - 2;
    if (x < -10 || x > w + 10) continue;
    const on = Math.sin(time * 2.6 + tower.k * 1.7) > 0.55;
    const glow = g.createRadialGradient(x, y, 0, x, y, 7);
    glow.addColorStop(0, `rgba(255, 90, 70, ${on ? 0.9 : 0.25})`);
    glow.addColorStop(1, 'rgba(255, 90, 70, 0)');
    g.fillStyle = glow;
    g.beginPath();
    g.arc(x, y, 7, 0, Math.PI * 2);
    g.fill();
  }
  g.globalCompositeOperation = 'source-over';
}

function drawBags(g, o, gy) {
  const rows = Math.max(2, Math.round(o.h / 11)), rh = o.h / rows;
  g.fillStyle = 'rgba(0, 0, 0, 0.4)';
  g.beginPath();
  g.ellipse(o.x + o.w / 2, gy + 1, o.w * 0.62, 3, 0, 0, Math.PI * 2);
  g.fill();
  for (let r = 0; r < rows; r++) {
    const y = gy - (r + 1) * rh;
    const count = Math.max(1, Math.round(o.w / 20) - (r % 2));
    const inset = r % 2 ? 4 : 0, bw = (o.w - inset * 2) / count;
    for (let b = 0; b < count; b++) bag(g, o.x + inset + b * bw, y, bw, rh);
  }
}

function bag(g, x, y, w, h) {
  const fill = g.createLinearGradient(0, y, 0, y + h);
  fill.addColorStop(0, MATERIAL.sandLight);
  fill.addColorStop(0.55, MATERIAL.sand);
  fill.addColorStop(1, MATERIAL.sandDark);
  g.fillStyle = fill;
  g.beginPath();
  g.roundRect(x + 0.5, y + 0.5, w - 1, h - 0.5, Math.min(h / 2, 6));
  g.fill();
  g.strokeStyle = 'rgba(46, 34, 18, 0.75)';
  g.lineWidth = 1;
  g.stroke();
  // Tied ends.
  g.strokeStyle = 'rgba(46, 34, 18, 0.45)';
  g.beginPath();
  g.moveTo(x + 4, y + 2.5);
  g.lineTo(x + 4, y + h - 2);
  g.moveTo(x + w - 4, y + 2.5);
  g.lineTo(x + w - 4, y + h - 2);
  g.stroke();
}

/** The cart: a wooden box on spoked wheels, a mortar tube and a team flag. */
function drawCart(g, cart, gy, wheel, th, time) {
  const { x, y } = cart;
  const lift = Math.max(0, gy - y);
  g.fillStyle = `rgba(0, 0, 0, ${(0.42 - Math.min(0.3, lift / 260)).toFixed(3)})`;
  g.beginPath();
  g.ellipse(x, gy + 1, Math.max(10, 22 - lift * 0.06), 3, 0, 0, Math.PI * 2);
  g.fill();

  g.save();
  g.translate(x + 5, y - 22);
  g.rotate(-0.85);
  const tube = g.createLinearGradient(0, -4.5, 0, 4.5);
  tube.addColorStop(0, MATERIAL.metalLight);
  tube.addColorStop(0.5, MATERIAL.metal);
  tube.addColorStop(1, MATERIAL.metalDark);
  g.fillStyle = tube;
  g.fillRect(-2, -4.5, 20, 9);
  g.fillStyle = MATERIAL.metalDark;
  g.fillRect(16, -5.4, 4, 10.8);
  g.fillStyle = 'rgba(0, 0, 0, 0.3)';
  g.fillRect(6, -4.5, 2, 9);
  g.restore();

  const body = g.createLinearGradient(0, y - 25, 0, y - 11);
  body.addColorStop(0, MATERIAL.woodLight);
  body.addColorStop(0.5, MATERIAL.wood);
  body.addColorStop(1, '#4a3522');
  g.fillStyle = body;
  g.beginPath();
  g.roundRect(x - 20, y - 25, 40, 14, 2);
  g.fill();
  g.strokeStyle = MATERIAL.woodDark;
  g.lineWidth = 1.2;
  g.stroke();
  g.strokeStyle = 'rgba(34, 24, 15, 0.55)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x - 20, y - 18);
  g.lineTo(x + 20, y - 18);
  g.moveTo(x - 7, y - 25);
  g.lineTo(x - 7, y - 18);
  g.moveTo(x + 6, y - 18);
  g.lineTo(x + 6, y - 11);
  g.stroke();
  g.fillStyle = MATERIAL.metal;
  for (const [px, py] of [[x - 20, y - 25], [x + 16, y - 25], [x - 20, y - 15], [x + 16, y - 15]]) g.fillRect(px, py, 4, 4);
  g.fillStyle = th.team1;
  g.fillRect(x - 19, y - 13.5, 38, 2.2);
  flag(g, x - 17, y - 25, th.team1, -1, time * 1.6);

  for (const wx of [x - 12, x + 12]) {
    const wy = y - 7, r = 7;
    g.fillStyle = '#15181c';
    g.beginPath();
    g.arc(wx, wy, r, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = MATERIAL.metal;
    g.lineWidth = 1.6;
    g.beginPath();
    g.arc(wx, wy, r - 1.2, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = MATERIAL.wood;
    g.lineWidth = 1.3;
    g.beginPath();
    for (let s = 0; s < 6; s++) {
      const a = wheel + (s * Math.PI) / 3;
      g.moveTo(wx, wy);
      g.lineTo(wx + Math.cos(a) * (r - 2), wy + Math.sin(a) * (r - 2));
    }
    g.stroke();
    g.fillStyle = MATERIAL.metalLight;
    g.beginPath();
    g.arc(wx, wy, 1.6, 0, Math.PI * 2);
    g.fill();
  }
}

export default {
  id: 'runner', titleKey: 'gameRunner', hintKey: 'gameRunnerHint', resultKey: 'gameRunnerResult',
  better: 'high', create, format: value => t('unitMeters', { value: number(value) }),
};
