(global=>{
 'use strict';
 const inv=global.MPInventory,food=global.MPFood,recipes=global.MPRecipeBook;
 const terminal=new Set(['cooked','cancelled','skipped']);
 const meals={breakfast:'Сніданок',second:'Другий сніданок',lunch:'Обід',afternoon:'Полуденок',dinner:'Вечеря',snack:'Перекус',other:'Інше'};
 const states={planned:'Заплановано',partial:'Частково готово',cooking:'Готується',cooked:'Приготовлено',moved:'Перенесено',cancelled:'Скасовано',skipped:'Пропущено'};
 function id(prefix,...parts){
  let hash=14695981039346656037n;
  for(const char of JSON.stringify(parts))hash=BigInt.asUintN(64,(hash^BigInt(char.codePointAt(0)))*1099511628211n);
  return prefix+':'+hash.toString(36);
 }
 function shift(day,count){
  if(!food.dateValid(day)||!Number.isInteger(count))return '';
  const date=new Date(day+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+count);return date.toISOString().slice(0,10);
 }
 function week(day){
  const date=new Date(day+'T00:00:00Z');return shift(day,-((date.getUTCDay()+6)%7));
 }
 function span(from,to,max=92){
  if(!food.dateValid(from)||!food.dateValid(to)||from>to)return [];
  const days=[];
  for(let day=from;day<=to&&days.length<max;day=shift(day,1))days.push(day);
  return days;
 }
 function occurrences(source,to){
  const {date,repeat,weekdays=[]}=source;
  if(!repeat||!food.dateValid(to))return [];
  const start=new Date(date+'T00:00:00Z');
  return span(date,to,372).slice(1).filter(day=>{
   const d=new Date(day+'T00:00:00Z');
   if(repeat==='month'){
    const end=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    return d.getUTCDate()===Math.min(start.getUTCDate(),end);
   }
   const allowed=weekdays.length?weekdays:[start.getUTCDay()];
   return allowed.includes(d.getUTCDay())&&(repeat==='week'||repeat==='biweek'&&
    Math.round((Date.parse(week(day))-Date.parse(week(date)))/604800000)%2===0);
  });
 }
 function holdRows(stock,planId){
  const projection=inv.project(stock.inventory);
  return stock.inventory.moves.filter(move=>move.kind==='reserve'&&move.source==='meal-plan'&&move.event===planId)
   .flatMap(move=>{
    const hold=projection.reservations.get(move.id);
    return hold?.qty>0n?[{productId:stock.id,lot:hold.lot,id:move.id,qty:hold.qty}]:[];
   });
 }
 function allocate(dishes,stocks,resolve,visible=()=>true){
  const movements=new Map(),projected=new Map(),held=new Map(),totals=new Map(),entries=[],issues=[];
  for(const stock of stocks)projected.set(stock.id,inv.project(stock.inventory));
  const dishesSorted=dishes.slice().filter(row=>!terminal.has(row.mealPlan?.status)).sort((a,b)=>
   a.date.localeCompare(b.date)||Number(b.mealPlan?.priority||0)-Number(a.mealPlan?.priority||0)||a.id.localeCompare(b.id));
  for(const dish of dishesSorted){
   const recipe=resolve(dish),p=dish.mealPlan||{},servings=p.servings||recipe?.serves||1;
   const requirements=p.stockId?[{id:'prepared',name:p.title,productId:p.stockId,quantity:String(servings),unit:'порція'}]:
    recipe?.book?.ingredients.filter(line=>!line.optional||p.includeOptional)||[];
   if(!requirements.length)issues.push({dish,name:p.title||recipe?.title||dish.note,reason:recipe?'empty':'recipe'});
   for(const line of requirements){
    const change=p.choices?.[line.id]||{},stock=stocks.find(row=>row.id===(change.productId??line.productId)&&visible(dish,row));
    const measure=change.amount??(p.stockId?line.quantity:recipes.scale(line.quantity,recipe?.serves||1,servings));
    const unit=change.unit||line.unit,need=stock&&inv.convert(measure,unit,stock.inventory);
    if(!stock||!measure||!need){issues.push({dish,name:line.name,reason:!measure?'unknown':!stock?'link':'unit'});continue}
    const balance=projected.get(stock.id),available=food.availability(stock.inventory,measure,unit,dish.date);
    const eligible=[...balance.lots.values()].filter(lot=>{
     const due=food.deadline(lot);
     return !!due.day&&due.day>=dish.date&&!due.review&&!['frozen','thawing'].includes(due.state);
    }).sort((a,b)=>food.deadline(a).day.localeCompare(food.deadline(b).day)||a.id.localeCompare(b.id));
    const owned=holdRows(stock,dish.id);
    let missing=need,reserved=0n,assigned=0n;
    const parts=[];
    for(const lot of eligible){
     for(const hold of owned.filter(row=>row.lot===lot.id)){
      const left=held.get(hold.id)??hold.qty,qty=left<missing?left:missing;
      if(qty>0n){parts.push({...hold,qty,reserve:true});held.set(hold.id,left-qty);reserved+=qty;missing-=qty}
     }
    }
    for(const lot of eligible){
     const key=JSON.stringify([stock.id,lot.id]),left=movements.get(key)??(lot.actual-lot.reserved),qty=left<missing?left:missing;
     if(qty>0n){parts.push({productId:stock.id,lot:lot.id,qty});movements.set(key,left-qty);assigned+=qty;missing-=qty}
    }
    const total=totals.get(stock.id)||{stock,physical:balance.actual,available:balance.available,held:balance.reserved,
     need:0n,reserved:0n,assigned:0n,missing:0n,uncertain:0n,dishes:new Set(),priorities:[],first:dish.date};
    const uncertain=available?.uncertain||0n;
    total.need+=need;total.reserved+=reserved;total.assigned+=assigned;total.missing+=missing;
    if(uncertain>total.uncertain)total.uncertain=uncertain;
    total.dishes.add(dish.id);total.priorities.push(Number(p.priority)||0);totals.set(stock.id,total);
    entries.push({dish,stock,line,need,reserved,assigned,missing,uncertain,parts});
   }
  }
  return {totals:[...totals.values()],entries,issues};
 }
 function reserve(plan,stocks,date,actor){
  const updated=new Map(),requirements=new Map();
  for(const entry of plan.entries){
   for(const part of entry.parts.filter(part=>!part.reserve)){
    const key=JSON.stringify([entry.dish.id,part.productId,part.lot]),previous=requirements.get(key);
    requirements.set(key,{dish:entry.dish,part,qty:(previous?.qty||0n)+part.qty});
   }
  }
  for(const [key,{dish,part,qty}] of requirements){
   const stock=stocks.find(row=>row.id===part.productId);
   let item=updated.get(stock.id)||stock.inventory;
   const previous=holdRows({...stock,inventory:item},dish.id).find(row=>row.lot===part.lot);
   if(previous)item=inv.append(item,{id:'menu-release:'+previous.id,lot:previous.lot,reserve:previous.id,
    kind:'release',qty:String(previous.qty),date,actor,source:'meal-plan',event:dish.id});
   const sequence=item.moves.filter(move=>move.source==='meal-plan'&&move.kind==='reserve'&&move.need===key).length;
   const holdId=id('menu-hold',key,sequence);
   updated.set(stock.id,inv.append(item,{id:holdId,lot:part.lot,kind:'reserve',qty:String(qty+(previous?.qty||0n)),date,actor,source:'meal-plan',event:dish.id,need:key}));
  }
  return updated;
 }
 function release(stocks,planId,date,actor,updated=new Map()){
  const next=new Map(updated);
  for(const stock of stocks){
   let item=updated.get(stock.id)||stock.inventory;
   for(const hold of holdRows({...stock,inventory:item},planId)){
    const id='menu-release:'+hold.id;
    item=inv.append(item,{id,lot:hold.lot,reserve:hold.id,kind:'release',qty:String(hold.qty),date,actor,source:'meal-plan',event:planId});
   }
   if(item!==stock.inventory)next.set(stock.id,item);
  }
  return next;
 }
 function prepared(stock,dish,lotId,date,actor){
  const item=stock.inventory,qty=inv.quantity(String(dish.mealPlan.servings));
  if(!qty||item.unit!=='порція')throw Error('quantity');
  const lot=inv.project(item).lots.get(lotId);
  if(!lot)throw Error('lot');
  const due=food.deadline(lot);
  if(due.day&&due.day<date||['frozen','thawing'].includes(due.state))throw Error('expiry');
  const hold=holdRows(stock,dish.id).find(row=>row.lot===lotId&&row.qty>=qty);
  return inv.append(item,{id:'menu-serving:'+dish.id,lot:lotId,kind:hold?'consume':'use',...(hold?{reserve:hold.id}:{}),
   qty:String(qty),date,actor,source:'meal-plan',event:dish.id});
 }
 const shopping=(total,list)=>({source:'meal-plan',productId:total.stock.id,amount:String(total.missing),
  unit:total.stock.inventory.unit,list,firstUse:total.first,dishIds:[...total.dishes],
  priority:Math.max(0,...(total.priorities||[])),store:'',financeRefs:[],key:id('meal-plan-demand',total.stock.id,list)});
 global.MPMealPlans={meals,states,terminal,id,shift,week,span,occurrences,holdRows,allocate,reserve,release,prepared,shopping};
})(typeof window==='undefined'?globalThis:window);
