const {test}=require('node:test');
const assert=require('node:assert/strict');
const leisure=require('../src/leisure');
const fields={category:'games',mood:'calm',season:'winter',duration:'90',budget:'12.34'};
const parse=value=>/^\d+(\.\d{1,2})?$/.test(value)?Math.round(Number(value)*100):null;

test('leisure budgets and durations are optional and validated',()=>{
 assert.deepEqual(leisure.normalize(fields,parse),{category:'games',mood:'calm',season:'winter',minutes:90,budget:1234});
 for (const invalid of [{budget:'-1'},{budget:'1.001'},{duration:'0'},{duration:'10081'},{category:'unknown'}])
  assert.equal(leisure.normalize({...fields,...invalid},parse),null);
 assert.equal(leisure.normalize({...fields,budget:'',duration:''},parse).budget,null);
 assert.equal(leisure.normalize({...fields,budget:'0'},parse).budget,0);
});

test('filters combine and random choice excludes archived and unknown capped values',()=>{
 const base=leisure.normalize(fields,parse);
 const rows=[{id:'one',leisure:base},{id:'two',leisure:{...base,season:'any'}},
  {id:'summer',leisure:{...base,season:'summer'}},{id:'unknown',leisure:{...base,budget:null}},
  {id:'archive',leisure:base,archived:true},{id:'long',leisure:{...base,minutes:91}}];
 const filters={category:'games',mood:'calm',season:'winter',budget:1234,minutes:90};
 assert.deepEqual(leisure.eligible(rows,filters).map(row=>row.id),['one','two']);
 assert.equal(leisure.pick(rows,filters,()=>0).id,'one');
 assert.equal(leisure.pick(rows,filters,()=>0.99).id,'two');
 assert.equal(leisure.pick(rows,{...filters,category:'home'}),null);
});
