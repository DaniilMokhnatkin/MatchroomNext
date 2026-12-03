// Ranked radar: who among strong players shows confirmed activity, and what it means for you.
import { h, lazy, s } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { routeHash } from '../lib/router.js';
import { t, number, signed, percent, time, ago, dayLabel, getLanguage } from '../lib/i18n.js';
import { store, ownerId, refreshRadar, setRadarEnabled, setRadarNotify, loadProfiles } from '../app/controller.js';
import { panel, chip, segmented, searchField, button, emptyState, hint, avatar } from '../ui/components.js';
import { opponentStats, isDeveloper } from '../domain/matches.js';
import { matchFeed, hourWindows, pointsToPlace } from '../domain/radar.js';
import { toolbar, devBadge, dossierLink } from './common.js';

const TIERS = ['', 'fpl', 'top20', 'top80', 'current'];
const EVIDENCE_ORDER = { queue: 0, recent: 1, match: 2, playing: 3, unknown: 4 };
const EVIDENCE_TONE = { queue: 'loss', recent: 'accent', match: 'info', playing: 'win', unknown: 'neutral' };
const TIER_TONE = { fpl: 'loss', top20: 'accent', top80: 'neutral', current: 'info', watched: 'neutral' };

const clock = value => value ? time(new Date(value * 1000)) : '—';
const since = value => value ? ago(new Date(value * 1000)) : '—';

/** "12 min ago", "today 12:20", "yesterday 09:32" or "5 days ago". */
function lastSeen(value, now = Date.now()) {
  const date = new Date(value * 1000);
  if (now - date.getTime() < 3600000) return ago(date, now);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (date >= today) return t('todayAt', { time: time(date) });
  if (date >= today.getTime() - 86400000) return t('yesterdayAt', { time: time(date) });
  return t('daysAgo', { count: Math.max(2, Math.round((today.getTime() - date.getTime()) / 86400000) + 1) });
}
const hourText = hour => String(hour).padStart(2, '0') + ':00';

function isPaused(radar) { return ['paused', 'disabled'].includes(radar.status); }

export function tierText(tier) {
  return t({ fpl: 'tierFpl', top20: 'tierTop20', top80: 'tierTop80', current: 'tierCurrent' }[tier] || 'tierWatched');
}

export function radarTopPlayers(radar) {
  if (isPaused(radar)) return [];
  const roster = new Map((radar.players || []).map(player => [player.steam_id, player]));
  return (radar.top || []).map(row => ({ ...roster.get(row.steam_id), ...row }));
}

function evidenceText(evidence) {
  return t({ queue: 'evidenceQueue', recent: 'evidenceRecent', match: 'evidenceMatch', playing: 'evidencePlaying' }[evidence] || 'evidenceUnknown');
}

/** Headline used by the radar page and the overview "live" panel. */
export function radarHeadline(state) {
  const radar = state.radar;
  const paused = isPaused(radar);
  const level = paused ? 'unknown' : radar.level || 'unknown';
  const active = (radar.players || []).filter(p => p.steam_id !== ownerId(state) && p.evidence === level && level !== 'unknown');
  let title, hintText;
  if (radar.status === 'disabled') { title = t('radarDisabled'); hintText = t('radarDisabledHint'); }
  else if (radar.status === 'paused') { title = t('radarPaused'); hintText = t('radarPausedHint'); }
  else if (radar.status === 'checking' && level === 'unknown') { title = t('radarChecking'); hintText = t('radarCheckingHint'); }
  else if (['partial', 'unavailable'].includes(radar.status) && level === 'unknown') {
    title = t(radar.status === 'partial' ? 'radarPartial' : 'steamUnavailable');
    hintText = t('radarDataMissing');
  }
  else {
    title = t({ queue: 'radarQueue', recent: 'radarRecent', match: 'radarMatch', playing: 'radarPlaying', unknown: 'radarQuiet' }[level]);
    hintText = t({ queue: 'radarQueueHint', recent: 'radarRecentHint', match: 'radarMatchHint', playing: 'radarPlayingHint', unknown: 'radarQuietHint' }[level]);
  }
  return {
    title, hint: hintText, level, paused,
    tone: paused ? 'neutral' : EVIDENCE_TONE[level] || 'neutral',
    names: !paused && active.length ? active.slice(0, 4).map(p => p.name || p.steam_id).join(', ') : '',
    active,
  };
}

