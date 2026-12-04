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
  if(!source?.splits?.length||!Number.isSafeInteger(source.amount)||source.amount<=0||!ledger().validSplit(source.amount,source.splits))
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
    case 'settlementIn':cash=amount;add('settlements',row,cash);break;
    case 'settlementOut':cash=-amount;add('settlements',row,cash);break;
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
 function accounts(accounts,transactions,projection,from,to){
  const map=new Map(accounts.map(account=>[account.id,{account,before:account.openedOn&&account.openedOn>=from?0:Number(account.init||0),
   after:account.openedOn&&account.openedOn>to?0:Number(account.init||0),incoming:0,outgoing:0,transfers:0,fees:0,adjustments:0}]));
  for(const row of map.values())for(const key of ['before','after','incoming','outgoing','transfers','fees','adjustments'])
   row[key]=Number.isSafeInteger(row[key])?BigInt(row[key]):null;
  const add=(row,key,value)=>{if(row[key]!==null)row[key]+=BigInt(value)};
  const apply=(id,date,delta,tx)=>{
   const row=map.get(id);
   if(!row||date>to||row.account.openedOn&&date<row.account.openedOn)return;
   add(row,'after',delta);
   if(date<from){add(row,'before',delta);return}
   add(row,delta>0n?'incoming':'outgoing',delta>0n?delta:-delta);
   if(['transfer','save','unsave'].includes(tx?.type))add(row,'transfers',delta+(tx.type==='transfer'&&tx.accId===id?BigInt(tx.fee||0):0n));
   if(tx?.type==='adjust')add(row,'adjustments',delta);
   if(tx?.accId===id)add(row,'fees',tx.type==='fee'?tx.amount:tx.fee||0);
  };
  for(const tx of transactions){
   if(tx.date>to||!ledger().posted(tx))continue;
   try{for(const [id,value] of ledger().effects(tx))apply(id,tx.date,value,tx)}
   catch(_){for(const id of [tx.accId,tx.accTo])if(map.has(id)){
    map.get(id).after=null;
    if(tx.date<from)map.get(id).before=null;
   }}
  }
  for(const row of projection||[])if(map.get(row.account_id)?.account.shared===true)apply(row.account_id,row.date,BigInt(row.delta));
  const number=value=>value===null||!Number.isSafeInteger(Number(value))?null:Number(value);
  return [...map.values()].map(row=>({...Object.fromEntries(Object.entries(row).filter(([key])=>key!=='account').map(([key,value])=>[key,number(value)])),
   account:row.account,change:row.after===null||row.before===null?null:number(row.after-row.before)}));
 }
 function netWorth(balances,debts,includeReceivable){
  const assets=[],liabilities=[],receivable=[],negative=new Map();
  for(const item of balances){
   if(item.amount===null||!Number.isSafeInteger(item.amount)||item.amount>=0)assets.push(item);
   else{liabilities.push({...item,amount:-item.amount});if(item.credit)negative.set(item.id,-item.amount)}
  }
  for(const debt of debts){
   const principal=Math.max(0,debt.remaining),amount=principal+debt.unpaidInterest+debt.unpaidFees;
   if(debt.direction==='receivable'){receivable.push({cur:debt.cur,amount});continue}
   const covered=Math.min(principal,negative.get(debt.accId)||0);
   if(covered)negative.set(debt.accId,negative.get(debt.accId)-covered);
   liabilities.push({cur:debt.cur,amount:amount-covered});
  }
  return {assets,liabilities,receivable,total:[...assets,...liabilities.map(row=>({...row,amount:-row.amount})),...(includeReceivable?receivable:[])]};
 }
 function forecast({from,to,accounts,reserves,events,currency,rates,includeExpected=true}){
  const cash=new Map(),held=new Map(),buckets=new Map();
  const movements=new Map(),keys=new Set(),flow=[];
  const bump=(map,cur,amount)=>map.set(cur,map.get(cur)===null||amount===null?null:(map.get(cur)||0n)+BigInt(amount));
  for(const account of accounts)bump(cash,account.cur,Number.isSafeInteger(account.amount)?account.amount:null);
  for(const reserve of reserves){
   const value=reserve.amount===null?null:BigInt(reserve.amount);
   buckets.set(reserve.id,{...reserve,amount:value});
   bump(held,reserve.cur,value);
  }
  for(const item of events){
   if(keys.has(item.id)||item.date>to||!Number.isSafeInteger(item.amount)||!item.amount||item.amount<0&&item.kind!=='reserve')continue;
   if(item.kind==='income'&&!includeExpected&&item.expected)continue;
   keys.add(item.id);
   const day=item.date<from?from:item.date;
   if(!movements.has(day))movements.set(day,[]);
   movements.get(day).push(item);flow.push({...item,date:day});
  }
  const evaluate=map=>estimate([...map].map(([cur,amount])=>({amount,cur})),currency,rates);
  const free=()=>{
   const map=new Map(cash);
   for(const [cur,amount] of held)bump(map,cur,amount===null?null:-amount);
   return evaluate(map);
  };
  const before={balance:evaluate(cash),reserved:evaluate(held),free:free()};
  const daily=[],needs=empty();
  for(let date=from;date<=to;date=recurring().plus(date,1)){
   const scheduled=movements.get(date)||[];
   for(const row of scheduled){
    const amount=BigInt(row.amount),bucket=buckets.get(row.reserveId);
    if(row.kind==='income')bump(cash,row.cur,amount);
    if(row.kind==='expense')bump(cash,row.cur,-amount);
    if(bucket&&bucket.cur===row.cur&&bucket.amount!==null){
     if(row.kind==='reserve'){
      const delta=amount<0n&&-amount>bucket.amount?-bucket.amount:amount;
      bucket.amount+=delta;bump(held,row.cur,delta);
     }else if(row.kind==='expense'){
      const used=amount>bucket.amount?bucket.amount:amount;
      bucket.amount-=used;bump(held,row.cur,-used);
     }
    }else if(row.kind==='reserve')moneyInto(needs,amount,row.cur,currency,rates(row.cur,currency));
   }
   const nativeDeficits=[...cash].filter(([,amount])=>amount!==null&&amount<0n).map(([cur,amount])=>({cur,amount:-amount}));
   daily.push({date,balance:evaluate(cash),reserved:evaluate(held),free:free(),nativeDeficits});
  }
  const minimum=key=>daily.reduce((min,row)=>row[key].value===null?min:
   min===null||row[key].value<min[key].value?row:min,null);
  const deficits=daily.flatMap(row=>row.nativeDeficits.map(item=>({...item,date:row.date})));
  const gap=daily.find(row=>row.balance.value!==null&&row.balance.value<0);
  const reserveGap=daily.find(row=>row.free.value!==null&&row.free.value<0);
  return {before,daily,minimum:minimum('balance'),minimumFree:minimum('free'),gap,reserveGap,nativeGap:deficits[0],flow,unassignedReserve:result(needs)};
 }
 function applyScenario(inputs,scenario){
  const prefix='scenario:'+scenario.id+':';
  const events=inputs.events.map(item=>({...item}));
  const add=(kind,amount,date,index=0)=>events.push({id:prefix+index,kind,amount,date,cur:scenario.cur,reserveId:scenario.reserveId,
   expected:kind==='income',title:scenario.title,accountId:scenario.account});
  if(['purchase','trip','emergency','prepay'].includes(scenario.kind)){
   if(scenario.count>1){
    const installments=global.MPObligations.schedule({amount:scenario.amount,count:scenario.count,first:scenario.date,
     rate:scenario.annualRate||'0',method:'annuity'});
    installments.forEach((row,index)=>add('expense',global.MPObligations.paymentTotal(row),row.date,index));
   }else add('expense',scenario.amount,scenario.date);
   if(scenario.kind==='prepay'&&scenario.target){
    let paid=scenario.amount;
    for(const row of events.filter(row=>matches(row)&&row.date>=scenario.date).sort((a,b)=>a.date.localeCompare(b.date))){
     const principal=Math.min(paid,row.principal||0);
     row.amount-=principal;paid-=principal;
    }
   }
  }else if(scenario.kind==='reserve')add('reserve',scenario.amount,scenario.date);
  else if(scenario.kind==='move'){
   const item=events.find(row=>row.id===scenario.target);
   if(item)item.date=scenario.date;
  }else{
   for(const row of events.filter(row=>row.date>=scenario.date&&matches(row))){
    if(scenario.kind==='lostIncome'&&row.kind==='income')row.amount=0;
    if(scenario.kind==='salary'&&row.kind==='income')row.amount=scenario.amount;
    if(scenario.kind==='increase'&&row.kind==='expense')row.amount+=scenario.amount;
    if(scenario.kind==='decrease'&&row.kind==='expense')row.amount=Math.max(0,row.amount-scenario.amount);
   }
  }
  function matches(row){
   return row.cur===scenario.cur&&(!scenario.target||row.id===scenario.target||row.sourceId===scenario.target);
  }
  return {...inputs,events};
 }
 global.MPAnalytics={estimate,dates,report,accounts,netWorth,forecast,applyScenario,plus,result};
})(typeof window==='undefined'?globalThis:window);
