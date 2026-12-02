import test from 'node:test';
import assert from 'node:assert/strict';
import { smoothPath } from '../js/ui/charts.js';

const parse = d => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);

test('the smooth rating line passes through every point', () => {
  const coords = [[0, 100], [100, 40], [200, 80], [300, 80], [400, 10]];
  const d = smoothPath(coords);
  assert.ok(d.startsWith('M0.0,100.0'));
  const numbers = parse(d);
  // Every segment ends exactly on the next point.
  const ends = [];
  for (let i = 2; i < numbers.length; i += 6) ends.push([numbers[i + 4], numbers[i + 5]]);
  assert.deepEqual(ends, coords.slice(1));
});

test('it never overshoots: control points stay within their segment\'s range', () => {
  const coords = [[0, 50], [100, 0], [200, 50], [300, 50], [400, 100]];
  const numbers = parse(smoothPath(coords));
  for (let i = 0, k = 2; i < coords.length - 1; i++, k += 6) {
    const lo = Math.min(coords[i][1], coords[i + 1][1]), hi = Math.max(coords[i][1], coords[i + 1][1]);
    for (const y of [numbers[k + 1], numbers[k + 3]]) assert.ok(y >= lo - 1e-6 && y <= hi + 1e-6, `segment ${i}: ${y} outside ${lo}..${hi}`);
  }
});

test('two points are a straight segment', () => {
  assert.equal(smoothPath([[0, 10], [100, 20]]), 'M0.0,10.0 L100.0,20.0');
});
