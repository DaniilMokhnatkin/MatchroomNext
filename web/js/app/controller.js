// Application state and every action that talks to the local API.
// Views read the store and call these functions; they never fetch directly.
import { createStore } from '../lib/store.js';
import { api } from '../lib/api.js';
import { t, setLanguage, getLanguage, duration } from '../lib/i18n.js';
import { sortMatches, boardKey, pair, validSteamId, isDeveloper } from '../domain/matches.js';
import { VIEWS, routeHash } from '../lib/router.js';
import { stableBody } from '../domain/sync.js';
import { motionEnabled, setMotion } from '../lib/motion.js';

const POLL_MS = 1500;
// The server sends the archive whenever its revision moves; the full answer is only a safety net.
const FULL_SYNC_MS = 10 * 60 * 1000;
const BOARD_TTL_MS = 60000;

export const store = createStore({
  boot: {},
  route: { view: 'overview', id: null },
  app: {},
  matches: [],
  revision: null,
  loaded: false,
  connection: 'ok',
  profiles: {},
  boards: {},
  busy: {},
  ownerBoard: null,
  encounters: {},
  radar: { status: 'checking', enabled: true, players: [], top: [], events: [] },
  lobbies: { status: 'checking', lobbies: [], favorites: [] },
  matchesUi: { query: '', season: '', result: '', opponent: '', map: '', commander: '', tier: '', period: '', moreFilters: false, limit: 80, tab: 'summary', noteEdit: null, noteDraft: '', shot: null },
  overviewUi: { season: null },
  radarUi: { tier: '', query: '', limit: 60, refreshing: false },
  casual: { revision: null, games: [], loaded: false },
  update: { available: false, version: '', busy: false, error: '' },
  dossiers: {},
  replays: {},
  // Frames Forts recorded into ranked replays, by match id: { list, loading }.
  shots: {},
  replayChartUi: {},
  dossierUi: { scope: 'auto', limit: 40, noteEdit: null, noteDraft: '' },
  liveUi: { allRows: false, arcade: false, arcadeGame: 'artillery' },
  mapMeta: {},
  casualUi: { mode: '', days: 0, player: '', map: '', query: '', restarts: false, mateSort: 'games', rivalSort: 'games', mapsAll: false, limit: 40 },
  lobbyUi: { tab: 'recruiting', query: '', noPassword: false, favoritesOnly: false, knownOnly: false, mode: '', sort: 'new', busy: false, expanded: {} },
  ui: { dialog: null, menu: false, toasts: [], dragging: false, palette: { query: '', index: 0 }, importing: 0, accountInput: '', accountError: '' },
  settings: null,
});

let lastFullSync = 0;
let lastStateBody = '';
let lastStableBody = '';
let lastAppliedAt = 0;
// Time-based labels catch up at least every QUIET_REFRESH_MS (see domain/sync.js).
const QUIET_REFRESH_MS = 10000;
const HIDDEN_POLL_MS = 8000;
let polling = false;
let welcomed = false;
let lobbyNoticeSeen = null;
let notificationSeen = null;
let toastSeq = 0;
let ownerRequest = 0;
let casualLoading = false;
let liveSeen = null;

/* ---------- Selectors ---------- */

export const ownerId = (state = store.get()) => state.app.owner_steam_id || '';
export const nameOf = (id, state = store.get()) => (id && state.profiles[id]?.name) || '';
export function liveNameOf(state, live, id) {
  if (!id) return '';
  const own = id === (live.self_id || ownerId(state));
  const intel = live.intel;
  const names = [intel?.steam_names?.[id], nameOf(id, state),
    own ? live.self_name : live.opponent?.name,
    own ? intel?.self?.name : intel?.opponent?.name, intel?.names?.[id]];
  return names.find(name => typeof name === 'string' && name.trim()
    && !/^(?:\[unknown\]|\d{17})$/i.test(name.trim()))?.trim() || '';
}
export const isDemo = (state = store.get()) => !!state.app.demo;

export function selectedMatch(state = store.get()) {
  const { matches, route } = state;
  return matches.find(m => m.match_id === route.id) || matches[0] || null;
}

export function playerName(player, state = store.get()) {
  return nameOf(player?.steam_id, state) || player?.name || t('player');
}

/** The service validates the owner snapshot against its match observations. */
export function ownerRating(state = store.get()) {
  const id = ownerId(state);
  const board = state.ownerBoard?.leaderboard;
  const row = board?.players?.[id];
  const snapshot = state.app.owner_last_rating;
  const rating = snapshot || (state.app.demo ? row : null);
  const checkedAt = rating?.observed_at ? new Date(rating.observed_at * 1000)
    : rating && board?.checked_at ? new Date(board.checked_at) : null;
  const fresh = !!state.app.demo || !!(checkedAt && state.app.game_activity?.game_running
    && Date.now() - checkedAt >= 0 && Date.now() - checkedAt <= 120_000);
  return { rank: rating?.rank ?? null, score: rating?.score ?? null, checkedAt, fresh };
}

