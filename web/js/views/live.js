// Live match: who you face from commander select on, and how both of you play.
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, number, signed, percent, duration, dateCompact, time, getLanguage } from '../lib/i18n.js';
import { routeHash } from '../lib/router.js';
import { PHASES, phaseIndex, stakes, compareRows, edge, mapRecord, seasonRecord } from '../domain/live.js';
import { validSteamId, outcome } from '../domain/matches.js';
import { liveNameOf, ownerId, ownerRating, openSettings, isDemo, loadReplay, watchReplay, loadDossier, loadMapMeta, store, nameOf, loadProfiles } from '../app/controller.js';
import { deviceName } from '../domain/devices.js';
import { currentSession } from '../domain/overview.js';
import { insightsPanel, insightsPlaceholder, replayPending } from './replay.js';
import { GAMES, mountArcade, selectGame, selectedGame, bestScores, focusArcade } from '../games/arcade.js';
import { sessionPanel } from './overview.js';
import { formatMetric } from '../domain/analysis.js';
import { panel, avatar, chip, meter, emptyState, hint, button, externalLink, skeleton, iconButton } from '../ui/components.js';
import { rankText, devBadge, commanderLabel, dossierLink } from './common.js';
import { isDeveloper } from '../domain/matches.js';

const ACTIVE = ['queue', 'select', 'loading', 'playing'];

export function liveHeadline(state) {
  const live = state.app.live_match;
  if (!live || live.phase === 'off') return { title: t('liveOff'), tone: 'neutral', active: false };
  if (live.phase === 'idle' || live.phase === 'lobby' || !live.ranked) return { title: t('liveIdle'), tone: 'neutral', active: false };
  const id = live.opponent?.steam_id;
  const name = id ? liveNameOf(state, live, id) || t('liveNameUnavailable') : null;
  if (live.phase === 'finished') return { title: t('liveFinished'), tone: 'neutral', active: false, name };
  if (live.phase === 'queue') return { title: t('phase_queue'), tone: 'accent', active: true };
  return { title: name ? t('liveVs', { name }) : t('opponentHidden'), tone: 'accent', active: true, name };
}

function since(live) {
  if (!live.since) return '';
  return duration(Math.max(0, Math.round(Date.now() / 1000 - live.since)));
}

function stepper(live) {
  const current = phaseIndex(live.phase);
  return h('ol', { class: 'live-steps', 'aria-label': t('livePhases') },
    PHASES.map((phase, index) => h('li', {
      key: phase, class: ['live-step', { 'is-done': index < current, 'is-current': index === current }],
      'aria-current': index === current ? 'step' : null,
    },
    h('span', { class: 'live-step-mark', 'aria-hidden': 'true' }, index < current ? icon('check', 'icon-sm') : String(index + 1)),
    h('span', { class: 'live-step-label' }, t('phase_' + phase)),
    // The controller keeps this text current every second in place, without a render.
    index === current && live.since ? h('span', { class: 'live-step-time num muted', 'data-since': live.since }, since(live)) : null)));
}

function sideCard(state, live, { id, summary, board, tone, label, hidden, internal }) {
  const profile = id ? state.profiles[id] : null;
  const name = liveNameOf(state, live, id) || t(hidden ? 'opponentHidden' : 'liveNameUnavailable');
  const row = board || {};
  return h('div', { class: ['duel-side', 'duel-side-' + tone] },
    dossierLink(id, avatar({ name, src: profile?.avatar || summary?.avatar, size: 'lg', dev: isDeveloper(id) }), { nested: true }),
    h('span', { class: 'caps duel-side-label' }, label),
    devBadge(id),
    id ? h('a', { class: 'duel-name ellipsis', title: t('openDossier'), href: routeHash('player', id) }, name) : h('strong', { class: 'duel-name ellipsis', title: name }, name),
    h('span', { class: 'num duel-rank' }, !(row.rank ?? summary?.rank) && Number.isFinite(row.score)
      ? t('pointsN', { count: row.score }) : rankText(row.rank ?? summary?.rank, row.score ?? summary?.score)),
    internal ? chip(t('internalShort', { value: number(internal) }), { tone: 'neutral' }) : null,
    tone === 'them' && id && validSteamId(id) ? externalLink({
      href: 'https://steamcommunity.com/profiles/' + id, label: t('steamProfile'), demo: isDemo(state),
    }) : null,
    hidden ? h('small', { class: 'muted duel-hidden' }, t('opponentHiddenHint')) : null);
}