// Your record against everyone in the archive, kept until the archive or owner changes.
let recordMemo = { matches: null, own: null, byId: new Map() };
function recordsAgainst(state) {
  const own = ownerId(state);
  if (recordMemo.matches !== state.matches || recordMemo.own !== own) {
    recordMemo = { matches: state.matches, own, byId: new Map(opponentStats(state.matches, own).filter(row => row.steam_id).map(row => [row.steam_id, row])) };
  }
  return recordMemo.byId;
}

function tierPill(tier) {
  return h('span', { class: 'tier-pill', 'data-tier': tier || 'watched' }, tierText(tier));
}

function recordText(row) {
  return row ? h('span', { class: 'num' }, h('span', { class: 'tone-win' }, number(row.wins)), ' – ', h('span', { class: 'tone-loss' }, number(row.losses))) : h('span', { class: 'dim' }, '—');
}

/** Where a player sits on the scope: a stable angle from their id, closer to the centre the stronger. */
function blipOf(player) {
  // FNV-1a: neighbouring Steam IDs still land far apart.
  let hash = 2166136261;
  for (const char of String(player.steam_id)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const turn = (hash % 10000) / 10000;
  const radius = { fpl: 18, top20: 27, top80: 36, current: 31 }[player.tier] ?? 38;
  const angle = turn * 2 * Math.PI;
  return { x: 50 + radius * Math.sin(angle), y: 50 - radius * Math.cos(angle), turn };
}

/** The status beacon: a sweeping scope; each active player is a blip that lights up as the beam passes. */
function radarScope(level, active, off) {
  return h('div', { class: ['radar-scope', { 'is-off': off }], 'data-level': off ? 'unknown' : level, 'aria-hidden': 'true' },
    s('svg', { viewBox: '0 0 100 100' },
      [16, 30, 44].map(r => s('circle', { class: 'scope-ring', cx: 50, cy: 50, r })),
      s('line', { class: 'scope-cross', x1: 50, y1: 4, x2: 50, y2: 96 }),
      s('line', { class: 'scope-cross', x1: 4, y1: 50, x2: 96, y2: 50 })),
    h('span', { class: 'radar-sweep' }),
    active.slice(0, 10).map(player => {
      const blip = blipOf(player);
      return h('span', { class: 'scope-blip', style: { '--x': blip.x.toFixed(1) + '%', '--y': blip.y.toFixed(1) + '%', '--t': blip.turn.toFixed(3) } });
    }));
}

function playerLink(state, player) {
  return h('span', { class: 'radar-player' },
    h('a', { class: 'link', href: routeHash('player', player.steam_id), title: t('openDossier') }, player.name || player.steam_id),
    devBadge(player.steam_id, { compact: true }));
}

/* ---------- Active now ---------- */

/** "won +7" / "lost −19": the result is the game's own, the change only when it is known. */
export function resultText(change) {
  const won = change.result === 'win';
  const delta = change.delta === null || change.delta === undefined ? '' : signed(change.delta);
  return t(won ? 'recentWon' : 'recentLost', { delta }).trim();
}

function signalLine(player) {
  const change = player.recent_change;
  if (player.evidence === 'recent' && change && (change.result === 'win' || change.result === 'loss')) {
    return [chip(resultText(change), { tone: change.result === 'win' ? 'win' : 'loss', dot: true }),
      h('small', { class: 'muted' }, since(change.detected_at))];
  }
  if (player.evidence === 'match' && player.current_game) {
    return [chip(evidenceText('match'), { tone: EVIDENCE_TONE.match, dot: true, className: 'is-live' }),
      h('small', { class: 'muted' }, t('matchSince', { time: since(player.current_game.started_at) }))];
  }
  return [chip(evidenceText(player.evidence), { tone: EVIDENCE_TONE[player.evidence], dot: true, className: player.evidence === 'recent' ? '' : 'is-live' })];
}

function activeCard(state, player, records) {
  const record = records.get(player.steam_id);
  const name = player.name || player.steam_id;
  return h('a', { class: 'active-card', key: player.steam_id, href: routeHash('player', player.steam_id), 'data-evidence': player.evidence, title: t('openDossier') },
    avatar({ name, src: state.profiles[player.steam_id]?.avatar, size: 'md', dev: isDeveloper(player.steam_id) }),
    h('span', { class: 'active-card-body' },
      h('span', { class: 'active-card-name' }, h('strong', { class: 'ellipsis' }, name), devBadge(player.steam_id, { compact: true })),
      h('span', { class: 'active-card-meta' }, tierPill(player.tier),
        player.rank ? h('span', { class: 'num muted' }, '№' + number(player.rank) + (player.score !== null && player.score !== undefined ? ' · ' + number(player.score) : '')) : null),
      h('span', { class: 'active-card-signal' }, signalLine(player)),
      h('small', { class: 'active-card-record muted' }, record
        ? [t('vsYouRecord') + ' ', recordText(record)]
        : t('neverMet'))));
}

function statusPanel(state, records) {
  const radar = state.radar;
  const head = radarHeadline(state);
  const unavailable = radar.status === 'partial' || radar.status === 'unavailable';
  const own = ownerId(state);
  const active = head.paused ? [] : (radar.players || []).filter(p => p.steam_id !== own && p.evidence && p.evidence !== 'unknown')
    .sort((a, b) => (EVIDENCE_ORDER[a.evidence] ?? 3) - (EVIDENCE_ORDER[b.evidence] ?? 3) || (a.rank || 99999) - (b.rank || 99999));
  if (active.some(p => !state.profiles[p.steam_id])) queueMicrotask(() => loadProfiles(active.slice(0, 12).map(p => p.steam_id)));
  return h('section', { class: 'status-panel panel', 'data-tone': head.tone },
    h('div', { class: 'status-main' },
      radarScope(head.level, active, head.paused),
      h('div', { class: 'status-text', 'aria-live': 'polite' },
        h('h2', null, head.title),
        h('p', null, head.hint)),
      h('dl', { class: 'status-meta' },
        h('div', null, h('dt', { class: 'caps' }, t('watched')), h('dd', { class: 'num' }, number((radar.players || []).length))),
        h('div', null, h('dt', { class: 'caps' }, t('season')), h('dd', { class: 'num' }, radar.season || state.app.active_season || '—')),
        h('div', null, h('dt', { class: 'caps' }, t('checked')), h('dd', { class: 'num' }, clock(radar.checked_at))),
        unavailable ? h('div', null, h('dt', { class: 'caps' }, 'Steam'), h('dd', { class: 'tone-loss' }, t('steamUnavailable'))) : null)),
    active.length ? h('div', { class: 'active-now' },
      h('h3', { class: 'caps' }, t('activeNow'), h('span', { class: 'num muted' }, number(active.length))),
      h('div', { class: 'active-grid' }, active.slice(0, 8).map(player => activeCard(state, player, records)))) : null);
}

/* ---------- Roster ---------- */

function rosterTable(state, players, paused, records) {
  const own = ownerId(state);
  const ui = state.radarUi;
  const visible = players.slice(0, ui.limit);
  if (!players.length) return emptyState({ icon: 'search', title: t('radarNoPlayers'), text: t('radarNoPlayersText') });
  if (visible.some(p => !state.profiles[p.steam_id])) queueMicrotask(() => loadProfiles(visible.slice(0, 24).map(p => p.steam_id)));
  return [
    h('table', { class: 'data-table radar-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('player')),
        h('th', { scope: 'col' }, t('tier')),
        h('th', { scope: 'col', class: 'num-col' }, t('place')),
        h('th', { scope: 'col' }, t('signal')),
        h('th', { scope: 'col', title: t('lastActiveHint') }, t('lastActive')),
        h('th', { scope: 'col', class: 'num-col', title: t('vsYouHint') }, t('vsYou')))),
      h('tbody', null, visible.map(player => {
        const evidence = paused ? 'unknown' : player.evidence || 'unknown';
        const record = records.get(player.steam_id);
        const seen = player.last_active_at ? lastSeen(player.last_active_at) : '';
        // Rebuilt only when something in the row changed, its "N min ago" text included.
        const sig = [player.steam_id, player.name, player.tier, player.rank, player.score, evidence, seen,
          state.profiles[player.steam_id]?.avatar || '', player.steam_id === own, record ? record.wins + ':' + record.losses : '', getLanguage()].join('|');
        return lazy('tr', { key: player.steam_id, sig }, () => h('tr', { 'data-evidence': evidence },
          h('td', null, h('span', { class: 'cell-player' },
            dossierLink(player.steam_id, avatar({ name: player.name || player.steam_id, src: state.profiles[player.steam_id]?.avatar, size: 'sm', dev: isDeveloper(player.steam_id) }), { nested: true }),
            playerLink(state, player), player.steam_id === own ? chip(t('roleYou'), { tone: 'accent' }) : null)),
          h('td', null, tierPill(player.tier)),
          h('td', { class: 'num-col' }, h('span', { class: 'radar-place num' },
            h('span', null, player.rank ? '№ ' + number(player.rank) : '—'),
            player.score !== null && player.score !== undefined ? h('small', { class: 'muted' }, number(player.score)) : null)),
          h('td', null, evidence === 'unknown' ? h('span', { class: 'dim' }, '—') : chip(evidenceText(evidence), { tone: EVIDENCE_TONE[evidence], dot: true, className: evidence === 'recent' ? '' : 'is-live' })),
          h('td', { class: 'muted radar-last' }, player.last_active_at ? lastSeen(player.last_active_at) : h('span', { class: 'dim' }, '—')),
          h('td', { class: 'num-col' }, player.steam_id === own ? h('span', { class: 'dim' }, '—') : recordText(records.get(player.steam_id)))));
      }))),
    players.length > ui.limit ? button({
      label: t('showMore', { count: Math.min(60, players.length - ui.limit) }), variant: 'ghost', size: 'sm', className: 'list-more',
      onClick: () => store.merge('radarUi', { limit: ui.limit + 60 }),
    }) : null,
  ];
}

