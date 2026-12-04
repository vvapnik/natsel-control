import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL, HttpError, matchRule, parseRule, populationIndex, snapshot } from '../src/rules.js';

test('parseRule normalizes device and country lists', () => {
  assert.deepEqual(parseRule({ device: ['Mobile', 'tablet', 'mobile'], country: ['de', 'AT'] }), {
    device: ['mobile', 'tablet'],
    country: ['AT', 'DE'],
  });
  assert.deepEqual(parseRule({ country: ['fr'] }), { country: ['FR'] });
});

test('parseRule rejects empty, unknown and malformed rules', () => {
  for (const bad of [undefined, {}, { device: [] }, { device: 'mobile' }, { device: ['phone'] }, { country: ['DEU'] }, { os: ['ios'] }, []]) {
    assert.throws(() => parseRule(bad), HttpError, JSON.stringify(bad));
  }
  assert.deepEqual(parseRule({}, { allowEmpty: true }), {});
});

test('matchRule: AND between conditions, OR within a list, empty rule matches all', () => {
  const rule = { device: ['mobile', 'tablet'], country: ['DE'] };
  assert.equal(matchRule(rule, { device: 'mobile', country: 'DE' }), true);
  assert.equal(matchRule(rule, { device: 'tablet', country: 'DE' }), true);
  assert.equal(matchRule(rule, { device: 'desktop', country: 'DE' }), false);
  assert.equal(matchRule(rule, { device: 'mobile', country: 'FR' }), false);
  assert.equal(matchRule({}, { device: 'desktop', country: 'XX' }), true);
});

test('populationIndex: by priority, then id, and all always last whatever its row says', () => {
  const index = populationIndex([
    { id: ALL, priority: 1, rule: '{"device":["mobile"]}' },
    { id: 'mobile', priority: 100, rule: '{"device":["mobile"]}' },
    { id: 'de', priority: 50, rule: '{"country":["DE"]}' },
    { id: 'at', priority: 100, rule: '{"country":["AT"]}' },
  ]);
  assert.deepEqual(index.map((p) => p.id), ['de', 'at', 'mobile', ALL]);
  assert.deepEqual(index.at(-1).rule, {});
});

test('snapshot carries the base species with its all-A dna', () => {
  const snap = snapshot({ id: ALL, version: 3 }, [{ species_id: 'wt', share_bp: 10000 }], { wt: { hero: 0, cta: 0 } }, {
    base: { id: 'wt', name: 'Wildtype' },
  });
  assert.equal(snap.base.id, 'wt');
  assert.equal(snap.base.name, 'Wildtype');
  assert.equal(snap.base.dna, snap.species[0].dna);
  assert.equal(snapshot({ id: 'x', version: 1 }, [], {}).base, null);
});

import { parseGene } from '../src/rules.js';
test('a gene has at most four alleles (A, C, G, T)', () => {
  assert.equal(parseGene({ name: 'a.b', alleles: ['1', '2', '3', '4'] }).alleles.length, 4);
  assert.throws(() => parseGene({ name: 'a.b', alleles: ['1', '2', '3', '4', '5'] }), HttpError);
});
