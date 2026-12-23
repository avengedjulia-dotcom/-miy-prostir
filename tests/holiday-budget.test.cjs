const test=require('node:test');
const assert=require('node:assert/strict');
const {totals}=require('../src/holiday-budget');

test('holiday budget separates plans, savings and posted net expenditure',()=>{
 const dinner={id:'dinner',type:'expense',amount:250000};
 const result=totals({
  budget:{cur:'UAH',limit:500000,wishIds:['wish','wish'],expenseIds:['dinner','dinner','draft','other'],goalId:'goal'},
  wishes:[{id:'wish',amount:350000},{id:'secret',amount:999999}],
  operations:[dinner,dinner,{id:'deposit',type:'save',goalId:'goal',amount:200000},
   {id:'refund',type:'refund',refundOf:'dinner',amount:50000},{id:'transfer',type:'transfer',amount:910000},
   {id:'draft',type:'expense',status:'planned',amount:1000000},{id:'stray',type:'refund',refundOf:'unlinked',amount:80000},
   {id:'other',type:'expense',cur:'USD',amount:500}],
  posted:tx=>!tx.status,wishAmount:wish=>wish.amount,base:'UAH'
 });
 assert.deepEqual([...result.rows],[['UAH',{planned:350000n,saved:200000n,spent:200000n}],['USD',{planned:0n,saved:0n,spent:500n}]]);
 assert.equal(result.remaining,300000n);
 assert.equal(result.excess,0n);
});

test('aggregation is exact beyond safe summed integers and reports excess',()=>{
 const budget={cur:'UAH',limit:0,wishIds:[],expenseIds:['one','two']};
 const operations=budget.expenseIds.map(id=>({id,type:'expense',amount:Number.MAX_SAFE_INTEGER}));
 const result=totals({budget,wishes:[],operations,posted:()=>true,wishAmount:()=>0,base:'UAH'});
 assert.equal(result.remaining,0n);
 assert.equal(result.excess,18014398509481982n);
});
