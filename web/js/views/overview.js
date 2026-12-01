// Overview: the season at a glance — rank, rating trend, form, rivals, maps.
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, number, signed, percent, dateCompact, time, getLanguage } from '../lib/i18n.js';
import { routeHash } from '../lib/router.js';
import { summarize, opponentStats, mapStats, seasonsOf, pair, outcome, ratingChange, historicalRating } from '../domain/matches.js';
import { currentSession, seasonFacts, rankGoals, dailyTip } from '../domain/overview.js';
import { store, ownerId, ownerRating, nameOf, playerName, openSettings, toggleWatch, loadProfiles } from '../app/controller.js';
import { panel, button, chip, select, meter, emptyState, skeleton, avatar, hint, callout, segmented } from '../ui/components.js';
import { ratingChart } from '../ui/charts.js';
import { resultLetter, resultText, deltaShort, deltaTone, toolbar, devBadge, dossierLink } from './common.js';

/** "13 points to №64" (or "first place") when the measured gap belongs to the current place. */
export function rankGap(state, rank) {
  const gap = state.app.owner_rank_gap;
  if (!gap || !rank || Number(gap.rank) !== Number(rank)) return null;
  if (gap.status === 'top') return h('span', { class: 'rank-gap is-top' }, icon('trophy', 'icon-sm'), t('rankGapTop'));
  if (gap.status !== 'ok' || !gap.leader_above || gap.points_to_overtake === null || gap.points_to_overtake === undefined) return null;
  return h('span', { class: 'rank-gap', title: t('rankGapHint', { rank: number(gap.leader_above.rank), score: number(gap.leader_above.score) }) },
    icon('trendUp', 'icon-sm'), t('rankGap', { count: gap.points_to_overtake, rank: number(gap.leader_above.rank) }));
}

export function overviewScope(state) {
  const seasons = seasonsOf(state.matches);
  const active = Number(state.app.active_season);
  const chosen = state.overviewUi.season;
  if (chosen === 'all') return { season: 'all', seasons };
  if (chosen && seasons.includes(Number(chosen))) return { season: Number(chosen), seasons };
  return { season: seasons.includes(active) ? active : seasons[0] ?? active, seasons };
}

function daysLeft(state) {
  const end = Date.parse(state.app.season_end || '');
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - Date.now()) / 86400000));
}

function seasonHero(state, ctx, scope, matches, stats) {
  const own = ownerId(state);
  const isActive = scope.season !== 'all' && Number(scope.season) === Number(state.app.active_season);
  let rank = null, score = null, rankNote = '';
  if (isActive) {
    const live = ownerRating(state);
    rank = live.rank; score = live.score;
    rankNote = t(live.fresh ? 'rankNow' : 'rankCached');
  } else if (matches.length) {
    const latest = matches[0];
    const past = historicalRating(latest, pair(latest, own)[0]);
    rank = past?.rank || null; score = past?.score ?? null;
    rankNote = t('rankAtLastMatch');
  }
  const left = daysLeft(state);
  const seasonLabel = scope.season === 'all' ? t('allSeasons') : t('seasonN', { n: scope.season });

  const range = state.overviewUi.range || 'season';
  const since = range === 'season' ? 0 : Date.now() - (range === 'week' ? 7 : 30) * 86400000;
  const series = stats.series.filter(point => !since || (point.date && point.date.getTime() >= since));
  const chartLabel = t('ratingChartLabel', { count: series.length });
  const chartArea = series.length >= 2
    ? ratingChart(series, {
      label: chartLabel, dots: true, peakLabel: t('peakShort'),
      sig: [getLanguage(), scope.season, range, series.map(p => p.id + p.score).join('|')].join(':'),
      onSelect: id => ctx.router.go('matches', id),
    })
    : h('div', { class: 'chart-empty' }, icon('activity', 'icon-lg'), h('p', null, t(stats.series.length >= 2 ? 'ratingChartEmptyRange' : 'ratingChartEmpty')));

  return h('section', { class: 'hero panel' },
    h('div', { class: 'hero-summary' },
      h('div', { class: 'hero-season' },
        h('span', { class: 'caps' }, seasonLabel),
        isActive ? chip(left !== null ? t('daysLeft', { count: left }) : t('seasonCurrent'), { tone: 'accent' }) : chip(t('seasonArchive'))),
      h('div', { class: 'hero-rank' },
        h('span', { class: 'hero-rank-value num' }, rank ? '№ ' + number(rank) : '—'),
        h('span', { class: 'hero-rank-note' }, rank ? rankNote : t('rankUnknown')),
        rankGap(state, rank)),
      h('dl', { class: 'hero-facts' },
        h('div', null, h('dt', { class: 'caps' }, t('score')), h('dd', { class: 'num' }, score !== null ? number(score) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('seasonDelta')),
          h('dd', { class: ['num', stats.deltaSum > 0 ? 'tone-win' : stats.deltaSum < 0 ? 'tone-loss' : ''] }, stats.deltaSum !== null ? signed(stats.deltaSum) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('peakScore')), h('dd', { class: 'num' }, stats.peak !== null ? number(stats.peak) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('matchesPlayed')), h('dd', { class: 'num' }, number(stats.total))))),
    h('div', { class: 'hero-chart' },
      h('div', { class: 'hero-chart-head' },
        h('span', { class: 'caps' }, t('ratingTrend')),
        h('div', { class: 'hero-chart-tools' },
          stats.series.length >= 2 ? segmented({
            size: 'sm', label: t('chartPeriod'), value: range, onChange: value => store.merge('overviewUi', { range: value }),
            items: [{ id: 'week', label: t('period7') }, { id: 'month', label: t('period30') }, { id: 'season', label: t('periodSeason') }],
          }) : null,
          hint(t('ratingTrendHint'), t('aboutData'), { end: true }))),
      chartArea));
}

