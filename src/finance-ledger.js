/* Accounting projection. Amounts are integer minor units in the account currency. */
(() => {
 'use strict';

 function minor(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new RangeError('Expected integer minor units');
 }

 const digits=currency=>({JPY:0,KWD:3}[currency]??2);
 const unit=currency=>10n**BigInt(digits(currency));
 function decimal(value){
  const text=String(value??'').trim().replace(',','.');
  const parts=/^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if(!parts||parts[2].length>16||(parts[3]||'').length>12)return null;
  const fraction=parts[3]||'';
  return {n:BigInt(parts[2]+fraction)*(parts[1]==='-'?-1n:1n),d:10n**BigInt(fraction.length)};
 }
 function safe(value){
  if(value>BigInt(Number.MAX_SAFE_INTEGER)||value<BigInt(Number.MIN_SAFE_INTEGER))throw new RangeError('Amount exceeds safe JSON integer range');
  return Number(value);
 }
 function parse(value,currency){
  const fraction=decimal(String(value??'').replace(/[\s\u00a0\u202f]/g,''));
  if(!fraction||fraction.d>unit(currency))return NaN;
  try{return safe(fraction.n*unit(currency)/fraction.d)}catch(_){return NaN}
 }
 function input(amount,currency){
  const n=minor(amount??0),scale=unit(currency),abs=n<0n?-n:n;
  const rest=String(abs%scale).padStart(digits(currency),'0');
  return (n<0n?'-':'')+String(abs/scale)+(digits(currency)?'.'+rest:'');
 }
 function gcd(a,b){while(b)[a,b]=[b,a%b];return a;}
 function crossRate(from,to,base,rates){
  const lookup=currency=>currency===base?{n:1n,d:1n}:decimal(rates?.[currency]);
  const a=lookup(from),b=lookup(to);
  return a&&b&&a.n>0n&&b.n>0n?{n:a.n*b.d,d:a.d*b.n}:null;
 }
 function convert(amount,from,to,rate){
  return round(sumConversion(null,amount,from,to,rate));
 }
 function sumConversion(sum,amount,from,to,rate){
  const ratio=from===to?{n:1n,d:1n}:typeof rate==='object'?rate:decimal(rate);
  if(!ratio||ratio.n<=0n)return null;
  const n=minor(amount)*ratio.n*unit(to),d=ratio.d*unit(from);
  if(!sum)return {n,d};
  const common=sum.d/gcd(sum.d,d)*d;
  return {n:sum.n*(common/sum.d)+n*(common/d),d:common};
 }
 function round(ratio){
  if(!ratio)return null;
  const {n,d}=ratio,abs=n<0n?-n:n;
  return safe(((abs+d/2n)/d)*(n<0n?-1n:1n));
 }
 function transferRatio(debit,credit,from,to){
  return {numerator:String(minor(credit)*unit(from)),denominator:String(minor(debit)*unit(to))};
 }
 function validSplit(amount,rows){
  return rows.length>0&&rows.every(row=>row.catId&&Number.isSafeInteger(row.amount)&&row.amount>0)&&rows.reduce((sum,row)=>sum+minor(row.amount),0n)===minor(amount);
 }

 const posted=operation=>!['planned','cancelled'].includes(operation.status);
 function effects(operation) {
  if (!posted(operation)) return [];
  const amount=minor(operation.amount??0);
  const leg=(account,value)=>account?[[account,value]]:[];
  switch(operation.type){
   case 'debtIn': return [...leg(operation.accId,amount),...leg(operation.accTo,-minor(operation.principal??0))];
   case 'settlementIn': case 'income': case 'refund': case 'adjust': return leg(operation.accId,amount);
   case 'debtOut': return [...leg(operation.accId,-amount),...leg(operation.accTo,minor(operation.principal??0))];
   case 'settlementOut': case 'expense': case 'fee': return leg(operation.accId,-amount);
   case 'transfer': return [...leg(operation.accId,-amount-minor(operation.fee??0)),...leg(operation.accTo,minor(operation.amountTo||amount))];
   case 'save': case 'unsave':
    return operation.accId&&operation.accTo?[...leg(operation.accId,-amount),...leg(operation.accTo,minor(operation.amountTo||amount))]:[];
   default: return [];
  }
 }

 function balance(account,operations,movements,upTo){
  if(upTo&&account.openedOn&&upTo<account.openedOn)return 0;
  let sum=minor(account.init??0);
  for(const operation of operations){
   if(upTo&&operation.date>upTo||account.openedOn&&operation.date<account.openedOn)continue;
   for(const [accountId,value] of effects(operation))if(accountId===account.id)sum+=value;
  }
  if(account.shared===true)for(const row of movements||[])
   if(row.account_id===account.id&&(!upTo||row.date<=upTo)&&(!account.openedOn||row.date>=account.openedOn))sum+=minor(row.delta);
  if(sum>BigInt(Number.MAX_SAFE_INTEGER)||sum<BigInt(Number.MIN_SAFE_INTEGER))throw new RangeError('Account balance exceeds the safe display range');
  return Number(sum);
 }
 window.MPFinanceLedger={posted,effects,balance,digits,decimal,parse,input,convert,crossRate,sumConversion,round,transferRatio,validSplit};
})();