function duel(state, live) {
  const intel = live.intel || {};
  const own = live.self_id || ownerId(state);
  const opponentId = live.opponent?.steam_id || null;
  const chance = typeof intel.win_chance === 'number' ? intel.win_chance
    : typeof live.opponent?.win_chance === 'number' ? 1 - live.opponent.win_chance : null;
  const stake = stakes(chance);
  const board = intel.board || {};
  // Forts prints the opponent's score at launch even while the opponent stays hidden.
  const loggedScore = Number.isFinite(live.opponent_score) ? { score: live.opponent_score } : null;
  return h('section', { class: 'duel panel', key: 'duel:' + (opponentId || 'hidden') },
    sideCard(state, live, { id: own, summary: intel.self, board: board[own], tone: 'you', label: t('you'), internal: intel.internal?.[own] ?? intel.self?.internal_rating }),
    h('div', { class: 'duel-center' },
      h('span', { class: 'caps' }, t('winChance')),
      h('strong', { class: 'duel-chance num' }, chance !== null ? percent(chance) : intel.loading ? '…' : '—'),
      chance !== null ? h('div', { class: 'duel-bar', role: 'img', 'aria-label': t('chanceBar', { you: percent(chance), them: percent(1 - chance) }) },
        h('span', { class: 'duel-bar-you', style: { '--value': String(chance) } })) : null,
      stake ? stakeLines(stake, board[own]?.score ?? ownerRating(state).score) : null,
      live.map ? chip(live.map, { icon: 'map' }) : null,
      intel.chance_basis ? h('small', { class: 'muted' }, t(intel.chance_basis === 'internal' ? 'basisInternal' : 'basisScore')) : null),
    sideCard(state, live, { id: opponentId, summary: intel.opponent, board: (opponentId ? board[opponentId] : null) || loggedScore, tone: 'them', label: t('opponent'), hidden: !opponentId, internal: opponentId ? intel.internal?.[opponentId] ?? intel.opponent?.internal_rating : null }));
}

/** What the game means for your score: "Win +19 → 4 318", "Loss −13 → 4 286". */
function stakeLines(stake, score) {
  const after = value => Number.isFinite(score) ? h('span', { class: 'stake-after' }, '→ ' + number(score + value)) : null;
  return h('div', { class: 'duel-stakes' },
    h('div', { class: 'stake-row', title: t('stakeWinHint') },
      h('span', { class: 'muted' }, t('stakeWin')), h('strong', { class: 'num tone-win' }, signed(stake.win)), after(stake.win)),
    h('div', { class: 'stake-row', title: t('stakeLossHint') },
      h('span', { class: 'muted' }, t('stakeLoss')), h('strong', { class: 'num tone-loss' }, signed(-stake.loss)), after(-stake.loss)),
    hint(t('stakeHint'), t('aboutData')));
}

const HABITS = [
  { id: 'first_weapon', kind: 'time', better: 'low' },
  { id: 'apm', kind: 'int', better: 'high' },
  { id: 'dpm', kind: 'int', better: 'high' },
  { id: 'floated_metal_pm', kind: 'int', better: 'low' },
];

