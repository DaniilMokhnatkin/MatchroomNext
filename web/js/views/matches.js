// Matches: archive list on the left, the selected match on the right.
import { h, lazy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, number, signed, percent, dateLong, dateShort, time, dayLabel, getLanguage } from '../lib/i18n.js';
import { mapImageUrl, replayShotUrl } from '../lib/api.js';
import { routeHash } from '../lib/router.js';
import {
  pair, outcome, ratingChange, dateOf, filterMatches, seasonsOf, historicalRating, boardKey, modeLabel, summarize, isDeveloper,
  deltaTone as valueTone, ORIGINAL_AUTHOR_ID,
} from '../domain/matches.js';
import { groupSessions, losingRuns, filterOptions, meetingStats } from '../domain/archive.js';
import {
  store, ownerId, nameOf, playerName, selectedMatch, isDemo, loadMatchSteam, loadEncounters, encountersKey, retryProfile,
  copyText, toast, toggleWatch, openSettings, watchReplay, loadReplay, loadProfiles, saveNote, loadShots, CLEAR_FILTERS,
} from '../app/controller.js';
import { insightsPanel, insightsPlaceholder, replayPending } from './replay.js';
import { button, chip, select, searchField, avatar, callout, emptyState, skeleton, externalLink, iconButton, picture } from '../ui/components.js';
import {
  resultText, resultChip, RESULT_TONE, deltaShort, deltaTitle, deltaTone, roleText, rankText, devBadge, commanderLabel, dossierLink,
} from './common.js';

const PAGE = 80;

export function visibleMatches(state) {
  const ui = state.matchesUi;
  return filterMatches(state.matches, ui, {
    ownId: ownerId(state),
    nameOf: id => nameOf(id, state),
    dateText: dateShort,
  });
}

/* ---------- List ---------- */

const FILTER_KEYS = ['query', 'season', 'result', 'opponent', 'map', 'commander', 'tier', 'period'];
const EXTRA_FILTERS = ['period', 'tier', 'map', 'commander'];

// Computed over the whole archive, so they are kept until the archive or owner changes.
let archiveMemo = { matches: null, own: null, tilt: new Set(), options: { maps: [], own: [], theirs: [] } };
function archiveFacts(state) {
  const own = ownerId(state);
  if (archiveMemo.matches !== state.matches || archiveMemo.own !== own) {
    archiveMemo = { matches: state.matches, own, tilt: losingRuns(state.matches, own), options: filterOptions(state.matches, own) };
  }
  return archiveMemo;
}

const setFilter = patch => store.merge('matchesUi', { ...patch, limit: PAGE });

function listRow(state, ctx, match, selected, tilt) {
  const own = ownerId(state);
  const [left, right] = pair(match, own);
  const result = outcome(match, own);
  const change = ratingChange(match, left?.steam_id);
  const date = dateOf(match);
  const opponent = playerName(right, state);
  const rivalId = right?.steam_id || '';
  const rank = rivalId ? match.historical_ranks?.[rivalId]?.rank : null;
  const mine = match.commanders?.[left?.side], his = match.commanders?.[right?.side];
  const picks = mine || his ? commanderLabel(state, mine) + ' vs ' + commanderLabel(state, his) : '';
  const src = rivalId ? state.profiles[rivalId]?.avatar : null;
  // Built only when something it shows changed: the list keeps up to hundreds of rows.
  const sig = [match.match_id, selected, tilt, opponent, result, change.kind, change.value, rank, src, match.note, picks, getLanguage()].join('|');
  return lazy('a', { key: match.match_id, sig }, () => h('a', {
    class: ['match-row', { 'is-selected': selected, 'is-tilt': tilt }], href: routeHash('matches', match.match_id),
    'data-result': result, 'aria-current': selected ? 'true' : null, 'data-match-id': match.match_id,
    title: tilt ? t('losingRunHint') : null,
    onClick(event) { event.preventDefault(); ctx.router.go('matches', match.match_id, { replace: true }); },
  },
  h('span', { class: 'match-row-mark', 'aria-hidden': 'true' }),
  dossierLink(rivalId, avatar({ name: opponent, src, size: 'sm', dev: isDeveloper(rivalId) }), { nested: true, className: 'match-row-avatar' }),
  h('span', { class: 'match-row-main' },
    h('span', { class: 'match-row-title' },
      h('strong', { class: 'ellipsis' }, opponent),
      devBadge(rivalId, { compact: true }),
      rank > 0 ? h('span', { class: ['match-row-rank', 'num', { 'is-top': rank <= 20 }], title: t('rankAtMatch') }, '№' + number(rank)) : null),
    h('small', { class: 'ellipsis' },
      h('span', { class: 'sr-only' }, resultText(result) + ' · '),
      [match.map || 'Forts', picks].filter(Boolean).join(' · '))),
  h('span', { class: 'match-row-side' },
    h('span', { class: ['num', 'match-row-delta', 'tone-' + deltaTone(change)], title: deltaTitle(change) }, deltaShort(change)),
    h('span', { class: 'match-row-time' },
      match.note ? h('span', { class: 'match-row-note', title: match.note }, icon('note', 'icon-sm')) : null,
      h('time', { class: 'num' }, time(date))))));
}

