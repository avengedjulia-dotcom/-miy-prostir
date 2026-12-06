(global=>{
 'use strict';
 const gcd=(a,b)=>b?gcd(b,a%b):a;
 function rational(input){
  const value=String(input??'').trim().replace(',','.');
  const fraction=/^(\d{1,9})\/(\d{1,9})$/.exec(value),decimal=/^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(value);
  if(!fraction&&!decimal)return null;
  let n,d;
  if(fraction){n=BigInt(fraction[1]);d=BigInt(fraction[2])}
  else {d=10n**BigInt((decimal[2]||'').length);n=BigInt(decimal[1])*d+BigInt(decimal[2]||'0')}
  if(!d)return null;
  const divisor=gcd(n,d);
  return {n:n/divisor,d:d/divisor};
 }
 function amount(n,d){
  if(d===1n)return String(n);
  const sign=n<0n?'-':'',a=n<0n?-n:n;
  for(let digits=1;digits<=6;digits++){
   const factor=10n**BigInt(digits);
   if(a*factor%d===0n){
    const scaled=a*factor/d;
    return sign+String(scaled/factor)+','+String(scaled%factor).padStart(digits,'0');
   }
  }
  const divisor=gcd(a,d);
  return sign+String(a/divisor)+'/'+String(d/divisor);
 }
 function stock(item,marks){
  let balance=rational(item.quantity);
  if(!balance)return null;
  for(const mark of marks){
   if(mark.status!=='done'||mark.doseUnit!==item.unit)continue;
   const delta=rational(mark.dose);
   if(!delta)continue;
   const n=balance.n*delta.d-delta.n*balance.d,d=balance.d*delta.d,divisor=gcd(n<0n?-n:n,d);
   balance={n:n/divisor,d:d/divisor};
  }
  return amount(balance.n,balance.d);
 }
 const breathing=(count,seconds)=>Number.isSafeInteger(count)&&count>=0&&seconds>0&&Number.isFinite(seconds)?Math.round(count*600/seconds)/10:null;
 const grams=(value,unit)=>{
  const r=rational(value);if(!r)return null;
  return Number(r.n*(unit==='кг'?1000n:1n))/Number(r.d);
 };
 function expenses(pets,txs,month,individual=null){
  const counts=new Map();
  for(const pet of pets)for(const id of new Set(pet.txIds||[]))counts.set(id,(counts.get(id)||0)+1);
  const included=new Set((individual?.txIds)||counts.keys()),totals={},categories={};
  let shared=0;
  for(const tx of txs){
   if(!included.delete(tx.id)||!global.MPFinanceLedger.posted(tx)||!['expense','refund'].includes(tx.type)||month&&!tx.date?.startsWith(month))continue;
   if(individual&&counts.get(tx.id)>1){shared++;continue}
   const value=tx.type==='refund'?-tx.amount:tx.amount;
   const category=individual?.pet?.expenseCategories?.[tx.id]||pets.map(pet=>pet.pet.expenseCategories?.[tx.id]).find(Boolean)||'Інше';
   totals[tx.cur]=(totals[tx.cur]||0)+value;
   categories[category]??={};
   categories[category][tx.cur]=(categories[category][tx.cur]||0)+value;
  }
  return {totals,categories,shared};
 }
 global.MPPets={rational,stock,breathing,grams,expenses};
})(typeof window==='undefined'?globalThis:window);
