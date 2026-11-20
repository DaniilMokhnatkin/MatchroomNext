import test from 'node:test';
import assert from 'node:assert/strict';
import { loadProfiles, ownerRating, store } from '../js/app/controller.js';

test('the profile shows the validated snapshot when a newer board response is disputed', t => {
  const id = '76561198000000001';
  t.mock.method(Date, 'now', () => Date.parse('2026-11-20T04:07:00Z'));
  const result = ownerRating({
    app: { owner_steam_id: id, game_activity: { game_running: true },
      owner_last_rating: { rank: 60, score: 4340, observed_at: Date.parse('2026-11-20T04:06:00Z') / 1000 } },
    ownerBoard: { leaderboard: { checked_at: '2026-11-20T04:06:30Z', players: { [id]: { rank: 4, score: 4372 } } } },
  });
  assert.equal(result.rank, 60);
  assert.equal(result.score, 4340);
  assert.equal(result.fresh, true);
});

test('a throttled profile can load after its cooldown, without sending early retries', async t => {
  const id = '76561198310546409';
  let now = 10000;
  let calls = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return { ok: true, json: async () => ({ profiles: { [id]: calls === 1
      ? { status: 'unavailable', throttled: true, retry_in: 35 }
      : { status: 'ok', name: 'Recovered' } } }) };
  });
  await loadProfiles([id]);
  now += 34000;
  await loadProfiles([id]);
  assert.equal(calls, 1);
  now += 1000;
  await loadProfiles([id]);
  assert.equal(store.get().profiles[id].name, 'Recovered');
  await loadProfiles([id]);
  assert.equal(calls, 2);
});
