/* Read-only checks. Identifiers are included for manual reconciliation, never rewritten. */
(global=>{
 'use strict';
 const collections=['finAccounts','finTx','finCats','finBudgets','finReserves','finDebts','finShared','finPay','finGoals'];
 const currency=new Set(['UAH','USD','EUR','GBP','PLN','JPY','KWD']);
 const integer=Number.isSafeInteger;
 function audit(state){
  const issues=[],indexes=new Map();
  const add=(severity,code,kind,row)=>issues.push({severity,code,kind,id:typeof row?.id==='string'?row.id:''});
  for(const kind of collections){
   const list=state?.[kind],ids=new Map();indexes.set(kind,ids);
   if(list===undefined)continue;
   if(!Array.isArray(list)){add('high','collection',kind);continue}
   for(const row of list){
    if(!row||typeof row.id!=='string'||!row.id){add('high','identity',kind,row);continue}
    if(ids.has(row.id))add('high','duplicate',kind,row);
    else ids.set(row.id,row);
   }
  }
  const accounts=indexes.get('finAccounts'),txs=indexes.get('finTx'),imports=new Set(),usedShops=new Set();
  for(const row of accounts.values()){
   if(!integer(row.init??0))add('high','amount','finAccounts',row);
   if(!currency.has(row.cur))add('high','currency','finAccounts',row);
  }
  for(const row of txs.values()){
   if(!integer(row.amount)||row.amount===0||row.amount<0&&row.type!=='adjust')add('high','amount','finTx',row);
   if(!currency.has(row.cur))add('medium','currency','finTx',row);
   for(const id of [row.accId,row.accTo])if(id&&!accounts.has(id))add('high','account','finTx',row);
   if(row.type==='transfer'&&(!row.accId||!row.accTo||row.accId===row.accTo||row.amountTo<0))add('high','transfer','finTx',row);
   if(!Array.isArray(row.splits)&&row.splits!==undefined||row.splits?.length&&
    (!integer(row.amount)||!row.splits.every(Boolean)||!global.MPFinanceLedger.validSplit(row.amount,row.splits)))add('high','split','finTx',row);
   if(row.refundOf&&!txs.has(row.refundOf))add('medium','refund','finTx',row);
   if(row.debtId&&!indexes.get('finDebts').has(row.debtId))add('high','debt','finTx',row);
   for(const entry of Array.isArray(row.importEntries)?row.importEntries:[]){
    if(!entry?.key||imports.has(entry.key))add('high','bankDuplicate','finTx',row);
    else imports.add(entry.key);
   }
   if(global.MPFinanceLedger.posted(row)){
    for(const id of Array.isArray(row.shopIds)?row.shopIds:[]){
     if(usedShops.has(id))add('medium','receiptDuplicate','finTx',row);
     else usedShops.add(id);
    }
   }
  }
  for(const book of indexes.get('finReserves').values()){
   const seen=new Set();
   if(!accounts.has(book.accId)||!Array.isArray(book.events)||!book.buckets||typeof book.buckets!=='object'){
    add('high','reserve','finReserves',book);continue;
   }
   for(const event of book.events){
    if(!event?.id||seen.has(event.id)||!Array.isArray(event.legs)||event.legs.some(leg=>!leg||!book.buckets[leg.id]||!integer(leg.delta))){
     add('high','reserveMovement','finReserves',book);continue;
    }
    seen.add(event.id);
   }
  }
  return issues;
 }
 function validBackupState(state,template){
  if(!state||typeof state!=='object'||Array.isArray(state))return false;
  return Object.keys(template).filter(key=>Array.isArray(template[key])).every(key=>{
   const rows=state[key];
   if(rows===undefined)return true;
   if(!Array.isArray(rows))return false;
   const ids=new Set();
   return rows.every(row=>{
    if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id))return false;
    ids.add(row.id);
    return true;
   });
  });
 }
 global.MPFinanceIntegrity={audit,collections,validBackupState};
})(typeof window==='undefined'?globalThis:window);
