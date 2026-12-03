import test from 'node:test';
import assert from 'node:assert/strict';
import { matchFeed, hourWindows, pointsToPlace } from '../js/domain/radar.js';

const event = (steam_id, delta, detected_at, extra = {}) => ({
  steam_id, delta, detected_at, before_score: 5000, score: 5000 + delta, result: delta > 0 ? 'win' : 'loss', ...extra,
});

test('opposite score changes close together become one probable game', () => {
  const feed = matchFeed([
    event('a', 24, 1000), event('b', -19, 1030),   // a beat b
    event('c', 21, 900),                            // nobody watched lost at the same time
    event('d', -15, 400), event('e', -12, 410),     // both lost: two games
  ]);
  assert.deepEqual(feed.map(item => item.kind), ['pair', 'single', 'single', 'single']);
  assert.deepEqual([feed[0].winner.steam_id, feed[0].loser.steam_id, feed[0].at], ['a', 'b', 1030]);
  assert.equal(feed[1].event.steam_id, 'c');
});

test('the closest opposite change is the partner', () => {
  const feed = matchFeed([event('a', 20, 1000), event('b', -20, 1100), event('c', -18, 1010)]);
  assert.deepEqual(feed.map(item => item.kind), ['single', 'pair']);
  assert.equal(feed[0].event.steam_id, 'b');
  assert.equal(feed[1].loser.steam_id, 'c');
});

test('opponents are paired by their stakes, booked together at the start', () => {
  // The win is seen at once, the loss only from the final upload much later.
  const feed = matchFeed([
    event('a', 13, 2000, { started_at: 800 }), event('b', -19, 2600, { started_at: 805 }),
    event('c', -14, 2010, { started_at: 1500 }),
  ]);
  assert.equal(feed.find(item => item.kind === 'pair').loser.steam_id, 'b');
});

test('games still on and games without a result are never paired', () => {
  const feed = matchFeed([
    event('a', -25, 1000, { result: 'pending', started_at: 1000 }),
    event('b', -19, 1010, { result: null }),
    event('c', 20, 1005),
  ]);
  assert.deepEqual(feed.map(item => item.kind), ['single', 'single', 'single']);
});

test('busy and quiet hours, quiet ones only in the daytime', () => {
  const hours = Array(24).fill(1);
  hours[20] = hours[21] = hours[22] = 10;   // evening peak
  hours[3] = hours[4] = hours[5] = 0;       // night: ignored for quiet
  hours[10] = hours[11] = hours[12] = 0;    // daytime lull
  const windows = hourWindows(hours);
  assert.deepEqual([windows.busy.from, windows.busy.to], [20, 23]);
  assert.deepEqual([windows.quiet.from, windows.quiet.to], [10, 13]);
  assert.equal(hourWindows(Array(24).fill(0)), null);
});

test('points to the top 20 come from the milestone scores', () => {
  assert.deepEqual(pointsToPlace({ rank: 65, score: 4299, milestones: { 20: 4760 } }), { inside: false, rank: 65, points: 462 });
  assert.deepEqual(pointsToPlace({ rank: 12, score: 5000 }), { inside: true, rank: 12 });
  assert.equal(pointsToPlace(null), null);
});