/* ---------- Match feed ---------- */

function nameLink(byId, id) {
  const name = byId.get(id)?.name || id;
  return h('a', { class: 'link feed-name', href: routeHash('player', id), title: t('openDossier') }, name);
}

function feedItem(byId, item) {
  if (item.kind === 'pair') {
    const { winner, loser } = item;
    return h('li', { class: 'feed-row is-pair', key: 'p:' + winner.steam_id + ':' + winner.detected_at },
      h('time', { class: 'num muted' }, clock(item.at)),
      h('span', { class: 'feed-text' },
        h('span', { class: 'feed-line' }, nameLink(byId, winner.steam_id), h('span', { class: 'muted' }, ' ' + t('feedBeat') + ' '), nameLink(byId, loser.steam_id)),
        h('small', { class: 'muted' }, t('feedProbably'))),
      h('span', { class: 'feed-deltas num' },
        h('span', { class: 'tone-win' }, deltaText(winner.delta)), h('span', { class: 'tone-loss' }, deltaText(loser.delta))));
  }
  const event = item.event;
  // The result is the game's own. A game still on shows no change: its stake is not final.
  // Games read before the stake was understood (no result) say only that they were played.
  const kind = { win: 'win', loss: 'loss', pending: 'pending' }[event.result] || 'played';
  const text = { win: 'feedWon', loss: 'feedLost', pending: 'feedPlaying', played: 'feedDraw' }[kind];
  const tone = { win: 'tone-win', loss: 'tone-loss', pending: 'tone-info', played: 'tone-neutral' }[kind];
  const settled = kind === 'win' || kind === 'loss';
  const moved = settled && event.before_rank && event.rank && event.before_rank !== event.rank;
  return h('li', { class: ['feed-row', { 'is-live': kind === 'pending' }], key: 's:' + event.id },
    h('time', { class: 'num muted' }, clock(item.at)),
    h('span', { class: 'feed-text' },
      h('span', { class: 'feed-line' }, nameLink(byId, event.steam_id), h('span', { class: 'muted' }, ' ' + t(text))),
      moved ? h('small', { class: 'muted num' }, '№' + number(event.before_rank) + ' → №' + number(event.rank)) : null),
    h('span', { class: ['num', 'feed-delta', tone] }, settled ? deltaText(event.delta) : ''));
}

