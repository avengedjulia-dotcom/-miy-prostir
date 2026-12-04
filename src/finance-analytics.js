/* Projections over the existing ledger. No write path belongs in this module. */
(global=>{
 'use strict';
 const ledger=()=>global.MPFinanceLedger;
 const recurring=()=>global.MPRecurring;
 const gcd=(a,b)=>b?gcd(b,a%b):a<0n?-a:a;
 function reduce(n,d){
  const divisor=gcd(n,d);
  return {n:n/divisor,d:d/divisor};
 }
 function plus(a,b){
  if(!a)return b;
  const divisor=gcd(a.d,b.d);
  return reduce(a.n*(b.d/divisor)+b.n*(a.d/divisor),a.d*(b.d/divisor));
 }
 const empty=()=>({value:null,missing:new Set()});
 function moneyInto(target,amount,cur,to,rate){
  if(amount===0||amount===0n)return;
  if(typeof amount!=='bigint'&&!Number.isSafeInteger(amount)){target.missing.add(cur||'?');return}
  const ratio=ledger().sumConversion(null,String(amount),cur,to,rate);
  if(ratio)target.value=plus(target.value,ratio);else target.missing.add(cur||'?');
 }
 function result(raw,days=1){
  const ratio=raw.value&&{n:raw.value.n,d:raw.value.d*BigInt(days)};
  const known=ledger().round(ratio)??0,missing=[...raw.missing].sort();
  return {known,missing,value:missing.length?null:known};
 }
 function estimate(entries,to,rates){
  const out=empty();
  for(const entry of entries)moneyInto(out,entry.amount,entry.cur,to,rates(entry.cur,to));
  return result(out);
 }
 function dates(kind,day,financialMonth){
  const m=day.slice(0,7)+'-01',y=day.slice(0,4)+'-01-01';
  const shift=(date,n)=>global.MPObligations.monthDate(date,n);
  const end=(date,n)=>recurring().plus(shift(date,n),-1);
  if(kind==='today')return {from:day,to:day};
  if(kind==='week'){
   const dow=new Date(day+'T00:00:00Z').getUTCDay(),from=recurring().plus(day,-(dow+6)%7);
   return {from,to:recurring().plus(from,6)};
  }
  if(kind==='financial')return financialMonth;
  if(kind==='previous'){const from=shift(m,-1);return {from,to:end(from,1)}}
  if(kind==='year')return {from:y,to:end(y,12)};
  if(kind==='quarter'){const from=shift(y,Math.floor((Number(day.slice(5,7))-1)/3)*3);return {from,to:end(from,3)}}
  return {from:m,to:end(m,1)};
 }
 function refundParts(row,source){
  if(!source?.splits?.length||!Number.isSafeInteger(source.amount)||source.amount<=0)
   return [{amount:-row.amount,catId:source?.catId||row.catId,sub:source?.sub||row.sub}];
  let cumulative=0n,prev=0n;
  return source.splits.map(part=>{
   cumulative+=BigInt(part.amount);
   const portion=BigInt(row.amount)*cumulative/BigInt(source.amount);
   const amount=Number(prev-portion);prev=portion;
   return {...part,amount};
  });
 }
 function report(rows,{from,to,today,currency,base,rate,allow=()=>true,essential=[]}){
  const known=new Map(rows.filter(allow).map(row=>[row.id,row])),selected=rows.filter(row=>allow(row)&&ledger().posted(row)&&row.date>=from&&row.date<=to&&row.date<=today);
  const fields=['income','consumer','financial','financeIncome','principalOut','principalIn','borrowed','issued','settlements','internal','flow','difference','regular','irregular','essential','optional'];
  const metrics=Object.fromEntries(fields.map(name=>[name,empty()]));
  const groups=new Map(),daily=new Map(),large=[];
  const put=(target,row,amount)=>moneyInto(target,amount,row.cur||base,currency,rate(row,currency));
  const add=(key,row,amount)=>put(metrics[key],row,amount);
  const group=(kind,row,part)=>{
   const id=part.catId||(kind==='income'?'i-other':'e-other'),key=JSON.stringify([kind,id,part.sub||'']);
   if(!groups.has(key))groups.set(key,{kind,id,sub:part.sub||'',money:empty(),ids:new Set()});
   const value=groups.get(key);
   value.ids.add(row.id);put(value.money,row,part.amount);
  };
  for(const row of selected){
   const amount=row.amount,principal=row.principal||0,interest=row.interest||0,fee=row.fee||0;
   if(!Number.isSafeInteger(amount))continue;
   let cash=0,consumer=[],income=0,financial=0,financeIncome=0;
   switch(row.type){
    case 'income':cash=income=amount;break;
    case 'expense':cash=-amount;consumer=row.splits?.length&&ledger().validSplit(amount,row.splits)?row.splits:[row];break;
    case 'refund':cash=amount;consumer=refundParts(row,known.get(row.refundOf));break;
    case 'fee':cash=-amount;financial=amount;break;
    case 'transfer':add('internal',row,amount);cash=-fee;financial=fee;break;
    case 'save':case 'unsave':if(row.accId&&row.accTo)add('internal',row,amount);break;
    case 'debtIn':
     cash=amount;
     if(row.debtRole==='originate')add('borrowed',row,principal);
     else{add('principalIn',row,principal);financeIncome=interest+fee}
     break;
    case 'debtOut':
     cash=-amount;
     if(row.debtRole==='originate')add('issued',row,principal);
     else if(row.debtRole==='deposit')consumer=[{amount:principal,catId:row.catId,sub:row.sub}];
     else add('principalOut',row,principal);
     financial=interest+fee;break;
    case 'settlementIn':cash=amount;add('settlements',row,cash);break;
    case 'settlementOut':cash=-amount;add('settlements',row,cash);break;
    // Reconciliation adjusts balances without suggesting external cash flow.
   }
   add('income',row,income);add('financeIncome',row,financeIncome);add('financial',row,financial);add('flow',row,cash);
   add('difference',row,income+financeIncome-financial);
   if(income)group('income',row,{...row,amount:income});
   if(financeIncome)group('income',row,{catId:'i-interest',amount:financeIncome});
   if(financial)group('expense',row,{catId:'e-fin',amount:financial});
   for(const part of consumer){
    add('consumer',row,part.amount);add('difference',row,-part.amount);
    add(row.payId||row.seriesId?'regular':'irregular',row,part.amount);
    add(essential.includes(part.catId)?'essential':'optional',row,part.amount);
    group('expense',row,part);
   }
   if(!daily.has(row.date))daily.set(row.date,{income:empty(),expense:empty(),cash:empty()});
   const day=daily.get(row.date);
   put(day.income,row,income+financeIncome);put(day.expense,row,consumer.reduce((sum,p)=>sum+p.amount,0)+financial);put(day.cash,row,cash);
   if(row.type==='expense'){
    const payment=empty();put(payment,row,amount);large.push({id:row.id,date:row.date,amount:result(payment)});
   }
  }
  const end=to<today?to:today,days=Math.max(1,recurring().span(from,end)+1);
  return {metrics:Object.fromEntries(fields.map(key=>[key,result(metrics[key])])),knownDays:days,
   perDay:result(metrics.consumer,days), perMonth:result({...metrics.consumer,value:metrics.consumer.value&&
    {n:metrics.consumer.value.n*30n,d:metrics.consumer.value.d}},days),
   groups:[...groups.values()].map(entry=>({...entry,money:result(entry.money),ids:[...entry.ids]})),
   daily:[...daily].sort(([a],[b])=>a.localeCompare(b)).map(([date,day])=>({date,...Object.fromEntries(Object.entries(day).map(([key,raw])=>[key,result(raw)]))})),
   large:large.sort((a,b)=>(b.amount.value??-1)-(a.amount.value??-1)).slice(0,15)};
 }
 global.MPAnalytics={estimate,dates,report,plus,result};
})(typeof window==='undefined'?globalThis:window);
