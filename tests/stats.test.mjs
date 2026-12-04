import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorSlots, cumulative } from '../public/charts.js';

test('colorSlots: species with traffic first, by id; the same species keeps its slot', () => {
  const slots = colorSlots(['sp-c', 'sp-a'], ['sp-b', 'sp-a', 'sp-z']);
  assert.deepEqual([...slots], [['sp-a', 1], ['sp-c', 2], ['sp-b', 3], ['sp-z', 4]]);
});

test('cumulative: running goal clicks over running views, null before the first view', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
  const out = cumulative({ a: { '2026-12-02': { view: 10, 'click:github': 1 }, '2026-12-03': { view: 10, 'click:github': 3 } } }, days, 'click:github');
  assert.equal(out.a[0], null);
  assert.equal(out.a[1].rate, 0.1);
  assert.deepEqual(out.a[2], { rate: 0.2, views: 20, conversions: 4 });
});