function habitNote(habit, his, mine) {
  if (!Number.isFinite(his) || !Number.isFinite(mine) || !mine) return null;
  if (habit.id === 'first_weapon') {
    const gap = Math.round(mine - his);
    if (Math.abs(gap) < 5) return t('habitSameTime');
    return t(gap > 0 ? 'habitEarlier' : 'habitLater', { value: Math.abs(gap) });
  }
  const pct = Math.round((his - mine) / mine * 100);
  if (Math.abs(pct) < 10) return t('habitSame');
  return t(pct > 0 ? 'habitMore' : 'habitLess', { value: Math.abs(pct) });
}

/** At commander select: what this opponent usually picks, builds and how fast he plays. */
function expectPanel(state, live) {
  const id = live.opponent?.steam_id;
  if (!id) return null;
  const own = live.self_id || ownerId(state);
  const theirs = state.dossiers[id], mine = own ? state.dossiers[own] : null;
  if (!theirs) queueMicrotask(() => loadDossier(id));
  if (own && !mine) queueMicrotask(() => loadDossier(own));
  const style = theirs?.data?.style;
  const his = theirs?.data?.averages?.duel || {}, yours = mine?.data?.averages?.duel || {};
  const name = liveNameOf(state, live, id) || t('opponent');
  // Your own note about this opponent, right before the game.
  const note = state.app.player_notes?.[id];
  const noteLine = note ? h('p', { class: 'expect-note' }, icon('note', 'icon-sm'), h('span', null, note)) : null;
  if (!style?.games) {
    const loading = theirs?.loading || !theirs;
    return panel({ title: t('expectTitle'), caption: name, className: ['expect-panel', { 'is-loading': loading }],
      children: [noteLine, loading ? h('div', { class: 'expect' }, h('div', null, skeleton(4)), h('div', null, skeleton(4)))
        : h('p', { class: 'panel-empty' }, t('expectEmpty'))] });
  }
  const picks = style.commanders.reduce((sum, row) => sum + row[1], 0) || 1;
  return panel({
    title: t('expectTitle'), caption: t('expectCaption', { name, count: style.games }), className: 'expect-panel',
    children: [noteLine, h('div', { class: 'expect' },
      h('div', null,
        h('h4', { class: 'caps expect-head' }, t('expectCommanders')),
        h('ul', { class: 'pick-list' }, style.commanders.slice(0, 4).map(([slug, count, wins]) => h('li', { key: slug, class: 'pick' },
          h('div', { class: 'pick-head' }, h('strong', null, commanderLabel(state, slug)),
            h('span', { class: 'num muted' }, t('pickCount', { count, wins }))),
          meter(count / picks, 'accent'))))),
      h('div', null,
        h('h4', { class: 'caps expect-head' }, t('expectHabits')),
        h('ul', { class: 'habit-list' }, HABITS.filter(habit => Number.isFinite(his[habit.id])).map(habit => h('li', { key: habit.id, class: 'habit' },
          h('span', null, t('metric_' + habit.id)),
          h('strong', { class: 'num' }, formatMetric(habit.kind, his[habit.id])),
          h('small', { class: 'muted' }, habitNote(habit, his[habit.id], yours[habit.id]) || '')))),
        style.builds.length ? [
          h('h4', { class: 'caps expect-head' }, t('expectBuilds')),
          h('div', { class: 'build-chips' }, style.builds.slice(0, 6).map(([device]) => chip(deviceName(device, getLanguage())))),
        ] : null))],
  });
}

