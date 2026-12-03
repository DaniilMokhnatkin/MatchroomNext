// Lobby games: ordinary multiplayer matches, counted apart from ranked.
import { h, lazy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, number, percent, duration, time, dayLabel, getLanguage } from '../lib/i18n.js';
import {
  playable, filterGames, summarizeCasual, byMode, byMap, teammates, opponents, sortPeople, bestDuo, bestWorst,
  casualFacts, groupEvenings, isRestart, gameDate, MODES,
} from '../domain/casual.js';
import { isDeveloper } from '../domain/matches.js';
import { store, ownerId, nameOf, loadProfiles } from '../app/controller.js';
import { panel, stat, meter, segmented, select, emptyState, skeleton, avatar, button, iconButton, searchField, checkChip } from '../ui/components.js';
import { toolbar, dossierLink, devBadge } from './common.js';
import { routeHash } from '../lib/router.js';

const PAGE = 40;
const tone = rate => (rate === null ? 'neutral' : rate >= 0.5 ? 'win' : 'loss');
const setUi = patch => store.merge('casualUi', { ...patch, limit: PAGE });
const personName = (state, person) => nameOf(person.steam_id, state) || person.name || t('player');
const deltaText = delta => (delta > 0 ? '+' : delta < 0 ? '−' : '') + number(Math.round(Math.abs(delta) * 100)) + ' %';

function toTop() {
  document.querySelector('[data-scroll-root]')?.scrollTo({ top: 0, behavior: 'smooth' });
}

