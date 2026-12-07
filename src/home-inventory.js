(global=>{
 'use strict';
 const scale=1000000n,limit=10n**21n;
 const units={г:['mass',1n],кг:['mass',1000n],мл:['volume',1n],л:['volume',1000n],шт:['count',1n],
  'таблетка':['tablet',1n],см:['length',1n],м:['length',100n],'м²':['area',1n]};
 function quantity(input){
  const value=String(input??'').trim().replace(',','.');
  const ratio=/^(\d{1,12})\/(\d{1,9})$/.exec(value);
  if(ratio){
   const n=BigInt(ratio[1])*scale,d=BigInt(ratio[2]);
   return d>0n&&n%d===0n?n/d:null;
  }
  const parts=/^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(value);
  return parts?BigInt(parts[1])*scale+BigInt((parts[2]||'').padEnd(6,'0')):null;
 }
 function format(value){
  const n=BigInt(value),abs=n<0n?-n:n;
  const fraction=String(abs%scale).padStart(6,'0').replace(/0+$/,'');
  return (n<0n?'-':'')+String(abs/scale)+(fraction?','+fraction:'');
 }
 function convert(input,from,item){
  const value=quantity(input),to=item.unit;
  if(value===null||!from||!to)return null;
  if(from===to)return value;
  if(from==='упак.'){
   const pack=quantity(item.pack);
   return pack&&value*pack%scale===0n?value*pack/scale:null;
  }
  const a=units[from],b=units[to];
  if(a&&b&&a[0]===b[0])return value*a[1]%b[1]===0n?value*a[1]/b[1]:null;
  const equivalent=from===item.equivalentUnit?quantity(item.equivalent):null;
  return equivalent&&value*equivalent%scale===0n?value*equivalent/scale:null;
 }
 function project(item){
  const lots=new Map(),reservations=new Map(),keys=new Set();
  let actual=0n,reserved=0n;
  for(const move of item.moves||[]){
   if(!move.id||!move.lot||keys.has(move.id)||!/^[0-9]{1,21}$/.test(move.qty))throw Error('invalid');
   keys.add(move.id);
   const q=BigInt(move.qty);
   if((!q&&move.kind!=='foodUpdate')||q>=limit)throw Error('invalid');
   let lot=lots.get(move.lot);
   if(['opening','receive','return'].includes(move.kind)){
    if(lot)throw Error('duplicate-lot');
    lot={...move.meta,id:move.lot,receipt:move.id,initial:q,actual:0n,reserved:0n};
    lots.set(lot.id,lot);
   }
   if(!lot)throw Error('lot');
   if(['foodUpdate','foodSplit'].includes(move.kind)&&
    (item.group!=='food'||!global.MPFood?.valid(move.meta?.food)))throw Error('food');
   if(move.kind==='foodUpdate'){
    if(q||lot.actual===0n)throw Error('food');
    lot.food={...move.meta.food};
   }else if(['opening','receive','return','increase'].includes(move.kind)){
    lot.actual+=q;actual+=q;
   }else if(['use','discard','decrease','transfer','foodSplit'].includes(move.kind)){
    if(q>lot.actual-lot.reserved)throw Error('shortage');
    lot.actual-=q;actual-=q;
    if(move.kind==='foodSplit'){
     if(!move.to||lots.has(move.to))throw Error('transfer');
     lots.set(move.to,{...lot,id:move.to,parent:lot.id,place:move.meta.place,food:{...move.meta.food},initial:q,actual:q,reserved:0n});
     actual+=q;
    }else if(move.kind==='transfer'){
     if(!move.to||lots.has(move.to)||!move.meta?.place||move.meta.place===lot.place)throw Error('transfer');
     lots.set(move.to,{...lot,id:move.to,place:move.meta.place,initial:q,actual:q,reserved:0n});
     actual+=q;
    }
   }else if(move.kind==='reserve'){
    if(q>lot.actual-lot.reserved)throw Error('shortage');
    reservations.set(move.id,{lot:lot.id,qty:q});
    lot.reserved+=q;reserved+=q;
   }else if(['release','consume'].includes(move.kind)){
    const reservation=reservations.get(move.reserve);
    if(!reservation||reservation.lot!==lot.id||reservation.qty<q)throw Error('reserve');
    reservation.qty-=q;
    lot.reserved-=q;reserved-=q;
    if(move.kind==='consume'){lot.actual-=q;actual-=q}
   }else throw Error('invalid');
  }
  return {lots,reservations,actual,reserved,available:actual-reserved};
 }
 function append(item,move){
  const prior=(item.moves||[]).find(entry=>entry.id===move.id);
  if(prior){
   if(JSON.stringify(prior)!==JSON.stringify(move))throw Error('duplicate');
   return item;
  }
  const next={...item,moves:[...item.moves||[],move]};
  project(next);
  return next;
 }
 function offer(item,needed,day){
  const suitable=lot=>{
   if(!day||item.group!=='food'||!global.MPFood)return !lot.expiry||lot.expiry>=day;
   const due=global.MPFood.deadline(lot);
   return (!due.day||due.day>=day)&&!['frozen','thawing'].includes(due.state);
  };
  const lots=[...project(item).lots.values()].filter(lot=>lot.actual>lot.reserved&&suitable(lot));
  const expiry=lot=>item.group==='food'&&global.MPFood?global.MPFood.deadline(lot).day||'9999':lot.expiry||'9999';
  lots.sort((a,b)=>expiry(a).localeCompare(expiry(b))||(a.date||'').localeCompare(b.date||'')||a.id.localeCompare(b.id));
  const allocation=[];
  for(const lot of lots){
   const available=lot.actual-lot.reserved,qty=needed<available?needed:available;
   if(qty>0n)allocation.push({lot:lot.id,qty});
   needed-=qty;
   if(!needed)break;
  }
  return {allocation,missing:needed};
 }
 function demand(item,input,unit,day=''){
  const needed=convert(input,unit,item);
  if(needed===null)return null;
  const state=project(item),{missing}=offer(item,needed,day);
  return {needed,available:[...state.lots.values()].filter(lot=>!lot.expiry||lot.expiry>=day)
   .reduce((sum,lot)=>sum+lot.actual-lot.reserved,0n),reserved:state.reserved,missing};
 }
 function forecast(item,day){
  const uses=(item.moves||[]).filter(move=>['use','consume'].includes(move.kind)&&move.date<=day);
  const dates=[...new Set(uses.map(move=>move.date))].sort();
  if(dates.length<2)return null;
  const days=(Date.parse(day)-Date.parse(dates[0]))/86400000+1;
  const consumed=uses.reduce((sum,move)=>sum+BigInt(move.qty),0n);
  if(!(days>0)||!consumed)return null;
  const actual=project(item).actual;
  return {days,average:Number(consumed)/Number(scale)/days,left:Number(actual)*days/Number(consumed)};
 }
 function financialReferences(items){
  return [...new Set(items.flatMap(item=>(item.moves||[]).map(move=>move.meta?.tx).filter(Boolean)))];
 }
 function legacyId(kind,parent,id){
  return 'inv-'+[kind,parent,id].map(key=>encodeURIComponent(key||'')).join(':');
 }
 global.MPInventory={units,quantity,format,convert,project,append,offer,demand,forecast,financialReferences,legacyId};
})(typeof window==='undefined'?globalThis:window);
