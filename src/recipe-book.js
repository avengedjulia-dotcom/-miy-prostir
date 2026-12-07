(global=>{
 'use strict';
 const inv=global.MPInventory,food=global.MPFood;
 const gcd=(a,b)=>b?gcd(b,a%b):a;
 function rational(input){
  const str=String(input??'').trim().replace(',','.');
  const parts=/^(\d{1,12})(?:\.(\d{1,12})|\/(\d{1,12}))?$/.exec(str);
  if(!parts)return null;
  const divisor=parts[3]?BigInt(parts[3]):10n**BigInt((parts[2]||'').length);
  const n=parts[3]?BigInt(parts[1]):BigInt(parts[1]+(parts[2]||''));
  return divisor&&n?[n/gcd(n,divisor),divisor/gcd(n,divisor)]:null;
 }
 function amount([n,d]){
  if(d===1n)return String(n);
  for(let places=1;places<=6;places++){
   const factor=10n**BigInt(places),num=n*factor;
   if(num%d===0n){
    const text=String(num/d).padStart(places+1,'0');
    return text.slice(0,-places)+','+text.slice(-places);
   }
  }
  return n+'/'+d;
 }
 function scale(input,base,servings){
  const parsed=rational(input);
  if(!parsed||!Number.isSafeInteger(base)||!Number.isSafeInteger(servings)||base<1||servings<1)return '';
  const n=parsed[0]*BigInt(servings),d=parsed[1]*BigInt(base),divisor=gcd(n,d);
  return amount([n/divisor,d/divisor]);
 }
 const split=value=>String(value||'').split(/[,;\n]+/).map(text=>text.trim()).filter(Boolean);
 function decode(row){
  if(row.book)return row.book;
  return {version:1,description:row.description||row.note||'',categories:[],collections:[],difficulty:'',ingredients:(row.ingredients||[]).map((item,index)=>{
   const match=/^([\d.,/]+)\s*(.*)$/.exec(item.qty||'');
   return {id:'legacy-'+index,name:item.name,quantity:match?.[1]||'',unit:match?.[2]||'',raw:item.qty||'',group:'',productId:'',substitutes:[]};
  }),steps:(row.steps||[]).map((text,index)=>({id:'step-'+index,text}))};
 }
 function ingredient(input){
  const quantity=String(input.quantity||'').trim();
  if(quantity&&!rational(quantity))throw Error('ingredient');
  return {...food.ingredient({...input,quantity:''}),quantity,id:input.id,group:input.group||'',raw:input.raw||''};
 }
 function plan(book,base,servings,rows,day,choices={}){
  const remaining=new Map();
  return book.ingredients.filter(line=>!choices.exclude?.includes(line.group)).map(line=>{
   const choice=choices.lines?.[line.id]||{},scaled=scale(line.quantity,base,servings);
   const quantity=choice.amount===undefined?scaled:String(choice.amount),productId=choice.productId??line.productId;
   const row=rows.find(item=>item.id===productId),unit=choice.unit||line.unit;
   const entry={...line,row,quantity,unit,parts:[],eligible:[],missing:null,uncertain:0n};
   if(!quantity)return {...entry,status:'unknown'};
   if(!row)return {...entry,status:'unlinked'};
   const available=food.availability(row.inventory,quantity,unit,day);
   if(!available)return {...entry,status:'unit'};
   let needed=available.required;
   for(const lot of available.lots){
    const key=JSON.stringify([row.id,lot.id]),left=remaining.has(key)?remaining.get(key):lot.qty;
    entry.eligible.push(lot.id);
    const used=needed<left?needed:left;
    if(used>0n)entry.parts.push({lot:lot.id,qty:used});
    remaining.set(key,left-used);
    needed-=used;
   }
   return {...entry,need:available.required,missing:needed,uncertain:available.uncertain,reserved:available.reserved,
    status:needed===0n?'enough':available.uncertain?'review':entry.parts.length?'partial':'missing'};
  });
 }
 function timer(timer,action,now){
  const remaining=Math.max(0,timer.until==null?timer.remaining:timer.until-now);
  if(action==='reset')return {...timer,remaining:timer.duration,until:null,completedAt:null};
  if(action==='pause')return {...timer,remaining,until:null,completedAt:remaining===0?(timer.completedAt||timer.until||now):null};
  if(action==='start'&&remaining>0)return {...timer,remaining,until:now+remaining};
  return timer;
 }
 function remaining(timer,now){
  return Math.max(0,timer.until==null?timer.remaining:timer.until-now);
 }
 function complete(session,requests,output,rows,date,actor){
  if(session.completedAt)return {updated:new Map(),activity:[]};
  const updated=new Map(),activity=[];
  const current=id=>updated.get(id)||rows.find(row=>row.id===id)?.inventory;
  const add=(productId,move)=>{
   const item=current(productId);
   if(!item||item.group!=='food'||item.archived)throw Error('stock');
   updated.set(productId,inv.append(item,{...move,date,actor,source:'cooking',event:session.id}));
  };
  for(const [index,request] of requests.entries()){
   const item=current(request.productId);
   if(!item)throw Error('stock');
   const qty=inv.convert(request.quantity,request.unit,item);
   if(!qty)throw Error('unit');
   const lot=inv.project(item).lots.get(request.lotId);
   if(!lot)throw Error('lot');
   const due=food.deadline(lot);
   if(due.day&&due.day<date||['frozen','thawing'].includes(due.state))throw Error('expiry');
   if(!request.reviewed&&due.review)throw Error('review');
   const move={id:session.id+':input:'+index,lot:request.lotId,kind:request.reserve?'consume':'use',qty:String(qty)};
   if(request.reserve)move.reserve=request.reserve;
   add(request.productId,move);
   activity.push({productId:request.productId,id:move.id,lot:move.lot,qty:move.qty,unit:item.unit});
  }
  if(output){
   const qty=inv.quantity(output.quantity),item=current(output.productId);
   if(!qty||item?.unit!=='порція'||output.until&&(!food.dateValid(output.until)||output.until<date))throw Error('output');
   const id=session.id+':output';
   add(output.productId,{id,kind:'receive',lot:id,qty:String(qty),meta:{place:output.place||'',date,weight:output.weight||'',
    food:{state:'sealed',prepared:date,cookedUntil:output.until||''}}});
   activity.push({productId:output.productId,id,lot:id,qty:String(qty),unit:item.unit,output:true});
  }
  return {updated,activity};
 }
 function area(shape,a,b){
  if(!(a>0))return null;
  if(shape==='circle')return Math.PI*a*a/4;
  if(shape==='square')return a*a;
  return b>0?a*b:null;
 }
 global.MPRecipeBook={rational,amount,scale,split,decode,ingredient,plan,timer,remaining,complete,area};
})(typeof window==='undefined'?globalThis:window);