/** "Today, 19:05–22:40 · 5–2 · +46" above each run of games without a long break. */
function sessionHead(session) {
  const start = session.startAt !== null ? new Date(session.startAt) : null;
  const end = session.endAt !== null ? new Date(session.endAt) : null;
  const span = start && end && time(start) !== time(end) ? time(start) + '–' + time(end) : start ? time(start) : '';
  return h('h3', { class: 'session-head', key: 'session:' + session.matches[0].match_id },
    h('span', { class: 'caps ellipsis' }, start ? dayLabel(start) + ', ' + span : dayLabel(null)),
    h('span', { class: 'session-score num' },
      h('span', { class: 'tone-win' }, number(session.wins)), h('span', { class: 'muted' }, '–'), h('span', { class: 'tone-loss' }, number(session.losses)),
      session.confirmed ? h('span', { class: ['session-delta', 'tone-' + valueTone(session.delta)] }, signed(session.delta)) : null));
}

/** What the current filters add up to: games, score, win rate and points. */
function selectionSummary(state, filtered) {
  const s = summarize(filtered, ownerId(state));
  return [
    h('span', { class: 'list-summary' },
      h('strong', { class: 'num' }, t('filteredOf', { shown: filtered.length, total: state.matches.length })),
      h('span', { class: 'num' }, h('span', { class: 'tone-win' }, number(s.wins)), h('span', { class: 'muted' }, '–'), h('span', { class: 'tone-loss' }, number(s.losses))),
      s.winRate !== null ? h('span', { class: 'num muted' }, percent(s.winRate)) : null,
      s.deltaSum !== null ? h('span', { class: ['num', 'tone-' + valueTone(s.deltaSum)] }, t('pointsDelta', { value: signed(s.deltaSum), count: Math.abs(s.deltaSum) })) : null),
    button({ label: t('resetFilters'), variant: 'link', size: 'sm', onClick: () => setFilter(CLEAR_FILTERS) }),
  ];
}

function filterLabels(state, ui) {
  return {
    period: { today: t('today'), week: t('period7'), month: t('period30') }[ui.period] || '',
    tier: { top20: t('vsTop20'), top50: t('vsTop50') }[ui.tier] || '',
    map: ui.map,
    commander: ui.commander ? t(ui.commander.startsWith('own:') ? 'youPlayedAs' : 'theyPlayedAs', { name: commanderLabel(state, ui.commander.slice(4)) }) : '',
  };
}

function moreFilters(state, ui, options) {
  return h('div', { class: 'list-filters list-filters-more', id: 'archiveFilters' },
    select({
      value: ui.period, label: t('period'), onChange: value => setFilter({ period: value }),
      options: [{ value: '', label: t('periodAll') }, { value: 'today', label: t('today') }, { value: 'week', label: t('period7') }, { value: 'month', label: t('period30') }],
    }),
    select({
      value: ui.tier, label: t('opponentTier'), onChange: value => setFilter({ tier: value }),
      options: [{ value: '', label: t('anyOpponent') }, { value: 'top20', label: t('vsTop20') }, { value: 'top50', label: t('vsTop50') }],
    }),
    select({
      value: ui.map, label: t('mapFilter'), onChange: value => setFilter({ map: value }),
      options: [{ value: '', label: t('allMaps') }, ...options.maps.map(map => ({ value: map, label: map }))],
    }),
    select({
      value: ui.commander, label: t('commanderFilter'), onChange: value => setFilter({ commander: value }),
      options: [{ value: '', label: t('anyCommander') },
        ...options.own.map(slug => ({ value: 'own:' + slug, label: t('youPlayedAs', { name: commanderLabel(state, slug) }) })),
        ...options.theirs.map(slug => ({ value: 'opp:' + slug, label: t('theyPlayedAs', { name: commanderLabel(state, slug) }) }))],
    }));
}

