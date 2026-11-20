import test from 'node:test';
import assert from 'node:assert/strict';
import { radarTopPlayers } from '../js/views/radar.js';

test('the season top follows fresh ranks and preserves players’ historical categories', () => {
  const radar = {
    status: 'ok',
    players: [
      { steam_id: 'former', name: 'Former', tier: 'watched', rank: 91 },
      { steam_id: 'historical', name: 'FPL player', tier: 'fpl', rank: 22 },
      { steam_id: 'new', name: 'Newcomer', tier: 'current', rank: 11 },
    ],
    top: [{ steam_id: 'historical', rank: 4 }, { steam_id: 'new', rank: 11 }],
  };
  assert.deepEqual(radarTopPlayers(radar).map(p => [p.name, p.tier, p.rank]), [
    ['FPL player', 'fpl', 4], ['Newcomer', 'current', 11],
  ]);
  assert.deepEqual(radarTopPlayers({ ...radar, status: 'paused' }), []);
  assert.deepEqual(radarTopPlayers({ ...radar, top: [] }), []);
});