function formPanel(state, stats, matches) {
  const streak = stats.streak;
  const own = ownerId(state);
  const byId = new Map(matches.map(match => [match.match_id, match]));
  const details = item => {
    const match = byId.get(item.id);
    const change = match ? ratingChange(match, pair(match, own)[0]?.steam_id) : null;
    const rival = match ? pair(match, own)[1] : null;
    return {
      title: [resultText(item.result), rival ? t('liveVs', { name: playerName(rival, state) }) : null, item.map,
        change?.kind === 'confirmed' ? signed(change.value) : null, item.date ? dateCompact(item.date) : null].filter(Boolean).join(' · '),
      delta: change?.kind === 'confirmed' ? change.value : null,
    };
  };
  const cells = stats.form.map(item => ({ item, ...details(item) }));
  const known = cells.filter(cell => cell.delta !== null);
  const total = known.reduce((sum, cell) => sum + cell.delta, 0);
  const streakText = streak.type
    ? t(streak.type === 'win' ? 'streakWins' : 'streakLosses', { count: streak.count })
    : t('streakNone');
  return panel({
    title: t('form'), caption: t('lastN', { count: stats.form.length }), className: 'form-panel',
    children: [
      h('ol', { class: 'form-strip', 'aria-label': t('form') },
        cells.map(({ item, title }) => h('li', { key: item.id },
          h('a', { class: 'form-cell', 'data-result': item.result, href: routeHash('matches', item.id), title, 'aria-label': title },
            resultLetter(item.result))))),
      h('div', { class: 'form-streak', 'data-tone': streak.type || 'none' }, icon('flame', 'icon-sm'), h('span', null, streakText),
        known.length ? h('span', { class: ['form-total', 'num', total > 0 ? 'tone-win' : total < 0 ? 'tone-loss' : 'muted'] },
          t('formTotal', { value: signed(total), count: cells.length })) : null),
      h('div', { class: 'form-record' },
        h('div', null, h('span', { class: 'num tone-win' }, number(stats.wins)), h('small', null, t('winsShort', { count: stats.wins }))),
        h('div', null, h('span', { class: 'num tone-loss' }, number(stats.losses)), h('small', null, t('lossesShort', { count: stats.losses }))),
        h('div', null, h('span', { class: 'num' }, number(stats.draws)), h('small', null, t('drawsShort', { count: stats.draws })))),
      h('div', { class: 'form-rate' },
        h('div', { class: 'form-rate-head' }, h('span', { class: 'caps' }, t('winRate')),
          h('strong', { class: 'num' }, stats.winRate !== null ? percent(stats.winRate) : '—')),
        meter(stats.winRate ?? 0, 'win')),
    ],
  });
}

const PARTS = { night: 'partNight', morning: 'partMorning', day: 'partDay', evening: 'partEvening' };

/** One line on top: the thing worth knowing before the next game. */
function tipBar(tip) {
  if (!tip) return null;
  const params = { ...tip, rate: tip.rate !== undefined ? percent(tip.rate) : undefined, delta: tip.delta !== undefined ? signed(tip.delta) : undefined,
    part: tip.part ? t(PARTS[tip.part]) : undefined, rank: tip.rank !== undefined ? number(tip.rank) : undefined };
  return h('div', { class: 'tip', 'data-tone': tip.tone, role: 'status' },
    icon(tip.tone === 'warning' ? 'alert' : tip.tone === 'win' ? 'flame' : 'trendUp', 'icon-sm'),
    h('span', null, t(tip.key, params)));
}