function listPane(state, ctx, filtered, selectedId) {
  const ui = state.matchesUi;
  const own = ownerId(state);
  const seasons = seasonsOf(state.matches);
  const { tilt, options } = archiveFacts(state);
  const rows = [];
  let shown = 0;
  for (const session of groupSessions(filtered, own)) {
    if (shown >= ui.limit) break;
    rows.push(sessionHead(session));
    for (const match of session.matches) {
      if (shown++ >= ui.limit) break;
      rows.push(listRow(state, ctx, match, match.match_id === selectedId, tilt.has(match.match_id)));
    }
  }
  // Avatars of the opponents at the top of the list.
  const rivals = [...new Set(filtered.slice(0, 24).map(match => pair(match, own)[1]?.steam_id).filter(Boolean))].slice(0, 12);
  if (rivals.some(id => !state.profiles[id])) queueMicrotask(() => loadProfiles(rivals));

  const watch = state.app.watch || { enabled: false, folders: [] };
  const errors = state.app.status?.errors || [];
  const watchState = !watch.folders?.length ? 'missing' : !watch.enabled ? 'off' : errors.length ? 'error' : 'on';
  const watchError = state.app.status?.folder_errors?.length ? 'watchFolderError'
    : state.app.status?.replay_errors?.length ? 'watchReplayError' : 'watchError';
  const opponentName = ui.opponent ? nameOf(ui.opponent, state) || state.matches.flatMap(m => m.players || []).find(p => p.steam_id === ui.opponent)?.name || ui.opponent : '';
  const filtering = FILTER_KEYS.some(key => ui[key]);
  const extraCount = EXTRA_FILTERS.filter(key => ui[key]).length;
  const labels = filterLabels(state, ui);
  const active = [];
  if (ui.opponent) active.push({ key: 'opponent', label: t('vsOpponent', { name: opponentName }), icon: 'swords' });
  if (!ui.moreFilters) {
    for (const key of EXTRA_FILTERS) if (ui[key]) active.push({ key, label: labels[key], icon: { map: 'map', period: 'clock', tier: 'trophy' }[key] });
  }

  return h('aside', { class: 'list-pane', 'aria-label': t('matchArchive') },
    h('div', { class: 'list-tools' },
      h('div', { class: 'list-search-row' },
        searchField({ id: 'matchSearch', value: ui.query, placeholder: t('matchSearchPlaceholder'), shortcut: '/', onInput: value => setFilter({ query: value }) }),
        h('button', {
          type: 'button', class: ['icon-btn', 'list-filter-toggle', { 'is-active': ui.moreFilters || extraCount > 0 }],
          'aria-label': t('moreFilters'), 'data-tip': t('moreFilters'), 'data-tip-side': 'bottom', 'aria-expanded': String(!!ui.moreFilters), 'aria-controls': 'archiveFilters',
          onClick: () => store.merge('matchesUi', { moreFilters: !ui.moreFilters }),
        }, icon('filter'), extraCount ? h('span', { class: 'filter-count num' }, extraCount) : null)),
      h('div', { class: 'list-filters' },
        select({
          value: ui.season, label: t('season'), onChange: value => setFilter({ season: value }),
          options: [{ value: '', label: t('allSeasons') }, ...seasons.map(s => ({ value: String(s), label: t('seasonN', { n: s }) }))],
        }),
        select({
          value: ui.result, label: t('result'), onChange: value => setFilter({ result: value }),
          options: [
            { value: '', label: t('allResults') }, { value: 'win', label: t('filterWins') }, { value: 'loss', label: t('filterLosses') },
            { value: 'draw', label: t('filterDraws') }, { value: 'unknown', label: t('filterUnknown') },
          ],
        })),
      ui.moreFilters ? moreFilters(state, ui, options) : null,
      active.length ? h('div', { class: 'list-active-filters' }, active.map(item => h('button', {
        type: 'button', class: 'filter-chip', key: item.key, title: t('clearFilter'), 'aria-label': t('clearFilter') + ': ' + item.label,
        onClick: () => setFilter({ [item.key]: '' }),
      }, item.icon ? icon(item.icon, 'icon-sm') : null, h('span', { class: 'ellipsis' }, item.label), icon('close', 'icon-sm filter-chip-x')))) : null),
    h('div', { class: ['list-count', { 'is-filtered': filtering }] },
      filtering && state.loaded ? selectionSummary(state, filtered) : [
        h('span', { class: 'caps' }, t('matchArchive')),
        h('span', { class: 'num muted' }, number(state.matches.length))]),
    h('div', { class: 'match-list', id: 'matchList', role: 'list' },
      !state.loaded ? skeleton(6)
        : rows.length ? rows
          : h('p', { class: 'list-empty' }, state.matches.length ? t('noSearchResults') : t('archiveEmpty')),
      filtered.length > ui.limit ? button({
        label: t('showMore', { count: Math.min(PAGE, filtered.length - ui.limit) }), variant: 'ghost', size: 'sm', className: 'list-more',
        onClick: () => store.merge('matchesUi', { limit: ui.limit + PAGE }),
      }) : null),
    h('footer', { class: 'list-foot' },
      button({ label: state.ui.importing ? t('importing') : t('addReplay'), icon: 'upload', busy: !!state.ui.importing, onClick: () => ctx.pickFiles(), className: 'list-add' }),
      h('div', { class: 'watch-line', 'data-state': watchState, title: errors.join('\n') || (watch.folders || []).join('\n') },
        h('span', { class: 'status-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'ellipsis' }, t({ missing: 'watchMissing', error: watchError, on: 'watchOn', off: 'watchOff' }[watchState])),
        watchState === 'missing'
          ? button({ label: t('configure'), variant: 'link', size: 'sm', onClick: openSettings })
          : button({ label: t(watch.enabled ? 'pause' : 'resume'), variant: 'link', size: 'sm', onClick: toggleWatch }))));
}

/* ---------- Detail ---------- */

function matchInsights(state, match) {
  const entry = match.file ? state.replays[match.file] : null;
  if (match.file && !entry) queueMicrotask(() => loadReplay(match.file));
  if (entry?.data) return insightsPanel(state, entry.data);
  return match.file && replayPending(entry) ? insightsPlaceholder() : null;
}

function fighter(state, match, player) {
  if (!player) {
    return h('section', { class: 'fighter is-empty' }, h('span', { class: 'caps' }, t('roleOpponent')), h('p', { class: 'muted' }, t('noData')));
  }
  const season = state.app.active_season;
  const board = state.boards[boardKey(match, season)];
  const row = board?.players?.[player.steam_id];
  const past = historicalRating(match, player);
  const profile = state.profiles[player.steam_id];
  const winner = match.winner_side && match.winner_side === player.side;
  const side = player.side === 1 || player.side === 2 ? player.side : null;
  const currentText = row?.rank ? rankText(row.rank, row.score) : board?.status === 'ok' ? t('unranked') : board ? t('unavailable') : '…';

  const chips = [];
  if (winner) chips.push(chip(t('winner'), { tone: 'win', icon: 'trophy' }));
  if (past?.rank > 0 && past.rank <= 20) chips.push(chip(t('top20'), { tone: 'accent' }));
  const dev = devBadge(player.steam_id);
  if (dev) chips.push(dev);

  return h('section', { class: 'fighter', 'data-role': player.role, 'data-side': side },
    h('header', { class: 'fighter-head' }, h('span', { class: 'caps fighter-role' }, roleText(player.role)), h('div', { class: 'fighter-chips' }, chips)),
    h('div', { class: 'fighter-id' },
      dossierLink(player.steam_id, avatar({ name: playerName(player, state), src: profile?.avatar, size: 'lg', tone: side ? 'team-' + side : '', dev: player.steam_id === ORIGINAL_AUTHOR_ID }), { nested: true }),
      h('div', { class: 'fighter-name' },
        h('h3', { class: 'ellipsis' }, player.steam_id
          ? h('a', { class: 'fighter-link', href: routeHash('player', player.steam_id), title: t('openDossier') }, playerName(player, state))
          : playerName(player, state)),
        h('span', { class: 'muted ellipsis' }, commanderName(state, match.commanders?.[player.side])))),
    h('dl', { class: 'fighter-stats' },
      h('div', null,
        h('dt', { class: 'caps' }, t('atMatchTime')),
        h('dd', { class: 'num fighter-rank' }, past?.rank ? '№ ' + number(past.rank) : '—'),
        h('small', { class: 'muted num' }, past?.rank && past.score !== null && past.score !== undefined ? t('pointsN', { count: past.score }) : past ? t('unranked') : t('noSnapshot'))),
      h('div', null,
        h('dt', { class: 'caps' }, t('nowInSeason', { n: season || '—' })),
        h('dd', { class: 'num fighter-rank fighter-rank-now' }, row?.rank ? '№ ' + number(row.rank) : '—'),
        h('small', { class: 'muted num' }, row?.rank && row.score !== null && row.score !== undefined ? t('pointsN', { count: row.score }) : currentText))),
    past ? h('p', { class: 'fighter-note' }, icon('clock', 'icon-sm'),
      past.at_match_start ? t('snapshotStart') : t('snapshotBefore', { value: Math.max(1, Math.floor((past.age_seconds || 0) / 60)) })) : null,
    h('footer', { class: 'fighter-actions' },
      player.steam_id ? [
        externalLink({
          href: 'https://steamcommunity.com/profiles/' + encodeURIComponent(player.steam_id), label: t('steamProfile'),
          demo: isDemo(state), onDemo: () => toast(t('demoUnsupported')),
        }),
        button({ label: t('copyId'), icon: 'copy', variant: 'link', size: 'sm', onClick: () => copyText(player.steam_id, t('copied')) }),
      ] : h('span', { class: 'muted' }, t('noSteamId')),
      profile?.status === 'unavailable' ? button({ label: t('retryProfile'), icon: 'refresh', variant: 'link', size: 'sm', onClick: () => retryProfile(player.steam_id) }) : null));
}

function commanderName(state, slug) {
  if (!slug) return t('commanderUnknown');
  const names = state.boot.commanderNames || {};
  return names[slug]?.[getLanguage()] || names[slug]?.en || slug.replace(/^commander-[^-]+-/, '').replaceAll('-', ' ');
}

function heroArt(state, match) {
  // The last frame Forts recorded is the match itself; the map preview stands in until then.
  const last = shotList(state, match).at(-1);
  const src = last ? replayShotUrl(match.match_id, last.index, true)
    : isDemo(state) ? '/assets/' + (match.map?.includes('Foundry') ? 'map-foundry.svg' : 'map-stalactites.svg')
      : mapImageUrl(match.map);
  return picture({ src, className: ['match-hero-art', { 'is-shot': !!last }] });
}

/* ---------- Screenshots Forts recorded into the replay ---------- */

const clockOf = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

/** The frames of a match's replay; asks the service once, ranked replays only carry them. */
function shotList(state, match) {
  if (!match?.file) return [];
  const entry = state.shots[match.match_id];
  if (!entry) queueMicrotask(() => loadShots(match.match_id));
  return entry?.list || [];
}

const openShot = (match, index) => {
  store.merge('matchesUi', { shot: { match: match.match_id, index } });
  requestAnimationFrame(() => document.querySelector('.shot-viewer')?.focus());
};

/** A strip of the frames at the foot of the match: nothing above it moves when they arrive. */
function shotsPanel(state, match) {
  const list = shotList(state, match);
  if (!list.length) return null;
  return h('section', { class: 'shots-panel' },
    h('header', { class: 'shots-head' },
      h('h3', null, t('shotsTitle')),
      h('span', { class: 'muted' }, t('shotsCaption'))),
    h('div', { class: 'shots-strip' }, list.map(shot => h('button', {
      type: 'button', class: 'shot-thumb', key: shot.index, onClick: () => openShot(match, shot.index),
      'aria-label': t('shotAt', { time: clockOf(shot.seconds) }),
    },
    h('img', { src: replayShotUrl(match.match_id, shot.index, true), alt: '', loading: 'lazy', decoding: 'async', width: shot.width / 2, height: shot.height / 2 }),
    h('span', { class: 'shot-time num' }, clockOf(shot.seconds))))));
}

/** One frame at full size over the page; arrows step through them, Esc or a click outside closes. */
function shotViewer(state, match) {
  const open = state.matchesUi.shot;
  const list = shotList(state, match);
  if (!open || open.match !== match.match_id || !list.length) return null;
  const position = Math.max(0, list.findIndex(shot => shot.index === open.index));
  const shot = list[position];
  const go = step => store.merge('matchesUi', { shot: { match: match.match_id, index: list[(position + step + list.length) % list.length].index } });
  const close = () => {
    store.merge('matchesUi', { shot: null });
    requestAnimationFrame(() => document.querySelector('.shot-thumb, .hero-shots')?.focus());
  };
  return h('div', {
    class: 'shot-viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('shotsTitle'), tabindex: '-1',
    onClick: event => { if (event.target === event.currentTarget) close(); },
    onKeydown: event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (step || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (step) go(step); else close();
      }
    },
  },
  h('figure', { class: 'shot-figure' },
    h('img', { src: replayShotUrl(match.match_id, shot.index), alt: t('shotAt', { time: clockOf(shot.seconds) }), width: shot.width, height: shot.height }),
    h('figcaption', { class: 'shot-caption' },
      h('strong', { class: 'num' }, clockOf(shot.seconds)),
      h('span', { class: 'muted num' }, t('shotOf', { n: position + 1, total: list.length })),
      h('span', { class: 'muted shot-keys' }, t('shotKeys')))),
  list.length > 1 ? [
    iconButton({ icon: 'chevronLeft', label: t('shotPrev'), className: 'shot-nav shot-prev', onClick: () => go(-1) }),
    iconButton({ icon: 'chevronRight', label: t('shotNext'), className: 'shot-nav shot-next', onClick: () => go(1) }),
  ] : null,
  iconButton({ icon: 'close', label: t('close'), className: 'shot-close', onClick: close }),
  h('div', { class: 'shot-thumbs' }, list.map((item, i) => h('button', {
    type: 'button', key: item.index, class: ['shot-thumb-sm', { 'is-active': i === position }],
    'aria-label': t('shotAt', { time: clockOf(item.seconds) }), 'aria-current': i === position ? 'true' : null,
    onClick: () => store.merge('matchesUi', { shot: { match: match.match_id, index: item.index } }),
  }, h('img', { src: replayShotUrl(match.match_id, item.index, true), alt: '', decoding: 'async' })))));
}

function summaryTab(state, match, left, change) {
  const own = match.rating_change?.steam_id && match.rating_change.steam_id === left?.steam_id;
  const before = own ? match.rating_change.before_score : null;
  const after = own ? match.rating_change.after_score : null;
  const fact = (label, value, tone) => h('div', { class: 'fact' }, h('dt', { class: 'caps' }, label), h('dd', { class: ['num', tone ? 'tone-' + tone : ''] }, value));
  return [
    h('dl', { class: 'facts' },
      fact(t('scoreBefore'), before !== null && before !== undefined ? number(before) : '—'),
      fact(t('scoreAfter'), after !== null && after !== undefined ? number(after) : '—'),
      fact(t('ratingDelta'), change.kind === 'confirmed' ? signed(change.value) : deltaTitle(change), deltaTone(change)),
      fact(t('recordedSeason'), String(match.season)),
      fact(t('date'), dateShort(dateOf(match)) + ' · ' + time(dateOf(match))),
      fact(t('replayFile'), h('span', { class: 'ellipsis mono', title: match.file || '' }, match.file || '—'))),
    h('p', { class: 'footnote' }, icon('info', 'icon-sm'), t('changeNote')),
    match.rating_change?.message && !isDemo(state) ? h('p', { class: 'footnote' }, match.rating_change.message) : null,
  ];
}

function encountersTab(state, ctx, match, right) {
  const key = encountersKey(match, state);
  if (!key) return h('p', { class: 'muted' }, t('meetingsNeedIds'));
  const data = state.encounters[key];
  if (!data || data.status === 'loading') return skeleton(3);
  if (data.status === 'error') return callout({ tone: 'error', text: t('meetingsError') });
  const own = ownerId(state);
  const list = data.matches || [];
  const decided = list.map(item => item.outcome === 'draw' ? 'draw' : item.winner_side ? (item.winner_side === item.own_side ? 'win' : 'loss') : 'unknown');
  const thisResult = outcome(match, own);
  const all = [thisResult, ...decided];
  const wins = all.filter(r => r === 'win').length, losses = all.filter(r => r === 'loss').length;
  return [
    h('div', { class: 'h2h' },
      dossierLink(right?.steam_id, avatar({ name: playerName(right, state), src: state.profiles[right?.steam_id]?.avatar, size: 'md', dev: isDeveloper(right?.steam_id) })),
      h('div', { class: 'h2h-score num' }, h('span', { class: 'tone-win' }, number(wins)), h('span', { class: 'muted' }, ':'), h('span', { class: 'tone-loss' }, number(losses))),
      h('p', null, t('h2hSummary', { name: playerName(right, state), count: data.total }))),
    meetingsBreakdown(state, right),
    list.length ? h('ul', { class: 'encounters' }, list.map((item, index) => h('li', { key: item.match_id },
      h('button', {
        type: 'button', class: 'encounter-row',
        onClick() {
          if (!state.matches.some(m => m.match_id === item.match_id)) { toast(t('requestFailed')); return; }
          store.merge('matchesUi', CLEAR_FILTERS);
          ctx.router.go('matches', item.match_id, { replace: true });
        },
      },
      h('time', { class: 'num muted' }, dateShort(dateOf(item))),
      h('span', { class: 'ellipsis' }, item.map || 'Forts'),
      h('span', { class: 'muted' }, t('seasonN', { n: item.season })),
      resultChip(decided[index]))))) : h('p', { class: 'muted' }, t('noMeetings')),
  ];
}

function recordBar(wins, losses) {
  const decided = wins + losses;
  return h('span', { class: 'meet-record' },
    h('span', { class: 'meet-bar', 'aria-hidden': 'true' },
      h('span', { class: 'meet-bar-win', style: { width: decided ? Math.round(wins / decided * 100) + '%' : '0' } })),
    h('span', { class: 'num' }, h('span', { class: 'tone-win' }, number(wins)), h('span', { class: 'muted' }, '–'), h('span', { class: 'tone-loss' }, number(losses))));
}

function meetingsBreakdown(state, right) {
  if (!right?.steam_id) return null;
  const stats = meetingStats(state.matches, ownerId(state), right.steam_id);
  if (!stats.games) return null;
  return h('div', { class: 'meet-grid' },
    h('section', { class: 'meet-card' },
      h('header', null, h('h4', { class: 'caps' }, t('meetingsMaps')), h('small', { class: 'muted' }, t('meetingsLocal'))),
      h('ul', null, stats.maps.slice(0, 6).map(row => h('li', { key: row.map },
        h('span', { class: 'ellipsis' }, row.map), recordBar(row.wins, row.losses))))),
    stats.commanders.length ? h('section', { class: 'meet-card' },
      h('header', null, h('h4', { class: 'caps' }, t('meetingsPicks'))),
      h('ul', null, stats.commanders.slice(0, 6).map(pick => h('li', { key: pick.slug },
        h('span', { class: 'ellipsis' }, commanderLabel(state, pick.slug)),
        h('span', { class: 'muted num' }, t('meetingsPickLine', { count: pick.count, wins: pick.wins })))))) : null);
}

/** The player's own note about the match: shown, added and edited in place. */
function noteBlock(state, match) {
  const ui = state.matchesUi;
  const edit = draft => {
    store.merge('matchesUi', { noteEdit: match.match_id, noteDraft: draft });
    setTimeout(() => document.querySelector('.match-note-input')?.focus(), 30);
  };
  const close = () => store.merge('matchesUi', { noteEdit: null });
  if (ui.noteEdit === match.match_id) {
    return h('form', {
      class: 'match-note is-editing', key: 'note-edit',
      onSubmit(event) { event.preventDefault(); saveNote(match.match_id, ui.noteDraft || ''); },
    },
    icon('note'),
    h('div', { class: 'match-note-field' },
      h('input', {
        class: 'match-note-input', type: 'text', maxlength: '500', value: ui.noteDraft || '',
        placeholder: t('notePlaceholder'), 'aria-label': t('noteTitle'),
        onInput: event => store.merge('matchesUi', { noteDraft: event.target.value }),
        onKeydown(event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } },
      }),
      h('small', { class: 'muted' }, t('noteHint'))),
    h('div', { class: 'match-note-actions' },
      button({ label: t('save'), variant: 'primary', size: 'sm', type: 'submit' }),
      button({ label: t('cancel'), variant: 'ghost', size: 'sm', onClick: close })));
  }
  if (!match.note) {
    return h('button', { type: 'button', class: 'match-note-add', key: 'note-add', onClick: () => edit('') },
      icon('note', 'icon-sm'), h('span', null, t('noteAdd')));
  }
  return h('div', { class: 'match-note', key: 'note' },
    icon('note'),
    h('p', { class: 'match-note-text' }, match.note),
    h('div', { class: 'match-note-actions' },
      button({ label: t('noteEdit'), variant: 'ghost', size: 'sm', onClick: () => edit(match.note) }),
      iconButton({ icon: 'close', label: t('noteDelete'), onClick: () => saveNote(match.match_id, '') })));
}

