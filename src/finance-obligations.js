/* Debt principal is projected from the existing posted ledger. Schedules are estimates. */
(global=>{
 'use strict';
 const ledger=()=>global.MPFinanceLedger;
 const posted=(row,date)=>ledger().posted(row)&&row.date<=date;
 const sum=(rows,key)=>rows.reduce((total,row)=>total+BigInt(row[key]||0),0n);
 const numeric=value=>{
  const number=Number(value);
  if(!Number.isSafeInteger(number))throw new RangeError('Money exceeds the supported range');
  return number;
 };
 const round=(n,d)=>BigInt(ledger().round({n,d}));
 const validAmount=value=>Number.isSafeInteger(value)&&value>=0;
 function paymentTotal(row){
  return numeric(BigInt(row.principal||0)+BigInt(row.interest||0)+BigInt(row.fee||0));
 }
 function principal(debt,rows,date){
  const related=rows.filter(row=>row.debtId===debt.id&&posted(row,date));
  const repayments=related.filter(row=>row.debtRole==='repay');
  const charges=(debt.charges||[]).filter(row=>row.date<=date);
  const original=BigInt(debt.opening||0)+sum(related.filter(row=>row.debtRole==='originate'),'principal');
  const paid=sum(repayments,'principal');
  const forgiven=sum(charges.filter(row=>row.kind==='forgive'),'amount');
  const accruedInterest=sum(charges.filter(row=>row.kind==='interest'),'amount');
  const accruedFees=sum(charges.filter(row=>row.kind==='fee'),'amount');
  return {original:numeric(original),paid:numeric(paid),forgiven:numeric(forgiven),
   remaining:numeric(original-paid-forgiven),interest:numeric(sum(repayments,'interest')),fees:numeric(sum(repayments,'fee')),
   accruedInterest:numeric(accruedInterest),accruedFees:numeric(accruedFees),
   unpaidInterest:numeric(accruedInterest>sum(repayments,'interest')?accruedInterest-sum(repayments,'interest'):0n),
   unpaidFees:numeric(accruedFees>sum(repayments,'fee')?accruedFees-sum(repayments,'fee'):0n)};
 }
 function monthDate(date,months){
  const [year,month,day]=date.split('-').map(Number);
  const edge=new Date(Date.UTC(year,month+months,0));
  return new Date(Date.UTC(edge.getUTCFullYear(),edge.getUTCMonth(),Math.min(day,edge.getUTCDate()))).toISOString().slice(0,10);
 }
 function dueDate(date,index,frequency){
  if(frequency!=='weekly')return monthDate(date,index);
  const day=new Date(date+'T12:00:00Z');day.setUTCDate(day.getUTCDate()+7*index);
  return day.toISOString().slice(0,10);
 }
 function periodicRate(percent,frequency){
  const rate=ledger().decimal(percent);
  return rate&&rate.n>=0n?{n:rate.n,d:rate.d*100n*(frequency==='weekly'?52n:12n)}:null;
 }
 function annuity(amount,rate,count){
  if(rate.n===0n)return round(amount,BigInt(count));
  const term=BigInt(count),up=(rate.d+rate.n)**term,down=rate.d**term;
  // PMT = P * i * (1+i)^n / ((1+i)^n−1), rounded once.
  return round(amount*rate.n*up,rate.d*(up-down));
 }
 function schedule({amount,first,count,rate='0',frequency='monthly',method='equal',fixedPayment=0,fee=0,rates=[]}){
  if(!validAmount(amount)||!Number.isInteger(count)||count<1||count>360||!first)return [];
  let remaining=BigInt(amount),payment=BigInt(fixedPayment||0),previousRate=null;
  const rows=[];
  for(let index=0;index<count&&remaining>0n;index++){
   const date=dueDate(first,index,frequency);
   const effective=rates.filter(row=>row.date<=date).sort((a,b)=>b.date.localeCompare(a.date))[0]?.rate??rate;
   const interestRate=periodicRate(effective,frequency);
   if(!interestRate)return [];
   if(method==='annuity'&&!fixedPayment&&effective!==previousRate)payment=annuity(remaining,interestRate,count-index);
   previousRate=effective;
   const interest=round(remaining*interestRate.n,interestRate.d);
   let principal=method==='annuity'||fixedPayment?payment-interest:round(BigInt(amount),BigInt(count));
   if(principal<0n)principal=0n;
   if(principal>remaining||index===count-1)principal=remaining;
   remaining-=principal;
   rows.push({id:date,date,principal:numeric(principal),interest:numeric(interest),fee,remaining:numeric(remaining)});
  }
  return rows;
 }
 function status(term,rows,date){
  if(term.cancelled)return 'cancelled';
  const payments=rows.filter(row=>row.termId===term.id&&row.debtRole==='repay'&&posted(row,date));
  const fulfilled=['principal','interest','fee'].every(key=>sum(payments,key)>=BigInt(term[key]||0));
  if(fulfilled&&payments.length)return 'paid';
  if(payments.length)return 'part';
  return term.date<date?'late':term.date===date?'waiting':'planned';
 }
 function distribute(total,shares,method){
  if(!validAmount(total)||total===0||shares.length<2||new Set(shares.map(row=>row.id)).size!==shares.length)return null;
  const sorted=shares.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  if(method==='fixed'){
   if(!sorted.every(row=>validAmount(row.amount))||sum(sorted,'amount')!==BigInt(total))return null;
   return sorted;
  }
  const values=sorted.map(row=>method==='equal'?{n:1n,d:1n}:ledger().decimal(row.weight));
  if(values.some(value=>!value||value.n<0n))return null;
  const scale=values.reduce((maximum,value)=>value.d>maximum?value.d:maximum,1n);
  const weights=values.map(value=>value.n*(scale/value.d));
  const denominator=weights.reduce((a,b)=>a+b,0n);
  if(denominator===0n||method==='percent'&&denominator!==100n*scale)return null;
  let allocated=0n,cumulative=0n;
  return sorted.map((row,index)=>{
   cumulative+=weights[index];
   const limit=BigInt(total)*cumulative/denominator;
   const amount=numeric(limit-allocated);allocated=limit;
   return {id:row.id,amount};
  });
 }
 function balances(expenses){
  const pairs=new Map();
  for(const row of expenses){
   for(const share of row.shares){
    if(share.id===row.payer)continue;
    const left=BigInt(share.amount)-sum(row.settlements.filter(item=>!item.cancelled&&item.person===share.id),'amount');
    const first=share.id<row.payer?share.id:row.payer,second=first===share.id?row.payer:share.id;
    const key=JSON.stringify([row.cur,first,second]);
    pairs.set(key,(pairs.get(key)||0n)+(first===share.id?left:-left));
   }
  }
  return [...pairs].filter(([,value])=>value!==0n).map(([key,value])=>{
   const [cur,first,second]=JSON.parse(key);
   return {cur,from:value>0n?first:second,to:value>0n?second:first,amount:numeric(value>0n?value:-value)};
  });
 }
 global.MPObligations={paymentTotal,principal,monthDate,schedule,status,distribute,balances,posted};
})(typeof window==='undefined'?globalThis:window);