function rateCell(row) {
  return h('span', { class: 'rate-cell' }, meter(row.winRate ?? 0, tone(row.winRate)),
    h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'));
}

function record(row) {
  return h('span', { class: 'num' }, h('span', { class: 'tone-win' }, number(row.wins)), ' – ', h('span', { class: 'tone-loss' }, number(row.losses)));
}

/* ---------- Highlights ---------- */

function factCard(state, fact) {
  const pct = value => percent(value);
  const [title, value, text, iconName, patch] = {
    duo: () => [t('factDuoTitle'), personName(state, fact.person),
      t('factDuoText', { rate: pct(fact.person.winRate), usual: pct(fact.overall) }), 'user', { player: 'ally:' + fact.person.steam_id }],
    nemesis: () => [t('factLobbyNemesisTitle'), personName(state, fact.person),
      t('factLobbyNemesisText', { wins: fact.person.wins, losses: fact.person.losses }), 'swords', { player: 'opponent:' + fact.person.steam_id }],
    maps: () => [t('factMapsTitle'), fact.best.map,
      t('factMapsText', { rate: pct(fact.best.winRate), worst: fact.worst.map, worstRate: pct(fact.worst.winRate) }), 'map', { map: fact.best.map }],
    modes: () => [t('factModesTitle'), fact.best.mode,
      t('factModesText', { rate: pct(fact.best.winRate), worst: fact.worst.mode, worstRate: pct(fact.worst.winRate) }), 'trophy', { mode: fact.best.mode }],
  }[fact.kind]();
  return h('button', {
    type: 'button', class: 'fact-card', 'data-tone': fact.tone, key: fact.kind, title: t('showTheseGames'),
    onClick: () => { setUi(patch); toTop(); },
  },
  h('span', { class: 'fact-icon' }, icon(iconName, 'icon-sm')),
  h('span', { class: 'caps' }, title),
  h('strong', { class: 'fact-value ellipsis' }, value),
  h('small', { class: 'muted' }, text));
}

function highlights(state, games) {
  const facts = casualFacts(games);
  if (!facts.length) return null;
  return panel({
    title: t('casualHighlights'), caption: t('casualHighlightsCaption'), className: 'casual-facts',
    children: h('div', { class: 'fact-grid' }, facts.map(fact => factCard(state, fact))),
  });
}

/** One tile per mode with its record; a tile is also the mode filter. */
function modeTiles(all, ui) {
  const rows = byMode(filterGames(all, { days: Number(ui.days) || 0, player: ui.player, map: ui.map, query: ui.query }));
  const tiles = [...MODES, 'other']
    .map(mode => rows.find(row => row.mode === mode) || { mode, total: 0, wins: 0, losses: 0, winRate: null })
    .filter(row => row.total || MODES.includes(row.mode) || ui.mode === row.mode);
  return h('div', { class: 'mode-tiles', role: 'group', 'aria-label': t('mode') }, tiles.map(row => {
    const active = ui.mode === row.mode;
    return h('button', {
      type: 'button', key: row.mode, class: ['mode-tile', { 'is-active': active }], 'aria-pressed': String(active),
      disabled: !row.total && !active, title: active ? t('modeTileReset') : t('modeTileFilter'),
      onClick: () => setUi({ mode: active ? '' : row.mode }),
    },
    h('span', { class: 'mode-tile-head' },
      h('strong', null, row.mode === 'other' ? t('otherModes') : row.mode),
      h('span', { class: 'muted num' }, t('casualSub', { count: row.total }))),
    h('span', { class: ['mode-tile-rate', 'num', 'tone-' + tone(row.winRate)] }, row.winRate !== null ? percent(row.winRate) : '—'),
    meter(row.winRate ?? 0, tone(row.winRate)),
    h('span', { class: 'mode-tile-record muted num' }, `${number(row.wins)}–${number(row.losses)}`));
  }));
}

/* ---------- People and maps ---------- */

function peopleTable(state, rows, role, { duo = null, emptyKey }) {
  if (!rows.length) return h('p', { class: 'panel-empty' }, t(emptyKey));
  return h('table', { class: 'data-table casual-people' },
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, t('playerCol')),
      h('th', { scope: 'col', class: 'num-col' }, t('gamesCol')),
      h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
      h('th', { scope: 'col', class: 'rate-col' }, t('winRate')),
      h('th', { scope: 'col', class: 'num-col', title: t(role === 'ally' ? 'chemistryHint' : 'rivalDeltaHint') }, t('vsUsual')),
      h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, t('actions'))))),
    h('tbody', null, rows.map(row => {
      const name = personName(state, row);
      const filter = () => { setUi({ player: role + ':' + row.steam_id }); toTop(); };
      return h('tr', { key: row.steam_id, class: ['is-link', { 'is-best': duo?.steam_id === row.steam_id }], onClick: filter },
        h('td', null, h('span', { class: 'cell-player' },
          dossierLink(row.steam_id, avatar({ name, src: state.profiles[row.steam_id]?.avatar, size: 'sm', dev: isDeveloper(row.steam_id) }), { nested: true }),
          h('a', { class: 'cell-link ellipsis', href: routeHash('player', row.steam_id), title: t('openDossier'), onClick: event => event.stopPropagation() }, name),
          devBadge(row.steam_id, { compact: true }),
          duo?.steam_id === row.steam_id ? h('span', { class: 'best-duo', title: t('bestDuo') }, icon('star', 'icon-sm'), h('span', { class: 'sr-only' }, t('bestDuo'))) : null)),
        h('td', { class: 'num-col num' }, number(row.total)),
        h('td', { class: 'num-col' }, record(row)),
        h('td', { class: 'rate-col' }, rateCell(row)),
        h('td', { class: ['num-col', 'num', 'tone-' + (row.delta === null || Math.abs(row.delta) < 0.03 ? 'neutral' : row.delta > 0 ? 'win' : 'loss')] },
          row.delta === null ? '—' : deltaText(row.delta)),
        h('td', { class: 'cell-actions' }, iconButton({
          icon: 'filter', label: t(role === 'ally' ? 'gamesWith' : 'gamesAgainst', { name }),
          onClick: event => { event.stopPropagation(); filter(); },
        })));
    })));
}

function peoplePanel(state, games, role, ui) {
  const ally = role === 'ally';
  // The person the page is filtered by is in every game: their own row says nothing.
  const chosen = ui.player === role + ':' + ui.player.split(':')[1] ? ui.player.split(':')[1] : '';
  const all = (ally ? teammates(games) : opponents(games)).filter(row => row.steam_id !== chosen);
  const sort = ally ? ui.mateSort : ui.rivalSort;
  const rows = sortPeople(all, sort).slice(0, 8);
  return panel({
    title: t(ally ? 'teammates' : 'lobbyOpponents'), caption: t(ally ? 'teammatesCaption' : 'byMeetings'),
    className: ally ? 'casual-mates' : 'casual-rivals',
    actions: segmented({
      size: 'sm', label: t('sortBy'), value: sort,
      items: [{ id: 'games', label: t(ally ? 'sortGames' : 'sortMeetings') }, { id: ally ? 'best' : 'tough', label: t(ally ? 'sortBest' : 'sortTough') }],
      onChange: value => store.merge('casualUi', { [ally ? 'mateSort' : 'rivalSort']: value }),
    }),
    children: peopleTable(state, rows, role, { duo: ally ? bestDuo(all) : null, emptyKey: ally ? 'teammatesEmpty' : 'rivalsEmpty' }),
  });
}

