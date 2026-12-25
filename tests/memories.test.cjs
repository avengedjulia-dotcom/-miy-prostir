const {test}=require('node:test');
const assert=require('node:assert/strict');
const {timeline}=require('../src/memories.js');

test('timeline sorts newest first and applies inclusive category and date filters without modifying the source',()=>{
 const rows=[{id:'c',memory:{date:'2028-01-01',category:'event'}},
  {id:'b',memory:{date:'2028-02-29',category:'event'}},
  {id:'a',memory:{date:'2028-02-29',category:'travel'}}];
 assert.deepEqual(timeline(rows).map(row=>row.id),['a','b','c']);
 assert.deepEqual(timeline(rows,{category:'event',from:'2028-02-29',to:'2028-02-29'}).map(row=>row.id),['b']);
 assert.deepEqual(rows.map(row=>row.id),['c','b','a']);
});
