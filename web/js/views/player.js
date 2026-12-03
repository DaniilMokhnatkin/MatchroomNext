// Player dossier: who this is, how they usually play, your history with them,
// and every game Next saw them in. Your own profile shows your career instead.
import { h, lazy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, number, percent, signed, dateCompact, dateShort, ago, getLanguage } from '../lib/i18n.js';
import { routeHash } from '../lib/router.js';
import { METRICS, formatMetric, deviationTone, deviationText, dossierScope, scopeMatches, internalSeries, stampDate } from '../domain/analysis.js';
import {
  store, nameOf, loadDossier, isDemo, ownerId, ownerRating, savePlayerNote, loadProfiles,
} from '../app/controller.js';
import { seasonTable, summarize, isDeveloper, outcome, ratingChange, dateOf } from '../domain/matches.js';
import { meetingStats } from '../domain/archive.js';
import { compareNorms, gamesAgainst, myCommanders } from '../domain/dossier.js';
import { peopleIndex } from '../domain/lobbies.js';
import { playable, bestWorst } from '../domain/casual.js';
import { deviceName } from '../domain/devices.js';
import { rivalsPanel } from './overview.js';
import { devBadge, commanderLabel, resultChip, deltaShort, deltaTone, deltaTitle } from './common.js';
import { tierText } from './radar.js';
import { panel, avatar, chip, stat, emptyState, skeleton, button, iconButton, segmented, externalLink, hint, meter } from '../ui/components.js';
import { ratingChart } from '../ui/charts.js';
import { formBadge } from './replay.js';

const EVIDENCE = { queue: ['evidenceQueue', 'loss'], recent: ['evidenceRecent', 'accent'], match: ['evidenceMatch', 'info'], playing: ['evidencePlaying', 'win'] };
const rateTone = rate => (rate === null || rate === undefined ? 'neutral' : rate >= 0.5 ? 'win' : 'loss');

function bestName(state, dossier) {
  return nameOf(dossier.steam_id, state) || dossier.names?.[0]?.name || t('player');
}

export function playerHeadline(state) {
  const data = state.dossiers[state.route.id]?.data;
  return data ? bestName(state, data) : '';
}

export const isOwnProfile = (state, id = state.route.id) => !!id && id === ownerId(state);

function radarOf(state, id) {
  return (state.radar.players || []).find(player => player.steam_id === id) || null;
}

function record(wins, losses) {
  return h('span', { class: 'num' }, h('span', { class: 'tone-win' }, number(wins)), h('span', { class: 'muted' }, '–'), h('span', { class: 'tone-loss' }, number(losses)));
}

/* ---------- Note ---------- */

/** Your note about this player: shown here and on the live screen when you meet. */
function playerNote(state, id) {
  const ui = state.dossierUi;
  const note = state.app.player_notes?.[id] || '';
  const edit = draft => {
    store.merge('dossierUi', { noteEdit: id, noteDraft: draft });
    setTimeout(() => document.querySelector('.player-note .match-note-input')?.focus(), 30);
  };
  const close = () => store.merge('dossierUi', { noteEdit: null });
  if (ui.noteEdit === id) {
    return h('form', {
      class: 'match-note player-note is-editing', key: 'player-note-edit',
      onSubmit(event) { event.preventDefault(); savePlayerNote(id, ui.noteDraft || ''); },
    },
    icon('note'),
    h('div', { class: 'match-note-field' },
      h('input', {
        class: 'match-note-input', type: 'text', maxlength: '500', value: ui.noteDraft || '',
        placeholder: t('playerNotePlaceholder'), 'aria-label': t('noteTitle'),
        onInput: event => store.merge('dossierUi', { noteDraft: event.target.value }),
        onKeydown(event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } },
      }),
      h('small', { class: 'muted' }, t('playerNoteHint'))),
    h('div', { class: 'match-note-actions' },
      button({ label: t('save'), variant: 'primary', size: 'sm', type: 'submit' }),
      button({ label: t('cancel'), variant: 'ghost', size: 'sm', onClick: close })));
  }
  if (!note) {
    return h('button', { type: 'button', class: 'match-note-add player-note-add', key: 'player-note-add', onClick: () => edit('') },
      icon('note', 'icon-sm'), h('span', null, t('playerNoteAdd')));
  }
  return h('div', { class: 'match-note player-note', key: 'player-note' },
    icon('note'),
    h('p', { class: 'match-note-text' }, note),
    h('div', { class: 'match-note-actions' },
      button({ label: t('noteEdit'), variant: 'ghost', size: 'sm', onClick: () => edit(note) }),
      iconButton({ icon: 'close', label: t('noteDelete'), onClick: () => savePlayerNote(id, '') })));
}