function mapsPanel(games, ui) {
  const all = byMap(games);
  const marks = bestWorst(all);
  // The best and the worst map stay in view even when they are not among the most played.
  const rows = ui.mapsAll ? all : all.filter((row, index) => index < 8 || row === marks?.best || row === marks?.worst);
  return panel({
    title: t('maps'), caption: t('byMatches'), className: 'casual-maps',
    children: [
      h('table', { class: 'data-table casual-map-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, t('mapFilter')),
          h('th', { scope: 'col', class: 'num-col' }, t('gamesCol')),
          h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
          h('th', { scope: 'col', class: 'rate-col' }, t('winRate')))),
        h('tbody', null, rows.map(row => h('tr', {
          key: row.map, class: 'is-link', onClick: () => { setUi({ map: row.map }); toTop(); },
        },
        h('td', null, h('span', { class: 'cell-map' },
          h('button', { type: 'button', class: 'cell-link ellipsis', title: t('showTheseGames') }, row.map),
          marks?.best.map === row.map ? h('span', { class: 'map-mark is-best' }, t('mapBest')) : null,
          marks?.worst.map === row.map ? h('span', { class: 'map-mark is-worst' }, t('mapWorst')) : null)),
        h('td', { class: 'num-col num' }, number(row.total)),
        h('td', { class: 'num-col' }, record(row)),
        h('td', { class: 'rate-col' }, rateCell(row)))))),
      all.length > 8 ? h('div', { class: 'panel-more' }, button({
        label: ui.mapsAll ? t('showLess') : t('showAllMaps', { count: all.length }), variant: 'ghost', size: 'sm',
        onClick: () => store.merge('casualUi', { mapsAll: !ui.mapsAll }),
      })) : null,
    ],
  });
}

/* ---------- Evenings ---------- */

function faces(state, players) {
  if (!players.length) return null;
  const single = players.length === 1;
  return h('span', { class: ['face-stack', { 'is-single': single }] },
    players.slice(0, 4).map(p => {
      const name = nameOf(p.steam_id, state) || p.name || t('player');
      return dossierLink(p.steam_id, avatar({ name, src: state.profiles[p.steam_id]?.avatar, size: 'xs', dev: isDeveloper(p.steam_id) }),
        { nested: true, className: 'face', title: name + ' · ' + t('openDossier') });
    }),
    players.length > 4 ? h('span', { class: 'face-more num' }, '+' + (players.length - 4)) : null,
    single ? h('span', { class: 'face-name ellipsis' }, nameOf(players[0].steam_id, state) || players[0].name || t('player')) : null);
}

function gameRow(state, game) {
  // A game never changes; only the names and faces of its players do. The row is built
  // again only then: the list holds hundreds of rows with up to eight faces each.
  const people = game.players.filter(p => p.role === 'ally' || p.role === 'opponent');
  const sig = [game.id, game.result, game.duration, getLanguage(),
    ...people.map(p => p.steam_id + ':' + (nameOf(p.steam_id, state) || p.name || '') + ':' + (state.profiles[p.steam_id]?.avatar || ''))].join('|');
  return lazy('a', { key: game.id, sig }, () => gameRowBlock(state, game));
}

function gameRowBlock(state, game) {
  const mates = game.players.filter(p => p.role === 'ally');
  const rivals = game.players.filter(p => p.role === 'opponent');
  const restart = isRestart(game);
  const result = game.result === 'win' || game.result === 'loss' ? game.result : 'unknown';
  const date = gameDate(game);
  const names = list => list.map(p => nameOf(p.steam_id, state) || p.name).filter(Boolean).join(', ');
  return h('a', {
    class: ['casual-row', { 'is-restart': restart }], 'data-result': result, href: routeHash('replay', game.file),
    title: [mates.length ? t('withTeam', { names: names(mates) }) : '', t('againstTeam', { names: names(rivals) || '—' })].filter(Boolean).join(' · '),
  },
  h('span', { class: 'recent-mark', 'aria-hidden': 'true' }),
  h('span', { class: 'casual-result' }, restart ? t('restartShort') : t(result === 'win' ? 'resultWin' : result === 'loss' ? 'resultLoss' : 'resultUnknown')),
  h('span', { class: 'casual-map ellipsis' }, h('strong', null, game.map || '—'), h('small', { class: 'muted' }, game.mode)),
  h('span', { class: 'casual-teams' },
    faces(state, mates) || h('span', { class: 'face-stack' }),
    h('span', { class: 'casual-vs muted' }, 'vs'),
    faces(state, rivals) || h('span', { class: 'muted' }, '—')),
  h('span', { class: 'num muted casual-length' }, game.duration ? duration(game.duration) : '—'),
  h('time', { class: 'num muted' }, date ? time(date) : '—'));
}

