(global=>{
 'use strict';
 const inv=global.MPInventory;
 const states={sealed:'Не відкрито',open:'Відкрито',frozen:'Заморожено',thawing:'Розморожується',thawed:'Розморожено'};
 const markers={use:'Вжити до',best:'Краще спожити до',unknown:'Термін не вказано'};
 const dates={made:'Виготовлено',packed:'Упаковано',opened:'Відкрито',prepared:'Приготовано',frozen:'Заморожено',
  thawStart:'Почато розморожування',thawed:'Розморожено',openUntil:'Після відкриття',cookedUntil:'Після приготування',
  frozenUntil:'Термін замороженої партії',thawedUntil:'Після розморожування',reviewUntil:'Контрольна дата'};
 const operations={open:'Відкрити упаковку',freeze:'Заморозити',start:'Почати розморожування',finish:'Завершити розморожування',
  portion:'Розділити на порції',review:'Уточнити стан і термін'};
 const reasons=['Термін придатності минув','Зіпсувався','Не використали вчасно','Приготували забагато','Пошкоджена упаковка','Не сподобався','Інше'];
 const chronology={openUntil:'opened',cookedUntil:'prepared',frozenUntil:'frozen',thawedUntil:'thawed',thawStart:'frozen',thawed:'thawStart'};
 function dateValid(day){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day||''))return false;
  const date=new Date(day+'T00:00:00Z');
  return !isNaN(date.getTime())&&date.toISOString().slice(0,10)===day;
 }
 function plus(day,count){
  if(!dateValid(day)||!Number.isInteger(count)||count<0||count>3660)return '';
  const date=new Date(day+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+count);
  return date.toISOString().slice(0,10);
 }
 function valid(meta){
  if(!meta||typeof meta!=='object'||Array.isArray(meta))return false;
  if(meta.state&&!Object.hasOwn(states,meta.state)||meta.mark&&!Object.hasOwn(markers,meta.mark))return false;
  if(Object.keys(dates).some(key=>meta[key]&&!dateValid(meta[key])))return false;
  return !Object.entries(chronology).some(([until,start])=>meta[until]&&meta[start]&&meta[until]<meta[start]);
 }
 function deadline(lot){
  const food=lot.food||{},state=food.state||(lot.opened?'open':'sealed');
  const sources=[[lot.expiry,markers[food.mark]||'Дата на упаковці'],[food.openUntil,dates.openUntil],
   [food.cookedUntil,dates.cookedUntil],[food.frozenUntil,dates.frozenUntil],[food.thawedUntil,dates.thawedUntil],[food.reviewUntil,dates.reviewUntil]]
   .filter(([day])=>dateValid(day)).sort((a,b)=>a[0].localeCompare(b[0]));
  const review=!sources.length||!valid(food)||!!food.review||!lot.expiry&&!!food.mark&&food.mark!=='unknown'||
   !!food.openUntil&&!(food.opened||lot.opened)||!!food.cookedUntil&&!food.prepared||!!food.thawedUntil&&!food.thawed||
   state==='thawed'&&!(food.thawed&&food.thawedUntil)||state==='thawing'||
   state==='open'&&!food.openUntil;
  return {day:sources[0]?.[0]||'',label:sources[0]?.[1]||markers.unknown,review,state,sources,priority:food.priority===true};
 }
 function group(lot,today,interval=7,soon=3){
  const {day}=deadline(lot);
  if(!day)return 'unknown';
  if(day<today)return 'past';
  if(day===today)return 'today';
  if(day===plus(today,1))return 'tomorrow';
  if(day<=plus(today,soon))return 'soon';
  if(day<=plus(today,interval))return 'week';
  return 'later';
 }
 function change(item,id,request){
  if(item.group!=='food'||!request.id||!Object.hasOwn(operations,request.op)||!dateValid(request.date))throw Error('food');
  const prefix=request.id+'/';
  if(item.moves.some(move=>move.id.startsWith(prefix)))return item;
  const lot=inv.project(item).lots.get(id);
  if(!lot||lot.actual===0n||lot.date&&lot.date>request.date)throw Error('lot');
  const before=lot.food||(lot.opened?{state:'open',opened:lot.opened}:{}),state=deadline(lot).state;
  const food={...before,...(request.op==='review'?{reviewUntil:request.until||'',priority:request.priority,review:request.review}:{})};
  if(request.op==='open'){
   if(state!=='sealed')throw Error('state');
   Object.assign(food,{state:'open',opened:request.date,time:request.time||'',openUntil:request.until||''});
  }
  if(request.op==='freeze'){
   if(state==='frozen'||state==='thawing')throw Error('state');
   Object.assign(food,{state:'frozen',frozen:before.frozen||request.date,lastFrozen:request.date,frozenUntil:request.until||'',review:!!before.thawStart||!!before.review});
  }
  if(request.op==='start'){
   if(state!=='frozen')throw Error('state');
   Object.assign(food,{state:'thawing',thawStart:request.date,thawed:'',thawedUntil:'',frozenUntil:''});
  }
  if(request.op==='finish'){
   if(state!=='thawing')throw Error('state');
   Object.assign(food,{state:'thawed',thawed:request.date,thawedUntil:request.until||''});
  }
  if(!valid(food)||request.until&&request.op!=='review'&&request.until<request.date)throw Error('date');
  const base={lot:id,date:request.date,actor:request.actor,source:'food',note:request.note||'',foodAction:request.op};
  if(request.op==='review'||request.op==='finish'||request.op==='start'&&!request.place){
   return inv.append(item,{...base,id:prefix+'0',kind:'foodUpdate',qty:'0',meta:{food}});
  }
  const parts=request.op==='portion'?request.parts||[]:[];
  const count=parts.length||(request.op==='portion'||request.op==='freeze'?request.count||1:1);
  if(!Number.isInteger(count)||count<1||count>30)throw Error('quantity');
  const q=request.op==='start'?lot.actual:request.op==='portion'?lot.actual/BigInt(count):inv.convert(request.qty,request.unit,item);
  const quantities=parts.length?parts.map(part=>inv.quantity(part.qty)):Array(count).fill(q);
  if(quantities.some(qty=>!qty))throw Error('quantity');
  const total=quantities.reduce((sum,qty)=>sum+qty,0n);
  if(total>lot.actual-lot.reserved||request.op==='portion'&&(count<2||total!==lot.actual))throw Error('quantity');
  const moves=quantities.map((qty,index)=>({...base,id:prefix+index,to:prefix+index,kind:'foodSplit',qty:String(qty),
   note:parts[index]?.note||base.note,meta:{place:parts[index]?.place||request.place||lot.place||'',food}}));
  return moves.reduce(inv.append,item);
 }
 function availability(item,amount,unit,day){
  if(!dateValid(day))return null;
  const required=inv.convert(amount,unit,item);
  if(required===null)return null;
  const projection=inv.project(item);
  let known=0n,uncertain=0n;
  const lots=[];
  for(const lot of projection.lots.values()){
   const due=deadline(lot),qty=lot.actual-lot.reserved;
   if(qty<=0n||due.day&&due.day<day)continue;
   if(due.review||!due.day||['thawing','frozen'].includes(due.state))uncertain+=qty;
   else {known+=qty;lots.push({id:lot.id,qty,date:due.day})}
  }
  return {required,known,uncertain,physical:projection.actual,reserved:projection.reserved,
   missing:required>known?required-known:0n,lots:lots.sort((a,b)=>a.date.localeCompare(b.date))};
 }
 function words(text){
  return String(text||'').normalize('NFKC').toLocaleLowerCase('uk').split(/[,;\n]+/).map(part=>part.trim()).filter(Boolean);
 }
 function allergens(product,avoid){
  const requested=new Set(words(avoid)),declared=words(product?.allergens),traces=words(product?.traces);
  const match=list=>list.filter(word=>requested.has(word));
  return {contains:match(declared),traces:match(traces),unknown:!product?.ingredients&&!declared.length&&!traces.length};
 }
 function ingredient(value){
  const name=String(value.name||'').trim(),quantity=value.quantity??'';
  if(!name||quantity!==''&&!(inv.quantity(quantity)>0n))throw Error('ingredient');
  return {productId:String(value.productId||''),name,quantity,unit:String(value.unit||''),
   substitutes:Array.isArray(value.substitutes)?value.substitutes.map(String):words(value.substitutes),
   optional:!!value.optional,note:String(value.note||'')};
 }
 function matchProducts(name,products){
  const normalized=words(name)[0];
  if(!normalized)return [];
  return products.filter(product=>[...words(product.name),...words(product.aliases)].includes(normalized)).map(product=>product.id);
 }
 function preparation(recipeId,servings,inputs,output=null){
  if(!recipeId||!Number.isSafeInteger(servings)||servings<1||!Array.isArray(inputs)||inputs.some(input=>
   !input.productId||!input.lotId||!input.unit||!(inv.quantity(input.quantity)>0n)))throw Error('preparation');
  return {recipeId,servings,inputs,output,status:'draft'};
 }
 global.MPFood={states,markers,dates,operations,reasons,dateValid,plus,valid,deadline,group,change,availability,words,allergens,ingredient,matchProducts,preparation};
})(typeof window==='undefined'?globalThis:window);