/* ---------- Toasts and dialogs ---------- */

export function toast(text, { tone = 'info', action = null, timeout = 5000 } = {}) {
  if (!text) return;
  const id = ++toastSeq;
  store.merge('ui', ui => ({ toasts: [...ui.toasts.slice(-3), { id, text, tone, action }] }));
  if (timeout) setTimeout(() => dismissToast(id), timeout);
}

/**
 * Open a replay in Forts. `target` is { matchId } or { key }; Next looks the file up
 * itself. When Forts is already open the toast offers to restart it into the replay.
 */
export async function watchReplay(target, restart = false) {
  try {
    const result = await api('/api/replay/watch', { match_id: target.matchId, key: target.key, restart }, { timeout: 30000 });
    toast(t('replayStarting', { file: result.file }), { tone: 'success', timeout: 8000 });
  } catch (error) {
    if (error?.status === 409) {
      toast(t('replayFortsOpen'), { tone: 'accent', timeout: 15000,
        action: { label: t('restartForts'), run: () => watchReplay(target, true) } });
      return;
    }
    failure(error, 'requestFailed');
  }
}

export function dismissToast(id) {
  store.merge('ui', ui => ({ toasts: ui.toasts.filter(item => item.id !== id) }));
}

export function openDialog(name, extra = {}) {
  store.merge('ui', { dialog: name, menu: false, ...extra });
}

export function closeDialog() {
  store.merge('ui', { dialog: null });
}

export function toggleMenu(open = !store.get().ui.menu) {
  store.merge('ui', { menu: open });
  if (open) loadAccountProfiles();
}

function failure(error, fallbackKey = 'requestFailed') {
  toast(error?.message || t(fallbackKey), { tone: 'error' });
}

/* ---------- State sync ---------- */

export function applyState(next) {
  const before = store.get();
  const oldOwner = ownerId(before);
  const oldSeason = before.app.active_season;
  const oldFirst = before.matches[0]?.match_id;
  const { matches, ranked_radar: radar, lobbies, ranked_radar_digest: radarDigest, lobbies_digest: lobbiesDigest, ...app } = next;
  const patch = { app: { ...before.app, ...app }, revision: next.revision ?? before.revision, loaded: true, connection: 'ok' };
  // A part the server left out is unchanged: keep it and its digest.
  if (radar && radarDigest) patch.radarDigest = radarDigest;
  if (lobbies && lobbiesDigest) patch.lobbiesDigest = lobbiesDigest;

  if (next.language && next.language !== getLanguage()) setLanguage(next.language);

  let newMatch = null;
  // The same revision means the same archive: keep the sorted array, and with it every
  // cache keyed on it (a full answer now and then must not make every view start over).
  if (matches && !(next.revision && next.revision === before.revision && before.matches.length === matches.length)) {
    patch.matches = sortMatches(matches);
    // Encounter results are keyed by the archive revision, so they stay valid until the archive changes.
    const first = patch.matches[0]?.match_id;
    if (oldFirst && first && first !== oldFirst) newMatch = first;
  }
  if (radar) patch.radar = radar;
  const phase = app.live_match?.phase;
  // Only a real change seen by this window counts, not the first state after start.
  const matched = before.loaded && phase === 'select' && before.app.live_match?.phase !== 'select' && app.live_match?.ranked;
  if (lobbies) {
    patch.lobbies = lobbies;
    announceLobbies(lobbies);
  }
  if (app.notifications) followNotification(app.notifications.open);
  store.set(patch);
  if (newMatch) {
    toast(t('newMatch'), { tone: 'accent', timeout: 12000, action: { label: t('open'), href: '#/matches/' + encodeURIComponent(newMatch) } });
  }

  const state = store.get();
  if (matched) openLiveOnMatch(state);
  followLive(state);
  // Faces of the players searching for ranked are shown in the top bar.
  const queue = state.app.ranked_queue?.players;
  if (queue?.length) loadProfiles(queue.slice(0, 3).map(player => player.steam_id));
  if (app.casual_status && app.casual_status.revision !== state.casual.revision) loadCasual();
  if (oldOwner !== ownerId(state) || oldSeason !== state.app.active_season) {
    store.set({ ownerBoard: null });
    loadOwner();
  }
  if (!welcomed && !state.app.onboarding_complete && !state.app.demo) {
    welcomed = true;
    openDialog('welcome');
  }
  if (state.route.view === 'matches') loadMatchSteam();
}

/* ---------- Live match and lobby games ---------- */

let lastInputAt = 0;
/** Called on every click, key press and scroll: the app does not take the screen while you use it. */
export function noteUserInput() { lastInputAt = Date.now(); }
const INPUT_QUIET_MS = 20000;

