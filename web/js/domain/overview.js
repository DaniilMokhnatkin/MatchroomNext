// Overview findings: today's session, season facts, rank goals and the tip of
// the day. Pure functions over archive records (newest first), testable in Node.
import { outcome, pair, dateOf, ratingChange, opponentStats, mapStats } from './matches.js';

export const SESSION_GAP_MS = 3 * 3600 * 1000;   // a longer break ends a session
export const SESSION_ACTIVE_MS = 8 * 3600 * 1000; // older than this is not "today"
const DEFAULT_WIN_POINTS = 24;

const decided = result => result === 'win' || result === 'loss';
const rate = (wins, total) => total ? wins / total : null;

function ownRank(match, ownId) {
  const own = pair(match, ownId)[0];
  const change = match.rating_change;
  if (change?.steam_id === own?.steam_id && Number.isFinite(change?.before_rank) && change.before_rank > 0) return change.before_rank;
  const past = own?.steam_id ? match.historical_ranks?.[own.steam_id] : null;
  return past?.rank > 0 ? past.rank : null;
}

/** The games played without a long break, ending with the newest one. */
export function currentSession(matches, ownId = '', now = Date.now()) {
  const timed = matches.map(match => ({ match, at: dateOf(match)?.getTime() })).filter(row => Number.isFinite(row.at));
  if (!timed.length) return null;
  const games = [timed[0]];
  for (let i = 1; i < timed.length && games.at(-1).at - timed[i].at <= SESSION_GAP_MS; i++) games.push(timed[i]);
  const results = games.map(row => outcome(row.match, ownId));
  const deltas = games.map(row => ratingChange(row.match, pair(row.match, ownId)[0]?.steam_id)).filter(change => change.kind === 'confirmed');
  const first = games.at(-1).match;
  return {
    active: now - games[0].at <= SESSION_ACTIVE_MS,
    matches: games.map(row => row.match),
    startAt: games.at(-1).at, endAt: games[0].at,
    wins: results.filter(r => r === 'win').length,
    losses: results.filter(r => r === 'loss').length,
    draws: results.filter(r => r === 'draw').length,
    delta: deltas.length ? deltas.reduce((sum, change) => sum + change.value, 0) : null,
    confirmed: deltas.length,
    startRank: ownRank(first, ownId),
  };
}

/** Chronological pairs of games inside one session: what came after a win or a loss. */
function afterResults(matches, ownId) {
  const timed = [...matches].reverse().map(match => ({ result: outcome(match, ownId), at: dateOf(match)?.getTime() }));
  const after = { win: [0, 0], loss: [0, 0], lossStreak: [0, 0] };
  let lossRun = 0;
  for (let i = 1; i < timed.length; i++) {
    const before = timed[i - 1], game = timed[i];
    lossRun = before.result === 'loss' ? lossRun + 1 : 0;
    if (!Number.isFinite(before.at) || !Number.isFinite(game.at) || game.at - before.at > SESSION_GAP_MS) { lossRun = 0; continue; }
    if (!decided(game.result) || !decided(before.result)) continue;
    const bucket = after[before.result];
    bucket[1]++; if (game.result === 'win') bucket[0]++;
    if (lossRun >= 2) { after.lossStreak[1]++; if (game.result === 'win') after.lossStreak[0]++; }
  }
  return after;
}

const DAY_PARTS = [['night', 0, 6], ['morning', 6, 12], ['day', 12, 18], ['evening', 18, 24]];

/**
 * Short facts worth a card: each {kind, tone, value, ...} or nothing when the
 * archive is too small to say it honestly.
 */