/* ---------- Hero ---------- */

function hero(state, data) {
  const name = bestName(state, data);
  const board = data.board;
  const rate = data.wins + data.losses ? data.wins / (data.wins + data.losses) : null;
  const others = (data.names || []).map(n => n.name).filter(n => n !== name).slice(0, 4);
  const vs = data.with_you.opponent, ally = data.with_you.ally;
  const self = isOwnProfile(state, data.steam_id);
  const strong = self ? null : radarOf(state, data.steam_id);
  const live = strong && EVIDENCE[strong.evidence];
  // Your own profile has no "against you": it shows where you stand and your ranked career instead.
  const rating = self ? ownerRating(state) : null;
  const career = self ? summarize(state.matches, data.steam_id) : null;
  const rank = rating?.rank ?? board?.rank, score = rating?.score ?? board?.score;
  const lead = vs.losses - vs.wins;
  const relationFacts = self ? [
    h('div', null, h('dt', { class: 'caps' }, t('placeNow')), h('dd', { class: 'num' }, rank ? '№ ' + number(rank) : '—'),
      score !== null && score !== undefined ? h('small', { class: 'muted' }, t('pointsN', { count: score })) : null),
    h('div', null, h('dt', { class: 'caps' }, t('rankedInArchive')), h('dd', { class: 'num' }, number(career.total)),
      career.winRate !== null ? h('small', { class: 'muted' }, t('winRateValue', { value: percent(career.winRate) })) : null),
  ] : [
    // One score, from your side: you first.
    h('div', null, h('dt', { class: 'caps' }, t('yourRecordVs')),
      h('dd', { class: ['num', 'tone-' + (vs.wins + vs.losses ? (lead > 0 ? 'win' : lead < 0 ? 'loss' : 'neutral') : 'neutral')] },
        vs.wins + vs.losses ? `${vs.losses}–${vs.wins}` : '—'),
      h('small', { class: 'muted' }, t('yourRecordVsHint'))),
    h('div', null, h('dt', { class: 'caps' }, t('withYouAlly')), h('dd', { class: 'num' }, ally.wins + ally.losses ? `${ally.wins}–${ally.losses}` : '—')),
  ];
  const lastRanked = strong?.last_active_at ? t('lastRanked', { date: ago(new Date(strong.last_active_at * 1000)) })
    : board?.last_match ? t('lastRanked', { date: dateCompact(stampDate(board.last_match)) }) : null;
  return h('header', { class: 'panel dossier-hero' },
    avatar({ name, src: state.profiles[data.steam_id]?.avatar, size: 'lg', dev: isDeveloper(data.steam_id) }),
    h('div', { class: 'dossier-id' },
      h('div', { class: 'dossier-name' }, h('h2', null, name), devBadge(data.steam_id)),
      strong || live ? h('div', { class: 'dossier-badges' },
        strong && ['fpl', 'top20', 'top80', 'current'].includes(strong.tier) ? h('span', { class: 'tier-pill', 'data-tier': strong.tier, title: t('hostOnRadar') }, tierText(strong.tier)) : null,
        live ? chip(t(live[0]), { tone: live[1], dot: true, className: strong.evidence === 'recent' ? '' : 'is-live' }) : null) : null,
      others.length ? h('p', { class: 'muted' }, t('alsoKnownAs', { names: others.join(', ') })) : null,
      h('p', { class: 'muted mono' }, data.steam_id),
      h('div', { class: 'dossier-links' },
        externalLink({ href: 'https://steamcommunity.com/profiles/' + data.steam_id, label: 'Steam', demo: isDemo(state), onDemo() {} }),
        externalLink({ href: 'https://forts-tools.com/player/' + data.steam_id, label: 'forts-tools', demo: isDemo(state), onDemo() {} }))),
    h('dl', { class: 'dossier-facts' },
      h('div', null, h('dt', { class: 'caps' }, t('internalRating')), h('dd', { class: 'num' }, board?.internal ? number(board.internal) : '—'),
        board?.rank ? h('small', { class: 'muted' }, '№ ' + number(board.rank) + (board.score ? ' · ' + number(board.score) : '')) : null),
      h('div', null, h('dt', { class: 'caps' }, t('seasonRecord')), h('dd', { class: 'num' }, board ? `${board.wins}–${board.losses}` : '—'),
        board?.season ? h('small', { class: 'muted' }, t('seasonN', { n: board.season })) : null),
      relationFacts,
      h('div', null, h('dt', { class: 'caps' }, t('seenGames')), h('dd', { class: 'num' }, number(data.games)),
        rate !== null ? h('small', { class: 'muted' }, t('winRateValue', { value: percent(rate) })) : null),
      h('div', null, h('dt', { class: 'caps' }, t('lastSeen')), h('dd', { class: 'num' }, data.last_seen ? dateShort(stampDate(data.last_seen)) : '—'),
        lastRanked ? h('small', { class: 'muted' }, lastRanked) : null)),
    self ? null : h('div', { class: 'dossier-note' }, playerNote(state, data.steam_id)));
}

