// Waiting-room arcade: small games for the time a ranked search takes.
//
// One canvas lives for the whole session and is moved into the Ranked screen; the
// page's renders never rebuild it. Frames run only while a game is being played and
// the window is visible, so between rounds the arcade costs nothing next to Forts.
// When the search ends the screen drops the canvas, and the loop stops by itself.
import { t } from '../lib/i18n.js';
import artillery from './artillery.js';
import intercept from './intercept.js';
import runner from './runner.js';
import reaction from './reaction.js';

export const GAMES = [artillery, intercept, runner, reaction];
const BEST_KEY = 'matchroom-arcade';
const HEIGHT = 340;

let canvas = null, ctx = null, game = null, current = null;
let phase = 'ready';          // ready | playing | paused | over
let lastScore = null, frame = 0, lastTime = 0, wasConnected = false;
let width = 640, dpr = 1, theme = null, resizer = null;

export function bestScores() {
  try { return JSON.parse(localStorage.getItem(BEST_KEY) || '{}') || {}; } catch { return {}; }
}

function saveBest(id, score, better) {
  // Nothing scored is not a record: a zero would only clutter the game's tab.
  if (better !== 'low' && !(score > 0)) return false;
  const best = bestScores();
  const old = best[id];
  const improved = old === undefined || (better === 'low' ? score < old : score > old);
  if (improved) {
    best[id] = score;
    try { localStorage.setItem(BEST_KEY, JSON.stringify(best)); } catch { /* private mode */ }
  }
  return improved;
}

function readTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  return {
    bg: v('--bg-0') || '#0f1215', panel: v('--bg-2') || '#171b20', line: v('--line-2') || '#2a3038',
    fg: v('--fg-1') || '#eef1f4', dim: v('--fg-3') || '#8b96a1', faint: v('--fg-4') || '#5c6670',
    accent: v('--accent') || '#f4b04a', win: v('--win') || '#3ecf8e', loss: v('--loss') || '#ff6b6b',
    team1: v('--team-1') || '#5aa9ff', team2: v('--team-2') || '#ff7a6b',
    font: v('--font-display') || 'system-ui, sans-serif', ui: v('--font-ui') || 'system-ui, sans-serif',
  };
}

/** The persistent canvas, created on first use. */
export function arcadeCanvas() {
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.className = 'arcade-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', t('arcadeTitle'));
  ctx = canvas.getContext('2d');
  resizer = new ResizeObserver(() => resize());
  resizer.observe(canvas);
  const point = event => {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  canvas.addEventListener('pointerdown', event => {
    canvas.focus();
    if (phase !== 'playing') { event.preventDefault(); advance(); return; }
    game?.pointer?.('down', ...point(event));
  });
  canvas.addEventListener('pointermove', event => { if (phase === 'playing') game?.pointer?.('move', ...point(event)); });
  canvas.addEventListener('pointerup', event => { if (phase === 'playing') game?.pointer?.('up', ...point(event)); });
  canvas.addEventListener('keydown', event => {
    // Game keys stay in the game: the app's shortcuts (1–7, R, J/K) do not fire while it has focus.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') { if (phase === 'playing') pause(); return; }
    if (phase !== 'playing') {
      if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); advance(); }
      return;
    }
    if (game?.key?.(event, true)) { event.preventDefault(); event.stopPropagation(); }
  });
  canvas.addEventListener('keyup', event => { if (phase === 'playing' && game?.key?.(event, false)) event.preventDefault(); });
  canvas.addEventListener('blur', () => { if (phase === 'playing' && game?.pauseOnBlur !== false) pause(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && phase === 'playing') pause(); });
  return canvas;
}

function resize() {
  if (!canvas) return;
  const cssWidth = Math.max(320, Math.round(canvas.clientWidth || width));
  dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cssWidth === width && canvas.width === Math.round(cssWidth * dpr)) return;
  width = cssWidth;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(HEIGHT * dpr);
  game?.resize?.(width, HEIGHT);
  render();
}

/** Show a game: its ready screen until Space or a click starts it. */
export function selectGame(id) {
  const next = GAMES.find(g => g.id === id) || GAMES[0];
  if (current === next && game) return;
  current = next;
  theme = readTheme();
  game = next.create({ width, height: HEIGHT, over });
  phase = 'ready';
  lastScore = null;
  stopLoop();
  render();
}

