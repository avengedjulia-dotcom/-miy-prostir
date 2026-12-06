const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','finance-ledger','home-utilities'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
const u=context.window.MPUtilities;
const reading=(id,zone,date,value,more={})=>({id,zone,date,value,status:'Записано',...more});
const tariff=(zone,price,start='2026-12-01')=>({zone,currency:'UAH',price,start});
test('quantity, exact delta, reset, rollover and explicit correction',()=>{
 const previous=reading('a','total','2026-12-01','1250');
 const current=reading('b','total','2026-12-15','1420');
 assert.equal(u.display(u.consumption(previous,current)), '170');
 assert.equal(u.consumption(current,previous),null);
 assert.equal(u.display(u.consumption(current,{value:'20',transition:'rollover',limit:'1500'})),'100');
 assert.equal(u.consumption(current,{value:'20',transition:'reset'}),null);
 const correction={...current,id:'c',corrects:'b',value:'1425'};
 assert.deepEqual(Array.from(u.history({readings:[previous,current,correction]},'total'),row=>row.id),['a','c']);
});
test('day/night zones, split tariff intervals and subscription',()=>{
 const values=[reading('a','Day','2026-12-01','100'),reading('b','Day','2026-12-31','200'),
  reading('c','Night','2026-12-01','110'),reading('d','Night','2026-12-31','170')];
 const service={currency:'UAH',meters:[{id:'m',unit:'кВт·год',zones:['Day','Night'],readings:values}],
  tariffs:[tariff('Day','4,32'),tariff('Night','2,16'),{...tariff('','0'),fixed:1000}]};
 const full=u.cost(service,'2026-12-01','2026-12-31');
 assert.deepEqual(Array.from(full.parts,p=>[p.zone,p.amount,p.minor]),[['Day','100',43200n],['Night','60',12960n]]);
 assert.equal(full.total,57160n);
 service.tariffs.push(tariff('Day','5','2026-12-15'));
 const split=u.cost(service,'2026-12-01','2026-12-31');
 assert.equal(split.parts.length,1);
 assert.equal(split.warnings.length,1);
 values.push(reading('e','Day','2026-12-15','150'));
 assert.equal(u.cost(service,'2026-12-01','2026-12-31').warnings.length,0);
});
test('partial payments, refunds, cancellations, overpayment and CSV formulas',()=>{
 const bill={official:200000,currency:'UAH',allocations:{p:120000}},operations=[{id:'p',cur:'UAH',type:'expense',amount:120000}];
 assert.equal(u.billState(bill,operations,'2026-12-04').outstanding,80000);
 assert.equal(u.billState(bill,operations,'2026-12-04').status,'Частково сплачено');
 assert.equal(u.billState({...bill,official:100000},operations,'2026-12-04').credit,20000);
 assert.equal(u.billState(bill,[{...operations[0],status:'cancelled'}],'2026-12-04').paid,0);
 assert.equal(u.billState(bill,[{...operations[0],type:'refund'}],'2026-12-04').paid,-120000);
 assert.equal(u.csv(' =SUM(1,2)'),'"\' =SUM(1,2)"');
});
