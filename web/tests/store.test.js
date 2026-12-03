import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/lib/store.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 160));

test('an update that changes nothing schedules no render', async () => {
  const store = createStore({ a: 1, ui: { tab: 'all', busy: false } });
  let renders = 0;
  store.subscribe(() => { renders++; });

  store.set({ a: 1 });
  store.merge('ui', { tab: 'all' });
  await settle();
  assert.equal(renders, 0);

  store.set({ a: 2 });
  store.merge('ui', { busy: true });
  await settle();
  assert.equal(renders, 1, 'several real changes in one frame are one render');
  assert.deepEqual(store.get(), { a: 2, ui: { tab: 'all', busy: true } });

  // A new key, or a new slice, is a change even when its value is falsy.
  store.set({ fresh: undefined });
  store.merge('newSlice', {});
  await settle();
  assert.equal(renders, 2);
  assert.ok('fresh' in store.get() && 'newSlice' in store.get());
});