export const selectedGame = () => current?.id || null;

function advance() {
  if (!game) return;
  if (phase === 'ready' || phase === 'over') {
    if (phase === 'over') game = current.create({ width, height: HEIGHT, over });
    game.begin?.();
    phase = 'playing';
    startLoop();
  } else if (phase === 'paused') {
    phase = 'playing';
    startLoop();
  }
}

function pause() {
  phase = 'paused';
  stopLoop();
  render();
}

/** Called by a game when the round is lost or finished. */
function over(score) {
  lastScore = { score, record: saveBest(current.id, score, current.better) };
  phase = 'over';
  stopLoop();
  render();
}

function startLoop() {
  if (frame) return;
  lastTime = performance.now();
  frame = requestAnimationFrame(tick);
}

function stopLoop() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
}

function tick(now) {
  frame = 0;
  // The Ranked screen dropped the canvas (opponent found, another tab): stop quietly.
  if (!canvas.isConnected) {
    if (wasConnected) { wasConnected = false; if (phase === 'playing') phase = 'paused'; return; }
    frame = requestAnimationFrame(tick);
    return;
  }
  wasConnected = true;
  const dt = Math.min(1 / 30, (now - lastTime) / 1000);
  lastTime = now;
  if (phase === 'playing') game.update(dt);
  render();
  if (phase === 'playing') frame = requestAnimationFrame(tick);
}

function render() {
  if (!ctx || !game) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  game.draw(ctx, width, HEIGHT, theme);
  if (phase !== 'playing') overlay();
}

function overlay() {
  const g = ctx, th = theme, w = width, h = HEIGHT;
  g.fillStyle = 'rgba(10, 12, 15, 0.62)';
  g.fillRect(0, 0, w, h);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const best = bestScores()[current.id];
  const format = value => current.format ? current.format(value) : String(value);
  let title, line, hint;
  if (phase === 'ready') {
    title = t(current.titleKey);
    line = t(current.hintKey);
    hint = t('arcadeStart');
  } else if (phase === 'paused') {
    title = t('arcadePaused');
    line = t('arcadePausedHint');
    hint = t('arcadeResume');
  } else {
    title = lastScore?.record ? t('arcadeRecord') : t('arcadeOver');
    line = t(current.resultKey, { value: format(lastScore?.score ?? 0) });
    hint = t('arcadeAgain');
  }
  // The explanation wraps to a readable measure, and the block stays centred.
  g.font = `400 14px ${th.ui}`;
  const lines = wrap(g, line, Math.min(520, w - 64));
  const top = h / 2 - 34 - (lines.length - 1) * 10;
  g.fillStyle = phase === 'over' && lastScore?.record ? th.accent : th.fg;
  g.font = `600 26px ${th.font}`;
  g.fillText(title, w / 2, top);
  g.fillStyle = th.dim;
  g.font = `400 14px ${th.ui}`;
  lines.forEach((text, i) => g.fillText(text, w / 2, top + 36 + i * 20));
  const below = top + 36 + (lines.length - 1) * 20;
  g.fillStyle = th.accent;
  g.font = `600 13px ${th.ui}`;
  g.fillText(hint, w / 2, below + 34);
  if (best !== undefined) {
    g.fillStyle = th.faint;
    g.font = `400 12px ${th.ui}`;
    g.fillText(t('arcadeBest', { value: format(best) }), w / 2, below + 62);
  }
}

/** Break a sentence into lines no wider than max, at spaces. */
function wrap(g, text, max) {
  const lines = [];
  let current = '';
  for (const word of String(text).split(' ')) {
    const next = current ? current + ' ' + word : word;
    if (current && g.measureText(next).width > max) { lines.push(current); current = word; } else current = next;
  }
  if (current) lines.push(current);
  return lines;
}

/** Put the session's canvas into the stage and size it at once (no waiting for an observer). */
export function mountArcade(stage) {
  const node = arcadeCanvas();
  if (node.parentNode === stage) return;
  stage.append(node);
  resize();
  render();
}

/** Focus the canvas so the keys reach the game. */
export function focusArcade() {
  canvas?.focus({ preventScroll: true });
}