function eveningHead(session) {
  const start = session.startAt !== null ? new Date(session.startAt) : null;
  const end = session.endAt !== null ? new Date(session.endAt) : null;
  const span = start && end && time(start) !== time(end) ? time(start) + '–' + time(end) : start ? time(start) : '';
  return h('h3', { class: 'evening-head', key: 'evening:' + session.games[0].id },
    h('span', { class: 'caps' }, start ? dayLabel(start) + ', ' + span : dayLabel(null)),
    h('span', { class: 'session-score num' },
      h('span', { class: 'tone-win' }, number(session.wins)), h('span', { class: 'muted' }, '–'), h('span', { class: 'tone-loss' }, number(session.losses))));
}

function eveningsPanel(state, games, ui) {
  const rows = [];
  let shown = 0, more = 0;
  for (const session of groupEvenings(games)) {
    const visible = ui.restarts ? session.games : session.games.filter(game => !isRestart(game));
    if (!visible.length && !session.restarts) continue;
    if (shown >= ui.limit) { more += visible.length; continue; }
    rows.push(eveningHead(session));
    for (const game of visible) {
      if (shown >= ui.limit) { more++; continue; }
      rows.push(gameRow(state, game));
      shown++;
    }
    if (!ui.restarts && session.restarts) {
      rows.push(h('button', {
        type: 'button', class: 'restarts-row', key: 'restarts:' + session.games[0].id,
        onClick: () => store.merge('casualUi', { restarts: true }),
      }, icon('refresh', 'icon-sm'), t('hiddenRestarts', { count: session.restarts })));
    }
  }
  const restarts = games.filter(isRestart).length;
  return panel({
    title: t('evenings'), caption: t('eveningsCaption'), className: 'casual-recent',
    actions: restarts ? checkChip({ checked: !!ui.restarts, label: t('showRestarts', { count: restarts }), icon: 'refresh',
      onChange: value => store.merge('casualUi', { restarts: value }) }) : null,
    children: [
      h('div', { class: 'casual-list' }, rows),
      more ? h('div', { class: 'panel-more' }, button({
        label: t('showMore', { count: Math.min(60, more) }), variant: 'ghost', size: 'sm',
        onClick: () => store.merge('casualUi', { limit: ui.limit + 60 }),
      })) : null,
    ],
  });
}

/* ---------- Filters ---------- */

function activeFilters(state, all, ui, stats) {
  const chips = [];
  if (ui.player) {
    const [role, id] = ui.player.split(':');
    const person = all.flatMap(game => game.players).find(p => p.steam_id === id) || { steam_id: id };
    const label = t(role === 'ally' ? 'withPlayer' : 'againstPlayer', { name: personName(state, person) })
      + ' · ' + `${number(stats.wins)}–${number(stats.losses)}` + (stats.winRate !== null ? ' · ' + percent(stats.winRate) : '');
    chips.push({ key: 'player', label, icon: role === 'ally' ? 'user' : 'swords' });
  }
  if (ui.map) chips.push({ key: 'map', label: ui.map, icon: 'map' });
  if (ui.mode) chips.push({ key: 'mode', label: ui.mode === 'other' ? t('otherModes') : ui.mode, icon: 'trophy' });
  if (!chips.length) return null;
  return h('div', { class: 'casual-chips' },
    chips.map(item => h('button', {
      type: 'button', class: 'filter-chip', key: item.key, title: t('clearFilter'), 'aria-label': t('clearFilter') + ': ' + item.label,
      onClick: () => setUi({ [item.key]: '' }),
    }, icon(item.icon, 'icon-sm'), h('span', { class: 'ellipsis' }, item.label), icon('close', 'icon-sm filter-chip-x'))),
    chips.length > 1 ? button({ label: t('resetFilters'), variant: 'link', size: 'sm', onClick: () => setUi({ player: '', map: '', mode: '', query: '' }) }) : null);
}

