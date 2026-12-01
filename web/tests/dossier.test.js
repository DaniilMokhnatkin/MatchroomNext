import test from 'node:test';
import assert from 'node:assert/strict';
import { compareNorms, gamesAgainst, myCommanders } from '../js/domain/dossier.js';

const ME = '76561197960265729';
const FOE = '76561197960265730';
const OTHER = '76561197960265731';

const match = (id, date, result, { rival = FOE, mine = 'architect', side = 1 } = {}) => ({
  match_id: id, date, winner_side: result === 'win' ? side : 3 - side,
  players: [{ steam_id: ME, side, role: 'self' }, { steam_id: rival, side: 3 - side }],
  commanders: { [side]: mine, [3 - side]: 'pyro' },
});

test('their norms next to yours: colour shows who is better', () => {
  const diff = compareNorms({ dpm: 3074, floated_metal_pm: 100, apm: 101 }, { dpm: 2650, floated_metal_pm: 200, apm: 100 });
  assert.equal(diff.dpm.tone, 'loss');               // they deal more damage
  assert.ok(Math.abs(diff.dpm.diff - 0.16) < 0.01);
  assert.equal(diff.floated_metal_pm.tone, 'loss');  // they waste less metal (lower is better)
  assert.equal(diff.apm.tone, 'neutral');            // 1 % is noise
  assert.equal(compareNorms({ dpm: 10 }, {}).dpm, undefined);
});

test('games against one player come newest first', () => {
  const matches = [match('a', '20261201_100000', 'win'), match('b', '20261203_100000', 'loss'), match('c', '20261202_100000', 'win', { rival: OTHER })];
  assert.deepEqual(gamesAgainst(matches, ME, FOE).map(m => m.match_id), ['b', 'a']);
});

test('my commanders with records, most played first', () => {
  const matches = [
    match('a', '20261201_100000', 'win', { mine: 'buster' }),
    match('b', '20261201_110000', 'loss', { mine: 'architect', side: 2 }),
    match('c', '20261201_120000', 'win', { mine: 'architect' }),
  ];
  assert.deepEqual(myCommanders(matches, ME), [
    { slug: 'architect', games: 2, wins: 1, losses: 1, winRate: 0.5 },
    { slug: 'buster', games: 1, wins: 1, losses: 0, winRate: 1 },
  ]);
});
