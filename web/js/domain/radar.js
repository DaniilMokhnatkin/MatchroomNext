// Radar helpers: the ranked games of watched players and the hours strong players play.

/** Two opposite results this close together were probably one game between the two. */
export const PAIR_SECONDS = 150;

/**
 * Forts books both players' stakes when their game starts, so the start times of two
 * opponents match closely; the end is seen at different moments (a win at once, a loss
 * only from the final upload or the next game). Pair by the start when both have one.
 */
const pairGap = (a, b) => (a.started_at && b.started_at
  ? Math.abs(a.started_at - b.started_at)
  : Math.abs(a.detected_at - b.detected_at));

/**
 * Feed of ranked games, newest first. A win and a loss of two watched players this
 * close together were probably one game between them: one item { kind: 'pair', winner,
 * loser }. Everything else is { kind: 'single', event }: games still on (result
 * 'pending') and older games read before the stake was understood (no result) included.
 */
export function matchFeed(events = []) {
  // Every winner–loser pair close enough in time, closest first, matched greedily.
  const winners = events.filter(e => e.result === 'win'), losers = events.filter(e => e.result === 'loss');
  const candidates = [];
  for (const winner of winners) {
    for (const loser of losers) {
      const gap = pairGap(winner, loser);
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