/* ---------- Usual play, next to yours ---------- */

function norms(state, data, scope) {
  const averages = data.averages?.[scope] || {};
  const count = scopeMatches(data, scope).length;
  const own = ownerId(state);
  const self = isOwnProfile(state, data.steam_id);
  let compare = {};
  if (!self && own) {
    const mine = state.dossiers[own];
    if (!mine) queueMicrotask(() => loadDossier(own));
    compare = compareNorms(averages, mine?.data?.averages?.[scope] || {});
  }
  const diffText = diff => (diff > 0 ? '+' : '−') + number(Math.round(Math.abs(diff) * 100)) + ' %';
  return panel({
    title: t('usualPlay'), caption: t('usualPlayCaption', { count }), className: 'dossier-norms',
    actions: hint(self ? t('usualPlayHint') : t('usualPlayCompareHint'), t('aboutData'), { end: true }),
    children: count ? h('div', { class: 'kpi-row kpi-row-8' }, METRICS.map(metric => {
      const versus = compare[metric.id];
      return stat({
        label: t('metric_' + metric.id), value: formatMetric(metric.kind, averages[metric.id]), title: t('metricHint_' + metric.id),
        sub: versus ? [t('youValue', { value: formatMetric(metric.kind, versus.mine) }), ' · ',
          h('span', { class: 'tone-' + versus.tone, title: t(versus.tone === 'loss' ? 'theyBetter' : versus.tone === 'win' ? 'youBetter' : 'aboutEqual') }, diffText(versus.diff))] : null,
      });
    })) : h('p', { class: 'panel-empty' }, t('noGamesInScope')),
  });
}

/* ---------- How they play ---------- */