/** This match's map: your record, theirs, and which commanders win here. */
function mapPanel(state, live) {
  if (!live.map) return null;
  const base = live.map.replace(/ 1v1$/i, '').toLowerCase();
  const meta = state.mapMeta?.[live.map];
  if (!meta) queueMicrotask(() => loadMapMeta(live.map));
  const own = live.self_id || ownerId(state);
  const games = state.matches.filter(match => (match.map || '').replace(/ 1v1$/i, '').toLowerCase() === base);
  const wins = games.filter(match => outcome(match, own) === 'win').length;
  const losses = games.filter(match => outcome(match, own) === 'loss').length;
  const his = mapRecord(live.intel?.opponent, live.map);
  const record = (w, l) => w + l ? `${w}–${l} · ${percent(w / (w + l))}` : t('noMapRecord');
  const rows = meta?.data?.commanders || [];
  const sides = (meta?.data?.games || 0) * 2 || 1;
  return panel({
    title: t('thisMap'), caption: live.map, className: 'map-panel',
    children: [
      h('dl', { class: 'scout-facts' },
        h('div', null, h('dt', { class: 'caps' }, t('mapYou')), h('dd', { class: 'num' }, record(wins, losses))),
        h('div', null, h('dt', { class: 'caps' }, t('mapThem')), h('dd', { class: 'num' }, his ? record(his.wins || 0, his.losses || 0) : t('noMapRecord')))),
      h('h4', { class: 'caps expect-head' }, t('mapCommanders')),
      rows.length ? h('ul', { class: 'pick-list' }, rows.slice(0, 5).map(([slug, count, won]) => h('li', { key: slug, class: 'pick' },
        h('div', { class: 'pick-head' }, h('strong', null, commanderLabel(state, slug)),
          h('span', { class: 'num muted' }, t('mapPick', { share: percent(count / sides), rate: percent(count ? won / count : 0) }))),
        meter(count ? won / count : 0, count && won / count >= 0.5 ? 'win' : 'loss'))))
        : meta?.loading || !meta ? skeleton(4) : h('p', { class: 'panel-empty' }, t('mapCommandersEmpty')),
      meta?.data?.games ? h('small', { class: 'muted' }, t('mapGamesBasis', { count: meta.data.games })) : null,
    ],
  });
}

/** While Forts searches: the players waiting in open ranked rooms are the likely opponents. */
function queuePanel(state) {
  const players = state.app.ranked_queue?.players || [];
  if (players.length) queueMicrotask(() => loadProfiles(players.slice(0, 8).map(player => player.steam_id)));
  return panel({
    title: t('likelyOpponents'), caption: t('likelyOpponentsCaption'), className: 'queue-panel',
    children: players.length ? h('ul', { class: 'opponent-list' }, players.slice(0, 8).map(player => {
      const name = nameOf(player.steam_id, state) || player.name || 'Steam ' + player.steam_id.slice(-6);
      return h('li', { key: player.steam_id },
        h('a', { class: 'opponent-row', href: routeHash('player', player.steam_id) },
          avatar({ name, src: state.profiles[player.steam_id]?.avatar, size: 'xs' }),
          h('span', { class: 'ellipsis' }, name), devBadge(player.steam_id, { compact: true }),
          player.score !== null && player.score !== undefined ? h('span', { class: 'num muted queue-score' }, number(player.score)) : null));
    })) : h('p', { class: 'panel-empty' }, t('queueListEmpty')),
  });
}

function formatValue(row, value) {
  if (value === null || value === undefined) return '—';
  if (row.kind === 'rate') return percent(value);
  if (row.kind === 'signed') return (value > 0 ? '+' : value < 0 ? '−' : '') + number(Math.abs(value), { maximumFractionDigits: 1 });
  if (row.kind === 'pct') return t('topPctValue', { value: number(value, { maximumFractionDigits: 1 }) });
  return number(Math.round(value));
}

