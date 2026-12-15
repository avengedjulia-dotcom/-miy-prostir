/* Read-only projections of the records already visible to the active profile. */
(global=>{
 'use strict';
 const inventory=global.MPInventory,food=global.MPFood,finance=global.MPFinanceLedger;
 const unique=(rows,key)=>[...new Map(rows.filter(row=>key(row)).map(row=>[key(row),row])).values()];
 const add=(map,key,value)=>map.set(key,(map.get(key)||0n)+value);
 function analyze({stocks,visibleFoodIds=new Set(stocks.map(row=>row.id)),shopping,plans,sessions=[],transactions,start,end,today,soon=3}){
  const inPeriod=day=>food.dateValid(day)&&day>=start&&day<=end;
  const stock={available:0,expiring:0,expired:0,unknown:0,invalid:0};
  const units=new Map(),movement=new Map(),expense=new Map(),monthly=new Map(),categories=new Map(),reasons=new Map();
  const links=new Map(),unclassified=new Set(),stockById=new Map(stocks.map(row=>[row.id,row]));
  const category=row=>{
   const raw=row?.inventory?.category;
   const label=typeof raw==='string'?raw.trim():'';
   return row?.inventory?.group==='food'&&label&&label.toLocaleLowerCase('uk')!=='інше'?label:null;
  };
  function link(id,row){
   if(!id)return;
   const set=links.get(id)||new Set();
   const label=category(row);
   if(!label){unclassified.add(id);return}
   set.add(label);
   links.set(id,set);
  }
  for(const row of unique(stocks,row=>row.id)){
   const item=row.inventory;
   let projected;
   try{projected=inventory.project(item)}catch{stock.invalid++;continue}
   const unit=units.get(item.unit)||{free:0n,held:0n};
   unit.free+=projected.available;unit.held+=projected.reserved;
   units.set(item.unit,unit);
   let available=false;
   for(const lot of projected.lots.values()){
    if(lot.actual<=0n)continue;
    const due=food.deadline(lot);
    if(!due.day||due.review)stock.unknown++;
    available||=lot.actual>lot.reserved&&!!due.day&&due.day>=today&&!due.review&&!['frozen','thawing'].includes(due.state);
    if(due.day&&due.day<today)stock.expired++;
    if(due.day>=today&&due.day<=food.plus(today,soon))stock.expiring++;
   }
   if(available)stock.available++;
   for(const move of item.moves||[]){
    link(move.meta?.tx,row);
    if(!inPeriod(move.date))continue;
    const kind={receive:'received',use:'used',consume:'used',discard:'discarded'}[move.kind];
    if(!kind)continue;
    const key=move.date.slice(0,7)+'|'+item.unit;
    const amounts=movement.get(key)||{received:0n,used:0n,discarded:0n};
    amounts[kind]+=BigInt(move.qty);
    movement.set(key,amounts);
    if(kind==='discarded')add(reasons,move.foodReason||'Причину не вказано',1n);
   }
  }
  const shoppingById=new Map(shopping.map(row=>[row.id,row]));
  const order={open:0,acquired:0,pending:0,returns:0,exchanges:0},sources=new Map();
  let review=0,receiptReview=0;
  const receiptLines=row=>{
   const anchor=row.shoppingReceipt?row:shoppingById.get(row.shoppingReceiptId);
   const lines=anchor?.shoppingReceipt?.lines;
   if(!lines?.length||unique(lines,line=>line?.id).length!==lines.length||
    !row.shoppingReceipt&&!lines.some(line=>line.id===row.id))return null;
   return lines.every(line=>{
    const linked=shoppingById.get(line.id);
    return linked&&linked.shoppingReceiptId===anchor.id&&(!linked.inventoryId||linked.inventoryId===line.productId);
   })?lines:null;
  };
  const receiptProducts=row=>{
   if(!row)return [null];
   if(!row.shoppingReceipt&&!row.shoppingReceiptId)return [stockById.get(row.inventoryId)];
   return receiptLines(row)?.map(line=>stockById.get(line.productId))||[null];
  };
  const linkPurchase=(id,row)=>{
   if(!id)return;
   for(const item of receiptProducts(row))link(id,item);
  };
  const acquiredIds=new Set(),counted=new Set();
  for(const row of unique(shopping,row=>row.id)){
   const item=stockById.get(row.inventoryId);
   if(!item){
    if(row.cat==='food'&&row.shoppingPurchase&&row.inventoryId&&!visibleFoodIds.has(row.inventoryId))review++;
    continue;
   }
   if(!row.cookingClosed&&['all','trip'].includes(row.list)){
    order.open++;
    const active=Object.values(row.shoppingSources||{}).filter(source=>/^\d+$/.test(source.amount||'')&&BigInt(source.amount)>0n);
    const types=new Set(active.map(source=>source.kind));
    if(!active.length)types.add(row.mealDemand?'meal-plan':'manual');
    for(const type of types)add(sources,type,1n);
   }
   const purchase=row.shoppingPurchase;
   if(purchase){
    const key=purchase.id||row.id;
    if(inPeriod(purchase.dateLocal))acquiredIds.add(key);
    if(counted.has(key))review++;
    else{
     counted.add(key);
     const receipts=row.shoppingReceipts||[],quantity=purchase.quantity;
     const valid=/^[1-9][0-9]{0,20}$/.test(quantity||'')&&
      receipts.every(receipt=>receipt?.id&&/^[1-9][0-9]{0,20}$/.test(receipt.quantity||''))&&
      unique(receipts,receipt=>receipt.id).length===receipts.length;
     const pending=valid&&purchase.deferred?global.MPSmartShopping.pending(quantity,receipts):null;
     if(pending>0n)order.pending++;
     if(!valid||pending<0n||!purchase.deferred&&receipts.length||row.list!=='bought'||
      !shoppingById.has(purchase.sourceId))review++;
    }
   }
   if((row.shoppingReceipt||row.shoppingReceiptId)&&!receiptLines(row))receiptReview++;
   order.returns+=unique([...(row.shoppingReturns||[]),...(row.shoppingLegacyReturns||[])],entry=>entry.id)
    .filter(entry=>inPeriod(entry.date)).length;
   if(row.shoppingExchange&&inPeriod(row.shoppingExchange.date))order.exchanges++;
   linkPurchase(row.txId,row);
   linkPurchase(row.shoppingExchange?.paymentId,row);
   for(const id of row.shoppingRefund?.payments||[])linkPurchase(id,row);
  }
  order.acquired=acquiredIds.size;
  const menu={planned:0,cooked:0,cancelled:0,skipped:0,served:0};
  const finished=unique(sessions,row=>row.id).filter(row=>row.cook?.completedAt);
  menu.cooked=finished.filter(row=>inPeriod(row.cook.date)).length;
  const menusWithSession=new Set(finished.map(row=>row.cook.menuId).filter(Boolean));
  for(const row of unique(plans,row=>row.id)){
   if(!inPeriod(row.date))continue;
   const status=row.mealPlan?.status;
   if(status==='cooked'){
    if(row.mealPlan.usedLot)menu.served++;
    else if(!menusWithSession.has(row.id))menu.cooked++;
   }else menu[['cancelled','skipped'].includes(status)?status:'planned']++;
  }
  const operations=unique(transactions,row=>row.id);
  const byId=new Map(operations.map(tx=>[tx.id,tx]));
  for(const tx of operations){
   const ids=[...tx.shopIds||[],...(tx.shoppingPrivateReceipt?[tx.shoppingPrivateReceipt]:[])];
   for(const id of ids)linkPurchase(tx.id,shoppingById.get(id));
  }
  for(const tx of operations){
   let labels=links.get(tx.id);
   if(tx.type==='refund'&&tx.refundOf){
    const origin=byId.get(tx.refundOf);
    if(origin?.type!=='expense'||!finance.posted(origin)||origin.cur!==tx.cur||unclassified.has(origin.id))continue;
    labels=links.get(origin.id);
   }
   if(!labels?.size||unclassified.has(tx.id)||!inPeriod(tx.date)||!finance.posted(tx)||!['expense','refund'].includes(tx.type)||
    !/^[A-Z]{3}$/.test(tx.cur||'')||!/^\d+$/.test(String(tx.amount??'')))continue;
   const signed=BigInt(tx.amount)*(tx.type==='refund'?-1n:1n);
   const total=expense.get(tx.cur)||{paid:0n,refund:0n};
   total[tx.type==='expense'?'paid':'refund']+=BigInt(tx.amount);
   expense.set(tx.cur,total);
   add(monthly,tx.date.slice(0,7)+'|'+tx.cur,signed);
   const label=labels.size===1?[...labels][0]:'Спільний чек';
   add(categories,label+'|'+tx.cur,signed);
  }
  return {stock,units,movement,order,sources,menu,expense,monthly,categories,reasons,review,receiptReview};
 }
 global.MPKitchenAnalysis={analyze};
})(typeof window==='undefined'?globalThis:window);
