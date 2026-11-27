import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, cardinal, formatDistance } from '../../client/js/geo.js';

test('distance Paris - Lyon ≈ 392 km', () => {
  const d = distance([48.8566, 2.3522], [45.764, 4.8357]);
  assert.ok(Math.abs(d - 392_000) < 3000, String(d));
});

test('cap plein nord / plein est', () => {
  assert.ok(Math.abs(bearing([48, 2], [49, 2])) < 0.01);
  assert.ok(Math.abs(bearing([0, 0], [0, 1]) - 90) < 0.01);
  assert.equal(cardinal(44), 'NE');
  assert.equal(cardinal(359), 'N');
  assert.equal(cardinal(270), 'O');
});

test('format des distances', () => {
  assert.equal(formatDistance(42.4), '42 m');
  assert.equal(formatDistance(1234), '1,23 km');
  assert.equal(formatDistance(25_400), '25,4 km');
});
