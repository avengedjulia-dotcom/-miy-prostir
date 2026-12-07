const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {} };
vm.runInNewContext(fs.readFileSync(require.resolve('../src/stage-one.js'), 'utf8'), context);
const Stage = context.window.MPStageOne;
const plain = value => JSON.parse(JSON.stringify(value));

test('the registry reserves all product modules and exposes only working adapters', () => {
  const modules = Stage.registry({ today: { render() {}, search() {} } });
  assert.equal(modules.length, 27); // 26 product modules plus family navigation.
  assert.equal(new Set(modules.map(module => module.id)).size, modules.length);
  assert.deepEqual(plain(modules.filter(module => module.status === 'available').map(module => module.id)), ['today']);
  assert.ok(modules.find(module => module.id === 'calendar').settings.required);
});

test('inbox storage isolates profiles and refuses to overwrite unknown formats', () => {
  const memory = new Map();
  const store = Stage.inboxRepository({
    getItem: key => memory.get(key),
    setItem: (key, value) => memory.set(key, value)
  }, profile => 'inbox:' + profile);
  store.write('first', [{ id: 'example', text: 'private text' }]);
  assert.deepEqual(plain(store.read('second')), []);
  assert.equal(store.read('first')[0].text, 'private text');
  memory.set('inbox:future', '{"version":2,"entries":[]}');
  assert.throws(() => store.read('future'), /Unsupported inbox format/);
  assert.throws(() => store.write('future', []), /Unsupported inbox format/);
  assert.equal(memory.get('inbox:future'), '{"version":2,"entries":[]}');
});

test('snapshot serialization includes only the chosen allowlisted visible fields', () => {
  const snapshot = Stage.makeSnapshot('family', [
    { type:'tasks', title:'Record', record:{ id:'internal', note:'private', due:'2026-12-03', time:'10:15' } }
  ], new Set(['tasks:id', 'tasks:note', 'tasks:due']));
  assert.deepEqual(plain(snapshot), {
    version:1, kind:'family',
    entries:[{ type:'tasks', title:'Record', details:[{ label:'Термін', value:'2026-12-03' }] }]
  });
});