function stylePanel(state, data, { self = false } = {}) {
  const style = data.style || {};
  const picks = (style.commanders || []).reduce((sum, row) => sum + row[1], 0) || 1;
  const builds = style.builds || [];
  if (!style.games) {
    return panel({ title: t(self ? 'myStyle' : 'howHePlays'), className: 'style-panel', children: h('p', { class: 'panel-empty' }, t('styleEmpty')) });
  }
  return panel({
    title: t(self ? 'myStyle' : 'howHePlays'), caption: t('styleCaption', { count: style.games }), className: 'style-panel',
    children: h('div', { class: ['style-grid', { 'is-single': self }] },
      self ? null : h('div', null,
        h('h4', { class: 'caps expect-head' }, t('styleCommanders')),
        h('ul', { class: 'pick-list' }, (style.commanders || []).slice(0, 5).map(([slug, count, wins]) => h('li', { key: slug, class: 'pick' },
          h('div', { class: 'pick-head' }, h('strong', null, commanderLabel(state, slug)), h('span', { class: 'num muted' }, t('pickCount', { count, wins }))),
          meter(count / picks, 'accent'))))),
      h('div', null,
        h('h4', { class: 'caps expect-head' }, t(self ? 'styleBuildsSelf' : 'styleBuilds')),
        builds.length ? h('ul', { class: 'build-list' }, builds.slice(0, 6).map(([device, total, seen]) => h('li', { key: device },
          h('span', { class: 'ellipsis' }, deviceName(device, getLanguage())),
          h('span', { class: 'num muted', title: t('buildTotal', { count: total }) }, t('buildSeen', { seen, games: style.games })),
          meter(seen / style.games, 'neutral')))) : h('p', { class: 'panel-empty' }, t('styleEmpty')))),
  });
}

/* ---------- Your history with them ---------- */

let peopleMemo = { games: null, matches: null, own: null, index: new Map() };
function people(state) {
  const own = ownerId(state);
  if (peopleMemo.games !== state.casual.games || peopleMemo.matches !== state.matches || peopleMemo.own !== own) {
    peopleMemo = { games: state.casual.games, matches: state.matches, own, index: peopleIndex(playable(state.casual.games, own), state.matches, own) };
  }
  return peopleMemo.index;
}

function meetingsPanel(state, data) {
  const own = ownerId(state);
  const id = data.steam_id;
  const games = gamesAgainst(state.matches, own, id);
  const stats = meetingStats(state.matches, own, id);
  const known = people(state).get(id);
  const wins = games.filter(match => outcome(match, own) === 'win').length;
  const losses = games.filter(match => outcome(match, own) === 'loss').length;
  const casual = [
    known?.with.games ? chip(t('knownWith', { games: known.with.games, wins: known.with.wins, losses: known.with.losses }), { tone: 'win', icon: 'user', title: t('knownWithHint') }) : null,
    known?.against.games ? chip(t('knownAgainst', { games: known.against.games, wins: known.against.wins, losses: known.against.losses }), { icon: 'swords', title: t('knownAgainstHint') }) : null,
  ].filter(Boolean);
  if (!games.length && !casual.length) {
    return panel({ title: t('meetingsTitle'), className: 'meetings-panel', children: h('p', { class: 'panel-empty' }, t('meetingsNone')) });
  }
  const bar = (w, l) => h('span', { class: 'meet-record' },
    h('span', { class: 'meet-bar', 'aria-hidden': 'true' }, h('span', { class: 'meet-bar-win', style: { width: w + l ? Math.round(w / (w + l) * 100) + '%' : '0' } })),
    record(w, l));
  return panel({
    title: t('meetingsTitle'), caption: t('meetingsCaption'), className: 'meetings-panel',
    children: [
      h('div', { class: 'meetings-head' },
        games.length ? h('span', { class: 'meetings-score' }, h('span', { class: 'caps muted' }, t('rankedShort')), record(wins, losses)) : null,
        casual.length ? h('span', { class: 'meetings-casual' }, h('span', { class: 'caps muted' }, t('casualShort')), casual) : null),
      games.length ? h('div', { class: 'meet-grid' },
        h('section', { class: 'meet-card' },
          h('header', null, h('h4', { class: 'caps' }, t('meetingsMaps'))),
          h('ul', null, stats.maps.slice(0, 5).map(row => h('li', { key: row.map }, h('span', { class: 'ellipsis' }, row.map), bar(row.wins, row.losses))))),
        stats.commanders.length ? h('section', { class: 'meet-card' },
          h('header', null, h('h4', { class: 'caps' }, t('meetingsPicks'))),
          h('ul', null, stats.commanders.slice(0, 5).map(pick => h('li', { key: pick.slug },
            h('span', { class: 'ellipsis' }, commanderLabel(state, pick.slug)),
            h('span', { class: 'muted num' }, t('meetingsPickLine', { count: pick.count, wins: pick.wins })))))) : null) : null,
      games.length ? [
        h('h4', { class: 'caps meetings-list-head' }, t('meetingsLast')),
        h('ul', { class: 'meetings-list' }, games.slice(0, 6).map(match => {
          const change = ratingChange(match, own);
          return h('li', { key: match.match_id },
            h('a', { class: 'meetings-row', href: routeHash('matches', match.match_id) },
              h('time', { class: 'num muted' }, dateCompact(dateOf(match))),
              h('span', { class: 'ellipsis' }, match.map || 'Forts'),
              resultChip(outcome(match, own)),
              h('span', { class: ['num', 'tone-' + deltaTone(change)], title: deltaTitle(change) }, deltaShort(change))));
        })),
      ] : null,
    ],
  });
}

