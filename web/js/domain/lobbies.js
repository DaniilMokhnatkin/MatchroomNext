// Pure lobby logic: filtering, sorting and activity summaries.
import { opponentStats } from './matches.js';

// Steam's public snapshots expose the room title but no enabled-mod list.
const VANILLA_PLUS_TITLE = /(?<![\p{L}\p{N}])(?:vanill?a|ванил{1,2}а)[\s_.\p{Pd}]*(?:plus|плюс|\+)(?![\p{L}+])/iu;

function isVanillaPlus(row) {
  return VANILLA_PLUS_TITLE.test((row.name || '').normalize('NFKC'));
}

export function isWatchable(row) {
  return row.in_progress === true || row.free_slots === 0;
}

export function recruitRate(row) {
  const activity = row.activity || {};
  return activity.CoverageSeconds >= 30 ? Math.max(0, activity.NetChange || 0) / activity.CoverageSeconds : 0;
}

export function tabOf(row) {
  if (row.ranked === true) return 'ranked';
  return isWatchable(row) ? 'watching' : 'recruiting';
}

export function tabCounts(rows) {
  const counts = { recruiting: 0, watching: 0, all: 0, ranked: 0, vanillaPlus: 0 };
  for (const row of rows) {
    if (row.own) continue;
    const tab = tabOf(row);
    counts[tab]++;
    if (tab !== 'ranked') {
      counts.all++;
      if (isVanillaPlus(row)) counts.vanillaPlus++;
    }
  }
  return counts;
}

/** "2v2" for a four-seat room; '' when the size says nothing about the mode. */
export function modeOfRoom(row) {
  const seats = row.max_players;
  return Number.isInteger(seats) && seats >= 2 && seats <= 8 && seats % 2 === 0 ? `${seats / 2}v${seats / 2}` : '';
}

/**
 * `favoriteHosts` are starred people: their rooms count as favourites and come first.
 * `known` is a Set or Map of Steam IDs you have played with or against.
 */
export function filterLobbies(rows, {
  tab = 'recruiting', query = '', noPassword = false, favoritesOnly = false, favorites = [], favoriteHosts = [],
  sort = 'new', mode = '', knownOnly = false, known = new Set(),
} = {}) {
  const q = query.trim().toLowerCase();
  const starred = new Set(favorites);
  const hosts = new Set(favoriteHosts);
  const favourite = row => starred.has(row.id) || hosts.has(String(row.owner_id || ''));
  const filtered = rows.filter(row => {
    if (row.own) return false;
    if (tab === 'ranked' ? row.ranked !== true : row.ranked === true) return false;
    if (tab === 'vanillaPlus' && !isVanillaPlus(row)) return false;
    if (tab === 'recruiting' && isWatchable(row)) return false;
    if (tab === 'watching' && !isWatchable(row)) return false;
    if (noPassword && row.password !== false) return false;
    if (favoritesOnly && !favourite(row)) return false;
    if (mode && modeOfRoom(row) !== mode) return false;
    if (knownOnly && !known.has(String(row.owner_id || ''))) return false;
    return !q || [row.name, row.map, row.host].join(' ').toLowerCase().includes(q);
  });
  return filtered.sort((a, b) => {
    if (tab === 'ranked' && sort === 'new') return (b.rank_score ?? -1) - (a.rank_score ?? -1) || (a.host || '').localeCompare(b.host || '');
    if (sort === 'slots') return (b.free_slots ?? -1) - (a.free_slots ?? -1) || (b.players ?? -1) - (a.players ?? -1);
    if (sort === 'growth') return recruitRate(b) - recruitRate(a) || (b.players ?? -1) - (a.players ?? -1);
    if (sort === 'name') return (a.name || '').localeCompare(b.name || '');
    return Number(favourite(b)) - Number(favourite(a))
      || Number(!!b.activity?.IsNew) - Number(!!a.activity?.IsNew)
      || (b.players ?? -1) - (a.players ?? -1)
      || (a.name || '').localeCompare(b.name || '');
  });
}

/**
 * When a recruiting room will probably be full, from how fast it filled so far.
 * Null when it is not filling, already full, or would take longer than half an hour.
 */
export function fillForecast(row) {
  if (row.ranked === true || isWatchable(row) || !(row.free_slots > 0)) return null;
  const activity = row.activity || {};
  const rate = activity.CoverageSeconds >= 60 && activity.NetChange > 0 ? activity.NetChange / activity.CoverageSeconds : 0;
  if (!rate) return null;
  const seconds = row.free_slots / rate;
  if (seconds > 1800) return null;
  return { seconds: Math.max(30, Math.round(seconds / 30) * 30), soon: row.free_slots === 1 };
}

/**
 * Everyone you have met: casual teammates and opponents (games, wins, losses
 * from your side) and ranked opponents from the archive.
 */
export function peopleIndex(casualGames = [], matches = [], ownId = '') {
  const index = new Map();
  const empty = () => ({ games: 0, wins: 0, losses: 0 });
  const entry = id => {
    if (!index.has(id)) index.set(id, { with: empty(), against: empty(), ranked: null });
    return index.get(id);
  };
  for (const game of casualGames) {
    for (const player of game.players || []) {
      if (!player.steam_id || (player.role !== 'ally' && player.role !== 'opponent')) continue;
      const row = entry(player.steam_id)[player.role === 'ally' ? 'with' : 'against'];
      row.games++;
      if (game.result === 'win') row.wins++;
      else if (game.result === 'loss') row.losses++;
    }
  }
  for (const row of opponentStats(matches, ownId)) {
    if (row.steam_id) entry(row.steam_id).ranked = { games: row.total, wins: row.wins, losses: row.losses };
  }
  return index;
}

/** Another recruiting room to compare with the user's own lobby. */
export function comparisonCandidate(rows) {
  return rows
    .filter(row => !row.own && row.ranked !== true && !isWatchable(row) && row.players != null && row.max_players > 0 && row.players <= row.max_players)
    .sort((a, b) => recruitRate(b) - recruitRate(a) || b.players / b.max_players - a.players / a.max_players)[0];
}

/**
 * Describe observed occupancy changes as data; the view turns it into text.
 * kind: oneShot | paused | unknown | collecting | net | stalled | mixed | unchanged
 */
export function activitySummary(row, state) {
  const a = row.activity || {};
  if (state.manual) return { kind: 'oneShot' };
  if (!state.fresh) return { kind: 'paused' };
  if (!a.SampleCount) return { kind: 'unknown' };
  if (a.SampleCount === 1) return { kind: 'collecting' };
  if (a.NetChange) return { kind: 'net', value: a.NetChange, seconds: a.CoverageSeconds };
  if (a.UnchangedSeconds >= 300 && row.in_progress === false && row.free_slots > 0) return { kind: 'stalled', seconds: a.UnchangedSeconds };
  if (a.Gains || a.Losses) return { kind: 'mixed', gains: a.Gains || 0, losses: a.Losses || 0, seconds: a.CoverageSeconds };
  return { kind: 'unchanged', seconds: a.UnchangedSeconds };
}

export function samplesOf(row) {
  return (row.activity?.Samples || [])
    .filter(point => Number.isFinite(Date.parse(point.at)) && Number.isFinite(Number(point.players)))
    .map(point => ({ at: new Date(point.at), players: Number(point.players) }));
}

export function statusKey(row) {
  if (row.ranked === true) return 'lobbyRanked';
  if (row.in_progress === true) return 'lobbyInProgress';
  if (row.free_slots === 0) return 'lobbyFull';
  if (row.in_progress === false) return 'lobbyRecruiting';
  return 'lobbyUnknown';
}
