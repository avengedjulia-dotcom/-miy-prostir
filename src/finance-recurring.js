/* Civil dates and occurrence identities are independent of browser timezone. */
(global=>{
 'use strict';
 const DAY=86400000;
 const stamp=date=>Date.parse(date+'T00:00:00Z');
 const dateAt=ms=>new Date(ms).toISOString().slice(0,10);
 const plus=(date,days)=>dateAt(stamp(date)+days*DAY);
 const span=(from,to)=>Math.round((stamp(to)-stamp(from))/DAY);
 const monthIndex=date=>Number(date.slice(0,4))*12+Number(date.slice(5,7))-1;
 function monthAt(index,day){
  const year=Math.floor(index/12),month=index%12;
  const last=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  return dateAt(Date.UTC(year,month,Math.min(day,last)));
 }
 function cycle(rule,date){
  if(date<rule.start)return false;
  const count=rule.every||1, days=span(rule.start,date);
  switch(rule.unit){
   case 'once':return !days;
   case 'day':return days%count===0;
   case 'week':return days%7===0&&days/7%count===0;
   case 'weekdays':return rule.weekdays.includes(new Date(stamp(date)).getUTCDay())&&Math.floor((days+((new Date(stamp(rule.start)).getUTCDay()+6)%7))/7)%count===0;
   case 'month':{
    const index=monthIndex(date);
    return (index-monthIndex(rule.start))%count===0&&date===monthAt(index,rule.day||Number(rule.start.slice(8)));
   }
   default:return false;
  }
 }
 const version=(series,date)=>series.rules.findLast(rule=>rule.since<=date);
 function occurrence(series,key){
  const rule=version(series,key),frozen=series.fixed?.[key],change=frozen||series.exceptions?.[key];
  if(!frozen&&(!rule||key<series.start||series.end&&key>series.end||!cycle(rule,key)))return null;
  const date=change?.date||key;
  if(!frozen&&series.kind==='sub'&&series.trialEnd&&date<series.trialEnd)return null;
  const amount=change?.amount??rule.amount;
  return {id:series.id+'@'+key,key,date,amount,cur:series.cur,skipped:!!change?.skipped,
   cancelled:['cancelled','archive'].includes(series.status)&&key>=(series.stopped||series.start),
   paused:(series.holds||[]).some(hold=>key>=hold.from&&(!hold.to||key<hold.to))||
    series.status==='paused'&&key>=(series.stopped||series.start)};
 }
 function occurrences(series,from,to){
  const listed=new Set();
  for(let date=from>series.start?from:series.start;date<=to;date=plus(date,1))listed.add(date);
  // Moved obligations can enter the selected window from a different period.
  for(const [key,change] of Object.entries({...series.exceptions,...series.fixed}))if(change.date>=from&&change.date<=to)listed.add(key);
  return [...listed].map(key=>occurrence(series,key)).filter(row=>row&&row.date>=from&&row.date<=to)
   .sort((a,b)=>a.date.localeCompare(b.date)||a.key.localeCompare(b.key));
 }
 function payment(occ,receipts,date){
  const paid=receipts.filter(row=>row.status!=='cancelled').reduce((sum,row)=>sum+BigInt(row.amount),0n);
  const remaining=Number(BigInt(occ.amount)-paid);
  const closed=receipts.some(row=>row.status!=='cancelled'&&row.seriesComplete);
  const status=paid>0n&&(remaining<=0||closed)?'paid':paid>0n?'part':occ.skipped?'skipped':occ.cancelled?'cancelled':occ.paused?'paused':
    occ.date<date?'late':occ.date===date?'waiting':'planned';
  return {...occ,status,paid:Number(paid),remaining:closed?0:Math.max(0,remaining)};
 }
 function monthly(rule){
  const amount=BigInt(rule.amount),count=BigInt(rule.every||1);
  if(rule.unit==='month')return {n:amount,d:count};
  if(rule.unit==='week')return {n:amount*52n,d:12n*count};
  if(rule.unit==='day')return {n:amount*365n,d:12n*count};
  if(rule.unit==='weekdays')return {n:amount*52n*BigInt(rule.weekdays.length),d:12n*count};
  return null;
 }
 global.MPRecurring={plus,span,monthAt,occurrence,occurrences,version,payment,monthly};
})(typeof window==='undefined'?globalThis:window);