function comparison(state, live) {
  const intel = live.intel || {};
  const own = live.self_id;
  const opponentId = live.opponent?.steam_id;
  const summary = (data, id) => ({ ...data, internal_rating: intel.internal?.[id] ?? data?.internal_rating });
  const rows = compareRows(summary(intel.self, own), summary(intel.opponent, opponentId),
    { a: intel.board?.[own], b: intel.board?.[opponentId] });
  const score = edge(rows);
  let body;
  if (intel.loading && !rows.length) body = h('p', { class: 'panel-empty' }, t('intelLoading'));
  else if (!rows.length) body = h('p', { class: 'panel-empty' }, live.fortstools?.enabled ? t('intelEmpty') : t('intelNeedsFortsTools'));
  else {
    const all = state.liveUi?.allRows;
    const ordered = [...rows].sort((x, y) => Math.abs((y.share ?? 0.5) - 0.5) - Math.abs((x.share ?? 0.5) - 0.5));
    const shown = all ? rows : ordered.slice(0, 4);
    body = [h('ul', { class: 'versus-list' }, shown.map(row => h('li', { key: row.id, class: 'versus-row' },
      h('span', { class: ['versus-value', 'num', { 'is-lead': row.leader === 'a' }] },
        row.leader === 'a' ? h('span', { class: 'versus-lead', 'aria-label': t('leads') }, '▲') : null,
        formatValue(row, row.a), row.noteA ? h('small', { class: 'muted' }, row.noteA) : null),
      h('div', { class: 'versus-mid' },
        h('span', { class: 'versus-label' }, t('cmp_' + row.id), hint(t('cmpHint_' + row.id), t('aboutData'))),
        h('span', { class: 'versus-bar', 'aria-hidden': 'true' }, h('span', { class: 'versus-bar-a', style: { '--value': String(row.share) } }))),
      h('span', { class: ['versus-value', 'versus-value-b', 'num', { 'is-lead': row.leader === 'b' }] },
        row.noteB ? h('small', { class: 'muted' }, row.noteB) : null, formatValue(row, row.b),
        row.leader === 'b' ? h('span', { class: 'versus-lead', 'aria-label': t('leads') }, '▲') : null)))),
      rows.length > 4 ? h('div', { class: 'panel-more' }, button({
        label: all ? t('showBiggestGaps') : t('showAllRows', { count: rows.length }), variant: 'ghost', size: 'sm',
        onClick: () => store.merge('liveUi', { allRows: !all }) })) : null];
  }
  return panel({
    title: t('efficiency'), className: 'versus-panel',
    caption: score.total ? t('edgeCaption', { a: score.a, b: score.b, count: score.total }) + (rows.length > 4 && !state.liveUi?.allRows ? ' · ' + t('biggestGaps') : '') : t('efficiencyCaption'),
    children: body,
  });
}

function formStrip(form) {
  if (!form?.length) return null;
  return h('ol', { class: 'form-strip form-strip-sm', 'aria-label': t('form') },
    form.map((won, index) => h('li', { key: String(index) },
      h('span', { class: 'form-cell', 'data-result': won ? 'win' : 'loss', title: t(won ? 'resultWin' : 'resultLoss') }, t(won ? 'letterWin' : 'letterLoss')))));
}

function headToHead(state, live) {
  const h2h = live.intel?.h2h;
  return panel({
    title: t('headToHead'), caption: t('fromYourReplays'), className: 'h2h-panel',
    children: !h2h || !h2h.games ? h('p', { class: 'panel-empty' }, t(!h2h && live.intel?.loading ? 'intelLoading' : 'h2hEmpty')) : [
      h('div', { class: 'h2h-score num' },
        h('span', { class: 'tone-win' }, number(h2h.wins)), h('span', { class: 'muted' }, ' – '), h('span', { class: 'tone-loss' }, number(h2h.losses))),
      h('ul', { class: 'h2h-list' }, h2h.recent.map(row => h('li', { key: row.match_id },
        h('a', { class: 'h2h-row', href: routeHash('matches', row.match_id), 'data-result': row.won === null ? 'unknown' : row.won ? 'win' : 'loss' },
          h('span', { class: 'recent-mark', 'aria-hidden': 'true' }),
          h('span', null, t(row.won === null ? 'resultUnknown' : row.won ? 'resultWin' : 'resultLoss')),
          h('span', { class: 'ellipsis muted' }, row.map || '—'),
          h('time', { class: 'num muted' }, row.date ? dateCompact(parseStamp(row.date)) : '—'))))),
    ],
  });
}

