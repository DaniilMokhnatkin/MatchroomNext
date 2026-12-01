// Dossier helpers: another player's usual play next to yours, your history with them
// and your own commanders from the ranked archive.
import { METRICS } from './analysis.js';
import { pair, outcome, dateOf } from './matches.js';

/** A difference this large (10 %) is worth colouring. */
export const NOTABLE_DIFF = 0.1;

/**
 * Their averages against yours, metric by metric: your value, the relative
 * difference and a tone from your side — "loss" where they are clearly better.
 */
export function compareNorms(theirs = {}, mine = {}) {
  const out = {};
  for (const metric of METRICS) {
    const a = theirs[metric.id], b = mine[metric.id];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) continue;
    const diff = (a - b) / Math.abs(b);
    const theyBetter = metric.better === 'high' ? diff > 0 : diff < 0;
    out[metric.id] = { mine: b, diff, tone: Math.abs(diff) < NOTABLE_DIFF ? 'neutral' : theyBetter ? 'loss' : 'win' };
  }
  return out;
}

/** Your ranked games against one player, newest first. */
export function gamesAgainst(matches, ownId, opponentId) {
  return matches.filter(match => pair(match, ownId)[1]?.steam_id === opponentId)
    .sort((a, b) => (dateOf(b)?.getTime() || 0) - (dateOf(a)?.getTime() || 0));
}

/** Commanders you picked in ranked games, most played first, with your record on each. */
export function myCommanders(matches, ownId) {
  const rows = new Map();
  for (const match of matches) {
    const own = pair(match, ownId)[0];
    const slug = match.commanders?.[own?.side];
    if (!slug) continue;
    const row = rows.get(slug) || { slug, games: 0, wins: 0, losses: 0 };
    row.games++;
    const result = outcome(match, ownId);
    if (result === 'win') row.wins++;
    else if (result === 'loss') row.losses++;
    rows.set(slug, row);
  }
  return [...rows.values()]
    .map(row => ({ ...row, winRate: row.wins + row.losses ? row.wins / (row.wins + row.losses) : null }))
    .sort((a, b) => b.games - a.games || (b.winRate ?? 0) - (a.winRate ?? 0));
}