/**
 * An opponent was found. While you are in Forts the app sits untouched, so the
 * match screen opens by itself; if you are reading something, a toast offers it.
 */
function openLiveOnMatch(state) {
  if (state.route.view === 'live' || state.ui.dialog || Date.now() - lastInputAt < INPUT_QUIET_MS) return;
  const back = location.hash || '#/overview';
  location.hash = '#/live';
  liveSeen = state.app.live_match?.opponent?.steam_id || null;
  const dev = isDeveloper(state.app.live_match?.opponent?.steam_id);
  toast(t(dev ? 'liveOpenedDevToast' : 'liveOpenedToast'), { tone: 'accent', timeout: 12000, action: { label: t('goBack'), href: back } });
}

function followLive(state) {
  const live = state.app.live_match;
  // The games close with the search; the next search offers them again (a round left halfway waits on pause).
  if (state.liveUi.arcade && !(live?.phase === 'queue' && !live.opponent)) store.merge('liveUi', { arcade: false });
  const id = live?.opponent?.steam_id || null;
  if (id && ['select', 'loading', 'playing'].includes(live.phase)) loadProfiles([id, live.self_id].filter(Boolean));
  if (!id || id === liveSeen) {
    if (!id && live?.phase !== 'select' && live?.phase !== 'loading' && live?.phase !== 'playing') liveSeen = null;
    return;
  }
  liveSeen = id;
  if (state.route.view !== 'live') {
    const name = liveNameOf(state, live, id) || t('liveNameUnavailable');
    toast(t(isDeveloper(id) ? 'liveFoundDevToast' : 'liveFoundToast', { name }), { tone: 'accent', timeout: 15000, action: { label: t('open'), href: '#/live' } });
  }
}

export async function loadCasual() {
  if (casualLoading) return;
  casualLoading = true;
  try {
    const since = store.get().casual.revision;
    const value = await api('/api/casual' + (since ? '?since=' + encodeURIComponent(since) : ''));
    store.set({ casual: { revision: value.revision, games: value.games ?? store.get().casual.games, status: value.status, loaded: true } });
  } catch {
    // The next state poll retries.
  } finally {
    casualLoading = false;
  }
}

/* ---------- Player dossiers and replay analysis ---------- */

/** Commanders picked (and won with) on one map across the analysed duels. */
export async function loadMapMeta(map) {
  const cached = store.get().mapMeta[map];
  if (!map || (cached && (cached.loading || Date.now() - (cached.at || 0) < 300000))) return;
  store.merge('mapMeta', { [map]: { ...(cached || {}), loading: true } });
  try {
    const data = await api('/api/map-meta?map=' + encodeURIComponent(map));
    store.merge('mapMeta', { [map]: { data, at: Date.now(), loading: false } });
  } catch {
    store.merge('mapMeta', { [map]: { at: Date.now(), loading: false } });
  }
}

export async function loadDossier(id, force = false) {
  const cached = store.get().dossiers[id];
  if (!id || (cached && !force && (cached.loading || Date.now() - (cached.at || 0) < 60000))) return;
  store.merge('dossiers', { [id]: { ...(cached || {}), loading: true } });
  try {
    const data = await api('/api/player?id=' + encodeURIComponent(id));
    store.merge('dossiers', { [id]: { data, at: Date.now(), loading: false } });
    loadProfiles([id, ...(data.board?.opponents || []).map(row => row.steam_id)].slice(0, 12));
  } catch (error) {
    store.merge('dossiers', { [id]: { error: error.message || t('requestFailed'), at: Date.now(), loading: false } });
  }
}

export async function loadReplay(id, force = false) {
  const cached = store.get().replays[id];
  const retryMs = cached?.error === 'pending' ? POLL_MS : 15000;
  if (!id || cached?.loading || (cached && !force && (cached.data || Date.now() - (cached.at || 0) < retryMs))) return;
  store.merge('replays', { [id]: { ...(cached?.error === 'pending' ? cached : {}), loading: true } });
  const query = /^[0-9a-f]{40}$/.test(id) ? 'key=' + id : 'file=' + encodeURIComponent(id);
  try {
    const data = await api('/api/replay-analysis?' + query);
    store.merge('replays', { [id]: { data, at: Date.now(), loading: false } });
    loadProfiles(data.players.map(player => player.steam_id).filter(Boolean));
  } catch (error) {
    store.merge('replays', { [id]: { error: error.status === 404 ? 'pending' : (error.message || t('requestFailed')), at: Date.now(), loading: false } });
  }
}

