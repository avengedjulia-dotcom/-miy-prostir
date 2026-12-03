/* Accounting projection. Amounts are integer minor units in the account currency. */
(() => {
 'use strict';

 function minor(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new RangeError('Expected integer minor units');
 }

 const posted=operation=>!['planned','cancelled'].includes(operation.status);
 function effects(operation) {
  if (!posted(operation)) return [];
  const amount=minor(operation.amount??0);
  const leg=(account,value)=>account?[[account,value]]:[];
  switch(operation.type){
   case 'income': case 'refund': case 'adjust': return leg(operation.accId,amount);
   case 'expense': return leg(operation.accId,-amount);
   case 'transfer': return [...leg(operation.accId,-amount-minor(operation.fee??0)),...leg(operation.accTo,minor(operation.amountTo||amount))];
   case 'save': case 'unsave':
    return operation.accId&&operation.accTo?[...leg(operation.accId,-amount),...leg(operation.accTo,minor(operation.amountTo||amount))]:[];
   default: return [];
  }
 }

 function balance(account,operations,movements,upTo){
  let sum=minor(account.init??0);
  for(const operation of operations){
   if(upTo&&operation.date>upTo)continue;
   for(const [accountId,value] of effects(operation))if(accountId===account.id)sum+=value;
  }
  if(account.shared===true)for(const row of movements||[])
   if(row.account_id===account.id&&(!upTo||row.date<=upTo))sum+=minor(row.delta);
  if(sum>BigInt(Number.MAX_SAFE_INTEGER)||sum<BigInt(Number.MIN_SAFE_INTEGER))throw new RangeError('Account balance exceeds the safe display range');
  return Number(sum);
 }
 window.MPFinanceLedger={posted,effects,balance};
})();
