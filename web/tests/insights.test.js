import test from 'node:test';
import assert from 'node:assert/strict';
import { matchInsights, turningPoint, compareFactors, normNotes } from '../js/domain/insights.js';

const ME = '76561197960265729';
const RIVAL = '76561197960265730';
const frames = Array.from({ length: 13 }, (_, i) => i * 125); // every 5 s for a minute

function team(side, series, firstWeapon) {
  return { team: 100 + side, side, first_weapon: firstWeapon, series };
}

function replay({ mine, theirs, winner }) {
  return {
    duration: 60, winner_side: winner, series_frames: frames,
    players: [
      { steam_id: ME, side: 1, starting_team: 101, metrics: mine,
        deviation: { dpm: { pct: -0.4, z: -1.8 }, apm: { pct: 0.05, z: 0.3 }, first_weapon: { pct: -0.3, z: -1.2 } } },
      { steam_id: RIVAL, side: 2, starting_team: 102, metrics: theirs },
    ],
    teams: [
      // We lead early, they take over at 30 s and never give it back; we lose 6 devices in 20 s.
      team(1, { damage_dealt: [0, 100, 200, 300, 400, 450, 500, 520, 540, 560, 580, 600, 620],
                devices: [20, 20, 20, 20, 20, 20, 20, 17, 14, 14, 14, 14, 14],
                reactor_health: [100, 100, 100, 100, 100, 100, 100, 100, 90, 70, 40, 10, 0] }, 20),
      team(2, { damage_dealt: [0, 50, 100, 150, 250, 400, 600, 800, 1000, 1200, 1400, 1600, 1800],
                devices: [20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20],
                reactor_health: [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100] }, 35),
    ],
  };
}

test('a loss is explained by the factors that favoured the opponent', () => {
  const insights = matchInsights(replay({
    mine: { dpm: 600, first_weapon: 20, apm: 120, devices_lost_pm: 6 },
    theirs: { dpm: 1800, first_weapon: 35, apm: 118, devices_lost_pm: 0.5 },
    winner: 2,
  }), ME);
  assert.equal(insights.result, 'loss');
  assert.deepEqual(insights.decisive.map(row => row.id), ['devices_lost_pm', 'dpm']);
  assert.equal(insights.decisive[1].ratio, 3);
  // Our faster first weapon is the consolation, not a reason.
  assert.deepEqual(insights.despite.map(row => row.id), ['first_weapon']);
  assert.deepEqual(insights.turn, { t: 30, leader: 'them', fromStart: false });
  assert.equal(insights.upset, false);
  const kinds = insights.events.map(event => `${event.kind}:${event.who}`);
  assert.ok(kinds.includes('firstWeapon:you') && kinds.includes('firstWeapon:them'));
  assert.ok(kinds.includes('collapse:you') && kinds.includes('reactorHit:you') && kinds.includes('lead:them'));
  assert.equal(insights.events.at(-1).kind, 'end');
  assert.deepEqual(insights.events.map(event => event.t), [...insights.events.map(event => event.t)].sort((x, y) => x - y));
});

test('a side that led from the start gets the moment its lead became clear', () => {
  const momentum = [0, 10, 40, 80, 120].map((diff, i) => ({ t: i * 5, diff }));
  assert.deepEqual(turningPoint(momentum), { t: 10, leader: 'you', fromStart: true });
  assert.equal(turningPoint([{ t: 0, diff: 0 }, { t: 5, diff: 0 }, { t: 10, diff: 0 }]), null);
});

test('small differences are not presented as reasons', () => {
  const rows = compareFactors({ players: [{ metrics: { apm: 100, dpm: 1000 } }] }, { players: [{ metrics: { apm: 105, dpm: 2000 } }] });
  assert.deepEqual(rows.map(row => row.id), ['dpm']);
});

test('own form notes only strong departures, labelled better or worse', () => {
  const notes = normNotes({ deviation: { dpm: { pct: -0.4, z: -1.8 }, apm: { pct: 0.05, z: 0.3 }, first_weapon: { pct: -0.3, z: -1.2 } } });
  assert.deepEqual(notes.map(note => [note.id, note.improved]), [['dpm', false], ['first_weapon', true]]);
});

test('without the owner the replay is read from side 1 and has no personal notes', () => {
  const insights = matchInsights(replay({ mine: { dpm: 600 }, theirs: { dpm: 1800 }, winner: 2 }), '76561197960265999');
  assert.equal(insights.perspective, 'side');
  assert.deepEqual(insights.norm, []);
});