/* ---------- Ratings, opponents, maps ---------- */

function ratingPanel(state, data) {
  const points = internalSeries(data.ratings);
  return panel({
    title: t('internalHistory'), caption: t('internalHistoryCaption'), className: 'dossier-rating',
    children: points.length >= 2
      ? ratingChart(points, { label: t('internalHistory'), sig: [getLanguage(), data.steam_id, points.length].join(':') })
      : h('p', { class: 'panel-empty' }, points.length ? t('internalOnePoint', { value: number(points[0].score) }) : t('internalNone')),
  });
}

function recentOpponents(state, data) {
  const rows = data.board?.opponents || [];
  return panel({
    title: t('boardOpponents'), caption: t('boardOpponentsCaption'), className: 'dossier-opponents',
    children: rows.length ? h('ul', { class: 'opponent-list' }, rows.map((row, index) => h('li', { key: row.steam_id + index },
      h('a', { class: 'opponent-row', href: routeHash('player', row.steam_id) },
        avatar({ name: nameOf(row.steam_id, state) || row.name || '?', src: state.profiles[row.steam_id]?.avatar, size: 'xs' }),
        h('span', { class: 'ellipsis' }, nameOf(row.steam_id, state) || row.name || row.steam_id))))) : h('p', { class: 'panel-empty' }, t('boardOpponentsNone')),
  });
}

