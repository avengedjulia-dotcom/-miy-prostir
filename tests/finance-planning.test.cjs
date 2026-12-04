const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../src/finance-planning.js');
require('../src/finance-reserves.js');
global.window={};
require('../src/finance-ledger.js');
global.MPFinanceLedger=window.MPFinanceLedger;
const ledger=global.MPFinanceLedger;
const planning=global.MPFinancePlanning;
const reserves=global.MPFinanceReserves;
const date='2026-12-03';
const row=(id,type,amount,extra={})=>({id,type,date,accId:'main',cur:'UAH',amount,...extra});
const bucket=(id,kind='envelope')=>({id,kind,restore:true});
const book=()=>({id:'main',accId:'main',cur:'UAH',buckets:{food:bucket('food'),utility:bucket('utility'),travel:bucket('travel','fund')},events:[]});
const event=(id,...legs)=>({id,date,legs:legs.map(([id,delta])=>({id,delta}))});
const add=(b,e,balance,rows=[])=>reserves.movement(b,e,balance,rows,date);

test('A: a refund reduces matching budget spend, plans stay separate, transfers count only fees',()=>{
 const expenses=[row('e','expense',800000,{catId:'food'}),row('r','refund',50000,{refundOf:'e'}),
  row('p','expense',100000,{catId:'food',status:'planned'}),row('t','transfer',500000,{fee:1000}),row('x','expense',400000,{catId:'food',status:'cancelled'})];
 const projection=planning.budgetUsage({from:'2026-11-20',to:'2026-12-19',cur:'UAH',categories:['food']},expenses,()=>null,()=>true,date);
 assert.equal(projection.actual,750000);
 assert.equal(1200000-projection.actual,450000);
 assert.equal(projection.planned,100000);
 const everything=planning.budgetUsage({from:'2026-11-20',to:'2026-12-19',cur:'UAH'},expenses,()=>null,()=>true,date);
 assert.equal(everything.actual,751000);
});

test('B and C: funds and envelopes share coverage; atomic redistribution leaves both totals unchanged',()=>{
 const balance=5000000;
 let b=add(book(),event('rent',['utility',800000]),balance);
 b=add(b,event('travel',['travel',1200000]),balance);
 const before=reserves.usage(b,[],date);
 assert.equal(before.reserved,2000000n);
 assert.deepEqual(reserves.coverage(balance,before.reserved),{free:3000000n,deficit:0n});
 b=add(b,event('reallocate',['utility',-200000],['food',200000]),balance);
 const after=reserves.usage(b,[],date);
 assert.equal(after.positions.get('utility'),600000n);
 assert.equal(after.positions.get('food'),200000n);
 assert.equal(after.reserved,before.reserved);
 assert.equal(ledger.balance({id:'main',init:balance},[],[]),balance);
 assert.equal(add(b,event('bad',['utility',-200000],['food',100000]),balance),null);
});

test('D: reserve use follows the expense; refund, edit and delete recalculate without bank duplication',()=>{
 const balance=1000000;
 const b=add(book(),event('fund',['food',400000]),balance);
 const expense=row('e','expense',150000,{reserveParts:[{id:'food',amount:150000}]});
 assert.ok(reserves.allocation(b,expense,expense.reserveParts,[],date));
 assert.equal(reserves.usage(b,[expense],date).reserved,250000n);
 assert.equal(ledger.balance({id:'main',init:balance},[expense],[]),850000);
 assert.deepEqual(reserves.coverage(850000,250000n),{free:600000n,deficit:0n});
 const refund=row('r','refund',50000,{refundOf:'e'});
 assert.equal(reserves.usage(b,[expense,refund],date).reserved,300000n);
 assert.equal(reserves.usage(b,[expense,{...refund,accId:'different'}],date).reserved,250000n);
 assert.equal(reserves.usage(b,[{...expense,status:'cancelled'}],date).reserved,400000n);
 assert.equal(reserves.usage(b,[],date).reserved,400000n);
});

test('E and F: funding is idempotent, oversubscription fails, and a deficit remains visible',()=>{
 const balance=2000000, topup=event('topup',['travel',200000]);
 let b=add(book(),event('start',['travel',500000]),balance);
 b=add(b,topup,balance);
 assert.equal(add(b,structuredClone(topup),balance),b);
 assert.equal(add(b,event('topup',['travel',200001]),balance),null);
 assert.equal(add(b,event('oversubscribe',['utility',1400000]),balance),null);
 assert.equal(reserves.usage(b,[],date).reserved,700000n);
 assert.deepEqual(reserves.coverage(balance,700000n),{free:1300000n,deficit:0n});
 assert.deepEqual(reserves.coverage(500000,700000n),{free:0n,deficit:200000n});
});

test('split returns preserve exact allocation and unknown historical exchange rates are not assumed',()=>{
 const expense=row('e','expense',1000,{cur:'JPY',splits:[{catId:'food',amount:650},{catId:'house',amount:350}]});
 const refund=row('r','refund',301,{cur:'JPY',refundOf:'e'});
 const filter={from:date,to:date,cur:'JPY',categories:['food']};
 assert.equal(planning.budgetUsage(filter,[expense,refund],()=>null,()=>true,date).actual,455);
 assert.equal(planning.budgetUsage({...filter,cur:'KWD'},[expense,refund],()=>null,()=>true,date).actual,null);
 assert.equal(planning.budgetUsage({...filter,cur:'KWD'},[expense,refund],()=>'0.002',()=>true,date).actual,910);
});
