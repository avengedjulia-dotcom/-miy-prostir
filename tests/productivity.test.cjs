const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context={window:{}};
vm.runInNewContext(fs.readFileSync(require.resolve('../src/productivity.js'),'utf8'),context);
const p=context.window.MPProductivity;

test('detects indirect cycles without rejecting unrelated dependencies',()=>{
 const tasks=[{id:'b',dependencies:['c']},{id:'c',dependencies:['a']}];
 assert.equal(p.hasCycle(tasks,'a',['b']),true);
 assert.equal(p.hasCycle(tasks,'d',['b']),false);
 assert.equal(p.hasCycle(tasks,'a',['a']),true);
});
test('filters use local civil days including month boundaries and cancelled state',()=>{
 const today='2028-02-28';
 assert.equal(p.matches({due:'2028-02-29'},{period:'tomorrow'},today),true);
 assert.equal(p.matches({due:'2028-03-05'},{period:'week',smart:'weekend'},today),true);
 assert.equal(p.matches({due:'2028-03-06'},{period:'week'},today),false);
 assert.equal(p.matches({due:'2028-02-28',status:'cancelled'},{period:'today'},today),false);
 assert.equal(p.matches({planned:15},{smart:'quick'},today),true);
 assert.equal(p.matches({planned:16},{smart:'quick'},today),false);
});
test('a suspended timer accrues only during live segments and survives reload',()=>{
 const serialized=JSON.stringify({elapsed:4000,started:10000});
 assert.equal(p.elapsed(JSON.parse(serialized),18000),12000);
 assert.equal(p.elapsed({elapsed:4000,started:null},18000),4000);
 assert.equal(p.clockLabel(3661000),'01:01:01');
});