/** Maps as a compact table with the best and the worst marked. */
function mapsPanel(data) {
  const rows = (data.maps || []).map(row => {
    const decided = row.wins + row.losses;
    return { ...row, total: row.total ?? decided, winRate: decided ? row.wins / decided : null };
  });
  const marks = bestWorst(rows);
  const shown = rows.filter((row, index) => index < 8 || row === marks?.best || row === marks?.worst);
  return panel({
    title: t('maps'), caption: t('byMatches'), className: 'dossier-maps',
    children: rows.length ? h('table', { class: 'data-table casual-map-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('mapFilter')),
        h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
        h('th', { scope: 'col', class: 'rate-col' }, t('winRate')))),
      h('tbody', null, shown.map(row => h('tr', { key: row.map },
        h('td', null, h('span', { class: 'cell-map' }, h('span', { class: 'ellipsis' }, row.map),
          marks?.best === row ? h('span', { class: 'map-mark is-best' }, t('mapBest')) : null,
          marks?.worst === row ? h('span', { class: 'map-mark is-worst' }, t('mapWorst')) : null)),
        h('td', { class: 'num-col' }, record(row.wins, row.losses)),
        h('td', { class: 'rate-col' }, h('span', { class: 'rate-cell' }, meter(row.winRate ?? 0, rateTone(row.winRate)),
          h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'))))))) : h('p', { class: 'panel-empty' }, t('mapsEmpty')),
  });
}

/** Your commanders in ranked games, with your record on each. */
function commandersPanel(state) {
  const rows = myCommanders(state.matches, ownerId(state)).slice(0, 8);
  return panel({
    title: t('myCommanders'), caption: t('myCommandersCaption'), className: 'my-commanders',
    children: rows.length ? h('table', { class: 'data-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('commanderFilter')),
        h('th', { scope: 'col', class: 'num-col' }, t('gamesCol')),
        h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
        h('th', { scope: 'col', class: 'rate-col' }, t('winRate')))),
      h('tbody', null, rows.map(row => h('tr', { key: row.slug },
        h('td', null, h('span', { class: 'ellipsis' }, commanderLabel(state, row.slug))),
        h('td', { class: 'num-col num' }, number(row.games)),
        h('td', { class: 'num-col' }, record(row.wins, row.losses)),
        h('td', { class: 'rate-col' }, h('span', { class: 'rate-cell' }, meter(row.winRate ?? 0, rateTone(row.winRate)),
          h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'))))))) : h('p', { class: 'panel-empty' }, t('myCommandersEmpty')),
  });
}

function seasonsPanel(state, data) {
  const rows = seasonTable(state.matches, data.steam_id);
  return panel({
    title: t('bySeasons'), caption: t('bySeasonsCaption'), className: 'profile-seasons',
    children: rows.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'data-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('season')),
        h('th', { scope: 'col', class: 'num-col' }, t('matchesPlayed')),
        h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
        h('th', { scope: 'col', class: 'rate-col' }, t('winRate')),
        h('th', { scope: 'col', class: 'num-col' }, t('seasonPoints')),
        h('th', { scope: 'col', class: 'num-col' }, t('peakScore')),
        h('th', { scope: 'col', class: 'num-col' }, t('bestStreak')))),
      h('tbody', null, rows.map(row => h('tr', { key: row.season },
        h('th', { scope: 'row' }, t('seasonN', { n: row.season })),
        h('td', { class: 'num-col num' }, number(row.total)),
        h('td', { class: 'num-col num' }, h('span', { class: 'tone-win' }, row.wins), ' – ', h('span', { class: 'tone-loss' }, row.losses)),
        h('td', { class: 'rate-col' }, h('span', { class: 'rate-cell' }, meter(row.winRate ?? 0, rateTone(row.winRate)),
          h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'))),
        h('td', { class: ['num-col', 'num', 'tone-' + (row.deltaSum > 0 ? 'win' : row.deltaSum < 0 ? 'loss' : 'neutral')] },
          row.deltaSum !== null ? signed(row.deltaSum) : '—'),
        h('td', { class: 'num-col num' }, row.peak !== null ? number(row.peak) : '—'),
        h('td', { class: 'num-col num' }, row.bestWinStreak ? number(row.bestWinStreak) : '—')))))) : h('p', { class: 'panel-empty' }, t('rivalsEmpty')),
  });
}

function gamesTable(state, data, scope) {
  const games = scopeMatches(data, scope);
  const limit = state.dossierUi.limit;
  const relation = row => row.relation === 'ally' ? chip(t('relationAlly'), { tone: 'accent' })
    : row.relation === 'opponent' ? chip(t('relationOpponent'), { tone: 'loss' }) : null;
  return panel({
    title: t('gamesByReplay'), caption: t('gamesByReplayCaption'), className: 'dossier-games',
    children: games.length ? [
      h('div', { class: 'table-scroll' }, h('table', { class: 'data-table analysis-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, t('dateCol')), h('th', { scope: 'col' }, t('mapCol')), h('th', { scope: 'col' }, t('resultCol')),
          METRICS.slice(0, 7).map(metric => h('th', { scope: 'col', class: 'num-col', key: metric.id, title: t('metricHint_' + metric.id) }, t('metric_' + metric.id))),
          h('th', { scope: 'col' }, t('formCol')))),
        // A replay's row never changes: it is built once per language.
        h('tbody', null, games.slice(0, limit).map(row => lazy('tr', { key: row.key, sig: row.key + '|' + getLanguage() }, () => h('tr', { class: 'is-link', onClick: () => { location.hash = routeHash('replay', row.key); } },
          h('td', { class: 'num muted nowrap' }, row.played ? dateCompact(stampDate(row.played)) : '—'),
          h('td', null, h('a', { class: 'cell-link ellipsis', href: routeHash('replay', row.key) }, row.map || '—'),
            h('small', { class: 'muted' }, ' ' + row.mode + (row.ranked ? ' · ' + t('rankedShort') : '')), ' ', relation(row)),
          h('td', null, h('span', { class: 'tone-' + (row.won === true ? 'win' : row.won === false ? 'loss' : 'neutral') },
            t(row.won === true ? 'resultWin' : row.won === false ? 'resultLoss' : 'resultUnknown'))),
          METRICS.slice(0, 7).map(metric => {
            const deviation = row.deviation?.[metric.id];
            return h('td', { class: 'num-col metric-cell', key: metric.id },
              h('span', { class: 'num' }, formatMetric(metric.kind, row.metrics?.[metric.id])),
              deviation ? h('small', { class: ['metric-dev', 'tone-' + deviationTone(deviation)] }, deviationText(deviation)) : null);
          }),
          h('td', null, formBadge(row.form)))))))),
      games.length > limit ? h('div', { class: 'panel-more' }, button({ label: t('showMore', { count: Math.min(60, games.length - limit) }), variant: 'ghost', size: 'sm',
        onClick: () => store.merge('dossierUi', { limit: limit + 60 }) })) : null,
    ] : h('p', { class: 'panel-empty' }, t('noGamesInScope')),
  });
}

/* ---------- View ---------- */

export function playerView(state, ctx) {
  const id = state.route.id;
  const entry = state.dossiers[id];
  if (!entry || (entry.loading && !entry.data)) return h('div', { class: 'panel' }, skeleton(6));
  if (entry.error && !entry.data) {
    return emptyState({ icon: 'user', title: t('dossierFailed'), text: entry.error,
      actions: [button({ label: t('refresh'), icon: 'refresh', onClick: () => loadDossier(id, true) })] });
  }
  const data = entry.data;
  const scope = dossierScope(data, state.dossierUi.scope);
  const duel = (data.matches || []).filter(m => m.mode === '1v1').length;
  const self = isOwnProfile(state, data.steam_id);
  if (!self && !state.profiles[id]) queueMicrotask(() => loadProfiles([id]));
  return h('div', { class: 'dossier' },
    hero(state, data),
    h('div', { class: 'toolbar' },
      segmented({ items: [{ id: 'duel', label: t('scopeDuel'), count: duel }, { id: 'team', label: t('scopeTeam'), count: data.matches.length - duel }],
        value: scope, label: t('scope'), size: 'sm', onChange: value => store.merge('dossierUi', { scope: value, limit: 40 }) }),
      h('span', { class: 'toolbar-note muted' }, state.app.players_status?.pending
        ? t('analysisQueue', { count: state.app.players_status.pending }) : t('analysisDone', { count: state.app.players_status?.analysed || 0 }))),
    norms(state, data, scope),
    self ? [
      h('div', { class: 'profile-grid' }, commandersPanel(state), stylePanel(state, data, { self: true })),
      h('div', { class: 'profile-grid' }, seasonsPanel(state, data), ratingPanel(state, data)),
      h('div', { class: 'profile-grid' }, rivalsPanel(state, ctx, state.matches), mapsPanel(data)),
    ] : [
      h('div', { class: 'profile-grid' }, meetingsPanel(state, data), stylePanel(state, data)),
      h('div', { class: 'dossier-grid' }, ratingPanel(state, data), recentOpponents(state, data), mapsPanel(data)),
    ],
    gamesTable(state, data, scope));
}