function participantsTab(state, players) {
  return h('table', { class: 'data-table' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('player')), h('th', { scope: 'col' }, t('role')), h('th', { scope: 'col' }, 'Steam ID'), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, t('actions'))))),
    h('tbody', null, players.map(player => h('tr', { key: player.steam_id || player.name },
      h('td', null, h('span', { class: 'cell-player' }, avatar({ name: playerName(player, state), src: state.profiles[player.steam_id]?.avatar, size: 'sm', tone: player.side ? 'team-' + player.side : '' }),
        player.steam_id ? h('a', { class: 'cell-link ellipsis', href: routeHash('player', player.steam_id) }, playerName(player, state)) : h('span', { class: 'ellipsis' }, playerName(player, state)))),
      h('td', null, chip(roleText(player.role), { tone: player.role === 'you' || player.role === 'recorder' ? 'accent' : player.role === 'opponent' ? 'loss' : 'neutral' })),
      h('td', { class: 'mono muted' }, player.steam_id || '—'),
      h('td', { class: 'cell-actions' }, player.steam_id ? iconButton({ icon: 'copy', label: t('copyId'), onClick: () => copyText(player.steam_id, t('copied')) }) : null)))));
}

function detailPane(state, ctx, match) {
  if (!match) {
    return h('section', { class: 'detail-pane' }, state.loaded ? emptyState({
      icon: 'history', title: t('archiveEmptyTitle'), text: t('archiveEmpty'),
      actions: button({ label: t('addReplay'), icon: 'upload', variant: 'primary', onClick: () => ctx.pickFiles() }),
    }) : h('div', { class: 'detail' }, skeleton(5)));
  }
  const own = ownerId(state);
  const [left, right, players] = pair(match, own);
  const result = outcome(match, own);
  const change = ratingChange(match, left?.steam_id);
  const date = dateOf(match);
  const season = state.app.active_season;
  const key = boardKey(match, season);
  const board = state.boards[key];
  const busy = !!state.busy[key];
  const tab = state.matchesUi.tab;
  const notices = [];
  if (state.app.game_activity?.game_running === false && !isDemo(state)) notices.push(callout({ tone: 'warning', text: t('fortsClosed') }));
  else if (board && board.status !== 'ok') notices.push(callout({ tone: 'warning', text: t('currentUnavailable') + (board.message ? ' — ' + board.message : '') }));
  for (const warning of match.warnings || []) notices.push(callout({ tone: 'warning', text: warning }));

  const tabs = [
    { id: 'summary', label: t('tabSummary') },
    { id: 'meetings', label: t('tabMeetings') },
    { id: 'participants', label: t('tabParticipants'), count: players.length },
  ];
  if (tab === 'meetings') queueMicrotask(() => loadEncounters(match));
  const mode = modeLabel(match);

  return h('section', { class: 'detail-pane', 'aria-label': t('selectedMatch') },
    h('article', { class: 'detail', key: 'detail:' + match.match_id },
      h('button', { type: 'button', class: 'detail-back btn btn-ghost btn-sm', onClick: () => ctx.router.go('matches') }, icon('arrowLeft'), h('span', null, t('backToList'))),
      h('header', { class: 'match-hero', 'data-result': result },
        heroArt(state, match),
        h('div', { class: 'match-hero-body' },
          h('span', { class: 'caps' }, [t('seasonN', { n: match.season }), mode ? t('rankedMode', { mode }) : null].filter(Boolean).join(' · ')),
          h('div', { class: 'match-hero-result' },
            h('h2', { class: 'tone-' + RESULT_TONE[result] }, resultText(result)),
            h('span', { class: ['num', 'match-hero-delta', 'tone-' + deltaTone(change)], title: deltaTitle(change) },
              change.kind === 'confirmed' ? signed(change.value) : deltaTitle(change))),
          h('div', { class: 'match-hero-meta' },
            h('span', null, icon('clock', 'icon-sm'), dateLong(date) + ' · ' + time(date)),
            h('span', null, icon('map', 'icon-sm'), match.map || 'Forts'))),
        h('div', { class: 'match-hero-actions' },
          button({ label: t('watchInForts'), icon: 'play', size: 'sm', kbd: 'W', onClick: () => watchReplay({ matchId: match.match_id }) }),
          button({ label: t('openAnalysis'), icon: 'activity', size: 'sm', kbd: 'Enter', disabled: !match.file, onClick: () => ctx.router.go('replay', match.file) }),
          shotList(state, match).length ? button({
            label: t('shotsButton', { count: shotList(state, match).length }), icon: 'eye', size: 'sm', className: 'hero-shots',
            onClick: () => openShot(match, shotList(state, match)[0].index),
          }) : null,
          button({ label: t('refreshRatings'), icon: 'refresh', size: 'sm', busy, onClick: () => loadMatchSteam(true) }))),
      notices.length ? h('div', { class: 'notices' }, notices) : null,
      noteBlock(state, match),
      h('div', { class: 'duel' }, fighter(state, match, left), h('div', { class: 'duel-vs', 'aria-hidden': 'true' }, 'VS'), fighter(state, match, right)),
      // The main findings of the replay right here, without opening the full analysis.
      matchInsights(state, match),
      h('div', { class: 'tabs' },
        h('div', { class: 'tab-list', role: 'tablist' }, tabs.map(item => h('button', {
          type: 'button', role: 'tab', id: 'tab-' + item.id, key: item.id, class: { tab: true, 'is-active': item.id === tab },
          'aria-selected': String(item.id === tab), 'aria-controls': 'tab-panel', tabindex: item.id === tab ? '0' : '-1',
          onClick: () => store.merge('matchesUi', { tab: item.id }),
          onKeydown(event) {
            const index = tabs.findIndex(x => x.id === tab);
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (!step) return;
            event.preventDefault();
            store.merge('matchesUi', { tab: tabs[(index + step + tabs.length) % tabs.length].id });
            requestAnimationFrame(() => document.querySelector('.tab.is-active')?.focus());
          },
        }, item.label, item.count ? h('span', { class: 'segment-count num' }, item.count) : null))),
        h('div', { class: 'tab-panel', id: 'tab-panel', role: 'tabpanel', 'aria-labelledby': 'tab-' + tab },
          tab === 'meetings' ? encountersTab(state, ctx, match, right)
            : tab === 'participants' ? participantsTab(state, players)
              : summaryTab(state, match, left, change))),
      shotsPanel(state, match),
      shotViewer(state, match)));
}

export function matchesView(state, ctx) {
  const filtered = visibleMatches(state);
  const match = selectedMatch(state);
  return h('div', { class: ['matches', { 'has-route-id': !!state.route.id }] },
    listPane(state, ctx, filtered, match?.match_id),
    detailPane(state, ctx, match));
}

/** Enter opens the analysis of the selected match, W plays it in Forts. */
export function matchAction(state, ctx, action) {
  const match = selectedMatch(state);
  if (!match) return false;
  if (action === 'analysis' && match.file) ctx.router.go('replay', match.file);
  else if (action === 'watch') watchReplay({ matchId: match.match_id });
  else return false;
  return true;
}

/** Keyboard navigation through the visible list (J/K or arrows). */
export function stepMatch(state, ctx, step) {
  const filtered = visibleMatches(state).slice(0, state.matchesUi.limit);
  if (!filtered.length) return;
  const current = selectedMatch(state);
  const index = filtered.findIndex(m => m.match_id === current?.match_id);
  const next = filtered[Math.max(0, Math.min(filtered.length - 1, index + step))];
  if (next) {
    ctx.router.go('matches', next.match_id, { replace: true });
    requestAnimationFrame(() => document.querySelector(`[data-match-id="${CSS.escape(next.match_id)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }
}