function parseStamp(value) {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/.exec(value || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

function scouting(state, live) {
  const other = live.intel?.opponent;
  const id = live.opponent?.steam_id;
  const name = liveNameOf(state, live, id);
  const toolsLink = id && validSteamId(id) ? externalLink({
    href: 'https://forts-tools.com/player/' + id, label: 'Forts Tools', demo: isDemo(state),
  }) : null;
  if (!other) {
    const row = live.intel?.board?.[id];
    const record = seasonRecord(null, row);
    const games = record ? record.wins + record.losses : 0;
    return panel({ title: t('scouting'), caption: name, className: 'scout-panel', actions: toolsLink,
      children: [
        record ? h('dl', { class: 'scout-facts' },
          h('div', null, h('dt', { class: 'caps' }, t('cmp_seasonRate')),
            h('dd', { class: 'num' }, games ? percent(record.wins / games) : '—')),
          h('div', null, h('dt', { class: 'caps' }, t('seasonRecord')),
            h('dd', { class: 'num' }, `${record.wins}–${record.losses}`))) : null,
        h('p', { class: 'panel-empty' }, t(live.intel?.loading ? 'intelLoading'
          : record ? 'scoutSteamOnly' : live.fortstools?.enabled ? 'scoutEmpty' : 'intelNeedsFortsTools')),
      ],
    });
  }
  const onMap = mapRecord(other, live.map);
  const streak = other.streak?.current;
  return panel({
    title: t('scouting'), caption: name, className: 'scout-panel',
    actions: toolsLink,
    children: [
      formStrip(other.form),
      h('dl', { class: 'scout-facts' },
        h('div', null, h('dt', { class: 'caps' }, t('streakNow')),
          h('dd', { class: ['num', streak ? (streak.won ? 'tone-win' : 'tone-loss') : ''] },
            streak ? t(streak.won ? 'streakWins' : 'streakLosses', { count: streak.n }) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('onThisMap')),
          h('dd', { class: 'num' }, onMap ? `${onMap.wins}–${onMap.losses}` : t('noMapRecord'))),
        h('div', null, h('dt', { class: 'caps' }, t('bestFinish')),
          h('dd', { class: 'num' }, other.best_finish?.rank ? t('bestFinishValue', { rank: other.best_finish.rank, season: other.best_finish.season }) : '—')),
        h('div', null, h('dt', { class: 'caps' }, t('careerGames')),
          h('dd', { class: 'num' }, other.career?.games ? number(other.career.games) : '—'))),
      other.maps?.length ? h('ul', { class: 'bar-list' }, other.maps.slice(0, 5).map(row => {
        const total = (row.wins || 0) + (row.losses || 0);
        const rate = total ? row.wins / total : null;
        return h('li', { key: row.map, class: ['bar-item', { 'is-current': mapRecord({ maps: [row] }, live.map) }] },
          h('div', { class: 'bar-item-head' }, h('span', { class: 'ellipsis' }, row.map), h('span', { class: 'num muted' }, `${row.wins}–${row.losses}`)),
          h('div', { class: 'bar-item-body' }, meter(rate ?? 0, rate === null ? 'neutral' : rate >= 0.5 ? 'loss' : 'win'),
            h('span', { class: 'num' }, rate !== null ? percent(rate) : '—')));
      })) : null,
    ],
  });
}

function sourceNote(live) {
  const source = live.opponent?.source;
  const text = source ? t('source_' + source) : t('source_none');
  // How the opponent was found is a footnote; the size of the token book is detail for the tooltip.
  return h('p', { class: 'live-source muted', title: t('tokensKnown', { count: live.tokens_known || 0 }) },
    icon(live.opponent?.confidence === 'probable' ? 'help' : 'info', 'icon-sm'),
    h('span', null, text));
}

function idle(state, live) {
  const off = !live || live.phase === 'off';
  return h('div', { class: 'live-idle' },
    emptyState({
      icon: 'swords', title: t(off ? 'liveOffTitle' : 'liveIdleTitle'), text: t(off ? 'liveOffText' : 'liveIdleText'),
      actions: live && !live.fortstools?.enabled ? [button({ label: t('settings'), icon: 'settings', onClick: openSettings })] : null,
    }),
    h('ol', { class: 'steps live-how' },
      ['howQueue', 'howSelect', 'howAfter'].map((key, index) => h('li', { class: 'step', key },
        h('span', { class: 'step-mark' }, String(index + 1)),
        h('div', null, h('strong', null, t(key)), h('small', null, t(key + 'Hint')))))),
    live ? sourceNote(live) : null);
}

function finishedBanner(state, live) {
  const result = live.result;
  if (!result) return null;
  return h('div', { class: ['live-result', result.won ? 'is-win' : 'is-loss'], role: 'status' },
    icon(result.won ? 'trophy' : 'flame'),
    h('strong', null, t(result.won ? 'liveWon' : 'liveLost')),
    result.replay ? h('span', { class: 'muted', title: result.replay }, t('liveReplaySaved')) : null);
}

function battleConnection(live) {
  const ping = live.loading_ping_ms || {};
  return panel({
    title: t('liveBattleConnection'), className: 'live-battle-connection',
    children: [
      h('dl', { class: 'scout-facts' },
        [['self', 'liveOwnLoadingPing'], ['opponent', 'liveOtherLoadingPing']].map(([key, label]) =>
          h('div', null, h('dt', null, t(label)), h('dd', { class: 'num' },
            Number.isFinite(ping[key]) ? t('livePingMs', { value: number(ping[key]) }) : '—')))),
      h('p', { class: 'muted' }, t('liveBattleStatsHint')),
    ],
  });
}

/** Mini games while the ranked search runs; the screen drops them once an opponent is found. */
function arcadePanel(state) {
  const ui = state.liveUi;
  if (!ui.arcade) return null;
  const chosen = GAMES.some(game => game.id === ui.arcadeGame) ? ui.arcadeGame : GAMES[0].id;
  if (selectedGame() !== chosen) selectGame(chosen);
  // The stage is drawn empty and keeps its node between renders (data-sig);
  // the one canvas of the session goes in right after this render.
  queueMicrotask(() => {
    const stage = document.querySelector('.arcade-stage');
    if (stage) mountArcade(stage);
  });
  const best = bestScores();
  const format = (game, value) => game.format ? game.format(value) : number(value);
  return panel({
    title: t('arcadeTitle'), caption: t('arcadeHint'), className: 'arcade-panel',
    actions: iconButton({ icon: 'close', label: t('arcadeClose'), onClick: () => store.merge('liveUi', { arcade: false }) }),
    children: [
      h('div', { class: 'arcade-games', role: 'tablist', 'aria-label': t('arcadeTitle') }, GAMES.map(game => h('button', {
        type: 'button', role: 'tab', key: game.id, class: ['arcade-game', { 'is-active': game.id === chosen }], 'aria-selected': String(game.id === chosen),
        onClick: () => { store.merge('liveUi', { arcadeGame: game.id }); setTimeout(focusArcade, 30); },
      },
      h('strong', null, t(game.titleKey)),
      h('small', { class: 'muted num' }, best[game.id] !== undefined ? t('arcadeBest', { value: format(game, best[game.id]) }) : t('arcadeNoBest'))))),
      h('div', { class: 'arcade-stage', 'data-sig': 'arcade-stage' }),
    ],
  });
}

function lastResult(state, live) {
  const replay = live.result?.replay;
  const entry = replay ? state.replays[replay] : null;
  if (replay) queueMicrotask(() => loadReplay(replay));
  const otherId = live.opponent?.steam_id;
  const name = liveNameOf(state, live, otherId);
  const analysed = entry?.data;
  return [panel({
    title: t('lastMatchResult'), caption: name ? t('liveVs', { name }) : live.map,
    className: 'last-match-result',
    actions: replay ? [
      button({ label: t('watchInForts'), icon: 'play', variant: 'ghost', size: 'sm', onClick: () => watchReplay({ key: analysed?.key || replay }) }),
      h('a', { class: 'btn btn-secondary btn-sm', href: routeHash('replay', analysed?.key || replay) }, icon('activity', 'icon-sm'), t('openAnalysis')),
    ] : null,
    children: [
      finishedBanner(state, live),
      h('p', { class: 'muted result-meta' }, [
        live.map, live.duration !== null && live.duration !== undefined
          ? t('lengthValue', { value: formatMetric('time', live.duration) }) : null,
        live.finished_at ? dateCompact(new Date(live.finished_at * 1000)) + ' · ' + time(new Date(live.finished_at * 1000)) : null,
      ].filter(Boolean).join(' · ')),
      replay && !analysed ? h('p', { class: 'muted result-pending' }, icon('activity', 'icon-sm'), t('resultAnalysing')) : null,
    ],
  }), analysed ? insightsPanel(state, analysed) : replay && replayPending(entry) ? insightsPlaceholder() : null];
}

export function liveView(state, ctx) {
  const current = state.app.live_match;
  const saved = current?.last_match;
  const running = !!current?.ranked && ACTIVE.includes(current.phase);
  // Between games (and when the game is closed) the last result is the screen.
  if (!running) {
    if (saved?.ranked) return h('div', { class: 'live' }, stepper(saved), lastResult(state, saved));
    if (!current || !current.ranked || current.phase !== 'finished') return idle(state, current);
    if (!current.opponent) return [finishedBanner(state, current), idle(state, current)];
  }
  const live = current;
  const searching = live.phase === 'queue' && !live.opponent;
  return h('div', { class: 'live' },
    stepper(live),
    live.phase === 'finished' ? finishedBanner(state, live) : null,
    searching
      ? [
        h('section', { class: 'panel live-searching', role: 'status' },
          h('span', { class: 'sonar', 'aria-hidden': 'true' },
            h('span', { class: 'sonar-ring' }), h('span', { class: 'sonar-ring' }), h('span', { class: 'sonar-ring' }),
            h('span', { class: 'sonar-core' }, icon('radar'))),
          h('div', { class: 'live-searching-text' }, h('strong', null, t('searchingTitle')), h('p', { class: 'muted' }, t(live.hosting ? 'searchingHost' : 'searchingJoin'))),
          state.liveUi.arcade ? null : button({
            label: t('arcadeOpen'), icon: 'play', size: 'sm', className: 'arcade-open',
            onClick: () => { store.merge('liveUi', { arcade: true }); setTimeout(focusArcade, 60); },
          })),
        arcadePanel(state),
        h('div', { class: 'live-grid' }, queuePanel(state),
          h('div', { class: 'live-side' }, sessionPanel(state, ctx, currentSession(state.matches, ownerId(state))))),
      ]
      : [
        duel(state, live),
        live.phase === 'playing' ? battleConnection(live) : null,
        h('div', { class: 'live-grid' },
          h('div', { class: 'live-main' }, expectPanel(state, live), mapPanel(state, live), comparison(state, live)),
          h('div', { class: 'live-side' }, headToHead(state, live), scouting(state, live))),
      ],
    // While searching, the game you just played stays right below.
    searching && saved?.ranked ? lastResult(state, saved) : null,
    searching ? null : sourceNote(live));
}

export const liveActive = state => ACTIVE.includes(state.app.live_match?.phase) && !!state.app.live_match?.ranked;
