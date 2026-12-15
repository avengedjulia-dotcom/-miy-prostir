/* Read-only projections of the records already visible to the active profile. */
(global=>{
 'use strict';
 const inventory=global.MPInventory,food=global.MPFood,finance=global.MPFinanceLedger;
 const unique=(rows,key)=>[...new Map(rows.filter(row=>key(row)).map(row=>[key(row),row])).values()];
 const add=(map,key,value)=>map.set(key,(map.get(key)||0n)+value);
 function analyze({stocks,shopping,plans,sessions=[],transactions,start,end,today,soon=3}){
  const inPeriod=day=>food.dateValid(day)&&day>=start&&day<=end;
  const stock={available:0,expiring:0,expired:0,unknown:0,invalid:0};
  const units=new Map(),movement=new Map(),expense=new Map(),monthly=new Map(),categories=new Map(),reasons=new Map();
  const links=new Map(),stockById=new Map(stocks.map(row=>[row.id,row]));
  function link(id,row){
   if(!id)return;
   const set=links.get(id)||new Set();
   set.add(row.inventory.category||'Інше');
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
  let review=0;
  const counted=new Set();
  for(const row of unique(shopping,row=>row.id)){
   const item=stockById.get(row.inventoryId);
   if(!item)continue;
   if(!row.cookingClosed&&['all','trip'].includes(row.list)){
    order.open++;
    const active=Object.values(row.shoppingSources||{}).filter(source=>/^\d+$/.test(source.amount||'')&&BigInt(source.amount)>0n);
    const types=new Set(active.map(source=>source.kind));
    if(!active.length)types.add(row.mealDemand?'meal-plan':'manual');
    for(const type of types)add(sources,type,1n);
   }
   const purchase=row.shoppingPurchase;
   if(purchase&&inPeriod(purchase.dateLocal)&&!counted.has(purchase.id||row.id)){
    counted.add(purchase.id||row.id);
    order.acquired++;
    if(purchase.deferred){
     try{if(global.MPSmartShopping.pending(purchase.quantity,row.shoppingReceipts||[])>0n)order.pending++;}
     catch{review++}
    }
    if(!shoppingById.has(purchase.sourceId))review++;
   }
   order.returns+=unique([...(row.shoppingReturns||[]),...(row.shoppingLegacyReturns||[])],entry=>entry.id)
    .filter(entry=>inPeriod(entry.date)).length;
   if(row.shoppingExchange&&inPeriod(row.shoppingExchange.date))order.exchanges++;
   if(!row.shoppingReceiptId)link(row.txId,item);
   link(row.shoppingExchange?.paymentId,item);
   for(const id of row.shoppingRefund?.payments||[])link(id,item);
  }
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
  for(const tx of unique(transactions,row=>row.id)){
   const candidates=(tx.shopIds||[]).map(id=>shoppingById.get(id));
   if(tx.shoppingPrivateReceipt)candidates.push(shoppingById.get(tx.shoppingPrivateReceipt));
   const products=candidates.flatMap(row=>row?.shoppingReceipt?.lines?.length?
    row.shoppingReceipt.lines.map(line=>stockById.get(line.productId)):
    [stockById.get(row?.inventoryId)]);
   if(products.length&&products.some(product=>!product))continue;
   for(const product of products)link(tx.id,product);
   if(!links.has(tx.id)||!inPeriod(tx.date)||!finance.posted(tx)||!['expense','refund'].includes(tx.type)||
    !/^[A-Z]{3}$/.test(tx.cur||'')||!/^\d+$/.test(String(tx.amount??'')))continue;
   const signed=BigInt(tx.amount)*(tx.type==='refund'?-1n:1n);
   const total=expense.get(tx.cur)||{paid:0n,refund:0n};
   total[tx.type==='expense'?'paid':'refund']+=BigInt(tx.amount);
   expense.set(tx.cur,total);
   add(monthly,tx.date.slice(0,7)+'|'+tx.cur,signed);
   const labels=links.get(tx.id),category=labels.size===1?[...labels][0]:'Спільний чек';
   add(categories,category+'|'+tx.cur,signed);
  }
  return {stock,units,movement,order,sources,menu,expense,monthly,categories,reasons,review};
 }
 global.MPKitchenAnalysis={analyze};
})(typeof window==='undefined'?globalThis:window);