/** Today's games: count, score, points and how the place moved. */
export function sessionPanel(state, ctx, session) {
  if (!session) return null;
  const own = ownerId(state);
  const current = ownerRating(state).rank;
  const clockOf = at => time(new Date(at));
  const span = session.active
    ? clockOf(session.startAt) + ' – ' + clockOf(session.endAt)
    : dateCompact(new Date(session.endAt)) + ' · ' + clockOf(session.startAt) + ' – ' + clockOf(session.endAt);
  const moved = session.active && session.startRank && current ? session.startRank - current : null;
  return panel({
    title: t(session.active ? 'sessionToday' : 'sessionLast'), caption: span, className: 'session-panel',
    children: [
      h('dl', { class: 'session-facts' },
        h('div', null, h('dt', { class: 'caps' }, t('matchesPlayed')), h('dd', { class: 'num' }, number(session.matches.length))),
        h('div', null, h('dt', { class: 'caps' }, t('recordCol')),
          h('dd', { class: 'num' }, h('span', { class: 'tone-win' }, session.wins), ' – ', h('span', { class: 'tone-loss' }, session.losses))),
        h('div', null, h('dt', { class: 'caps' }, t('score')),
          h('dd', { class: ['num', session.delta > 0 ? 'tone-win' : session.delta < 0 ? 'tone-loss' : ''] }, session.delta !== null ? signed(session.delta) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('placeShort')),
          h('dd', { class: 'num' }, session.startRank && current && session.active
            ? h('span', null, '№' + number(session.startRank), h('span', { class: 'muted' }, ' → '), '№' + number(current))
            : current ? '№' + number(current) : '—',
          moved ? h('small', { class: moved > 0 ? 'tone-win' : 'tone-loss' }, ' ' + (moved > 0 ? '▲' : '▼') + number(Math.abs(moved))) : null))),
      h('ul', { class: 'session-games' }, session.matches.slice(0, 6).map(match => {
        const result = outcome(match, own);
        const [left, right] = pair(match, own);
        const change = ratingChange(match, left?.steam_id);
        return h('li', { key: match.match_id },
          h('a', { class: 'session-game', 'data-result': result, href: routeHash('matches', match.match_id) },
            h('span', { class: 'form-cell', 'data-result': result }, resultLetter(result)),
            h('span', { class: 'ellipsis' }, right ? playerName(right, state) : '—'),
            h('span', { class: 'muted ellipsis' }, match.map || ''),
            h('span', { class: ['num', 'session-delta', 'tone-' + deltaTone(change)] }, deltaShort(change))));
      })),
    ],
  });
}

/** Places within reach: the player above and the season milestones, in wins. */
function goalsPanel(state, stats, goals) {
  if (!goals) return null;
  return panel({
    title: t('goalsTitle'), caption: t('goalsCaption', { value: signed(Math.round(goals.perWin)) }), className: 'goals-panel',
    actions: hint(t('goalsHint'), t('aboutData'), { end: true }),
    children: goals.top
      ? h('p', { class: 'goals-top' }, icon('trophy'), t('rankGapTop'))
      : goals.goals.length ? h('ol', { class: 'goal-list' }, goals.goals.map(goal => h('li', { key: goal.rank, class: ['goal', { 'is-next': goal.next }] },
        h('span', { class: 'goal-rank num' }, '№' + number(goal.rank)),
        h('span', { class: 'goal-text' }, h('strong', { class: 'num' }, t('pointsN', { count: goal.points })),
          h('small', { class: 'muted' }, goal.next ? t('goalNext') : t('goalMilestone', { rank: number(goal.rank) }))),
        h('span', { class: 'goal-wins chip' + (goal.wins <= 2 ? ' chip-accent' : '') }, t('goalWins', { count: goal.wins })))))
        : h('p', { class: 'panel-empty' }, t('goalsUnknown')),
  });
}

const FACT_ICONS = { tilt: 'flame', time: 'clock', maps: 'map', nemesis: 'swords', favourite: 'star', tiers: 'trendUp' };

