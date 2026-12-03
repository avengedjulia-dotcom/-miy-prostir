/* Budget analytics share the accounting ledger and its historical exchange rates. */
(global => {
 'use strict';
 function budgetUsage(budget, rows, rates, accepts, today){
  const ledger=global.MPFinanceLedger;
  const originals=new Map(rows.map(row=>[row.id,row]));
  const totals={actual:null,planned:null}, missing={actual:false,planned:false}, details=[];
  const matches=(row,part)=> (!budget.categories?.length||budget.categories.includes(part.catId))
   &&(!budget.sub||part.sub===budget.sub)
   &&(!budget.accounts?.length||budget.accounts.includes(row.accId))
   &&(!budget.people?.length||budget.people.includes(row.who))
   &&(!budget.goalId||budget.goalId===row.goalId);
  for(const row of rows){
   if(row.date<budget.from||row.date>budget.to||row.status==='cancelled'||!accepts(row))continue;
   let source=row, parts=[];
   if(row.type==='expense')parts=row.splits?.length?row.splits:[row];
   if(row.type==='fee'||['transfer','save','unsave'].includes(row.type)&&row.fee)
    parts=[{catId:'e-fin',amount:row.type==='fee'?row.amount:row.fee}];
   if(row.type==='debtOut'){
    parts=[{catId:'e-fin',amount:(row.interest||0)+(row.fee||0)}];
    if(row.debtRole==='deposit')parts.push({catId:row.catId||'e-other',amount:row.principal});
    parts=parts.filter(part=>part.amount);
   }
   if(row.type==='refund'){
    source=originals.get(row.refundOf)||row;
    const sourceParts=source.splits?.length?source.splits:[source];
    let assigned=0n, cumulative=0n;
    if(!Number.isSafeInteger(row.amount)||!Number.isSafeInteger(source.amount)||source.amount<=0)continue;
    parts=sourceParts.map(part=>{
     if(!Number.isSafeInteger(part.amount))return {...part,amount:NaN};
     cumulative+=BigInt(part.amount);
     const next=BigInt(row.amount)*cumulative/BigInt(source.amount);
     const amount=Number(assigned-next);assigned=next;
     return {...part,amount};
    });
   }
   const key=row.status==='planned'||row.date>today?'planned':'actual';
   for(const part of parts){
    if(!matches(source,part))continue;
    const sum=Number.isSafeInteger(part.amount)?ledger.sumConversion(totals[key],part.amount,row.cur,budget.cur,rates(row,budget.cur)):null;
    if(sum){totals[key]=sum;details.push({row,catId:part.catId,amount:part.amount})}else missing[key]=true;
   }
  }
  return {actual:missing.actual?null:ledger.round(totals.actual)??0,planned:missing.planned?null:ledger.round(totals.planned)??0,details};
 }
 global.MPFinancePlanning={budgetUsage};
})(typeof window==='undefined'?globalThis:window);