const deltaText = delta => delta === null || delta === undefined ? '' : signed(delta);

function feedPanel(state) {
  const radar = state.radar;
  const byId = new Map((radar.players || []).map(p => [p.steam_id, p]));
  const items = matchFeed(radar.events || []).slice(0, 20);
  const rows = [];
  let day = null;
  for (const item of items) {
    const date = new Date(item.at * 1000);
    if (date.toDateString() !== day) {
      day = date.toDateString();
      rows.push(h('li', { class: 'feed-day caps', key: 'day:' + day }, dayLabel(date)));
    }
    rows.push(feedItem(byId, item));
  }
  return panel({
    title: t('matchFeed'), caption: t('matchFeedCaption'), className: 'feed-panel',
    children: rows.length ? h('ul', { class: 'feed' }, rows) : h('p', { class: 'panel-empty' }, t('radarNoEvents')),
  });
}

/* ---------- Hours ---------- */

function hoursPanel(state) {
  const hours = state.radar.hours || [];
  const windows = hourWindows(hours);
  const max = Math.max(1, ...hours);
  const inWindow = (hour, window) => window && ((hour - window.from + 24) % 24) < ((window.to - window.from + 24) % 24 || 24);
  return panel({
    title: t('strongHours'), caption: t('strongHoursCaption'), className: 'hours-panel',
    children: hours.length === 24 && hours.some(Boolean) ? [
      h('div', { class: 'hour-chart', role: 'img', 'aria-label': windows ? t('hoursBusy', { from: hourText(windows.busy.from), to: hourText(windows.busy.to), share: percent(windows.busy.share) }) : t('strongHours') },
        hours.map((count, hour) => h('span', {
          class: ['hour-bar', { 'is-busy': inWindow(hour, windows?.busy), 'is-quiet': inWindow(hour, windows?.quiet) }], key: hour,
          style: { '--h': String(count / max), '--i': String(hour) }, title: hourText(hour) + ' · ' + t('hourGames', { count }),
        }))),
      h('div', { class: 'hour-axis num muted', 'aria-hidden': 'true' }, [0, 6, 12, 18].map(hour => h('span', { key: hour }, hourText(hour)))),
      windows ? h('p', { class: 'hours-note' },
        h('span', null, icon('flame', 'icon-sm'), t('hoursBusy', { from: hourText(windows.busy.from), to: hourText(windows.busy.to), share: percent(windows.busy.share) })),
        h('span', null, icon('clock', 'icon-sm'), t('hoursQuiet', { from: hourText(windows.quiet.from), to: hourText(windows.quiet.to) })))
        : h('p', { class: 'panel-empty' }, t('hoursFew', { count: hours.reduce((a, b) => a + b, 0) })),
    ] : h('p', { class: 'panel-empty' }, t('hoursEmpty')),
  });
}

