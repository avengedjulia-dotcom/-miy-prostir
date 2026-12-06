const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','home-space','home-appliances'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
const model=context.window.MPAppliances;
test('warranty threshold uses local civil dates and recalculates for edits',()=>{
 assert.equal(model.warranty({end:'2026-12-18'},'2026-12-04',14),'Скоро завершиться');
 assert.equal(model.warranty({end:'2026-12-18'},'2026-12-04',7),'Діє');
 assert.equal(model.warranty({end:'2026-12-03'},'2026-12-04'),'Завершилась');
 assert.equal(model.warranty({},'2026-12-04'),'Не вказано');
});
test('one posted expense is accounted once even across devices and repair entries',()=>{
 const rows=[{txIds:['expense'],appliance:{repairs:[{txIds:['expense']}]}},{txIds:['expense']}];
 const tx={id:'expense',cur:'UAH',type:'expense',amount:100000,date:'2026-12-03'};
 assert.equal(model.expenses(rows,[tx]).UAH,100000);
 assert.equal(model.expenses(rows,[tx],{from:'2026-12-04'}).UAH,undefined);
 assert.equal(model.expenses(rows,[{...tx,status:'planned'}]).UAH,undefined);
});
test('archive pauses maintenance and edits preserve service record and move identities',()=>{
 const row={id:'a',archived:true,appliance:{events:[{id:'b',date:'2026-12-02',title:'Repair'}]},
  moves:[{at:Date.parse('2026-12-01'),roomId:'room'}]};
 assert.equal(model.inactive(row),true);
 assert.deepEqual(Array.from(model.history(row),event=>event.id),['b','a:move:0']);
 assert.equal(model.upsert([{id:'b',note:'old'}],{id:'b',note:'new'}).length,1);
});
