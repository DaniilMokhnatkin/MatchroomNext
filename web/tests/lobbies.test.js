import test from 'node:test';
import assert from 'node:assert/strict';
import { filterLobbies, modeOfRoom, fillForecast, peopleIndex } from '../js/domain/lobbies.js';

const ME = '76561197960265729';
const PAL = '76561197960270008';
const RIVAL = '76561197960265730';

const room = (id, extra = {}) => ({
  id, name: 'Room ' + id, host: 'Host', owner_id: '', players: 2, max_players: 4, free_slots: 2,
  in_progress: false, ranked: false, password: false, activity: {}, ...extra,
});

test('room size gives the mode', () => {
  assert.equal(modeOfRoom(room('a', { max_players: 2 })), '1v1');
  assert.equal(modeOfRoom(room('a', { max_players: 8 })), '4v4');
  assert.equal(modeOfRoom(room('a', { max_players: 5 })), '');
  assert.equal(modeOfRoom(room('a', { max_players: null })), '');
});

test('favourite hosts come first and count as favourites; mode and known filters', () => {
  const rows = [room('a', { players: 3 }), room('b', { owner_id: PAL, players: 1 }), room('c', { max_players: 8, free_slots: 6, owner_id: RIVAL })];
  const ids = options => filterLobbies(rows, { tab: 'recruiting', ...options }).map(row => row.id);
  assert.deepEqual(ids({ favoriteHosts: [PAL] }), ['b', 'a', 'c']);
  assert.deepEqual(ids({ favoriteHosts: [PAL], favoritesOnly: true }), ['b']);
  assert.deepEqual(ids({ mode: '4v4' }), ['c']);
  assert.deepEqual(ids({ knownOnly: true, known: new Set([RIVAL]) }), ['c']);
});

test('ranked searches are ordered by score', () => {
  const rows = [room('x', { ranked: true, rank_score: 4100, host: 'B' }), room('y', { ranked: true, rank_score: 5040, host: 'A' })];
  assert.deepEqual(filterLobbies(rows, { tab: 'ranked' }).map(row => row.id), ['y', 'x']);
});

test('forecast: only rooms that are filling, rounded to half a minute', () => {
  const filling = room('a', { free_slots: 2, activity: { NetChange: 2, CoverageSeconds: 300 } });
  assert.deepEqual(fillForecast(filling), { seconds: 300, soon: false });
  assert.deepEqual(fillForecast({ ...filling, free_slots: 1 }), { seconds: 150, soon: true });
  assert.equal(fillForecast(room('b', { activity: { NetChange: 0, CoverageSeconds: 300 } })), null);
  assert.equal(fillForecast(room('c', { in_progress: true, activity: { NetChange: 2, CoverageSeconds: 300 } })), null);
  assert.equal(fillForecast(room('d', { free_slots: 6, activity: { NetChange: 1, CoverageSeconds: 600 } })), null); // an hour away
});

test('people index joins casual games and the ranked archive', () => {
  const casual = [
    { result: 'win', players: [{ steam_id: ME, role: 'self' }, { steam_id: PAL, role: 'ally' }, { steam_id: RIVAL, role: 'opponent' }] },
    { result: 'loss', players: [{ steam_id: ME, role: 'self' }, { steam_id: PAL, role: 'ally' }] },
  ];
  const matches = [{ match_id: 'm1', winner_side: 2, players: [{ steam_id: ME, side: 1, role: 'self' }, { steam_id: RIVAL, side: 2 }] }];
  const index = peopleIndex(casual, matches, ME);
  assert.deepEqual(index.get(PAL).with, { games: 2, wins: 1, losses: 1 });
  assert.deepEqual(index.get(RIVAL).against, { games: 1, wins: 1, losses: 0 });
  assert.deepEqual(index.get(RIVAL).ranked, { games: 1, wins: 0, losses: 1 });
  assert.equal(index.has(ME), false);
});