/** The screenshots of a match's replay: read once by the service, then cached on disk. */
export async function loadShots(matchId) {
  const cached = store.get().shots[matchId];
  if (!matchId || cached?.loading || cached?.list) return;
  store.merge('shots', { [matchId]: { loading: true } });
  try {
    const data = await api('/api/replay-shots?match=' + encodeURIComponent(matchId));
    store.merge('shots', { [matchId]: { list: data.shots || [], loading: false } });
  } catch {
    store.merge('shots', { [matchId]: { list: [], loading: false } });
  }
}

export async function loadReplayPlayerCurves(id) {
  const cached = store.get().replays[id];
  if (!cached?.data || cached.data.player_curves || cached.curvesState) return;
  store.merge('replays', { [id]: { ...cached, curvesState: 'loading' } });
  try {
    const data = await api('/api/replay-analysis?key=' + encodeURIComponent(cached.data.key) + '&series=1',
      undefined, { timeout: 100000 });
    if (store.get().replays[id]?.data !== cached.data) return;
    store.merge('replays', { [id]: { ...cached, data, at: Date.now(), curvesState: 'done' } });
  } catch {
    if (store.get().replays[id]?.data !== cached.data) return;
    store.merge('replays', { [id]: { ...cached, curvesState: 'error' } });
  }
}

export async function setFortsTools(enabled) {
  try {
    const live = await api('/api/live/settings', { fortstools: !!enabled });
    store.merge('app', { live_match: live });
  } catch (error) {
    failure(error);
  }
}

function announceLobbies(lobbies) {
  const seq = lobbies.notification_sequence || 0;
  if (lobbyNoticeSeen === null) { lobbyNoticeSeen = seq; return; }
  if (seq > lobbyNoticeSeen) {
    lobbyNoticeSeen = seq;
    if (lobbies.fresh && lobbies.notify && lobbies.new_names?.length) {
      toast(t('newRoomsNotice', { names: lobbies.new_names.slice(0, 3).join(', ') }), { tone: 'accent' });
    }
  }
}

/** A click on a Windows notification: show its section once. */
function followNotification(open) {
  const seq = open?.seq || 0;
  if (notificationSeen === null) { notificationSeen = seq; return; }
  if (seq <= notificationSeen) return;
  notificationSeen = seq;
  if (VIEWS.includes(open.route)) location.hash = routeHash(open.route);
}

export async function sync(force = false) {
  const state = store.get();
  if (state.connection === 'stopped' || polling) return;
  polling = true;
  try {
    const full = force || Date.now() - lastFullSync > FULL_SYNC_MS || !state.revision;
    // The focus flag keeps Windows notifications away while Next is in front.
    const query = new URLSearchParams({ focus: document.hasFocus() ? '1' : '0' });
    if (!full) query.set('since', state.revision);
    // The radar and lobbies the window already holds: the server sends them again only when changed.
    if (state.radarDigest) query.set('rr', state.radarDigest);
    if (state.lobbiesDigest) query.set('lb', state.lobbiesDigest);
    const response = await api('/api/state?' + query, undefined, { raw: true });
    const body = await response.text();
    if (!response.ok) throw new Error(body);
    // Most polls return exactly the previous answer, or the same answer with fresh
    // timestamps; skip the render then (a few times a second on a weak PC adds up).
    if (body === lastStateBody && store.get().connection === 'ok') return;
    lastStateBody = body;
    const next = JSON.parse(body);
    const stable = stableBody(next);
    if (!force && stable === lastStableBody && store.get().connection === 'ok'
        && Date.now() - lastAppliedAt < QUIET_REFRESH_MS) return;
    lastStableBody = stable;
    lastAppliedAt = Date.now();
    if (next.matches) lastFullSync = Date.now();
    applyState(next);
  } catch {
    if (store.get().connection !== 'stopped') store.set({ connection: 'lost', loaded: true });
  } finally {
    polling = false;
    const current = store.get();
    if (current.connection === 'ok' && current.route.view === 'replay'
        && current.replays[current.route.id]?.error === 'pending') await loadReplay(current.route.id);
  }
}

