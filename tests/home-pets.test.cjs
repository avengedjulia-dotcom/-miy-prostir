const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','finance-ledger','home-chores','home-pets'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
const {MPPets:p,MPChores:c}=context.window;
test('fractional stock counts one compatible mark and keeps units separate',()=>{
 assert.equal(p.rational('1/4').d,4n);
 assert.equal(p.stock({quantity:'10',unit:'таблетка'},[{status:'done',dose:'1/4',doseUnit:'таблетка'},
  {status:'done',dose:'2',doseUnit:'мл'},{status:'skipped',dose:'2',doseUnit:'таблетка'}]),'9,75');
 assert.equal(p.breathing(10,30),20);
 assert.equal(p.grams('24,5','кг')-p.grams('25','кг'),-500);
});
test('morning and evening slots stay independent across civil dates and course boundaries',()=>{
 const task={id:'rx',chore:{segments:[{at:0,start:'2026-10-24',until:'2026-10-26',times:['08:30','20:30'],days:[],unit:'day',every:1,mode:'daily'}]},
 choreMarks:{0:{status:'done',scheduled:'2026-10-24'}}};
 assert.equal(c.resolve(task,0).done,true);
 assert.equal(c.resolve(task,1).done,false);
 assert.equal(c.resolve(task,2).time,'08:30');
 assert.equal(c.resolve(task,2).due,'2026-10-25');
 assert.equal(c.list(task,'2026-10-24','2026-10-30').length,6);
});
test('one shared expense is counted once and individual unallocated amounts are omitted',()=>{
 const a={id:'a',pet:{},txIds:['e']},b={id:'b',pet:{},txIds:['e']};
 const operations=[{id:'e',type:'expense',amount:100000,cur:'UAH'}];
 assert.equal(p.expenses([a,b],operations,'').totals.UAH,100000);
 assert.equal(p.expenses([a,b],operations,'',a).totals.UAH,undefined);
 assert.equal(p.expenses([a,b],operations,'',a).shared,1);
});
