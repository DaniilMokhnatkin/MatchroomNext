// "Reaction": press the moment the reactor lights up. Five tries; the average counts.
import { t, number } from '../lib/i18n.js';
import { layer, hud, hexAlpha, rand, MATERIAL } from './scene.js';

const TRIES = 5;
const HOUSING = 62;

function create({ width, height, over }) {
  let w = width, h = height;
  let state = 'wait', timer = rand(1.2, 3.2), litAt = 0, litClock = 0, results = [], note = '', noteTone = 'dim', clock = 0, wrong = 0;

  function press() {
    if (state === 'wait') {
      // Too early: this try starts again, and the glass flashes red for a moment.
      note = t('reactionEarly');
      noteTone = 'loss';
      wrong = 0.45;
      timer = rand(1.4, 3.2);
      return;
    }
    if (state === 'go') {
      const ms = Math.round(performance.now() - litAt);
      results.push(ms);
      note = t('reactionTime', { value: number(ms) });
      noteTone = ms < 250 ? 'win' : ms < 400 ? 'accent' : 'dim';
      state = 'shown';
      timer = 0.9;
    }
  }

  return {
    pauseOnBlur: true,
    begin() {},
    resize(nw, nh) { w = nw; h = nh; },
    pointer(type) { if (type === 'down') press(); },
    key(event, down) {
      if (event.key !== ' ' && event.key !== 'Enter') return false;
      if (down && !event.repeat) press();
      return true;
    },
    update(dt) {
      clock += dt;
      wrong = Math.max(0, wrong - dt);
      timer -= dt;
      if (timer > 0) return;
      if (state === 'wait') {
        state = 'go';
        litAt = performance.now();
        litClock = clock;
      } else if (state === 'shown') {
        if (results.length >= TRIES) {
          over(Math.round(results.reduce((a, b) => a + b, 0) / results.length));
          return;
        }
        state = 'wait';
        timer = rand(1.2, 3.4);
        note = '';
      }
    },
    draw(g, cw, ch, th) {
      layer(g, 'bulkhead', 1, cw, ch, paintBulkhead);
      const lit = state === 'go';
      const cx = w / 2, cy = h / 2 - 10;
      const since = lit ? clock - litClock : 0;

      // Light on the wall: a faint breath while waiting, a blaze when lit, red after a false start.
      g.globalCompositeOperation = 'lighter';
      const reach = lit ? 300 : 170;
      const wall = g.createRadialGradient(cx, cy, HOUSING * 0.6, cx, cy, reach);
      const breath = 0.05 + 0.025 * Math.sin(clock * 2.2);
      wall.addColorStop(0, hexAlpha(th.accent, lit ? 0.3 : breath));
      wall.addColorStop(1, hexAlpha(th.accent, 0));
      g.fillStyle = wall;
      g.fillRect(0, 0, w, h);
      if (wrong) {
        const red = g.createRadialGradient(cx, cy, HOUSING * 0.5, cx, cy, 220);
        red.addColorStop(0, hexAlpha(th.loss, 0.4 * (wrong / 0.45)));
        red.addColorStop(1, hexAlpha(th.loss, 0));
        g.fillStyle = red;
        g.fillRect(0, 0, w, h);
      }
      if (lit) {
        // Rays turning slowly around the core.
        g.save();
        g.translate(cx, cy);
        g.rotate(clock * 0.35);
        g.fillStyle = 'rgba(255, 206, 130, 0.06)';
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          g.beginPath();
          g.moveTo(0, 0);
          g.lineTo(Math.cos(a - 0.05) * 320, Math.sin(a - 0.05) * 320);
          g.lineTo(Math.cos(a + 0.05) * 320, Math.sin(a + 0.05) * 320);
          g.closePath();
          g.fill();
        }
        g.restore();
      }
      g.globalCompositeOperation = 'source-over';

      housing(g, cx, cy, HOUSING);
      // The glass and the core behind it.
      const glassR = HOUSING - 16;
      const glass = g.createRadialGradient(cx - 8, cy - 10, 2, cx, cy, glassR);
      if (lit) {
        glass.addColorStop(0, '#fff7e4');
        glass.addColorStop(0.4, th.accent);
        glass.addColorStop(1, '#8a4f14');
      } else if (wrong) {
        glass.addColorStop(0, '#6b2622');
        glass.addColorStop(1, '#1a0b0a');
      } else {
        glass.addColorStop(0, '#3d2c14');
        glass.addColorStop(1, '#100c08');
      }
      g.fillStyle = glass;
      g.beginPath();
      g.arc(cx, cy, glassR, 0, Math.PI * 2);
      g.fill();
      // A grille over the glass and a reflection on top.
      g.strokeStyle = lit ? 'rgba(80, 44, 10, 0.45)' : 'rgba(0, 0, 0, 0.45)';
      g.lineWidth = 2;
      g.beginPath();
      for (let k = -2; k <= 2; k++) {
        const off = k * 15, half = Math.sqrt(Math.max(0, glassR * glassR - off * off));
        g.moveTo(cx + off, cy - half);
        g.lineTo(cx + off, cy + half);
      }
      g.stroke();
      g.fillStyle = 'rgba(255, 255, 255, 0.07)';
      g.beginPath();
      g.ellipse(cx - 12, cy - 20, 22, 10, -0.5, 0, Math.PI * 2);
      g.fill();
      if (lit && since < 0.6) {
        g.strokeStyle = hexAlpha(th.accent, 0.55 * (1 - since / 0.6));
        g.lineWidth = 3;
        g.beginPath();
        g.arc(cx, cy, HOUSING + since * 300, 0, Math.PI * 2);
        g.stroke();
      }

      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = lit ? th.accent : th.dim;
      g.font = `600 ${lit ? 22 : 15}px ${th.font}`;
      g.fillText(lit ? t('reactionFire') : state === 'wait' ? t('reactionWait') : '', cx, cy + 92);
      if (note) {
        g.fillStyle = th[noteTone] || th.dim;
        g.font = `600 16px ${th.ui}`;
        g.fillText(note, cx, cy + (lit ? 120 : 92));
      }
      hud(g, th, 16, 24, t('hudTry'), `${Math.min(results.length + 1, TRIES)} / ${TRIES}`);
      if (results.length) {
        const average = Math.round(results.reduce((a, b) => a + b, 0) / results.length);
        hud(g, th, w - 16, 24, t('hudAverage'), t('unitMs', { value: number(average) }), 'right');
      }
    },
  };
}