function factCard(state, fact) {
  const pct = value => percent(value);
  const body = {
    tilt: () => [t('factTiltTitle'), pct(fact.afterLoss), t('factTiltText', { win: pct(fact.afterWin) })],
    time: () => [t('factTimeTitle', { part: t(PARTS[fact.best.id]) }), pct(fact.best.rate), t('factTimeText', { part: t(PARTS[fact.worst.id]), rate: pct(fact.worst.rate) })],
    maps: () => [t('factMapsTitle'), fact.best.map, t('factMapsText', { rate: pct(fact.best.winRate), worst: fact.worst.map, worstRate: pct(fact.worst.winRate) })],
    nemesis: () => [t('factNemesisTitle'), fact.rival.name || t('player'), t('factRecord', { wins: fact.rival.wins, losses: fact.rival.losses })],
    favourite: () => [t('factFavouriteTitle'), fact.rival.name || t('player'), t('factRecord', { wins: fact.rival.wins, losses: fact.rival.losses })],
    tiers: () => [t('factTiersTitle'), pct(fact.stronger.rate), t('factTiersText', { rate: pct(fact.weaker.rate) })],
  }[fact.kind]();
  const [title, value, text] = body;
  const link = fact.rival?.steam_id ? routeHash('player', fact.rival.steam_id) : null;
  return h(link ? 'a' : 'div', { class: 'fact-card', 'data-tone': fact.tone, href: link, key: fact.kind },
    h('span', { class: 'fact-icon' }, icon(FACT_ICONS[fact.kind] || 'info', 'icon-sm')),
    h('span', { class: 'caps' }, title),
    h('strong', { class: 'fact-value ellipsis' }, value),
    h('small', { class: 'muted' }, text));
}

function factsPanel(state, facts) {
  return panel({
    title: t('factsTitle'), caption: t('factsCaption'), className: 'facts-panel',
    children: facts.length ? h('div', { class: 'fact-grid' }, facts.map(fact => factCard(state, fact)))
      : h('p', { class: 'panel-empty' }, t('factsEmpty')),
  });
}

