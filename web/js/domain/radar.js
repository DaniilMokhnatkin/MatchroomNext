// Radar helpers: the finished games of watched players and the hours strong players play.

/** Two opposite score changes this close together were probably one game between the two. */
export const PAIR_SECONDS = 150;

/**
 * Feed of finished ranked games, newest first. When two watched players moved in
 * opposite directions within PAIR_SECONDS, they probably played each other: one item
 * { kind: 'pair', winner, loser }. Everything else is { kind: 'single', event }.
 */
export function matchFeed(events = []) {
  // Every winner–loser pair close enough in time, closest first, matched greedily.
  const winners = events.filter(e => e.delta > 0), losers = events.filter(e => e.delta < 0);
  const candidates = [];
  for (const winner of winners) {
    for (const loser of losers) {
      const gap = Math.abs(winner.detected_at - loser.detected_at);
      if (winner.steam_id !== loser.steam_id && gap <= PAIR_SECONDS) candidates.push({ winner, loser, gap });
    }
  }
  candidates.sort((a, b) => a.gap - b.gap);
  const used = new Set();
  const items = [];
  for (const { winner, loser } of candidates) {
    if (used.has(winner) || used.has(loser)) continue;
    used.add(winner).add(loser);
    items.push({ kind: 'pair', at: Math.max(winner.detected_at, loser.detected_at), winner, loser });
  }
  for (const event of events) {
    if (!used.has(event)) items.push({ kind: 'single', at: event.detected_at, event });
  }
  return items.sort((a, b) => b.at - a.at);
}

const windowSum = (hours, start, span) => Array.from({ length: span }, (_, i) => hours[(start + i) % 24] || 0).reduce((a, b) => a + b, 0);

/**
 * The busiest `span` hours of the day and the quietest ones between `dayFrom` and
 * midnight (nobody needs to hear that 4 a.m. is quiet). Null until enough games.
 */
export function hourWindows(hours = [], { span = 3, dayFrom = 8, minGames = 20 } = {}) {
  const total = hours.reduce((a, b) => a + (b || 0), 0);
  if (hours.length !== 24 || total < minGames) return null;
  let busy = 0, quiet = dayFrom;
  for (let start = 0; start < 24; start++) {
    if (windowSum(hours, start, span) > windowSum(hours, busy, span)) busy = start;
  }
  for (let start = dayFrom; start <= 24 - span; start++) {
    if (windowSum(hours, start, span) < windowSum(hours, quiet, span)) quiet = start;
  }
  const describe = start => ({ from: start, to: (start + span) % 24, share: windowSum(hours, start, span) / total });
  return { total, busy: describe(busy), quiet: describe(quiet) };
}

/** Points you still need for a place on the board (e.g. 20), from the owner's rank gap. */
export function pointsToPlace(gap, place = 20) {
  if (!gap || !(gap.rank > 0)) return null;
  if (gap.rank <= place) return { inside: true, rank: gap.rank };
  const target = gap.milestones?.[String(place)];
  if (!Number.isFinite(target) || !Number.isFinite(gap.score)) return { inside: false, rank: gap.rank, points: null };
  return { inside: false, rank: gap.rank, points: Math.max(1, target - gap.score + 1) };
}
