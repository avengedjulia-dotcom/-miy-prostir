const assert=require('node:assert/strict');
const {test}=require('node:test');
const vm=require('node:vm');
const fs=require('node:fs');
const context={window:{}};
for(const name of ['ledger','planning','reserves','obligations','recurring','analytics']){
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/finance-'+name+'.js'),'utf8'),context);
}
const analytics=context.window.MPAnalytics;
const forecast=(spec={})=>analytics.forecast({from:'2026-12-04',to:'2026-12-13',accounts:[{cur:'UAH',amount:1500000}],
 reserves:[],events:[],currency:'UAH',rates:()=>null,...spec});
const due=(id,amount,date='2026-12-07',extra={})=>({id,date,kind:'expense',amount,cur:'UAH',...extra});
const tx=(id,type,amount,extra={})=>({id,type,amount,cur:'UAH',date:'2026-12-04',...extra});
const criteria={from:'2026-12-01',to:'2026-12-04',today:'2026-12-04',currency:'UAH',base:'UAH',rate:()=>null};

test('A: consumer spending, interest, debt principal and external cash flow are separate',()=>{
 const summary=analytics.report([
  tx('a','income',5000000),tx('b','expense',2000000),tx('c','transfer',500000),
  tx('d','debtOut',330000,{debtRole:'repay',principal:300000,interest:30000}),tx('plan','income',999,{status:'planned'})
 ],criteria).metrics;
 assert.equal(summary.income.value,5000000);
 assert.equal(summary.consumer.value,2000000);
 assert.equal(summary.financial.value,30000);
 assert.equal(summary.principalOut.value,300000);
 assert.equal(summary.internal.value,500000);
 assert.equal(summary.flow.value,2670000);
 assert.equal(summary.difference.value,2970000);
});
test('return follows the original split, commissions are separate, and private records are excluded',()=>{
 const rows=[tx('sale','expense',100000,{splits:[{catId:'food',amount:65000},{catId:'home',amount:35000}]}),
  tx('refund','refund',20000,{refundOf:'sale'}),tx('fee','transfer',10000,{fee:50}),
  tx('private','expense',200000,{private:true})];
 const r=analytics.report(rows,{...criteria,allow:row=>!row.private,essential:['food']});
 assert.equal(r.metrics.consumer.value,80000);
 assert.equal(r.metrics.financial.value,50);
 assert.equal(r.metrics.essential.value,52000);
 assert.equal(r.groups.find(g=>g.id==='home').money.value,28000);
 assert.equal(r.large.length,1);
});
test('B and C: ten-day limit and dated shortage',()=>{
 const b=forecast({events:[due('rent',500000)]});
 assert.equal(b.daily.at(-1).free.value,1000000);
 assert.equal(b.daily.at(-1).free.value/b.daily.length,100000);
 const c=forecast({accounts:[{cur:'UAH',amount:800000}],events:[due('rent',1000000)]});
 assert.equal(c.gap.date,'2026-12-07');
 assert.equal(c.gap.balance.value,-200000);
});
test('D, E and I: covered reserve is used once; duplicate entries and simulations do not mutate inputs',()=>{
 const inputs={from:'2026-12-04',to:'2026-12-13',accounts:[{cur:'UAH',amount:5000000}],
  reserves:[{id:'rent',cur:'UAH',amount:1000000},{id:'other',cur:'UAH',amount:1000000}],
  events:[due('covered',1000000,'2026-12-05',{reserveId:'rent'}),due('other',500000),due('other',500000)]};
 const original=JSON.stringify(inputs);
 const sim=analytics.applyScenario(inputs,{id:'buy',kind:'purchase',title:'Purchase',cur:'UAH',date:'2026-12-08',amount:1500000});
 const calculated=forecast(sim);
 assert.equal(calculated.daily.at(-1).free.value,1000000);
 assert.equal(calculated.flow.length,3);
 assert.equal(JSON.stringify(inputs),original);
 const partial=forecast({accounts:[{cur:'UAH',amount:96000}],events:[due('already-partly-paid',60000)]});
 assert.equal(partial.daily.at(-1).balance.value,36000);
});
test('F: credit amount already represented by negative account balance is recognized once',()=>{
 const net=analytics.netWorth([{id:'cash',cur:'UAH',amount:10000000},{id:'card',cur:'UAH',credit:true,amount:-3000000}],
  [{accId:'card',direction:'owed',cur:'UAH',remaining:3000000,unpaidInterest:0,unpaidFees:0},
   {direction:'receivable',cur:'UAH',remaining:50000,unpaidInterest:0,unpaidFees:0}],false);
 assert.equal(analytics.estimate(net.total,'UAH',()=>null).value,7000000);
 assert.equal(analytics.estimate(net.receivable,'UAH',()=>null).value,50000);
});
test('G: partial currency values are marked, historical rate is preserved',()=>{
 const entries=[{cur:'USD',amount:10000},{cur:'UAH',amount:100000}];
 const cost=analytics.estimate(entries,'UAH',()=>null);
 assert.equal(cost.value,null);assert.equal(cost.known,100000);assert.equal(cost.missing.join(),'USD');
 assert.equal(analytics.estimate(entries,'UAH',()=> '40').value,500000);
 const r=analytics.report([tx('usd','expense',10000,{cur:'USD',rate:'38.25'})],{...criteria,rate:row=>row.rate});
 assert.equal(r.metrics.consumer.value,382500);
});
test('redacted account movements do not require a visible private leg; financial periods respect anchors',()=>{
 const accounts=[{id:'shared',cur:'UAH',shared:true,init:100000},{id:'private',cur:'UAH',shared:false,init:0}];
 const rows=analytics.accounts(accounts,[],[{account_id:'shared',date:'2026-12-04',delta:'10000'}],'2026-12-04','2026-12-07');
 assert.equal(rows[0].before,100000);assert.equal(rows[0].after,110000);assert.equal(rows[1].after,0);
 assert.equal(analytics.dates('week','2026-12-04').from,'2026-11-30');
 assert.equal(analytics.dates('quarter','2026-12-04').to,'2026-12-31');
 assert.equal(analytics.dates('financial','2026-12-04',{from:'2026-11-20',to:'2026-12-19'}).to,'2026-12-19');
});
test('large histories aggregate deterministically with a single report and account pass',()=>{
 const entries=Array.from({length:12000},(_,i)=>tx('row-'+i,'expense',1,{accId:'account',catId:'food'}));
 assert.equal(analytics.report(entries,criteria).metrics.consumer.value,12000);
 assert.equal(analytics.accounts([{id:'account',init:12000}],entries,[],'2026-12-04','2026-12-04')[0].after,0);
});
