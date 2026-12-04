import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alleleStates, distanceFor, eulerLayout, geneStatus, intersections, letter, overlapArea, pBest, ruleSizes } from '../public/model.js';

test('letters A, C, G, T', () => {
  assert.deepEqual([0, 1, 2, 3].map(letter), ['A', 'C', 'G', 'T']);
});

test('pBest: sums to 1, favours the better arm, ignores arms without views, is stable', () => {
  const p = pBest([{ key: 0, views: 1000, conversions: 30 }, { key: 1, views: 1000, conversions: 60 }, { key: 2, views: 0, conversions: 0 }]);
  assert.ok(Math.abs(p.get(0) + p.get(1) - 1) < 1e-9);
  assert.ok(p.get(1) > 0.99);
  assert.equal(p.get(2), null);
  const even = pBest([{ key: 'a', views: 100, conversions: 5 }, { key: 'b', views: 100, conversions: 5 }]);
  assert.ok(Math.abs(even.get('a') - 0.5) < 0.03);
  assert.deepEqual([...pBest([{ key: 'a', views: 50, conversions: 2 }, { key: 'b', views: 40, conversions: 3 }])], [...pBest([{ key: 'a', views: 50, conversions: 2 }, { key: 'b', views: 40, conversions: 3 }])]);
  assert.equal(pBest([{ key: 'x', views: 5, conversions: 0 }]).get('x'), null); // nothing to compare
});

test('allele states and gene status, including Suspended (alleles preserved without traffic)', () => {
  const gene = { name: 'g.x', labels: ['a', 'b', 'c'] };
  const species = [
    { id: 'wt', genotype: { 'g.x': 0 } },
    { id: 's1', genotype: { 'g.x': 1 } },
    { id: 'old', genotype: { 'g.x': 2 }, extinct_at: '2026-01-01' },
  ];
  assert.deepEqual(alleleStates(gene, species, new Set(['wt', 's1'])), ['live', 'live', 'lost']);
  const states = alleleStates(gene, species, new Set(['wt']));
  assert.deepEqual(states, ['live', 'preserved', 'lost']);
  const p = (a, b) => new Map([[0, a], [1, b], [2, null]]);
  assert.equal(geneStatus({ states, pbest: p(0.6, 0.4), views: 100 }), 'suspended');
  assert.equal(geneStatus({ states: ['live', 'live', 'lost'], pbest: p(0.6, 0.4), views: 100 }), 'active');
  assert.equal(geneStatus({ states: ['live', 'live', 'lost'], pbest: p(null, null), views: 0 }), 'pending');
  assert.equal(geneStatus({ states, pbest: p(0.97, 0.03), views: 100 }), 'finished');
});

test('Euler math: overlap area and its inverse', () => {
  assert.equal(overlapArea(1, 1, 3), 0);
  assert.ok(Math.abs(overlapArea(1, 2, 0) - Math.PI) < 1e-9);
  const d = distanceFor(2, 1.5, 1.2);
  assert.ok(Math.abs(overlapArea(2, 1.5, d) - 1.2) < 1e-6);
  assert.ok(distanceFor(1, 1, 0) > 2);
});

test('Euler layout: circles inside the canvas, areas and overlaps in proportion', () => {
  const list = intersections({ none: 500, mobile: 300, de: 100, 'de+mobile': 100 }, ['de', 'mobile', 'all']);
  assert.deepEqual(list.find((x) => x.key === 'de+mobile').owner, 'de');
  assert.equal(list.find((x) => x.key === 'none').owner, 'all');
  const { sizes, pair } = ruleSizes(list);
  assert.equal(sizes.get('mobile'), 400);
  assert.equal(pair('mobile', 'de'), 100);
  const total = 1000;
  const circles = eulerLayout([...sizes].map(([id, size]) => ({ id, size })), pair, total, 600, 300);
  assert.equal(circles.length, 2);
  for (const c of circles) {
    assert.ok(c.x - c.r >= 0 && c.x + c.r <= 600 && c.y - c.r >= 0 && c.y + c.r <= 300, JSON.stringify(c));
  }
  const [m, de] = [circles.find((c) => c.id === 'mobile'), circles.find((c) => c.id === 'de')];
  assert.ok(Math.abs((m.r / de.r) ** 2 - 2) < 0.01); // 400 vs 200 views
  const ratio = overlapArea(m.r, de.r, Math.hypot(m.x - de.x, m.y - de.y)) / (Math.PI * de.r ** 2);
  assert.ok(Math.abs(ratio - 0.5) < 0.01); // half of de also matches mobile
  assert.equal(eulerLayout([1, 2, 3, 4].map((i) => ({ id: `p${i}`, size: 10 })), () => 0, 100, 600, 300), null);
});