export function seasonFacts(matches, ownId = '', nameOf = () => '') {
  const facts = [];
  const after = afterResults(matches, ownId);
  const afterWin = rate(...after.win), afterLoss = rate(...after.loss);
  if (after.win[1] >= 5 && after.loss[1] >= 5 && Math.abs(afterWin - afterLoss) >= 0.1) {
    facts.push({ kind: 'tilt', tone: afterLoss < afterWin ? 'loss' : 'win', afterWin, afterLoss, games: after.win[1] + after.loss[1] });
  }

  const parts = DAY_PARTS.map(([id, from, to]) => {
    const games = matches.filter(match => { const hour = dateOf(match)?.getHours(); return hour >= from && hour < to; })
      .map(match => outcome(match, ownId)).filter(decided);
    return { id, total: games.length, rate: rate(games.filter(r => r === 'win').length, games.length) };
  }).filter(part => part.total >= 4).sort((a, b) => b.rate - a.rate);
  if (parts.length >= 2 && parts[0].rate - parts.at(-1).rate >= 0.15) {
    facts.push({ kind: 'time', tone: 'accent', best: parts[0], worst: parts.at(-1) });
  }

  const maps = mapStats(matches, ownId).filter(row => row.wins + row.losses >= 3 && row.winRate !== null)
    .sort((a, b) => b.winRate - a.winRate);
  if (maps.length >= 2 && maps[0].winRate - maps.at(-1).winRate >= 0.15) {
    facts.push({ kind: 'maps', tone: 'accent', best: maps[0], worst: maps.at(-1) });
  }

  const rivals = opponentStats(matches, ownId, nameOf).filter(row => row.steam_id);
  // Three meetings at least: two games are a coincidence, not a rivalry.
  const nemesis = rivals.filter(row => row.total >= 3 && row.losses >= 2 && row.losses > row.wins).sort((a, b) => (b.losses - b.wins) - (a.losses - a.wins))[0];
  const favourite = rivals.filter(row => row.total >= 3 && row.wins >= 2 && row.wins > row.losses).sort((a, b) => (b.wins - b.losses) - (a.wins - a.losses))[0];
  if (nemesis) facts.push({ kind: 'nemesis', tone: 'loss', rival: nemesis });
  if (favourite) facts.push({ kind: 'favourite', tone: 'win', rival: favourite });

  // Against players placed above or below you at the time of the game.
  const tiers = { stronger: [0, 0], weaker: [0, 0] };
  for (const match of matches) {
    const result = outcome(match, ownId);
    if (!decided(result)) continue;
    const [own, rival] = pair(match, ownId);
    const mine = own?.steam_id ? match.historical_ranks?.[own.steam_id]?.rank : null;
    const theirs = rival?.steam_id ? match.historical_ranks?.[rival.steam_id]?.rank : null;
    if (!(mine > 0 && theirs > 0) || mine === theirs) continue;
    const tier = tiers[theirs < mine ? 'stronger' : 'weaker'];
    tier[1]++; if (result === 'win') tier[0]++;
  }
  if (tiers.stronger[1] >= 3 && tiers.weaker[1] >= 3) {
    facts.push({ kind: 'tiers', tone: 'accent', stronger: { rate: rate(...tiers.stronger), total: tiers.stronger[1] },
      weaker: { rate: rate(...tiers.weaker), total: tiers.weaker[1] } });
  }
  return facts;
}

export const MILESTONES = [100, 50, 20, 10, 1];

/**
 * Where the next places are: the measured gap to the player above plus the
 * season's rank milestones, each with the wins it takes at your average gain.
 */
export function rankGoals(gap, { rank, score, avgGain } = {}) {
  const perWin = avgGain > 0 ? avgGain : DEFAULT_WIN_POINTS;
  const wins = points => Math.max(1, Math.ceil(points / perWin));
  const goals = [];
  if (gap && rank && Number(gap.rank) === Number(rank)) {
    if (gap.status === 'top') return { top: true, goals: [], perWin };
    if (gap.status === 'ok' && gap.leader_above && Number.isFinite(gap.points_to_overtake)) {
      goals.push({ rank: gap.leader_above.rank, points: gap.points_to_overtake, wins: wins(gap.points_to_overtake), next: true });
    }
  }
  const milestones = gap?.milestones || {};
  for (const target of MILESTONES) {
    const needed = milestones[target];
    if (!(rank > target) || !Number.isFinite(needed) || !Number.isFinite(score)) continue;
    if (goals.some(goal => goal.rank === target)) continue;
    const points = Math.max(1, needed - score + 1);
    goals.push({ rank: target, points, wins: wins(points) });
  }
  return { top: false, goals: goals.slice(0, 4), perWin };
}

/** One line for the top of the overview, chosen from what matters most right now. */
export function dailyTip({ session, stats, facts = [], goals, now = new Date() }) {
  const tilt = facts.find(fact => fact.kind === 'tilt');
  if (stats?.streak?.type === 'loss' && stats.streak.count >= 3) {
    return { tone: 'warning', key: tilt ? 'tipLossStreakStats' : 'tipLossStreak', count: stats.streak.count, rate: tilt?.afterLoss };
  }
  const next = goals?.goals?.find(goal => goal.next);
  if (next && next.wins === 1) return { tone: 'accent', key: 'tipOneWin', rank: next.rank };
  if (session?.active && session.wins >= 3 && (session.delta ?? 0) > 0) return { tone: 'win', key: 'tipGoodSession', delta: session.delta };
  const lastFive = (stats?.form || []).slice(-5);
  if (lastFive.length === 5 && lastFive.filter(item => item.result === 'win').length >= 4) return { tone: 'win', key: 'tipHotForm' };
  const time = facts.find(fact => fact.kind === 'time');
  if (time) {
    const hour = now.getHours();
    const part = DAY_PARTS.find(([, from, to]) => hour >= from && hour < to)?.[0];
    if (part === time.best.id) return { tone: 'accent', key: 'tipBestTime', part, rate: time.best.rate };
    if (part === time.worst.id) return { tone: 'warning', key: 'tipWorstTime', part, rate: time.worst.rate };
  }
  return null;
}
