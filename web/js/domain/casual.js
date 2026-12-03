// Ordinary lobby games: records by mode, map, teammate and opponent.
import { dateOf, sortMatches } from './matches.js';
import { SESSION_GAP_MS } from './overview.js';

export const MODES = ['1v1', '2v2', '3v3', '4v4'];
/** A game without a result that ended this early was a lobby restart or a quit. */
export const RESTART_SECONDS = 180;
/** Decided games needed before a person, map or mode counts in facts and rankings. */
export const MIN_GAMES = 5;

export function gameDate(game) {
  return dateOf(game || {});
}

// The casual screen and the top bar both ask for this on every render; the games list
// only changes when the service sends a new one, so the sorted result is kept per list.
const playableCache = new WeakMap();

/** Multiplayer games recorded from our seat (not as an observer). */
export function playable(games, ownId) {
  if (!games) return [];
  const cached = playableCache.get(games);
  if (cached && cached.ownId === ownId) return cached.list;
  const list = sortMatches(games.filter(game => game.multiplayer && game.result !== 'observer'
    && (!ownId || !game.self_id || game.self_id === ownId)));
  playableCache.set(games, { ownId, list });
  return list;
}

export function modeOf(game) {
  return MODES.includes(game.mode) ? game.mode : 'other';
}

export function isRestart(game) {
  return game.result !== 'win' && game.result !== 'loss'
    && Number.isFinite(game.duration) && game.duration < RESTART_SECONDS;
}

/**
 * `player` is "ally:<steam id>" or "opponent:<steam id>": games with that person
 * on your side or against you. `query` searches maps, modes and player names.
 */
