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
 function taxedReceipt(lines,discount,taxMode,receiptTax=0,discountTiming='after'){
  if(!['before','after'].includes(discountTiming)||!['included','added'].includes(taxMode)||!Number.isSafeInteger(receiptTax)||receiptTax<0)throw Error('invalid tax');
  let lineTax=0n;
  const adapted=lines.map(line=>{
   const tax=line.tax??0;
   if(!Number.isSafeInteger(tax)||tax<0||!Number.isSafeInteger(line.gross)||line.gross<0)throw Error('invalid line tax');
   lineTax+=BigInt(tax);
   const taxedGross=taxMode==='added'?line.gross+tax:line.gross;
   if(!Number.isSafeInteger(taxedGross)||tax>taxedGross)throw Error('invalid included tax');
   return {...line,sourceGross:line.gross,tax,taxedGross,gross:discountTiming==='before'?taxedGross-tax:taxedGross};
  });
  if(receiptTax&&lineTax)throw Error('choose line or receipt tax');
  const ledger=receipt(adapted,discount);
  const restoreLineTax=discountTiming==='before'?lineTax:0n;
  const total=BigInt(ledger.total)+restoreLineTax+(taxMode==='added'?BigInt(receiptTax):0n);
  if(discountTiming==='before')ledger.lines=ledger.lines.map(line=>({...line,net:line.net+line.tax}));
  const tax=lineTax+BigInt(receiptTax);
  if(total>BigInt(Number.MAX_SAFE_INTEGER)||tax>total)throw Error('invalid tax total');
  // Whole-receipt added tax follows the same deterministic proportional allocation as discounts.
  if(receiptTax&&taxMode==='added'){
   if(ledger.total<=0)throw Error('invalid taxable base');
   const sum=ledger.lines.reduce((result,line)=>result+BigInt(line.net),0n);
   const parts=ledger.lines.map(line=>({id:line.id,value:BigInt(line.net)*BigInt(receiptTax)/sum,
    remainder:BigInt(line.net)*BigInt(receiptTax)%sum}));
   let left=BigInt(receiptTax)-parts.reduce((a,b)=>a+b.value,0n);
   for(const part of parts.slice().sort((a,b)=>a.remainder===b.remainder?(a.id<b.id?-1:1):a.remainder>b.remainder?-1:1)){
    if(!left)break;
    part.value++;left--;
   }
   ledger.lines=ledger.lines.map((line,i)=>({...line,net:line.net+Number(parts[i].value),allocatedTax:Number(parts[i].value)}));
  }
  return {...ledger,taxMode,discountTiming,receiptTax,tax:Number(tax),beforeTax:Number(total-tax),total:Number(total)};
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
 function allocateReturn(lots,inputs,limit){
  const parts=[];let total=0n;
  for(const lot of lots){
   const input=inputs.get(lot.id);
   if(input==null||String(input).trim()==='')continue;
   const quantity=inventory.quantity(input);
   if(quantity===null||quantity>lot.actual-lot.reserved)throw Error('shortage');
   if(quantity){parts.push({lot:lot.id,quantity:String(quantity)});total+=quantity;}
  }
  if(!total||limit!==null&&total>limit)throw Error('return quantity');
  return {parts,total};
 }
 function inspectReceipt(raw){
  const lines=[],review=[];
  for(const text of String(raw||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean).slice(0,150)){
   const complex=/^([^|]+?)\s*\|\s*(\d+(?:[.,]\d+)?)\s*\|\s*([^|]+?)\s*\|\s*(\d+[.,]\d{2})$/.exec(text);
   const multiplied=/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*[×xх*]\s*(\d+[.,]\d{2})\s*=\s*(\d+[.,]\d{2})$/iu.exec(text);
   if(complex){
    lines.push(complex.slice(1).join(' | '));
   }else if(multiplied){
    lines.push([multiplied[1],multiplied[2],'шт',multiplied[4]].join(' | '));
    review.push(text);
   }else if(!/^(?:разом|підсумок|total)\s*[:=]?\s*\d+[.,]\d{2}$/iu.test(text)){
    const simple=ocrLines(text)[0];
    if(simple&&!/[-−]\s*\d|повернен|refund|пдв|vat|знижк|discount/iu.test(text))lines.push(simple.name+' | '+simple.price);
    else review.push(text);
   }
  }
  return {lines:lines.slice(0,100),review};
 }
 function protectedMenuDemand(projection,dishId){
  const products=new Map();
  for(const line of projection.entries){
   if(line.dish.id!==dishId||line.stock.private)continue;
   const prior=products.get(line.stock.id)||{stock:line.stock,need:0n,covered:0n,missing:0n,review:false};
   prior.need+=line.need;
   prior.covered+=line.reserved+line.assigned;
   prior.missing+=line.missing;
   prior.review ||=line.uncertain>0n;
   products.set(line.stock.id,prior);
  }
  return {products:[...products.values()],issues:projection.issues.filter(issue=>issue.dish.id===dishId)};
 }
 const api={protectedMenuDemand,attach,receipt,taxedReceipt,aisleOrder,availability,returnable,pending:returnable,allocateReturn,refill,ocrLines,inspectReceipt};
 global.MPSmartShopping=api;
 if(typeof module==='object')module.exports=api;
})(globalThis);
