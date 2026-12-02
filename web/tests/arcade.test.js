import test from 'node:test';
import assert from 'node:assert/strict';
import artillery from '../js/games/artillery.js';
import intercept from '../js/games/intercept.js';
import runner from '../js/games/runner.js';
import reaction from '../js/games/reaction.js';
import { t } from '../js/lib/i18n.js';

// A 2D context that takes every drawing call and remembers the text it was asked to write:
// the games are checked for their rules here, not for pixels.
function stubContext(texts = []) {
  const gradient = { addColorStop() {} };
  const target = {
    getTransform: () => ({ a: 1, b: 0 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => ({ setTransform() {} }),
    measureText: text => ({ width: String(text).length * 7 }),
    fillText: text => texts.push(String(text)),
  };
  return new Proxy(target, {
    get: (obj, key) => (key in obj ? obj[key] : () => {}),
    set: (obj, key, value) => { obj[key] = value; return true; },
  });
}

globalThis.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => stubContext() }) };

const THEME = {
  bg: '#0f1215', panel: '#171b20', line: '#2a3038', fg: '#eef1f4', dim: '#8b96a1', faint: '#5c6670',
  accent: '#f4b04a', win: '#3ecf8e', loss: '#ff6b6b', team1: '#5aa9ff', team2: '#ff7a6b', font: 'sans-serif', ui: 'sans-serif',
};
const W = 800, H = 340, DT = 1 / 60;

/** Run a game frame by frame; `input(game, time, texts)` plays it. Returns the score or null. */
function play(module, seconds, input = () => {}) {
  let result = null;
  const game = module.create({ width: W, height: H, over: score => { result = score; } });
  game.begin?.();
  for (let time = 0; time < seconds && result === null; time += DT) {
    const texts = [];
    game.draw(stubContext(texts), W, H, THEME);
    input(game, time, texts);
    game.update(DT);
  }
  return result;
}

const key = (k, extra = {}) => ({ key: k, repeat: false, ...extra });

test('every game describes itself and has a unique id', () => {
  const games = [artillery, intercept, runner, reaction];
  assert.equal(new Set(games.map(game => game.id)).size, games.length);
  for (const game of games) {
    assert.equal(typeof game.create, 'function');
    assert.ok(['high', 'low'].includes(game.better));
    for (const name of [game.titleKey, game.hintKey, game.resultKey]) assert.notEqual(t(name), name);
  }
});

test('the games survive a long, messy session of input', () => {
  const clicks = (game, time) => {
    if (Math.floor(time * 3) !== Math.floor((time - DT) * 3)) {
      const x = Math.random() * W, y = Math.random() * H;
      game.pointer?.('down', x, y);
      game.pointer?.('move', x + 10, y - 10);
      game.pointer?.('up', x + 10, y - 10);
    }
    game.key?.(key(' '), Math.random() < 0.5);
  };
  for (const module of [artillery, intercept, runner, reaction]) {
    assert.doesNotThrow(() => play(module, 40, clicks), module.id);
  }
});

test('artillery: three short shots miss, and the round ends with no targets', () => {
  const score = play(artillery, 30, (game, time) => {
    if (time < DT) for (let i = 0; i < 50; i++) { game.key(key('ArrowDown'), true); game.key(key('ArrowRight'), true); }
    game.key(key(' '), true);
  });
  assert.equal(score, 0);
});

test('intercept: missiles that nobody stops burn the fort down', () => {
  assert.equal(play(intercept, 120), 0);
});

test('runner: a cart that never jumps crashes soon', () => {
  const score = play(runner, 60);
  assert.ok(Number.isInteger(score) && score >= 0);
});

test('reaction: five answers to the signal give an average; early presses do not count', () => {
  let early = 0, answered = 0;
  const score = play(reaction, 60, (game, time, texts) => {
    if (texts.includes(t('reactionFire'))) {
      answered++;
      game.pointer('down');
    } else if (texts.includes(t('reactionWait')) && early < 2 && time > 0.3) {
      early++;
      game.pointer('down');
    }
  });
  assert.equal(early, 2);
  assert.equal(answered, 5);
  assert.ok(Number.isInteger(score) && score >= 0);
});
