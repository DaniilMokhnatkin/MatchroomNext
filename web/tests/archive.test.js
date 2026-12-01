import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMatches } from '../js/domain/matches.js';
import { groupSessions, losingRuns, meetingStats, filterOptions } from '../js/domain/archive.js';

const ME = '76561197960265729';
const A = '76561197960265730';
const B = '76561197960265731';

let seq = 0;
function game(at, result, { rival = A, map = 'Siege 1v1', delta = null, rivalRank = 40, mine = 'architect', his = 'pyro', note = '' } = {}) {
  const date = new Date(at);
  const pad = n => String(n).padStart(2, '0');
  return {
    match_id: 'm' + (++seq), map, outcome: result === 'draw' ? 'draw' : 'win', note,
    date: `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}00`,
    winner_side: result === 'win' ? 1 : result === 'loss' ? 2 : null,
    players: [{ steam_id: ME, side: 1, role: 'self' }, { steam_id: rival, side: 2, name: rival === A ? 'Alpha' : 'Bravo' }],
    commanders: { 1: mine, 2: his },
    historical_ranks: { [rival]: { rank: rivalRank } },
    rating_change: delta === null ? null : { steam_id: ME, status: 'confirmed', delta },
  };
}

const now = new Date(2026, 11, 7, 22, 0).getTime();
const minutes = m => now - m * 60000;
const days = d => now - d * 86400000;

test('sessions split on a long break and sum the score and points', () => {
  const matches = [
    game(minutes(10), 'win', { delta: 24 }),
    game(minutes(40), 'loss', { delta: -18 }),
    game(minutes(80), 'win'),
    game(minutes(80 + 5 * 60), 'loss', { delta: -20 }),
  ];
  const sessions = groupSessions(matches, ME);
  assert.equal(sessions.length, 2);
  assert.deepEqual([sessions[0].matches.length, sessions[0].wins, sessions[0].losses, sessions[0].delta, sessions[0].confirmed], [3, 2, 1, 6, 2]);
  assert.equal(sessions[0].endAt, minutes(10));
  assert.equal(sessions[0].startAt, minutes(80));
  assert.deepEqual([sessions[1].losses, sessions[1].delta], [1, -20]);
});

test('only runs of three or more losses in one session are marked', () => {
  const matches = [
    game(minutes(5), 'loss'), game(minutes(15), 'loss'), game(minutes(25), 'loss'),
    game(minutes(35), 'win'),
    game(minutes(45), 'loss'), game(minutes(55), 'loss'),
    // A new session: two losses here do not join the two above.
    game(minutes(55 + 4 * 60), 'loss'), game(minutes(65 + 4 * 60), 'loss'),
  ];
  const marked = losingRuns(matches, ME);
  assert.deepEqual([...marked].sort(), [matches[0], matches[1], matches[2]].map(m => m.match_id).sort());
});

test('meetings: record by map and the commanders the opponent picked', () => {
  const matches = [
    game(days(1), 'win', { map: 'Siege 1v1', his: 'pyro' }),
    game(days(2), 'loss', { map: 'Siege 1v1', his: 'pyro' }),
    game(days(3), 'loss', { map: 'Canyon 1v1', his: 'seraph' }),
    game(days(4), 'win', { rival: B, map: 'Canyon 1v1', his: 'pyro' }),
  ];
  const stats = meetingStats(matches, ME, A);
  assert.equal(stats.games, 3);
  assert.deepEqual(stats.maps, [{ map: 'Siege 1v1', wins: 1, losses: 1 }, { map: 'Canyon 1v1', wins: 0, losses: 1 }]);
  assert.deepEqual(stats.commanders, [{ slug: 'pyro', count: 2, wins: 1 }, { slug: 'seraph', count: 1, wins: 1 }]);
});

test('filter options list maps and commanders by how often they appear', () => {
  const matches = [
    game(days(1), 'win', { map: 'Canyon 1v1', mine: 'buster', his: 'pyro' }),
    game(days(2), 'win', { map: 'Siege 1v1', mine: 'architect', his: 'pyro' }),
    game(days(3), 'win', { map: 'Siege 1v1', mine: 'architect', his: 'seraph' }),
  ];
  assert.deepEqual(filterOptions(matches, ME), {
    maps: ['Siege 1v1', 'Canyon 1v1'], own: ['architect', 'buster'], theirs: ['pyro', 'seraph'],
  });
});

test('archive filters: map, commanders, opponent tier, period and notes', () => {
  const matches = [
    game(minutes(30), 'win', { map: 'Siege 1v1', mine: 'architect', his: 'pyro', rivalRank: 12, note: 'Rushed the mines' }),
    game(days(3), 'loss', { map: 'Canyon 1v1', mine: 'buster', his: 'seraph', rivalRank: 45 }),
    game(days(12), 'win', { map: 'Siege 1v1', mine: 'buster', his: 'pyro', rivalRank: 0 }),
    game(days(60), 'loss', { map: 'Siege 1v1', mine: 'architect', his: 'pyro', rivalRank: 140 }),
  ];
  const ids = filters => filterMatches(matches, filters, { ownId: ME, now }).map(m => m.match_id);
  const [today, threeDays, twelveDays, twoMonths] = matches.map(m => m.match_id);
  assert.deepEqual(ids({ map: 'Siege 1v1' }), [today, twelveDays, twoMonths]);
  assert.deepEqual(ids({ commander: 'own:buster' }), [threeDays, twelveDays]);
  assert.deepEqual(ids({ commander: 'opp:pyro', result: 'loss' }), [twoMonths]);
  assert.deepEqual(ids({ tier: 'top20' }), [today]);
  assert.deepEqual(ids({ tier: 'top50' }), [today, threeDays]);
  assert.deepEqual(ids({ period: 'today' }), [today]);
  assert.deepEqual(ids({ period: 'week' }), [today, threeDays]);
  assert.deepEqual(ids({ period: 'month' }), [today, threeDays, twelveDays]);
  assert.deepEqual(ids({ query: 'mines' }), [today]);
  assert.deepEqual(ids({}), matches.map(m => m.match_id));
});
