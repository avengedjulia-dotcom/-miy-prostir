(global=>{
 'use strict';
 if(typeof require==='function'){
  if(!global.MPInventory)require('./home-inventory.js');
  if(!global.MPFood)require('./home-food.js');
 }
 const inventory=global.MPInventory,food=global.MPFood;
 function attach(row,source){
  if(row.inventoryId!==source.productId||!source.key||BigInt(source.amount)<=0n)throw Error('invalid demand');
  const sources=row.shoppingSources||{};
  if(Object.hasOwn(sources,source.key)||row.mealDemand?.key===source.key)return row;
  const manual=Object.keys(sources).length||row.mealDemand||!BigInt(row.inventoryNeed||0)?{}:{
   ['manual:'+row.id]:{kind:'manual',productId:row.inventoryId,amount:String(row.inventoryNeed)}
  };
  return {...row,shoppingSources:{...manual,...sources,[source.key]:source},
   inventoryNeed:String(BigInt(row.inventoryNeed||0)+BigInt(source.amount))};
 }
 function receipt(lines,discount){
  if(!Array.isArray(lines)||!lines.length||new Set(lines.map(line=>line.id)).size!==lines.length||
   lines.some(line=>!line.id||!Number.isSafeInteger(line.gross)||line.gross<0)||!Number.isSafeInteger(discount)||discount<0)throw Error('invalid receipt');
  const sum=lines.reduce((total,line)=>total+BigInt(line.gross),0n), reduction=BigInt(discount);
  if(reduction>sum||sum>BigInt(Number.MAX_SAFE_INTEGER))throw Error('invalid discount');
  const shares=lines.map((line,index)=>{
   const weight=BigInt(line.gross)*reduction;
   return {index,id:line.id,parts:sum?weight/sum:0n,remainder:sum?weight%sum:0n};
  });
  let remainder=reduction-shares.reduce((total,row)=>total+row.parts,0n);
  for(const share of shares.slice().sort((a,b)=>a.remainder===b.remainder?(a.id<b.id?-1:1):a.remainder>b.remainder?-1:1)){
   if(!remainder)break;
   share.parts++;remainder--;
  }
  return {gross:Number(sum),discount,total:Number(sum-reduction),lines:lines.map((line,index)=>({
   ...line,discount:Number(shares[index].parts),net:line.gross-Number(shares[index].parts)
  }))};
 }
 function aisleOrder(value){
  return [...new Set(String(value||'').split(/\n/).map(line=>line.trim()).filter(Boolean))].slice(0,40);
 }
 function availability(items,requirements,day){
  return requirements.map(requirement=>{
   const row=items.find(item=>item.id===requirement.productId);
   if(!row?.inventory||row.inventory.archived)return {...requirement,review:true};
   const result=row.inventory.group==='food'?food.availability(row.inventory,requirement.quantity,requirement.unit,day):
    inventory.demand(row.inventory,requirement.quantity,requirement.unit,day);
   return {...requirement,...(result||{review:true})};
  });
 }
 function returnable(quantity,returns=[]){
  return BigInt(quantity)-returns.reduce((total,entry)=>total+BigInt(entry.quantity),0n);
 }
 function refill(item){
  const threshold=inventory.quantity(item.minimum),desired=inventory.quantity(item.desired),actual=inventory.project(item).actual;
  return threshold!==null&&actual<threshold?(desired!==null&&desired>threshold?desired:threshold)-actual:0n;
 }
 function ocrLines(raw){
  return String(raw||'').split(/\r?\n/).flatMap(line=>{
   if(/сума|разом|підсумок|знижка|готів|решта|податок|total|tax|discount/i.test(line))return [];
   const match=/^(.+?)\s+(\d+[.,]\d{2})\s*$/.exec(line.trim());
   return match&&/\p{L}/u.test(match[1])?[{name:match[1].replaceAll('|',' '),price:match[2]}]:[];
  }).slice(0,100);
 }
 const api={attach,receipt,aisleOrder,availability,returnable,refill,ocrLines};
 global.MPSmartShopping=api;
 if(typeof module==='object')module.exports=api;
})(globalThis);