export function rivalsPanel(state, ctx, matches) {
  const own = ownerId(state);
  const rows = opponentStats(matches, own, id => nameOf(id, state)).slice(0, 7);
  queueMicrotask(() => loadProfiles(rows.map(row => row.steam_id)));
  return panel({
    title: t('rivals'), caption: t('byMeetings'), className: 'rivals-panel',
    children: rows.length ? h('table', { class: 'data-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('opponentCol')),
        h('th', { scope: 'col', class: 'num-col' }, t('meetingsCol')),
        h('th', { scope: 'col', class: 'num-col' }, t('recordCol')),
        h('th', { scope: 'col', class: 'rate-col' }, t('winRate')))),
      h('tbody', null, rows.map(row => h('tr', {
        key: row.key, class: 'is-link',
        onClick: () => ctx.openOpponent(row.steam_id, row.lastId),
      },
      // The name is the keyboard and screen-reader target; its click bubbles to the row handler above.
      h('td', null, h('span', { class: 'cell-player' },
        dossierLink(row.steam_id, avatar({ name: row.name, src: state.profiles[row.steam_id]?.avatar, size: 'sm' }), { nested: true }),
        h('button', { type: 'button', class: 'cell-link ellipsis' }, row.name || t('player')),
        devBadge(row.steam_id, { compact: true }),
        row.steam_id ? h('a', { class: 'icon-link', href: routeHash('player', row.steam_id), 'aria-label': t('openDossier'), title: t('openDossier'), onClick: event => event.stopPropagation() }, icon('user', 'icon-sm')) : null)),
      h('td', { class: 'num-col num' }, number(row.total)),
      h('td', { class: 'num-col num' }, h('span', { class: 'tone-win' }, row.wins), ' – ', h('span', { class: 'tone-loss' }, row.losses)),
      h('td', { class: 'rate-col' }, h('span', { class: 'rate-cell' }, meter(row.winRate ?? 0, row.winRate === null ? 'neutral' : row.winRate >= 0.5 ? 'win' : 'loss'),
        h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'))))))) : h('p', { class: 'panel-empty' }, t('rivalsEmpty')),
  });
}

function mapsPanel(state, matches) {
  const rows = mapStats(matches, ownerId(state)).slice(0, 6);
  return panel({
    title: t('maps'), caption: t('byMatches'), className: 'maps-panel',
    children: rows.length ? h('ul', { class: 'bar-list' }, rows.map(row => h('li', { key: row.map, class: 'bar-item' },
      h('div', { class: 'bar-item-head' },
        h('span', { class: 'ellipsis' }, row.map),
        h('span', { class: 'num muted' }, t('matchesCount', { count: row.total }))),
      h('div', { class: 'bar-item-body' },
        meter(row.winRate ?? 0, row.winRate === null ? 'neutral' : row.winRate >= 0.5 ? 'win' : 'loss'),
        h('span', { class: 'num' }, row.winRate !== null ? percent(row.winRate) : '—'))))) : h('p', { class: 'panel-empty' }, t('mapsEmpty')),
  });
}

function onboarding(state, ctx) {
  const watch = state.app.watch || { folders: [] };
  const found = (watch.folders || []).length > 0;
  return h('div', { class: 'onboarding' },
    emptyState({
      icon: 'history', title: t('overviewEmptyTitle'), text: t('overviewEmptyText'),
      actions: [
        button({ label: t('addReplay'), icon: 'upload', variant: 'primary', onClick: () => ctx.pickFiles() }),
        button({ label: t('settings'), icon: 'settings', onClick: openSettings }),
      ],
    }),
    h('ol', { class: 'steps' },
      h('li', { class: ['step', { 'is-done': found }] }, h('span', { class: 'step-mark' }, found ? icon('check', 'icon-sm') : '1'),
        h('div', null, h('strong', null, found ? t('stepFolderFound') : t('stepFolderMissing')),
          h('small', null, found ? (watch.folders || []).join(', ') : t('stepFolderHint')))),
      h('li', { class: ['step', { 'is-done': watch.enabled }] }, h('span', { class: 'step-mark' }, watch.enabled ? icon('check', 'icon-sm') : '2'),
        h('div', null, h('strong', null, watch.enabled ? t('stepWatchOn') : t('stepWatchOff')),
          h('small', null, t('stepWatchHint')),
          !watch.enabled ? button({ label: t('enable'), size: 'sm', onClick: toggleWatch }) : null)),
      h('li', { class: 'step' }, h('span', { class: 'step-mark' }, '3'),
        h('div', null, h('strong', null, t('stepPlay')), h('small', null, t('stepPlayHint'))))));
}

export function overviewView(state, ctx) {
  if (!state.loaded) return h('div', { class: 'overview' }, h('div', { class: 'panel' }, skeleton(4)));
  if (!state.matches.length) return onboarding(state, ctx);
  const scope = overviewScope(state);
  const matches = scope.season === 'all' ? state.matches : state.matches.filter(m => Number(m.season) === Number(scope.season));
  const stats = summarize(matches, ownerId(state));
  const options = [
    ...scope.seasons.map(season => ({ value: String(season), label: t('seasonN', { n: season }) + (season === Number(state.app.active_season) ? ' · ' + t('current') : '') })),
    { value: 'all', label: t('allSeasons') },
  ];
  return h('div', { class: 'overview' },
    toolbar(
      select({ value: String(scope.season), options, label: t('season'), onChange: value => store.merge('overviewUi', { season: value }) }),
      h('span', { class: 'toolbar-note muted' }, matches.length ? t('basedOnMatches', { count: matches.length }) : t('noMatchesInSeason'))),
    // From season 45 on Forts hides each board's name until the season starts.
    state.app.season_board_known === false && Number(scope.season) === Number(state.app.active_season)
      ? callout({ tone: 'warning', title: t('seasonBoardUnknownTitle', { n: state.app.active_season }), text: t('seasonBoardUnknownText') })
      : null,
    matches.length ? overviewBody(state, ctx, scope, matches, stats)
      : emptyState({ icon: 'history', title: t('noMatchesInSeason'), text: t('noMatchesInSeasonText') }));
}

function overviewBody(state, ctx, scope, matches, stats) {
  const own = ownerId(state);
  const current = scope.season === 'all' || Number(scope.season) === Number(state.app.active_season);
  // "Today" is about now, whatever season the page shows.
  const session = current ? currentSession(state.matches, own) : null;
  const facts = seasonFacts(matches, own, id => nameOf(id, state));
  const rating = ownerRating(state);
  const goals = current && rating.rank ? rankGoals(state.app.owner_rank_gap, { rank: rating.rank, score: rating.score, avgGain: stats.avgGain }) : null;
  return [
    current ? tipBar(dailyTip({ session, stats, facts, goals })) : null,
    h('div', { class: 'overview-top' }, seasonHero(state, ctx, scope, matches, stats), formPanel(state, stats, matches)),
    session || goals ? h('div', { class: 'overview-pair' }, sessionPanel(state, ctx, session), goalsPanel(state, stats, goals)) : null,
    factsPanel(state, facts),
    h('div', { class: 'overview-grid' }, rivalsPanel(state, ctx, matches), mapsPanel(state, matches)),
  ];
}
