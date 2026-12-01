// Archive helpers: sessions in the match list, losing runs, and your history
// against one opponent. Matches come newest first.
import { outcome, pair, dateOf, ratingChange } from './matches.js';
import { SESSION_GAP_MS } from './overview.js';

/** Consecutive games without a long break, each with its score and points. */
export function groupSessions(matches, ownId = '') {
  const sessions = [];
  let current = null;
  for (const match of matches) {
    const at = dateOf(match)?.getTime() ?? null;
    if (!current || at === null || current.startAt === null || current.startAt - at > SESSION_GAP_MS) {
      current = { matches: [], startAt: at, endAt: at, wins: 0, losses: 0, delta: 0, confirmed: 0 };
      sessions.push(current);
    }
    current.matches.push(match);
    if (at !== null) current.startAt = at;
    const result = outcome(match, ownId);
    if (result === 'win') current.wins++;
    else if (result === 'loss') current.losses++;
    const change = ratingChange(match, pair(match, ownId)[0]?.steam_id);
    if (change.kind === 'confirmed') { current.delta += change.value; current.confirmed++; }
  }
  return sessions;
}

/** Ids of games inside a run of `min` or more losses in a row (within one session). */
export function losingRuns(matches, ownId = '', min = 3) {
  const marked = new Set();
  for (const session of groupSessions(matches, ownId)) {
    let run = [];
    for (const match of [...session.matches].reverse()) {
      if (outcome(match, ownId) === 'loss') run.push(match.match_id);
      else { if (run.length >= min) run.forEach(id => marked.add(id)); run = []; }
    }
    if (run.length >= min) run.forEach(id => marked.add(id));
  }
  return marked;
}

/** Your record against one opponent by map, and the commanders they picked against you. */
export function meetingStats(matches, ownId, opponentId) {
  const maps = new Map(), commanders = new Map();
  let games = 0;
  for (const match of matches) {
    const [own, rival] = pair(match, ownId);
    if (rival?.steam_id !== opponentId) continue;
    games++;
    const result = outcome(match, ownId);
    const row = maps.get(match.map || '—') || { map: match.map || '—', wins: 0, losses: 0 };
    if (result === 'win') row.wins++;
    else if (result === 'loss') row.losses++;
    maps.set(row.map, row);
    const slug = match.commanders?.[rival.side];
    if (slug) {
      const pick = commanders.get(slug) || { slug, count: 0, wins: 0 };
      pick.count++;
      if (result === 'loss') pick.wins++; // the opponent won with it
      commanders.set(slug, pick);
    }
  }
  return {
    games,
    maps: [...maps.values()].sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses)),
    commanders: [...commanders.values()].sort((a, b) => b.count - a.count),
  };
}

/** The map and commander options present in the archive, for the filter lists. */
export function filterOptions(matches, ownId = '') {
  const maps = new Map(), own = new Map(), theirs = new Map();
  for (const match of matches) {
    if (match.map) maps.set(match.map, (maps.get(match.map) || 0) + 1);
    const [me, rival] = pair(match, ownId);
    const mine = match.commanders?.[me?.side], his = match.commanders?.[rival?.side];
    if (mine) own.set(mine, (own.get(mine) || 0) + 1);
    if (his) theirs.set(his, (theirs.get(his) || 0) + 1);
  }
  const ranked = counts => [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value]) => value);
  return { maps: ranked(maps), own: ranked(own), theirs: ranked(theirs) };
}