export function startPolling() {
  const loop = async () => {
    if (store.get().connection === 'stopped') return;
    await sync();
    // A hidden window still polls (the server stops after a few minutes without a client), only slower.
    setTimeout(loop, document.hidden ? HIDDEN_POLL_MS : POLL_MS);
  };
  // The live phase timer counts seconds. Its text is set in place: a render of the whole
  // app every second, for the whole length of a match, cost a weak PC dearly next to Forts.
  setInterval(() => {
    if (document.hidden) return;
    for (const node of document.querySelectorAll('.live-step-time[data-since]')) {
      const text = duration(Math.max(0, Math.round(Date.now() / 1000 - Number(node.dataset.since))));
      if (node.textContent !== text) node.textContent = text;
    }
  }, 1000);
  loop();
  // Coming back from Forts asks for what changed, not for the whole archive again.
  window.addEventListener('focus', () => sync());
  window.addEventListener('blur', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(() => { if (!document.hidden) loadOwner(); }, 60000);
}

/* ---------- Steam data ---------- */

function mergeProfiles(profiles) {
  if (!profiles || !Object.keys(profiles).length) return;
  store.set(state => {
    const next = { ...state.profiles };
    for (const [id, profile] of Object.entries(profiles)) {
      if (profile.status === 'ok' || next[id]?.status !== 'ok') next[id] = profile;
    }
    return { profiles: next };
  });
}

export async function loadMatchSteam(force = false) {
  const state = store.get();
  const match = selectedMatch(state);
  if (!match) return;
  const season = state.app.active_season;
  const ids = (match.players || []).map(p => p.steam_id).filter(Boolean);
  const key = boardKey(match, season);
  if (!ids.length || !season || state.busy[key]) return;
  const cached = state.boards[key];
  if (!force && cached && Date.now() - (cached._received || 0) < BOARD_TTL_MS) return;
  store.merge('busy', { [key]: true });
  try {
    const data = await api('/api/steam?ids=' + ids.join(',') + '&season=' + season + (force ? '&refresh=1' : ''));
    mergeProfiles(data.profiles);
    store.merge('boards', { [key]: { ...data.leaderboard, _received: Date.now() } });
    if (force) toast(t(data.leaderboard?.status === 'ok' ? 'refreshed' : 'refreshFailed'), { tone: data.leaderboard?.status === 'ok' ? 'success' : 'error' });
  } catch (error) {
    store.merge('boards', { [key]: { status: 'error', message: error.message, _received: Date.now() } });
    if (force) failure(error, 'refreshFailed');
  } finally {
    store.merge('busy', { [key]: false });
  }
}

export async function loadOwner(force = false) {
  const state = store.get();
  const id = ownerId(state);
  const season = state.app.active_season;
  if (!id || !season) return;
  const serial = ++ownerRequest;
  store.merge('busy', { owner: true });
  try {
    const data = await api('/api/steam?ids=' + id + '&leader_id=' + id + '&season=' + season + (force ? '&refresh=1' : ''));
    const now = store.get();
    if (serial !== ownerRequest || ownerId(now) !== id || now.app.active_season !== season) return;
    mergeProfiles(data.profiles);
    store.set({ ownerBoard: data });
    if (force) {
      await sync();
      const ok = data.leaderboard?.status === 'ok' && !data.leaderboard.paused && !!data.leaderboard.players?.[id];
      toast(t(ok ? 'ratingRefreshed' : 'refreshFailed'), { tone: ok ? 'success' : 'error' });
    }
  } catch (error) {
    if (serial === ownerRequest && force) failure(error, 'refreshFailed');
  } finally {
    if (serial === ownerRequest) store.merge('busy', { owner: false });
  }
}

export async function retryProfile(id) {
  try {
    const data = await api('/api/profile?id=' + id + '&retry=1');
    mergeProfiles({ [id]: data.profiles?.[id] || { status: 'unavailable' } });
  } catch (error) {
    failure(error, 'refreshFailed');
  }
}

const profileRetryAt = new Map();

/** Fetch missing profiles on demand and allow a later retry after a temporary failure. */
export async function loadProfiles(ids) {
  const state = store.get();
  const now = Date.now();
  const missing = [...new Set(ids)].filter(id => id && state.profiles[id]?.status !== 'ok'
    && now >= (profileRetryAt.get(id) || 0)).slice(0, 24);
  missing.forEach(id => profileRetryAt.set(id, Infinity));
  for (let start = 0; start < missing.length; start += 4) {
    const batch = missing.slice(start, start + 4);
    const found = {};
    await Promise.all(batch.map(async id => {
      try {
        const data = await api('/api/profile?id=' + id);
        if (data.profiles?.[id]) found[id] = data.profiles[id];
      } catch { /* a missing avatar is not worth a toast */ }
      if (found[id]?.status === 'ok') profileRetryAt.delete(id);
      else {
        // Ask again by itself: the window no longer re-renders on every poll to trigger it.
        const delay = 1000 * (found[id]?.retry_in || 120);
        profileRetryAt.set(id, Date.now() + delay);
        setTimeout(() => loadProfiles([id]), delay + 50);
      }
    }));
    mergeProfiles(found);
  }
}

function loadAccountProfiles() {
  loadProfiles(store.get().app.accounts || []);
}

export async function loadEncounters(match) {
  const state = store.get();
  const [left, right] = pair(match, ownerId(state));
  if (!left?.steam_id || !right?.steam_id) return;
  const key = [left.steam_id, right.steam_id, match.match_id, state.revision].join(':');
  if (state.encounters[key]) return;
  store.merge('encounters', { [key]: { status: 'loading' } });
  try {
    const data = await api('/api/encounters?own=' + left.steam_id + '&opponent=' + right.steam_id + '&exclude=' + encodeURIComponent(match.match_id));
    store.merge('encounters', { [key]: { status: 'ok', ...data } });
  } catch {
    store.merge('encounters', { [key]: { status: 'error' } });
  }
}

export function encountersKey(match, state = store.get()) {
  const [left, right] = pair(match, ownerId(state));
  if (!left?.steam_id || !right?.steam_id) return null;
  return [left.steam_id, right.steam_id, match.match_id, state.revision].join(':');
}

/* ---------- Settings, account, language ---------- */

export async function setRemoteLanguage(language) {
  try {
    applyState(await api('/api/language', { language }));
  } catch (error) {
    failure(error);
  }
}

/** Every archive filter off. */
export const CLEAR_FILTERS = Object.freeze({ query: '', season: '', result: '', opponent: '', map: '', commander: '', tier: '', period: '' });

/** Save your note about a player (an empty note removes it). */
export async function savePlayerNote(steamId, note) {
  try {
    const result = await api('/api/player-note', { steam_id: steamId, note });
    const notes = { ...(store.get().app.player_notes || {}) };
    if (result.note) notes[steamId] = result.note;
    else delete notes[steamId];
    store.merge('app', { player_notes: notes });
    store.merge('dossierUi', { noteEdit: null });
    toast(t(result.note ? 'noteSaved' : 'noteRemoved'), { tone: 'success' });
    sync(true);
    return true;
  } catch (error) {
    failure(error);
    return false;
  }
}

/** Save the note for an archived match (an empty note removes it). */
export async function saveNote(matchId, note) {
  try {
    const result = await api('/api/match-note', { match_id: matchId, note });
    // Show it at once; the next state sync brings the same note from the archive.
    store.set({ matches: store.get().matches.map(match => match.match_id !== matchId ? match
      : result.note ? { ...match, note: result.note } : (({ note: _, ...rest }) => rest)(match)) });
    store.merge('matchesUi', { noteEdit: null });
    toast(t(result.note ? 'noteSaved' : 'noteRemoved'), { tone: 'success' });
    sync(true);
    return true;
  } catch (error) {
    failure(error);
    return false;
  }
}

export async function toggleWatch() {
  const watch = store.get().app.watch || { enabled: false, folders: [] };
  try {
    applyState(await api('/api/watch', { enabled: !watch.enabled, folders: watch.folders || [] }));
  } catch (error) {
    failure(error);
  }
}

export async function chooseAccount(mode, id = '') {
  if (mode === 'manual' && (!id || !validSteamId(id))) throw new Error(t('invalidId'));
  applyState(await api('/api/account', { mode, steam_id: id }));
  store.merge('ui', { menu: false });
  toast(t('accountChanged'), { tone: 'success' });
}

export async function hideAccount(id, hidden = true) {
  try {
    applyState(await api('/api/account/hide', { steam_id: id, hidden }));
    toast(t(hidden ? 'accountHidden' : 'accountRestored'), { tone: 'success' });
  } catch (error) {
    failure(error);
  }
}

export function openSettings() {
  const state = store.get();
  store.set({
    settings: {
      watchEnabled: !!state.app.watch?.enabled,
      folders: (state.app.watch?.folders || []).join('\n'),
      myId: ownerId(state),
      radarEnabled: state.radar.enabled !== false,
      windowsNotifications: !!state.app.notifications?.enabled,
      fortsTools: state.app.live_match?.fortstools?.enabled !== false,
      motion: motionEnabled(),
      autostart: !!state.app.autostart_enabled,
      error: '',
      saving: false,
    },
  });
  openDialog('settings');
}

export async function saveSettings() {
  const draft = store.get().settings;
  if (!draft) return;
  const id = draft.myId.trim();
  const folders = draft.folders.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  store.merge('settings', { saving: true, error: '' });
  let partial = false;
  try {
    if (!validSteamId(id)) throw new Error(t('invalidId'));
    await api('/api/watch', { enabled: draft.watchEnabled, folders });
    partial = true;
    await api('/api/owner', { steam_id: id });
    await api('/api/radar', { enabled: draft.radarEnabled, notify: !!draft.windowsNotifications });
    if (store.get().app.live_match) await api('/api/live/settings', { fortstools: draft.fortsTools !== false });
    setMotion(draft.motion !== false);
    if (store.get().app.autostart_available && draft.autostart !== !!store.get().app.autostart_enabled) {
      await api('/api/autostart', { enabled: !!draft.autostart });
    }
    await sync(true);
    closeDialog();
    toast(t('saved'), { tone: 'success' });
  } catch (error) {
    store.merge('settings', { error: (error.message || t('requestFailed')) + (partial ? ' ' + t('saveFailed') : '') });
  } finally {
    store.merge('settings', { saving: false });
  }
}

export async function completeOnboarding(openSettingsAfter = false) {
  try {
    if (!isDemo()) applyState(await api('/api/onboarding', { complete: true }));
    closeDialog();
    if (openSettingsAfter) openSettings();
  } catch (error) {
    failure(error);
  }
}

export async function quit() {
  try {
    await api('/api/stop', {});
  } catch { /* the server may close the connection while stopping */ }
  closeDialog();
  store.set({ connection: 'stopped' });
}

export async function toggleDemoEmpty() {
  try {
    applyState(await api('/api/demo-scenario', { empty: !store.get().app.demo_empty }));
  } catch (error) {
    failure(error);
  }
}

/* ---------- Replays ---------- */

export function addFiles(fileList, router) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (isDemo()) { toast(t('demoUnsupported'), { tone: 'info' }); return; }
  store.merge('ui', ui => ({ importing: ui.importing + files.length }));
  (async () => {
    let last = null;
    for (const file of files) {
      try {
        if (!file.name.toLowerCase().endsWith('.fwr')) throw new Error(t('needFwr'));
        const response = await fetch('/api/analyze?name=' + encodeURIComponent(file.name), {
          method: 'POST',
          headers: { 'X-Forts-Token': store.get().boot.token, 'Content-Type': 'application/octet-stream' },
          body: file,
          signal: AbortSignal.timeout(60000),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || t('importFailed'));
        last = result.match_id;
        toast(t('importDone', { name: file.name }), { tone: 'success' });
      } catch (error) {
        toast(file.name + ': ' + error.message, { tone: 'error' });
      } finally {
        store.merge('ui', ui => ({ importing: Math.max(0, ui.importing - 1) }));
      }
    }
    if (last) {
      await sync(true);
      store.merge('matchesUi', CLEAR_FILTERS);
      router?.go('matches', last);
    }
  })();
}

/* ---------- Radar ---------- */

export async function setRadarEnabled(enabled) {
  const before = store.get().radar;
  store.set({ radar: { ...before, enabled, status: enabled ? 'checking' : 'disabled' } });
  try {
    applyState(await api('/api/radar', { enabled, notify: !!before.notify }));
  } catch (error) {
    store.set({ radar: before });
    failure(error);
  }
}

/** Windows notifications about strong players (the same switch as in the settings). */
export async function setRadarNotify(notify) {
  const before = store.get().radar;
  store.set({ radar: { ...before, notify } });
  try {
    applyState(await api('/api/radar', { enabled: before.enabled !== false, notify }));
    toast(t(notify ? 'radarNotifyOn' : 'radarNotifyOff'), { tone: 'success' });
  } catch (error) {
    store.set({ radar: before });
    failure(error);
  }
}

export async function refreshRadar() {
  if (store.get().radarUi.refreshing) return;
  store.merge('radarUi', { refreshing: true });
  try {
    const previous = Number(store.get().radar.attempted_at ?? store.get().radar.checked_at) || 0;
    let radar = await api('/api/radar?refresh=1');
    store.set({ radar });
    if (!['disabled', 'paused'].includes(radar.status)) {
      const deadline = Date.now() + 60000;
      const completed = () => (Number(radar.attempted_at ?? radar.checked_at) || 0) > previous;
      while (!completed() && Date.now() < deadline && store.get().connection !== 'stopped') {
        await new Promise(resolve => setTimeout(resolve, 1000));
        radar = await api('/api/radar');
        store.set({ radar });
        if (['disabled', 'paused'].includes(radar.status)) break;
      }
      if (!['disabled', 'paused'].includes(radar.status)) {
        const ok = completed() && radar.status === 'ok';
        const partial = completed() && radar.status === 'partial' && Number(radar.checked_at) > previous;
        toast(t(ok ? 'refreshed' : partial ? 'radarPartial' : 'refreshFailed'),
          { tone: ok ? 'success' : partial ? 'info' : 'error' });
      }
    }
  } catch (error) {
    failure(error, 'refreshFailed');
  } finally {
    store.merge('radarUi', { refreshing: false });
  }
}

/* ---------- Lobbies ---------- */

async function lobbyCall(path, body, { busy = false } = {}) {
  if (busy) store.merge('lobbyUi', { busy: true });
  try {
    const lobbies = await api(path, body);
    store.set({ lobbies });
    return lobbies;
  } catch (error) {
    failure(error);
    return null;
  } finally {
    if (busy) store.merge('lobbyUi', { busy: false });
  }
}

export function refreshLobbies() {
  const { lobbies, lobbyUi } = store.get();
  if (lobbyUi.busy || lobbies.busy) return;
  lobbyCall('/api/lobbies/refresh', { once: !lobbies.game_running }, { busy: true });
}

export async function joinLobby(id) {
  if (isDemo()) { toast(t('demoUnsupported')); return; }
  store.merge('lobbyUi', { busy: true });
  try {
    await api('/api/lobbies/join', { id });
    toast(t('joinSent'), { tone: 'success' });
  } catch (error) {
    failure(error);
  } finally {
    store.merge('lobbyUi', { busy: false });
  }
}

export async function restartGame() {
  if (isDemo()) { toast(t('demoUnsupported')); return; }
  store.merge('lobbyUi', { restarting: true, confirmRestart: false });
  try {
    await api('/api/lobbies/restart-game', {});
    toast(t('gameStarting'), { tone: 'success' });
  } catch (error) {
    failure(error);
  } finally {
    store.merge('lobbyUi', { restarting: false });
  }
}

export const forgetLastLobby = () => lobbyCall('/api/lobbies/settings', { forget_last: true });
export const toggleFavorite = id => lobbyCall('/api/lobbies/settings', { favorite: id });

/** Star a room's host: their rooms come first, and a new one can be announced. */
export async function toggleFavoriteHost(id, name, starred) {
  const result = await lobbyCall('/api/lobbies/settings', { favorite_host: id });
  if (result) toast(t(starred ? 'hostStarred' : 'hostUnstarred', { name: name || t('player') }), { tone: 'success' });
}
export const setLobbyNotify = value => lobbyCall('/api/lobbies/settings', { notify: value });
export const lobbyScenario = mode => lobbyCall('/api/lobbies/demo', { mode });

export async function testSound() {
  if (isDemo()) { toast(t('demoUnsupported')); return; }
  try { await api('/api/lobbies/sound', {}); } catch (error) { failure(error); }
}

export async function testNotification() {
  store.merge('settings', { testing: true });
  try {
    const notifications = await api('/api/notifications/test', {});
    store.merge('app', { notifications });
    toast(t('notificationSent'), { tone: 'success' });
  } catch (error) {
    failure(error);
  } finally {
    store.merge('settings', { testing: false });
  }
}

export async function exportLobbies() {
  try {
    const snapshot = await api('/api/lobbies/export');
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'matchroom-next-lobbies-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (error) {
    failure(error);
  }
}

export async function copyText(value, message) {
  try {
    await navigator.clipboard.writeText(value);
    toast(message, { tone: 'success' });
  } catch {
    toast(value);
  }
}

/* ---------- App window ---------- */

/** Remember the window size and position so the next launch restores it. */
export function trackWindow() {
  let last = '';
  const report = keepalive => {
    const rect = {
      x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight,
      maximized: window.outerWidth >= screen.availWidth && window.outerHeight >= screen.availHeight,
    };
    const value = JSON.stringify(rect);
    if (value === last || store.get().connection === 'stopped') return;
    last = value;
    api('/api/window', rect, { keepalive }).catch(() => {});
  };
  let timer = null;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => report(false), 800); });
  window.addEventListener('pagehide', () => report(true));
  setInterval(() => report(false), 5000);
}

