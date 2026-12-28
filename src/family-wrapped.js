/* Read-only projections for Family Wrapped. Calendar ranges are civil dates. */
((root)=>{
 'use strict';
 const sections=['tasks','books','trips','events','memories'];
 const dayMs=86400000;
 const format=value=>new Date(value).toISOString().slice(0,10);
 const dayNumber=value=>Date.parse(value+'T00:00:00Z');
 const valid=date=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(dayNumber(date))&&format(dayNumber(date))===date;
 function period(unit,anchor,previous=false){
  if(!valid(anchor)||!['week','month','year'].includes(unit))return null;
  const value=dayNumber(anchor),date=new Date(value),weekday=date.getUTCDay();
  if(unit==='week'){
   const start=value-((weekday+6)%7+(previous?7:0))*dayMs;
   return {from:format(start),to:format(start+6*dayMs)};
  }
  const year=date.getUTCFullYear(),month=date.getUTCMonth();
  const edge=new Date(value);
  edge.setUTCFullYear(year,unit==='year'?(previous?-12:0):month-(previous?1:0),1);
  const from=format(edge);
  edge.setUTCMonth(edge.getUTCMonth()+(unit==='year'?12:1));
  return {from,to:format(+edge-dayMs)};
 }
 const days=({from,to})=>{
  const output=[];
  for(let date=dayNumber(from),last=dayNumber(to);date<=last;date+=dayMs)output.push(format(date));
  return output;
 };
 const includes=(range,date)=>valid(date)&&date>=range.from&&date<=range.to;
 function ledgerLine(row,posted,allowedAccount,validCurrency){
  if(!posted(row)||!row.accId||!validCurrency(row.cur))return null;
  const type=row.type;
  if(!['income','expense','fee','refund','transfer'].includes(type)||type==='transfer'&&!row.fee)return null;
  if(!allowedAccount(row.accId)||row.accTo&&!allowedAccount(row.accTo))return null;
  let amount;
  try{
   const value=type==='transfer'?row.fee:row.amount;
   if(typeof value==='number'&&!Number.isSafeInteger(value)||!/^\d+$/.test(String(value)))return null;
   amount=BigInt(value);
  }catch(_){return null}
  return {id:row.id,date:row.date,currency:row.cur,income:type==='income'?amount:0n,
   expense:type==='income'?0n:type==='refund'?-amount:amount};
 }
 function summarize(records,transactions,range){
  const result=Object.fromEntries(sections.map(key=>[key,{rows:[],unknown:0}]));
  const seen=new Set();
  for(const row of records){
   if(!Object.hasOwn(result,row.section))continue;
   const id=row.section+':'+row.id;
   if(seen.has(id))continue;
   seen.add(id);
   if(!valid(row.date))result[row.section].unknown++;
   else if(includes(range,row.date))result[row.section].rows.push(row);
  }
  for(const group of Object.values(result))group.rows.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  const currencies=new Map();
  const ids=new Set();
  let unknown=0;
  for(const row of transactions){
   if(ids.has(row.id))continue;
   ids.add(row.id);
   if(!valid(row.date)){unknown++;continue}
   if(!includes(range,row.date))continue;
   if(!currencies.has(row.currency))currencies.set(row.currency,{currency:row.currency,income:0n,expense:0n,ids:[]});
   const entry=currencies.get(row.currency);
   entry.income+=row.income;entry.expense+=row.expense;entry.ids.push(row.id);
  }
  const finance=[...currencies.values()].sort((a,b)=>a.currency.localeCompare(b.currency)).map(entry=>({
   ...entry,net:entry.income-entry.expense,ids:entry.ids.sort()
  }));
  return {sections:result,finance,unknownFinance:unknown};
 }
 const api={sections,period,days,valid,includes,ledgerLine,summarize};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPFamilyWrapped=api;
})(globalThis);