/* ---------- View ---------- */

export function casualHeadline(state) {
  const games = playable(state.casual.games, ownerId(state));
  return t('casualSub', { count: games.length });
}

export function casualView(state) {
  const ui = state.casualUi;
  if (!state.casual.loaded) return h('div', { class: 'panel' }, skeleton(4));
  const all = playable(state.casual.games, ownerId(state));
  const status = state.casual.status || {};
  if (!all.length) {
    return emptyState({ icon: 'trophy', title: t('casualEmptyTitle'),
      text: status.scanning ? t('casualScanning', { count: status.pending || 0 }) : t('casualEmptyText') });
  }
  const games = filterGames(all, { mode: ui.mode, days: Number(ui.days) || 0, player: ui.player, map: ui.map, query: ui.query });
  const stats = summarizeCasual(games);
  const streak = stats.streak.type ? t(stats.streak.type === 'win' ? 'streakWins' : 'streakLosses', { count: stats.streak.count }) : t('streakNone');

  // Avatars of the people on screen: the tables and the newest games.
  const ids = [...teammates(games).slice(0, 8), ...opponents(games).slice(0, 8)].map(row => row.steam_id)
    .concat(games.slice(0, 20).flatMap(game => game.players.filter(p => p.role !== 'self').map(p => p.steam_id)));
  const missing = [...new Set(ids)].filter(id => id && !state.profiles[id]);
  if (missing.length) queueMicrotask(() => loadProfiles(missing.slice(0, 24)));

  return h('div', { class: 'casual' },
    toolbar(
      searchField({ id: 'casualSearch', value: ui.query, placeholder: t('casualSearchPlaceholder'), shortcut: '/', onInput: value => setUi({ query: value }) }),
      [
        select({ value: String(ui.days || 0), label: t('period'), onChange: value => setUi({ days: Number(value) }),
          options: [{ value: '0', label: t('periodAll') }, { value: '90', label: t('periodDays', { count: 90 }) },
            { value: '30', label: t('periodDays', { count: 30 }) }, { value: '7', label: t('periodDays', { count: 7 }) }] }),
        status.scanning ? h('span', { class: 'toolbar-note muted' }, icon('refresh', 'spin icon-sm'), t('casualScanning', { count: status.pending || 0 })) : null,
      ]),
    activeFilters(state, all, ui, stats),
    modeTiles(all, ui),
    games.length ? [
      h('div', { class: 'kpi-row' },
        stat({ label: t('gamesPlayed'), value: number(stats.total),
          sub: stats.restarts ? t('restartsSub', { count: stats.restarts }) : stats.unknown ? t('withoutResult', { count: stats.unknown }) : t('lobbyOnly') }),
        stat({ label: t('recordCol'), value: `${number(stats.wins)}–${number(stats.losses)}`, sub: streak }),
        stat({ label: t('winRate'), value: stats.winRate !== null ? percent(stats.winRate) : '—', tone: tone(stats.winRate), sub: t('decidedOnly') }),
        stat({ label: t('avgLength'), value: stats.avgDuration ? duration(Math.round(stats.avgDuration)) : '—', sub: t('perGame') })),
      stats.form.length ? h('ol', { class: 'form-strip form-strip-wide', 'aria-label': t('form') }, stats.form.map(item => h('li', { key: item.id },
        h('span', { class: 'form-cell', 'data-result': item.result, title: (item.map || '') + (item.date ? ' · ' + dayLabel(item.date) + ' ' + time(item.date) : '') },
          t(item.result === 'win' ? 'letterWin' : 'letterLoss'))))) : null,
      highlights(state, games),
      h('div', { class: 'casual-grid' },
        peoplePanel(state, games, 'ally', ui),
        peoplePanel(state, games, 'opponent', ui)),
      mapsPanel(games, ui),
      eveningsPanel(state, games, ui),
    ] : emptyState({ icon: 'trophy', title: t('casualNoneFiltered'), text: t('casualNoneFilteredText'),
      actions: button({ label: t('resetFilters'), variant: 'primary', onClick: () => setUi({ player: '', map: '', mode: '', query: '', days: 0 }) }) }));
}