export async function checkUpdate() {
  store.merge('settings', { updateBusy: true, updateMessage: '', updateAvailable: false });
  try {
    const result = await api('/api/update');
    store.merge('update', { available: !!result.available, version: result.version || '', error: '' });
    store.merge('settings', { updateAvailable: result.available, updateMessage: result.available ? t('updateAvailable') + ' ' + result.version : t('updateCurrent') });
  } catch { store.merge('settings', { updateMessage: t('updateCheckFailed') }); }
  finally { store.merge('settings', { updateBusy: false }); }
}
export async function installUpdate() {
  store.merge('settings', { updateBusy: true, updateMessage: t('updateDownloading') });
  store.merge('update', { busy: true, error: '' });
  try {
    // The service downloads, verifies the SHA-256, swaps the EXE and restarts Next.
    await api('/api/update', {}, { timeout: 180000 });
  } catch (error) {
    if (error?.status === 409) {
      // An earlier attempt is still downloading on a slow line; it restarts Next when done.
      store.merge('settings', { updateMessage: error.message || t('updateDownloading') });
      return;
    }
    store.merge('settings', { updateBusy: false, updateMessage: t('updateInstallFailed') });
    store.merge('update', { busy: false, error: t('updateInstallFailed') });
  }
}

const UPDATE_EVERY_MS = 6 * 3600 * 1000;
// "Later" hides the offer until Next starts again.
let dismissedVersion = '';

/** Quiet background check: on start, then every few hours; failures stay silent. */
export function startUpdateChecks() {
  const run = async () => {
    const state = store.get();
    if (state.app.demo || !state.app.update_install_available || state.update.busy) return;
    try {
      const result = await api('/api/update');
      store.merge('update', { available: !!result.available && result.version !== dismissedVersion, version: result.version || '' });
    } catch { /* offline or GitHub limits: try again later */ }
  };
  setTimeout(run, 15000);
  setInterval(run, UPDATE_EVERY_MS);
}

export function dismissUpdate() {
  dismissedVersion = store.get().update.version;
  store.merge('update', { available: false });
}
