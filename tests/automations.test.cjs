const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/automations.js');

const day = '2028-02-29';
const fields = { ...engine.templates[1], scope: 'personal' };
const apply = (state, request, options = {}) => engine.command(state, options.revision ?? state.revision,
  request, { id: 'sample', day, familyAllowed: options.familyAllowed });
const save = (input = fields, allowed = false) => apply(engine.empty(), { type: 'save', fields: input },
  { familyAllowed: allowed }).state;
const enable = (state, allowed = false) => apply(state,
  { type: 'enable', id: 'sample', previewVersion: state.rules[0].version }, { familyAllowed: allowed }).state;

test('disabled creation, explicit preview version, edit and optimistic revision', () => {
  const state = save();
  assert.deepEqual(state.rules, [{ ...fields, id: 'sample', enabled: false, version: 1 }]);
  assert.equal(apply(state, { type: 'enable', id: 'sample' }).error, 'preview');
  const enabled = enable(state);
  const change = { type: 'save', id: 'sample', fields: { ...fields, days: 2 } };
  assert.equal(apply(enabled, change, { revision: state.revision }).error, 'stale');
  const edited = apply(enabled, change).state;
  assert.deepEqual(edited.rules, [{ ...fields, days: 2, id: 'sample', enabled: false, version: 2 }]);
  assert.equal(apply(edited, { type: 'enable', id: 'sample', previewVersion: 1 }).error, 'preview');
});

test('only allowed triggers, bounded conditions and read-only actions', () => {
  for (const invalid of [{ trigger: 'payment' }, { action: 'purchase' }, { action: 'message' },
    { days: NaN }, { days: -1 }, { days: 8 }, { days: 1.5 }, { name: ' ' }, { scope: 'family' }]) {
    assert.equal(save({ ...fields, ...invalid }), undefined);
  }
  const initial = save({ ...fields, scope: 'family' }, true);
  assert.equal(enable(initial), undefined);
});

test('bounded simulation and queue, source scopes, receipt replay and privacy', () => {
  const state = enable(save({ ...fields, scope: 'family' }, true), true);
  const row = { id: 'source', date: day, offset: 0, scope: 'family', trigger: fields.trigger, title: 'private payload' };
  const sources = [...Array.from({ length: 20 }, (_, i) => ({ ...row, id: 'source-' + (i + 10) })),
    { ...row }, { ...row }, { ...row, id: 'hidden', scope: 'personal' }, { ...row, id: 'late', offset: 2 }];
  const before = JSON.stringify({ state, sources });
  assert.equal(engine.matches(state.rules[0], sources).length, 10);
  assert.equal(engine.queue(state, sources, day, false).length, 0);
  const [run] = engine.queue(state, sources, day, true);
  assert.equal(JSON.stringify({ state, sources }), before);
  assert.deepEqual(run.rows.map(item => item.id), ['source', ...Array.from({ length: 9 }, (_, i) => 'source-' + (10 + i))]);
  const request = { type: 'review', id: 'sample', key: run.key };
  const reviewed = apply(state, request, { familyAllowed: true }).state;
  assert.deepEqual(reviewed.journal, [{ key: 'sample:1:2028-02-29', date: day, outcome: 'reviewed' }]);
  assert.strictEqual(apply(reviewed, request, { familyAllowed: true }).state, reviewed);
  assert.equal(engine.queue(reviewed, sources, day, true).length, 0);
});
