import test from 'node:test';
import assert from 'node:assert/strict';
import { currentSession, seasonFacts, rankGoals, dailyTip } from '../js/domain/overview.js';

const ME = '76561197960265729';
const A = '76561197960265730';
const B = '76561197960265731';

let seq = 0;
function game(at, result, { rival = A, map = 'Siege 1v1', delta = null, myRank = 60, rivalRank = 40 } = {}) {
  const date = new Date(at);
  const pad = n => String(n).padStart(2, '0');
  return {
    match_id: 'm' + (++seq), map, outcome: result === 'draw' ? 'draw' : 'win',
    date: `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}00`,
    winner_side: result === 'win' ? 1 : result === 'loss' ? 2 : null,
    players: [{ steam_id: ME, side: 1, role: 'self' }, { steam_id: rival, side: 2 }],
    historical_ranks: { [ME]: { rank: myRank }, [rival]: { rank: rivalRank } },
    rating_change: delta === null ? null : { steam_id: ME, status: 'confirmed', delta },
  };
}

const now = new Date(2026, 11, 7, 22, 0).getTime();
const minutes = m => now - m * 60000;

test('the session is the run of games without a long break, newest first', () => {
  const matches = [
    game(minutes(10), 'win', { delta: 24, myRank: 66 }),
    game(minutes(40), 'loss', { delta: -18, myRank: 68 }),
    game(minutes(80), 'win', { delta: 22, myRank: 70 }),
    game(minutes(80 + 5 * 60), 'win', { delta: 20 }),  // yesterday's session
  ];
  const session = currentSession(matches, ME, now);
  assert.equal(session.active, true);
  assert.equal(session.matches.length, 3);
  assert.deepEqual([session.wins, session.losses, session.delta, session.startRank], [2, 1, 28, 70]);
  assert.equal(currentSession(matches, ME, now + 24 * 3600000).active, false);
});

test('tilt, time of day, maps, rivals and tiers become facts only with enough games', () => {
  const matches = [];
  // Evenings: mostly wins against A on Siege; nights: mostly losses against B on Foundry.
  for (let day = 0; day < 6; day++) {
    const evening = new Date(2026, 11, 1 + day, 19, 0).getTime();
    const night = new Date(2026, 11, 1 + day, 2, 0).getTime();
    matches.push(game(evening + 20 * 60000, 'win', { rival: A, rivalRank: 80 }), game(evening, 'win', { rival: A, rivalRank: 80 }));
    matches.push(game(night + 40 * 60000, 'loss', { rival: B, map: 'Foundry 1v1' }), game(night + 20 * 60000, 'loss', { rival: B, map: 'Foundry 1v1' }),
      game(night, day % 2 ? 'win' : 'loss', { rival: B, map: 'Foundry 1v1' }));
  }
  matches.sort((x, y) => y.date.localeCompare(x.date));
  const facts = seasonFacts(matches, ME, id => (id === A ? 'Alpha' : 'Bravo'));
  const kinds = facts.map(fact => fact.kind);
  assert.deepEqual(kinds, ['tilt', 'time', 'maps', 'nemesis', 'favourite', 'tiers']);
  const tilt = facts[0];
  assert.ok(tilt.afterLoss < tilt.afterWin);
  assert.equal(facts[1].best.id, 'evening');
  assert.equal(facts[1].worst.id, 'night');
  assert.equal(facts[3].rival.name, 'Bravo');
  assert.equal(facts[4].rival.name, 'Alpha');
  assert.ok(facts[5].weaker.rate > facts[5].stronger.rate);
  assert.deepEqual(seasonFacts(matches.slice(0, 3), ME), []);
});

test('goals turn points into wins at the average gain', () => {
  const gap = { rank: 65, score: 4299, status: 'ok', leader_above: { rank: 64, score: 4311 }, points_to_overtake: 13,
    milestones: { 50: 4420, 20: 4700, 10: 4950, 100: 4100 } };
  const { goals, perWin } = rankGoals(gap, { rank: 65, score: 4299, avgGain: 24 });
  assert.equal(perWin, 24);
  assert.deepEqual(goals.map(goal => [goal.rank, goal.points, goal.wins]), [[64, 13, 1], [50, 122, 6], [20, 402, 17], [10, 652, 28]]);
  assert.equal(rankGoals({ rank: 1, status: 'top' }, { rank: 1 }).top, true);
  assert.deepEqual(rankGoals({ rank: 70, status: 'ok', leader_above: { rank: 69 }, points_to_overtake: 5 }, { rank: 65 }).goals, []);
});

test('the tip warns about a losing streak first and otherwise points at the next goal', () => {
  const lossStreak = { streak: { type: 'loss', count: 3 }, form: [] };
  assert.equal(dailyTip({ stats: lossStreak, facts: [{ kind: 'tilt', afterLoss: 0.3 }] }).key, 'tipLossStreakStats');
  const goals = { goals: [{ rank: 64, points: 13, wins: 1, next: true }] };
  assert.deepEqual(dailyTip({ stats: { streak: { type: 'win', count: 1 }, form: [] }, goals }), { tone: 'accent', key: 'tipOneWin', rank: 64 });
  const hot = { streak: { type: 'win', count: 2 }, form: ['win', 'win', 'loss', 'win', 'win'].map(result => ({ result })) };
  assert.equal(dailyTip({ stats: hot }).key, 'tipHotForm');
  assert.equal(dailyTip({ stats: { streak: {}, form: [] } }), null);
});
