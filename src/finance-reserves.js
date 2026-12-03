/* Account-backed reserve positions and their independent journal. */
(global => {
 'use strict';
 const integer=amount=>Number.isSafeInteger(amount);
 const add=(positions,id,delta)=>positions.set(id,(positions.get(id)||0n)+BigInt(delta));
 const visible=(row,date)=>global.MPFinanceLedger.posted(row)&&row.date<=date;
 function usage(book,rows,date,accept=()=>true){
  const positions=new Map(Object.keys(book.buckets||{}).map(id=>[id,0n]));
  for(const event of book.events||[]){
   if(event.date>date)continue;
   for(const leg of event.legs)add(positions,leg.id,leg.delta);
  }
  const expenses=new Map(rows.filter(row=>(row.type==='expense'||row.type==='debtOut'&&row.debtRole==='repay')&&row.accId===book.accId&&row.reserveParts?.length&&visible(row,date)&&accept(row)).map(row=>[row.id,row]));
  const returned=new Map();
  for(const row of rows){
   if(row.type!=='refund'||row.accId!==book.accId||!expenses.has(row.refundOf)||!visible(row,date)||!accept(row)||!integer(row.amount))continue;
   returned.set(row.refundOf,(returned.get(row.refundOf)||0n)+BigInt(row.amount));
  }
  for(const row of expenses.values()){
   const denominator=BigInt(row.amount),refund=returned.get(row.id)||0n;
   for(const part of row.reserveParts){
    const applied=BigInt(part.amount);
    const restored=book.buckets[part.id]?.restore===false?0n:applied*(refund>denominator?denominator:refund)/denominator;
    add(positions,part.id,-applied+restored);
   }
  }
  // Report overuse separately. A negative position cannot offset other reserves.
  let reserved=0n,overused=0n;
  for(const amount of positions.values()){
   if(amount>=0n)reserved+=amount;else overused-=amount;
  }
  return {positions,reserved,overused};
 }

 function coverage(balance,reserved){
  if(!integer(balance)||reserved===null)return {free:null,deficit:null};
  const difference=BigInt(Math.max(0,balance))-reserved;
  return {free:difference>=0n?difference:0n,deficit:difference<0n?-difference:0n};
 }

 function movement(book,event,balance,rows,date){
  if(book.events.some(row=>row.id===event.id))
   return JSON.stringify(book.events.find(row=>row.id===event.id))===JSON.stringify(event)?book:null;
  if(!event.legs.length||event.legs.length>2||event.date!==date||
    new Set(event.legs.map(leg=>leg.id)).size!==event.legs.length||
    !event.legs.every(({id,delta})=>book.buckets[id]&&integer(delta)&&delta!==0))return null;
  const total=event.legs.reduce((sum,leg)=>sum+BigInt(leg.delta),0n);
  if(event.legs.length===2&&total!==0n)return null;
  const before=usage(book,rows,date);
  if(event.legs.some(({id,delta})=>delta<0&&(before.positions.get(id)||0n)+BigInt(delta)<0n))return null;
  const next={...book,events:[...book.events,event]};
  const after=usage(next,rows,date);
  if(after.reserved>before.reserved&&coverage(balance,after.reserved).deficit!==0n)return null;
  return next;
 }

 function allocation(book,row,parts,rows,date){
  if(!parts.length)return true;
  if(row.type!=='expense'||row.accId!==book.accId||row.cur!==book.cur||!integer(row.amount)||row.amount<=0||
   new Set(parts.map(part=>part.id)).size!==parts.length)return false;
  const availability=usage(book,rows.filter(item=>item.id!==row.id),date);
  let total=0n;
  for(const part of parts){
   if(!book.buckets[part.id]||!integer(part.amount)||part.amount<=0||
     (availability.positions.get(part.id)||0n)<BigInt(part.amount))return false;
   total+=BigInt(part.amount);
  }
  return total<=BigInt(row.amount);
 }
 global.MPFinanceReserves={usage,coverage,movement,allocation};
})(typeof window==='undefined'?globalThis:window);
