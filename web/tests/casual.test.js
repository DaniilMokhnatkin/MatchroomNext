import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterGames, summarizeCasual, teammates, opponents, sortPeople, bestDuo, bestWorst, byMap,
  casualFacts, groupEvenings, isRestart,
} from '../js/domain/casual.js';

const ME = '76561197960265729';
const ALLY = '76561197960270001';
const PAL = '76561197960270002';
const FOE = '76561197960270003';

const now = new Date(2026, 11, 7, 22, 0).getTime();
let seq = 0;
function game(minutesAgo, result, { map = 'Pillars 2v2', mode = '2v2', ally = ALLY, foe = FOE, duration = 900 } = {}) {
  const date = new Date(now - minutesAgo * 60000);
  const pad = n => String(n).padStart(2, '0');
  return {
    id: 'g' + (++seq), map, mode, result, duration, multiplayer: true,
    date: `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}00`,
    players: [
      { name: 'Me', steam_id: ME, role: 'self', side: 1 },
      { name: ally === ALLY ? 'Ally' : 'Pal', steam_id: ally, role: 'ally', side: 1 },
      { name: 'Foe', steam_id: foe, role: 'opponent', side: 2 },
    ],
  };
}

test('restarts are short games without a result', () => {
  assert.equal(isRestart(game(0, 'unknown', { duration: 40 })), true);
  assert.equal(isRestart(game(0, 'unknown', { duration: 600 })), false);
  assert.equal(isRestart(game(0, 'loss', { duration: 40 })), false);
  assert.equal(isRestart({ result: 'unknown', duration: null }), false);
  assert.equal(summarizeCasual([game(0, 'unknown', { duration: 30 }), game(5, 'win')]).restarts, 1);
});

test('filters: person by role, map and search over names', () => {
  const games = [game(10, 'win'), game(20, 'loss', { ally: PAL, map: 'Bombard 2v2' }), game(30, 'win', { ally: PAL, foe: ALLY })];
  const ids = filters => filterGames(games, { ...filters, now }).map(g => g.id);
  assert.deepEqual(ids({ player: 'ally:' + ALLY }), [games[0].id]);
  assert.deepEqual(ids({ player: 'opponent:' + ALLY }), [games[2].id]);
  assert.deepEqual(ids({ map: 'Bombard 2v2' }), [games[1].id]);
  assert.deepEqual(ids({ query: 'pal' }), [games[1].id, games[2].id]);
});

test('chemistry: win rate with a teammate against your usual one', () => {
  const games = [
    ...Array.from({ length: 6 }, (_, i) => game(10 + i, 'win')),           // with Ally: 6–0
    ...Array.from({ length: 6 }, (_, i) => game(30 + i, i < 2 ? 'win' : 'loss', { ally: PAL })), // with Pal: 2–4
  ];
  const mates = teammates(games);
  const ally = mates.find(row => row.steam_id === ALLY);
  assert.equal(ally.winRate, 1);
  assert.ok(Math.abs(ally.delta - (1 - 8 / 12)) < 1e-9);
  assert.equal(bestDuo(mates).steam_id, ALLY);
  assert.deepEqual(sortPeople(mates, 'best').map(row => row.steam_id), [ALLY, PAL]);
  assert.deepEqual(sortPeople(mates, 'tough').map(row => row.steam_id), [PAL, ALLY]);
  assert.equal(opponents(games)[0].steam_id, FOE);
});

test('facts appear only with enough games and a clear gap', () => {
  const few = [game(10, 'win'), game(20, 'loss')];
  assert.deepEqual(casualFacts(few), []);
  const games = [
    ...Array.from({ length: 6 }, (_, i) => game(10 + i, 'win', { map: 'Pillars 2v2' })),
    ...Array.from({ length: 6 }, (_, i) => game(30 + i, i < 1 ? 'win' : 'loss', { ally: PAL, map: 'Bombard 2v2', foe: ALLY })),
  ];
  const kinds = casualFacts(games).map(fact => fact.kind);
  assert.ok(kinds.includes('duo'));
  assert.ok(kinds.includes('nemesis'));
  assert.ok(kinds.includes('maps'));
  const maps = bestWorst(byMap(games));
  assert.deepEqual([maps.best.map, maps.worst.map], ['Pillars 2v2', 'Bombard 2v2']);
});

test('evenings split on a long break and count restarts apart', () => {
  const games = [game(10, 'win'), game(40, 'unknown', { duration: 50 }), game(70, 'loss'), game(70 + 5 * 60, 'win')];
  const evenings = groupEvenings(games);
  assert.equal(evenings.length, 2);
  assert.deepEqual([evenings[0].games.length, evenings[0].wins, evenings[0].losses, evenings[0].restarts], [3, 1, 1, 1]);
  assert.equal(evenings[0].startAt, now - 70 * 60000);
  assert.equal(evenings[0].endAt, now - 10 * 60000);
});