export function filterGames(games, { mode = '', days = 0, player = '', map = '', query = '', now = Date.now() } = {}) {
  const since = days ? now - days * 86400000 : 0;
  const [role, personId] = player ? player.split(':') : [];
  const q = query.trim().toLowerCase();
  return games.filter(game => {
    if (mode && modeOf(game) !== mode) return false;
    if (map && (game.map || '—') !== map) return false;
    if (personId && !(game.players || []).some(p => p.steam_id === personId && p.role === role)) return false;
    if (since) {
      const date = gameDate(game);
      if (!date || date.getTime() < since) return false;
    }
    if (q && ![game.map, game.mode, ...(game.players || []).map(p => p.name)].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
}

function record(rows) {
  const wins = rows.filter(g => g.result === 'win').length;
  const losses = rows.filter(g => g.result === 'loss').length;
  return { total: rows.length, wins, losses, unknown: rows.length - wins - losses,
    winRate: wins + losses ? wins / (wins + losses) : null };
}

export function summarizeCasual(games) {
  const base = record(games);
  const timed = games.filter(g => (g.result === 'win' || g.result === 'loss') && g.duration > 0);
  const avgDuration = timed.length ? timed.reduce((s, g) => s + g.duration, 0) / timed.length : null;
  let streak = { type: null, count: 0 };
  for (const game of games) {
    if (game.result !== 'win' && game.result !== 'loss') continue;
    if (!streak.type) streak = { type: game.result, count: 1 };
    else if (streak.type === game.result) streak.count++;
    else break;
  }
  const form = games.filter(g => g.result === 'win' || g.result === 'loss').slice(0, 15).map(g => ({ id: g.id, result: g.result, map: g.map, date: gameDate(g) }));
  return { ...base, restarts: games.filter(isRestart).length, avgDuration, streak, form };
}

function groupBy(games, keyOf) {
  const groups = new Map();
  for (const game of games) {
    for (const key of [].concat(keyOf(game)).filter(Boolean)) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(game);
    }
  }
  return groups;
}

export function byMode(games) {
  return [...groupBy(games, modeOf)].map(([mode, rows]) => ({ mode, ...record(rows) }))
    .sort((a, b) => [...MODES, 'other'].indexOf(a.mode) - [...MODES, 'other'].indexOf(b.mode));
}

export function byMap(games) {
  return [...groupBy(games, g => g.map || '—')].map(([map, rows]) => ({ map, ...record(rows) }))
    .sort((a, b) => b.total - a.total || a.map.localeCompare(b.map));
}

const decided = row => row.wins + row.losses;

/**
 * People in one role with their record, newest name, and `delta`: your win rate
 * with them minus your win rate over all the given games ("chemistry").
 */
function people(games, role) {
  const names = new Map();
  const overall = record(games).winRate;
  const groups = groupBy(games, game => (game.players || [])
    .filter(p => p.steam_id && p.role === role)
    .map(p => { if (!names.has(p.steam_id)) names.set(p.steam_id, p.name); return p.steam_id; }));
  return [...groups].map(([steamId, rows]) => {
    const row = { steam_id: steamId, name: names.get(steamId) || '', ...record(rows) };
    row.delta = row.winRate !== null && overall !== null ? row.winRate - overall : null;
    return row;
  }).sort((a, b) => b.total - a.total || (b.winRate ?? 0) - (a.winRate ?? 0));
}

export const teammates = games => people(games, 'ally');
export const opponents = games => people(games, 'opponent');

/**
 * "games": most played first; "best": highest win rate; "tough": lowest win rate
 * (who beats you). Rankings by rate skip people with fewer than three decided games.
 */
export function sortPeople(rows, by = 'games', min = 3) {
  if (by === 'games') return rows;
  const sign = by === 'tough' ? 1 : -1;
  return rows.filter(row => decided(row) >= min)
    .sort((a, b) => sign * (a.winRate - b.winRate) || b.total - a.total);
}

/** The teammate you win with clearly more often than usual, if any. */
export function bestDuo(rows) {
  const best = rows.filter(row => decided(row) >= MIN_GAMES && row.delta !== null)
    .sort((a, b) => b.delta - a.delta || b.total - a.total)[0];
  return best && best.delta >= 0.08 ? best : null;
}

/** Best and worst of maps or modes with enough decided games, when they differ enough. */
export function bestWorst(rows, gap = 0.15) {
  const ranked = rows.filter(row => decided(row) >= MIN_GAMES)
    .sort((a, b) => b.winRate - a.winRate || b.total - a.total);
  if (ranked.length < 2) return null;
  const best = ranked[0], worst = ranked.at(-1);
  return best.winRate - worst.winRate >= gap ? { best, worst } : null;
}

/** Up to four facts worth reading first; each needs enough games behind it. */
export function casualFacts(games) {
  const overall = record(games).winRate;
  if (overall === null) return [];
  const facts = [];
  const duo = bestDuo(teammates(games));
  if (duo) facts.push({ kind: 'duo', tone: 'win', person: duo, overall });
  const nemesis = opponents(games).filter(row => decided(row) >= MIN_GAMES && row.winRate < 0.5 && overall - row.winRate >= 0.08)
    .sort((a, b) => a.winRate - b.winRate || b.losses - a.losses)[0];
  if (nemesis) facts.push({ kind: 'nemesis', tone: 'loss', person: nemesis });
  const maps = bestWorst(byMap(games));
  if (maps) facts.push({ kind: 'maps', tone: 'neutral', ...maps });
  const modes = bestWorst(byMode(games).filter(row => row.mode !== 'other'), 0.1);
  if (modes) facts.push({ kind: 'modes', tone: 'neutral', ...modes });
  return facts;
}

/** Evenings: games without a long break between them, newest first, with their score. */
export function groupEvenings(games) {
  const sessions = [];
  let current = null;
  for (const game of games) {
    const at = gameDate(game)?.getTime() ?? null;
    if (!current || at === null || current.startAt === null || current.startAt - at > SESSION_GAP_MS) {
      current = { games: [], startAt: at, endAt: at, wins: 0, losses: 0, restarts: 0 };
      sessions.push(current);
    }
    current.games.push(game);
    if (at !== null) current.startAt = at;
    if (game.result === 'win') current.wins++;
    else if (game.result === 'loss') current.losses++;
    else if (isRestart(game)) current.restarts++;
  }
  return sessions;
}