/* ---------- Current top ---------- */

function topPanel(state, topPlayers) {
  const radar = state.radar;
  const own = ownerId(state);
  const gap = pointsToPlace(state.app.owner_rank_gap, 20);
  const you = gap ? h('p', { class: 'top-you' }, icon('trophy', 'icon-sm'),
    gap.inside ? t('topYouInside', { rank: gap.rank })
      : gap.points ? t('topYouGap', { rank: gap.rank, points: t('pointsN', { count: gap.points }) }) : t('topYouRank', { rank: gap.rank })) : null;
  return panel({
    title: t('currentTop'),
    caption: radar.top_checked_at ? t('checkedAt', { time: clock(radar.top_checked_at) }) : null,
    className: 'top-panel',
    children: [
      you,
      topPlayers.length ? h('ol', { class: 'top-list' }, topPlayers.map(player => {
        const change = player.rank_change;
        return h('li', { class: ['top-row', { 'is-you': player.steam_id === own }], key: player.steam_id },
          h('span', { class: 'num top-rank' }, player.rank || '—'),
          h('span', { class: 'top-move num' },
            player.new_entry ? h('span', { class: 'top-new' }, t('topNew'))
              : change > 0 ? h('span', { class: 'tone-win', title: t('rankUp', { count: change }) }, '↑' + change)
                : change < 0 ? h('span', { class: 'tone-loss', title: t('rankDown', { count: -change }) }, '↓' + (-change)) : null),
          h('span', { class: 'top-name' }, playerLink(state, player),
            player.evidence && player.evidence !== 'unknown' ? h('span', { class: 'top-live', 'data-evidence': player.evidence, title: evidenceText(player.evidence) }) : null),
          h('span', { class: 'num muted' }, player.score !== null && player.score !== undefined ? number(player.score) : '—'));
      })) : h('p', { class: 'panel-empty' }, t('radarNoTop')),
    ],
  });
}

