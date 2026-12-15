(global=>{
 'use strict';
 const mp=global.MPMealPlans, inv=global.MPInventory, food=global.MPFood, book=global.MPRecipeBook;
 const minimum=(a,b)=>a<b?a:b;
 const normalize=text=>String(text||'').normalize('NFKC').trim().toLocaleLowerCase('uk');
 function scale(line,base,servings){
  const quantity=book.scale(line.quantity,base,servings);
  if(line.unit!=='шт'||!quantity)return {quantity,rounded:false};
  const parts=quantity.replace(',','.').split('/');
  const [whole,fraction='']=parts[0].split('.');
  const denominator=parts[1]?BigInt(parts[1]):10n**BigInt(fraction.length);
  const numerator=parts[1]?BigInt(whole):BigInt(whole+fraction);
  return {quantity:String((numerator+denominator-1n)/denominator),rounded:numerator%denominator!==0n};
 }
 function alternatives(line,stocks){
  const allowed=new Set((line.substitutes||[]).map(normalize));
  return stocks.filter(stock=>stock.id!==line.productId&&
   (allowed.has(normalize(stock.title))||allowed.has(normalize(stock.id))));
 }
 function evaluate({candidates,planned,stocks,resolve,visible,day,highlights=3,choices={}}){
  const scaled=new Map();
  const proposals=candidates.map(({recipe,servings,slot})=>{
   const draftId=mp.id('cooking-preview',recipe.id,slot);
   const requirements=recipe.book.ingredients.map(line=>{
    const option=choices[recipe.id]?.[line.id];
    const candidates=stocks.filter(stock=>visible(recipe,stock));
    const replacement=(option?.confirmed?candidates:alternatives(line,candidates))
     .find(stock=>stock.id===(option?.productId||option)&&stock.id!==line.productId);
    const measure=replacement&&option?.quantity?{...line,quantity:option.quantity,unit:option.unit}:line;
    return {...measure,...scale(measure,recipe.serves,servings),productId:replacement?.id||line.productId,
     name:replacement?.title||line.name,originalName:line.name,replacement:!!replacement};
   });
   scaled.set(draftId,{...recipe,serves:servings,book:{...recipe.book,ingredients:requirements}});
   return {id:draftId,date:day,recipe,mealPlan:{servings,status:'planned',priority:-1}};
  });
  const recipes=new Map(proposals.map(dish=>[dish.id,dish.recipe]));
  const projection=mp.allocate([...planned,...proposals],stocks,dish=>scaled.get(dish.id)||resolve(dish),
   (dish,stock)=>visible(recipes.get(dish.id)||dish,stock));
  const projectedLots=new Map(stocks.map(stock=>[stock.id,inv.project(stock.inventory).lots]));
  return proposals.map(dish=>{
   const recipe=scaled.get(dish.id);
   const lines=recipe.book.ingredients.map(line=>{
    const entry=projection.entries.find(item=>item.dish===dish&&item.line.id===line.id);
    const review=!entry||entry.missing>0n&&entry.uncertain>0n;
    const expiring=entry?.parts.some(part=>{
     const due=food.deadline(projectedLots.get(entry.stock.id).get(part.lot));
     return !due.review&&due.day>=day&&due.day<=mp.shift(day,highlights);
    })||false;
    return {line,entry,review,expiring};
   });
   const required=lines.filter(item=>!item.line.optional);
   const missing=required.filter(item=>item.entry?.missing>0n);
   const review=!recipe.book.ingredients.length||required.some(item=>item.review);
   const ready=!review&&!missing.length;
   const near=!review&&missing.length>0&&new Set(missing.map(item=>item.entry.stock.id)).size<=2&&
    missing.every(item=>item.entry.missing<item.entry.need&&!item.line.critical);
   return {dish,lines,missing,review,ready,near,expiring:required.filter(item=>item.expiring)};
  });
 }
 function purchaseNeeds(results,open){
  const totals=new Map();
  for(const result of results)for(const {entry,review} of result.missing){
   if(review)continue;
   const id=entry.stock.id,previous=totals.get(id)||{stock:entry.stock,need:0n,available:0n,missing:0n};
   previous.need+=entry.need;
   previous.available+=entry.assigned+entry.reserved;
   previous.missing+=entry.missing;
   totals.set(id,previous);
  }
  return [...totals.values()].map(row=>{
   const pending=minimum(row.missing,open.get(row.stock.id)||0n);
   return {...row,pending,add:row.missing-pending,reserved:inv.project(row.stock.inventory).reserved};
  });
 }
 const integer=value=>/^[0-9]{1,21}$/.test(value??'')?BigInt(value):0n;
 function reconcile(row,key,shortage,acquisitions){
  const sources=Object.fromEntries(Object.entries(row.shoppingSources||{}).map(([id,source])=>[id,{...source}]));
  if(row.mealDemand?.key&&!sources[row.mealDemand.key])sources[row.mealDemand.key]={...row.mealDemand};
  const previous=integer(row.inventoryNeed);
  const ledger={...(row.cookingCredits||{})};
  let total=Object.values(sources).reduce((sum,source)=>sum+integer(source.amount),0n);
  const fresh=acquisitions.filter(event=>!Object.hasOwn(ledger,event.id));
  const acquired=fresh.reduce((sum,event)=>sum+event.cover,0n);
  if(total<previous+acquired){
   const manual='manual:'+row.id;
   sources[manual]={key:manual,kind:'manual',productId:row.inventoryId,
    amount:String(integer(sources[manual]?.amount)+previous+acquired-total)};
   total=previous+acquired;
  }
  if(total!==previous+acquired)return null;

  // The existing purchase flow decreases the row but leaves its source
  // contributions intact. Allocate that decrease once, in source order.
  for(const event of fresh){
   let remaining=event.cover;
   const parts=[];
   for(const [id,source] of Object.entries(sources)){
    const quantity=minimum(remaining,integer(source.amount));
    if(!quantity)continue;
    parts.push({key:id,quantity:String(quantity)});
    source.amount=String(integer(source.amount)-quantity);
    remaining-=quantity;
   }
   ledger[event.id]=parts;
  }
  let purchased=0n,unstocked=0n;
  for(const event of acquisitions){
   let stocked=event.cover-event.pending;
   for(const part of ledger[event.id]||[]){
    const quantity=integer(part.quantity),received=minimum(stocked,quantity);
    if(part.key===key){purchased+=quantity;unstocked+=quantity-received}
    stocked-=received;
   }
  }
  const old=integer(sources[key]?.amount);
  const remaining=shortage>unstocked?shortage-unstocked:0n;
  sources[key]={...sources[key],key,kind:'cooking',productId:row.inventoryId,amount:String(remaining)};
  return {sources,ledger,previous,old,remaining,purchased,unstocked,total:previous-old+remaining};
 }
 function allergenInfo(line,product,avoid){
  const wanted=food.words(avoid),info=food.allergens(product,avoid);
  const name=normalize(line.name);
  // Match complete words and phrases in the label, never substrings such as
  // an allergen fragment inside an unrelated ingredient name.
  const tokens=value=>normalize(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
  const matches=(text,term)=>(' '+tokens(text)+' ').includes(' '+tokens(term)+' ');
  const contains=[...new Set([...info.contains,...wanted.filter(term=>matches(name,term)||matches(product?.ingredients,term))])];
  return {...info,contains,unknown:!name||!String(product?.ingredients||'').trim()};
 }
 function rank(rows,sort='match'){
  return rows.slice().sort((a,b)=>{
   const duration=(a.minutes||Infinity)-(b.minutes||Infinity);
   const expiry=b.expiring.length-a.expiring.length;
   const match=Number(b.ready)-Number(a.ready)||Number(a.review)-Number(b.review)||
    a.missing.length-b.missing.length||Number(b.mealMatch)-Number(a.mealMatch);
   const priority={time:duration,expiry,match,shortage:a.missing.length-b.missing.length,
    meal:Number(!!b.mealMatch)-Number(!!a.mealMatch)}[sort];
   return priority||match||expiry||duration||
    a.dish.recipe.title.localeCompare(b.dish.recipe.title,'uk')||a.dish.recipe.id.localeCompare(b.dish.recipe.id);
  });
 }
 global.MPCookingSuggestions={evaluate,scale,alternatives,purchaseNeeds,rank,reconcile,allergenInfo};
})(typeof window==='undefined'?globalThis:window);
