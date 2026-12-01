// What decided a match, in plain words: computed from the replay analysis
// (per-side time series, per-player metrics and each player's own norm).
import { METRICS, replaySides, replaySeries } from './analysis.js';

const FPS = 25;
// Differences that explain a result. `better` says which direction wins.
export const FACTORS = [
  { id: 'dpm', better: 'high' },
  { id: 'damage_ratio', better: 'high' },
  { id: 'first_weapon', better: 'low' },
  { id: 'devices_lost_pm', better: 'low' },
  { id: 'floated_metal_pm', better: 'low' },
  { id: 'floated_energy_pm', better: 'low' },
  { id: 'apm', better: 'high' },
];
const MIN_GAP = 0.15;            // a factor must differ by at least 15 %
const COLLAPSE_WINDOW_S = 60;    // "lost N devices within a minute"
const COLLAPSE_MIN = 4;

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function sideMetric(side, id) {
  const values = side.players.map(player => player.metrics?.[id]).filter(Number.isFinite);
  return mean(values);
}

/** Compare the two sides on each factor; `gap` > 0 means side `a` was better. */
export function compareFactors(a, b) {
  return FACTORS.map(factor => {
    const mine = sideMetric(a, factor.id), theirs = sideMetric(b, factor.id);
    if (mine === null || theirs === null) return null;
    const scale = Math.max(Math.abs(mine), Math.abs(theirs));
    if (!scale) return null;
    const gap = (factor.better === 'high' ? mine - theirs : theirs - mine) / scale;
    const ratio = Math.min(mine, theirs) > 0 ? Math.max(mine, theirs) / Math.min(mine, theirs) : null;
    return { id: factor.id, better: factor.better, mine, theirs, gap, ratio };
  }).filter(row => row && Math.abs(row.gap) >= MIN_GAP).sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap));
}

/** The moment the side that ended ahead in damage took the lead for good. */
export function turningPoint(momentum) {
  if (momentum.length < 3) return null;
  const final = momentum.at(-1).diff;
  if (!final) return null;
  const sign = Math.sign(final);
  // The last moment the other side was ahead (an even score does not count).
  let last = -1;
  momentum.forEach((point, index) => { if (Math.sign(point.diff) === -sign) last = index; });
  if (last >= 0 && last < momentum.length - 1) return { t: momentum[last + 1].t, leader: sign > 0 ? 'you' : 'them', fromStart: false };
  // Ahead the whole game: the point where the lead became clear.
  const clear = momentum.find(point => Math.abs(point.diff) >= Math.abs(final) * 0.25);
  return clear ? { t: clear.t, leader: sign > 0 ? 'you' : 'them', fromStart: true } : null;
}

function firstBelow(values, seconds, limit) {
  const index = values.findIndex(value => Number.isFinite(value) && value < limit);
  return index >= 0 ? seconds[index] : null;
}

/** The steepest fall of a side's device count within a minute. */
function collapse(values, seconds) {
  let best = null;
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    for (let back = index - 1; back >= 0 && seconds[index] - seconds[back] <= COLLAPSE_WINDOW_S; back--) {
      const drop = values[back] - value;
      if (Number.isFinite(drop) && drop >= COLLAPSE_MIN && (!best || drop > best.count)) best = { t: seconds[index], count: drop };
    }
  });
  return best;
}

/** Own player's biggest departures from their usual game (|z| >= 1). */
export function normNotes(player) {
  const deviation = player?.deviation || {};
  return METRICS.map(metric => {
    const row = deviation[metric.id];
    if (!row || !Number.isFinite(row.z) || Math.abs(row.z) < 1) return null;
    const improved = metric.better === 'high' ? row.z > 0 : row.z < 0;
    return { id: metric.id, kind: metric.kind, pct: row.pct, z: row.z, improved };
  }).filter(Boolean).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 3);
}

/**
 * Findings for one replay seen from `owner` (or from side 1 when the owner did
 * not play): result, the factors that decided it, the damage momentum, its
 * turning point, a short timeline and the owner's own form.
 */
export function matchInsights(data, owner) {
  if (!data?.players?.length || !data.teams?.length) return null;
  const [a, b] = replaySides(data, owner);
  const own = a.role === 'yourReplaySide' ? a.players.find(player => player.steam_id === owner) || null : null;
  const frames = data.series_frames || [];
  const seconds = frames.map(frame => frame / FPS);
  const damageA = replaySeries(a.forts, 'damage_dealt', frames);
  const damageB = replaySeries(b.forts, 'damage_dealt', frames);
  const momentum = seconds.map((t, i) => Number.isFinite(damageA[i]) && Number.isFinite(damageB[i]) ? { t, diff: damageA[i] - damageB[i] } : null)
    .filter(Boolean);
  const result = data.winner_side === a.side ? 'win' : data.winner_side === b.side ? 'loss' : null;
  const factors = compareFactors(a, b);
  // The factors pointing the same way as the result explain it; the others are consolation.
  const decisive = result ? factors.filter(row => (result === 'win') === (row.gap > 0)).slice(0, 3) : factors.slice(0, 3);
  const despite = result ? factors.filter(row => (result === 'win') !== (row.gap > 0)).slice(0, 1) : [];
  const turn = turningPoint(momentum);
  const damageLeader = momentum.length ? Math.sign(momentum.at(-1).diff) : 0;
  const upset = result && damageLeader && ((result === 'win') !== (damageLeader > 0));

  const events = [];
  for (const [who, side] of [['you', a], ['them', b]]) {
    const weapons = side.forts.map(fort => fort.first_weapon).filter(Number.isFinite);
    if (weapons.length) events.push({ t: Math.min(...weapons), kind: 'firstWeapon', who });
    const reactor = firstBelow(replaySeries(side.forts, 'reactor_health', frames), seconds, 99);
    if (reactor !== null) events.push({ t: reactor, kind: 'reactorHit', who });
    const fall = collapse(replaySeries(side.forts, 'devices', frames), seconds);
    if (fall) events.push({ t: fall.t, kind: 'collapse', who, count: fall.count });
  }
  if (turn && !turn.fromStart) events.push({ t: turn.t, kind: 'lead', who: turn.leader });
  if (Number.isFinite(data.duration)) events.push({ t: data.duration, kind: 'end', who: null, result });
  events.sort((x, y) => x.t - y.t);

  return {
    perspective: own ? 'you' : 'side', result, opponents: b.players.length,
    decisive, despite, momentum, turn, upset: !!upset, events, norm: own ? normNotes(own) : [],
  };
}
