(window=>{
 'use strict';
 const types={space:'Простір',room:'Кімната',place:'Місце зберігання',item:'Річ'};
 const statuses=['У використанні','На зберіганні','Потребує ремонту','Потребує заміни','Позичено','Продано','Списано','В архіві'];
 const active=row=>!row.archived&&row.status!==statuses[7];
 const accessible=(row,actor)=>!row.private||!row.author||row.author===actor;
 function path(rows,row){
  const index=new Map(rows.map(value=>[value.id,value])),seen=new Set([row.id]),parts=[];
  let id=row.placeId||row.parentId||row.roomId||row.spaceId;
  while(id&&!seen.has(id)){
   seen.add(id);
   const parent=index.get(id);
   if(!parent)break;
   parts.unshift(parent.title);
   id=parent.parentId||parent.roomId||parent.spaceId;
  }
  return parts.join(' → ');
 }
 function validLocation(rows,row){
  const index=new Map(rows.map(value=>[value.id,value]));
  const compatible=(id,kind)=>{const target=index.get(id);return target?.homeType===kind&&(row.private||!target.private)?target:null};
  if(row.homeType==='room')return !!compatible(row.spaceId,'space');
  if(!['item','place'].includes(row.homeType))return true;
  if(!row.roomId)return row.homeType==='item'&&!row.placeId;
  if(!compatible(row.roomId,'room'))return false;
  const seen=new Set([row.id]);
  let id=row.placeId||row.parentId;
  while(id){
   const place=compatible(id,'place');
   if(!place||place.roomId!==row.roomId||seen.has(id))return false;
   seen.add(id);id=place.parentId;
  }
  return true;
 }
 function move(row,roomId,placeId,actor,now){
  if(row.roomId===roomId&&row.placeId===placeId)return row;
  return {...row,roomId,placeId,updated:now,moves:[...(row.moves||[]),{roomId,placeId,actor,at:now}]};
 }
 function totals(rows,operations,roomId){
  const ids=new Set(rows.filter(row=>!roomId||row.roomId===roomId||row.id===roomId).flatMap(row=>row.txIds||[]));
  const result={};
  for(const tx of operations){
   if(!ids.delete(tx.id)||tx.status&&tx.status!=='posted'||!['expense','refund'].includes(tx.type)||!Number.isSafeInteger(tx.amount))continue;
   result[tx.cur]=(result[tx.cur]||0)+(tx.type==='refund'?-tx.amount:tx.amount);
  }
  return result;
 }
 window.MPHome={types,statuses,active,accessible,path,validLocation,move,totals};
})(window);