/** The reactor room wall: riveted steel plates, a hazard stripe along the floor, dark corners. */
function paintBulkhead(g, w, h) {
  const base = g.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, '#1a1f26');
  base.addColorStop(1, '#0e1115');
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  const pw = 150, ph = 86;
  for (let row = 0; row * ph < h; row++) {
    const y = row * ph;
    for (let x = row % 2 ? -pw / 2 : 0; x < w; x += pw) {
      const sheen = g.createLinearGradient(x, y, x, y + ph);
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.035)');
      sheen.addColorStop(0.6, 'rgba(255, 255, 255, 0)');
      sheen.addColorStop(1, 'rgba(0, 0, 0, 0.14)');
      g.fillStyle = sheen;
      g.fillRect(x + 1, y + 1, pw - 2, ph - 2);
      g.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      g.lineWidth = 2;
      g.strokeRect(x + 1, y + 1, pw - 2, ph - 2);
      g.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x + 2.5, y + ph - 2.5);
      g.lineTo(x + 2.5, y + 2.5);
      g.lineTo(x + pw - 2.5, y + 2.5);
      g.stroke();
      for (const [rx, ry] of [[x + 8, y + 8], [x + pw - 8, y + 8], [x + 8, y + ph - 8], [x + pw - 8, y + ph - 8]]) {
        g.fillStyle = 'rgba(0, 0, 0, 0.5)';
        g.beginPath();
        g.arc(rx + 0.6, ry + 0.8, 2.2, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#3a424c';
        g.beginPath();
        g.arc(rx, ry, 2.2, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(255, 255, 255, 0.18)';
        g.beginPath();
        g.arc(rx - 0.6, ry - 0.7, 0.9, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  const band = 14, by = h - band;
  g.save();
  g.beginPath();
  g.rect(0, by, w, band);
  g.clip();
  g.fillStyle = '#16191d';
  g.fillRect(0, by, w, band);
  g.fillStyle = 'rgba(214, 160, 52, 0.7)';
  for (let x = -band; x < w + band; x += 24) {
    g.beginPath();
    g.moveTo(x, by + band);
    g.lineTo(x + 12, by + band);
    g.lineTo(x + 12 + band, by);
    g.lineTo(x + band, by);
    g.closePath();
    g.fill();
  }
  g.restore();
  g.fillStyle = 'rgba(0, 0, 0, 0.6)';
  g.fillRect(0, by - 2, w, 2);
  const vignette = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
  g.fillStyle = vignette;
  g.fillRect(0, 0, w, h);
}

/** An eight-sided steel housing with bolts, around the reactor glass. */
function housing(g, cx, cy, r) {
  const octagon = (x, y, rad) => {
    g.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 8 + (k * Math.PI) / 4;
      const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad;
      if (k) g.lineTo(px, py); else g.moveTo(px, py);
    }
    g.closePath();
  };
  g.fillStyle = 'rgba(0, 0, 0, 0.45)';
  octagon(cx + 3, cy + 6, r + 2);
  g.fill();
  const frame = g.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  frame.addColorStop(0, MATERIAL.metalLight);
  frame.addColorStop(0.45, MATERIAL.metal);
  frame.addColorStop(1, MATERIAL.metalDark);
  g.fillStyle = frame;
  octagon(cx, cy, r);
  g.fill();
  g.strokeStyle = 'rgba(8, 10, 12, 0.9)';
  g.lineWidth = 2;
  g.stroke();
  g.fillStyle = '#0c0f13';
  octagon(cx, cy, r - 9);
  g.fill();
  g.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  g.lineWidth = 1;
  g.stroke();
  for (let k = 0; k < 8; k++) {
    // Bolts sit in the middle of each side, between the outer edge and the inner bevel.
    const a = (k * Math.PI) / 4, d = r * Math.cos(Math.PI / 8) - 4.5;
    const bx = cx + Math.cos(a) * d, by = cy + Math.sin(a) * d;
    g.fillStyle = MATERIAL.metalDark;
    g.beginPath();
    g.arc(bx, by, 2.4, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255, 255, 255, 0.35)';
    g.beginPath();
    g.arc(bx - 0.6, by - 0.6, 0.9, 0, Math.PI * 2);
    g.fill();
  }
}

export default {
  id: 'reaction', titleKey: 'gameReaction', hintKey: 'gameReactionHint', resultKey: 'gameReactionResult',
  better: 'low', create, format: value => t('unitMs', { value: number(value) }),
};
