(function(global){
 'use strict';
 function totals({budget,wishes,operations,posted,wishAmount,base}){
  const rows=new Map([[budget.cur,{planned:0n,saved:0n,spent:0n}]]);
  function add(currency,key,amount){
   if(typeof amount!=='bigint'&&!Number.isSafeInteger(amount))return;
   if(!rows.has(currency))rows.set(currency,{planned:0n,saved:0n,spent:0n});
   rows.get(currency)[key]+=BigInt(amount);
  }
  const selectedWishes=new Set(budget.wishIds),selectedExpenses=new Set(budget.expenseIds);
  for(const wish of new Map(wishes.map(wish=>[wish.id,wish])).values()){
   if(selectedWishes.has(wish.id))add(wish.currency||base,'planned',wishAmount(wish));
  }
  const confirmed=[...new Map(operations.filter(posted).map(tx=>[tx.id,tx])).values()];
  const expenses=new Set(confirmed.filter(tx=>tx.type==='expense'&&selectedExpenses.has(tx.id)).map(tx=>tx.id));
  for(const tx of confirmed){
   const currency=tx.cur||base;
   if(expenses.has(tx.id))add(currency,'spent',tx.amount);
   if(tx.type==='refund'&&expenses.has(tx.refundOf))add(currency,'spent',-tx.amount);
   if(budget.goalId&&tx.goalId===budget.goalId&&(tx.type==='save'||tx.type==='unsave'))
    add(currency,'saved',tx.type==='save'?tx.amount:-tx.amount);
  }
  const remaining=BigInt(budget.limit)-rows.get(budget.cur).spent;
  return {rows,remaining:remaining>0n?remaining:0n,excess:remaining<0n?-remaining:0n};
 }
 const api={totals};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else global.MPHolidayBudget=api;
})(globalThis);