/* ---------- View ---------- */

export function radarView(state) {
  const radar = state.radar;
  const ui = state.radarUi;
  const paused = isPaused(radar);
  const players = radar.players || [];
  const topPlayers = radarTopPlayers(radar);
  const records = recordsAgainst(state);
  const groups = new Map(TIERS.map(tier => [
    tier, tier === 'current' ? topPlayers : tier ? players.filter(p => p.tier === tier) : players,
  ]));
  const query = ui.query.trim().toLowerCase();
  const filtered = (groups.get(ui.tier) || players)
    .filter(p => !query || (p.name + ' ' + p.steam_id).toLowerCase().includes(query));
  if (ui.tier !== 'current') {
    filtered.sort((a, b) => (EVIDENCE_ORDER[a.evidence] ?? 3) - (EVIDENCE_ORDER[b.evidence] ?? 3) || (a.rank || 99999) - (b.rank || 99999));
  }
  const tiers = TIERS.map(tier => ({ id: tier, label: tier ? tierText(tier) : t('allPlayers'), count: groups.get(tier).length }));
  const notifications = state.app.notifications || {};

  return h('div', { class: 'radar' },
    toolbar(
      [h('span', { class: 'toolbar-note muted' }, t('radarIntro')), hint(t('radarExplanation'), t('howRadarWorks'))],
      [
        h('label', { class: 'radar-switch' },
          h('span', null, t('radarSwitch')),
          h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: radar.enabled !== false, 'aria-label': t('radarSwitch'), onChange: event => setRadarEnabled(event.target.checked) })),
        h('label', { class: ['radar-switch', { 'is-disabled': !notifications.available || radar.enabled === false }], title: notifications.available ? t('notifySwitchHint') : t('notificationsUnavailable') },
          h('span', null, t('notifySwitch')),
          h('input', {
            type: 'checkbox', role: 'switch', class: 'switch', checked: !!radar.notify, 'aria-label': t('notifySwitch'),
            disabled: !notifications.available || radar.enabled === false, onChange: event => setRadarNotify(event.target.checked),
          })),
        hint(t('notifySwitchHint'), t('notifySwitch'), { end: true }),
        button({ label: ui.refreshing ? t('updating') : t('refresh'), icon: 'refresh', busy: ui.refreshing, disabled: radar.enabled === false, onClick: refreshRadar }),
      ]),
    statusPanel(state, records),
    h('div', { class: 'radar-grid' },
      panel({
        title: t('watchedPlayers'), className: 'roster-panel',
        actions: searchField({ value: ui.query, placeholder: t('findPlayer'), onInput: value => store.merge('radarUi', { query: value, limit: 60 }) }),
        children: [
          segmented({ items: tiers, value: ui.tier, label: t('tier'), size: 'sm', onChange: tier => store.merge('radarUi', { tier, limit: 60 }) }),
          ui.tier === 'current' && !topPlayers.length
            ? emptyState({ icon: 'radar', title: t('currentTop'), text: t('radarNoTop') })
            : rosterTable(state, filtered, paused, records),
        ],
      }),
      h('div', { class: 'radar-side' },
        feedPanel(state),
        hoursPanel(state),
        topPanel(state, topPlayers))));
}
