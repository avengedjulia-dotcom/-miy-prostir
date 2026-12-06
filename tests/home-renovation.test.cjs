const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','finance-ledger','home-renovation'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
const model=context.window.MPRenovation;
test('material quantities and weighted stage progress',()=>{
 assert.equal(model.remaining({need:12,bought:8,unit:'м²'}),4);
 const row={renovation:{stages:[{weight:3,status:'Завершено'},{weight:1,taskIds:['t']}]},taskIds:[]};
 assert.equal(model.progress(row,[{id:'t',done:false}]),75);
 assert.equal(model.progress({renovation:{}},[]),null);
});
test('dependency graph rejects cycles and blocks incomplete predecessors',()=>{
 const rows=[{id:'a',status:'У роботі'},{id:'b',dependencies:['a']}];
 assert.equal(model.blocked(rows[1],rows),true);
 assert.equal(model.cycle(rows,'a',['b']),true);
});
test('unique posted expenses, shared project ambiguity and missing historical rates',()=>{
 const row={id:'p',txIds:['x','y'],renovation:{currency:'UAH',budget:5000000,stages:[{txIds:['x']}],materials:[{txIds:['x']}]}};
 const ops=[{id:'x',type:'expense',amount:3200000},{id:'y',type:'expense',amount:100}];
 const convert=tx=>tx.id==='y'?null:tx.amount;
 const total=model.budget(row,ops,[],convert);
 assert.equal(total.actual,3200000);
 assert.equal(total.available,1800000);
 assert.equal(total.missing,1);
 const split=model.budget(row,ops,[{id:'q',txIds:['x'],renovation:{}}],convert);
 assert.equal(split.actual,0);
 assert.equal(split.ambiguous,1);
});

test('one 5,000 UAH operation linked at three levels totals 5,000 UAH',()=>{
 const row={id:'p',txIds:['x'],renovation:{currency:'UAH',stages:[{txIds:['x']}],materials:[{txIds:['x']}]}};
 const operations=[{id:'x',cur:'UAH',type:'expense',amount:500000}];
 assert.equal(model.budget(row,operations,[],tx=>tx.amount).actual,500000);
});
